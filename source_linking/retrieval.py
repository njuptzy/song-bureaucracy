"""Lexical/dense retrieval with explicit evidence alignment and abstention."""
import json
import math
import re
from .alignment import normalize, align_quote
from .corpus import grams
from .store import digest, get_meta, put_meta


def rrf(rankings, k=60):
    """使用倒数秩融合（Reciprocal Rank Fusion）合并多路候选排序列表。

    Args:
        rankings: 多路候选 ID 排序序列组成的列表。
        k: RRF 平滑常数（默认 60）。

    Returns:
        按融合得分降序排列的去重候选 ID 列表。
    """
    scores={}
    for ranking in rankings:
        for rank,item in enumerate(dict.fromkeys(ranking),1):
            scores[item]=scores.get(item,0)+1/(k+rank)
    return sorted(scores,key=lambda i:(-scores[i],i))


class Retriever:
    """古籍原文检索与对齐器：支持 FTS5 n-gram 词法检索及可选本地句向量混合检索，并对候选段落执行半全局字符对齐。"""
    def __init__(self,conn,semantic=False):
        """初始化检索器并加载语料覆盖元数据；启用语义模式时校验并加载本地句向量模型与全量段落向量。

        Args:
            conn: 旁路库 SQLite 连接。
            semantic: 是否启用本地句向量混合检索（默认 False）。
        """
        self.conn=conn;self.coverage=get_meta(conn,'coverage',{})
        self.semantic=semantic;self.encoder=None;self.vectors=None
        self.normalized_documents={}
        if semantic:
            import numpy as np
            from sentence_transformers import SentenceTransformer
            config=get_meta(conn,'embedding')
            if not config:raise ValueError('No embedding index. Run embed first or use lexical mode.')
            self.encoder=SentenceTransformer(config['model'],local_files_only=True)
            rows=conn.execute('SELECT passage_id,vector FROM embeddings ORDER BY passage_id').fetchall()
            if len(rows)!=conn.execute('SELECT count(*) FROM passages').fetchone()[0]:
                raise ValueError('Incomplete embedding index.')
            self.vector_ids=[row[0] for row in rows]
            self.vectors=np.asarray([json.loads(row[1]) for row in rows],dtype=np.float32)
            self.vector_meta={r['id']:(r['book'],r['chapter']) for r in conn.execute(
                'SELECT p.id,d.book,d.chapter FROM passages p JOIN documents d ON p.document_id=d.id')}

    def lexical(self,quote,book,chapter=None,limit=30):
        """基于字符三元组（无命中时回退二元组）通过 SQLite FTS5 执行 BM25 词法召回。

        Args:
            quote: 待检索的引文文本。
            book: 目标古籍标识。
            chapter: 可选目标卷号过滤条件。
            limit: 最大召回段落数（默认 30）。

        Returns:
            召回的候选段落整数 ID 列表。
        """
        norm,_=normalize(quote)
        tokens=list(dict.fromkeys(grams(norm,(3,)))) or list(dict.fromkeys(grams(norm,(2,))))
        # Sample throughout long quotations, not only their opening sentence.
        if len(tokens)>64:
            tokens=[tokens[round(i*(len(tokens)-1)/63)] for i in range(64)]
        if not tokens:return []
        expr=' OR '.join('"'+t+'"' for t in tokens)
        sql='''SELECT p.id FROM passage_fts JOIN passages p ON p.id=passage_fts.rowid
        JOIN documents d ON d.id=p.document_id WHERE passage_fts MATCH ? AND d.book=?'''
        args=[expr,book]
        if chapter is not None:sql+=' AND d.chapter=?';args.append(chapter)
        sql+=' ORDER BY bm25(passage_fts),p.id LIMIT ?';args.append(limit)
        ids=[r[0] for r in self.conn.execute(sql,args)]
        # A short noisy quotation can have no surviving trigram.
        if not ids and len(norm)>=2:
            tokens=list(dict.fromkeys(grams(norm,(2,))))[:64]
            args[0]=' OR '.join('"'+t+'"' for t in tokens)
            ids=[r[0] for r in self.conn.execute(sql,args)]
        return ids

    def dense(self,quote,book,chapter=None,limit=30):
        """在已启用语义检索模式时，对目标古籍（及可选卷号）内的段落计算句向量内积召回。

        Args:
            quote: 待检索的引文文本。
            book: 目标古籍标识。
            chapter: 可选目标卷号过滤条件。
            limit: 最大召回段落数（默认 30）。

        Returns:
            按向量相似度降序排列的段落整数 ID 列表；未启用语义模式时返回空列表。
        """
        if not self.semantic:return []
        import numpy as np
        q=self.encoder.encode([quote],normalize_embeddings=True)[0]
        valid=[i for i,pid in enumerate(self.vector_ids) if self.vector_meta[pid][0]==book and
               (chapter is None or self.vector_meta[pid][1]==chapter)]
        if not valid:return []
        scores=self.vectors[valid] @ q
        return [self.vector_ids[valid[i]] for i in np.argsort(-scores)[:limit]]

    def candidates(self,quote,book,chapter,top_k=5):
        """融合词法与向量召回候选，对前排段落执行字符级半全局对齐并筛除低覆盖率结果。

        Args:
            quote: 辞典引文原文。
            book: 目标古籍标识。
            chapter: 目标卷号或 None。
            top_k: 最终保留的最高分候选数量（默认 5）。

        Returns:
            附带文档级不可变字符区间与对齐证据的候选字典列表。
        """
        lexical=self.lexical(quote,book,chapter)
        dense=self.dense(quote,book,chapter)
        ids=rrf([lexical,dense]) if self.semantic else lexical
        found=[]
        for pid in ids[:30]:
            row=self.conn.execute('''SELECT p.*,d.book,d.chapter,d.source,d.source_revision,d.edition,d.title
            FROM passages p JOIN documents d ON d.id=p.document_id WHERE p.id=?''',(pid,)).fetchone()
            evidence=align_quote(quote,row['raw'])
            spans=evidence.get('spans',[])
            if not spans or evidence.get('coverage',0)<0.25:continue
            # Source ranges refer to immutable, versioned chapter text.
            absolute=[{'start':row['start']+s['start'],'end':row['start']+s['end']} for s in spans]
            cid=digest(json.dumps([row['document_id'],absolute],sort_keys=True))
            found.append({'candidate_id':cid,'passage_id':pid,'document_id':row['document_id'],
                          'book':row['book'],'chapter':row['chapter'],'title':row['title'],
                          'source':row['source'],'source_revision':row['source_revision'],'edition':row['edition'],
                          'raw':row['raw'],'passage_start':row['start'],'document_spans':absolute,
                          'retrieval':(['bm25'] if pid in lexical else [])+(['dense'] if pid in dense else []),
                          'alignment':evidence,'chapter_match':chapter is not None and row['chapter']==chapter})
        found.sort(key=lambda c:(-c['alignment'].get('coverage',0),-c['alignment'].get('identity',0),c['candidate_id']))
        # Overlapping retrieval windows can describe the same physical evidence.
        unique=[]
        for c in found:
            a=c['document_spans'];dup=False
            for old in unique:
                b=old['document_spans']
                if c['document_id']==old['document_id'] and len(a)==len(b) and all(
                    abs(x['start']-y['start'])<=3 and abs(x['end']-y['end'])<=3 for x,y in zip(a,b)):
                    dup=True;break
            if not dup:unique.append(c)
        return unique[:top_k]

    def match(self,citation):
        """对单条结构化引文执行完整定位匹配流程（含语料缺失判定、过短／超长保护、同书跨卷扩检及状态分级）。

        Args:
            citation: `extract_citations` 生成的结构化引文字典。

        Returns:
            包含匹配状态（如 `'matched'`、`'needs_review'`、`'locator_only'`、`'corpus_missing'`）、候选列表与警告的结果字典。
        """
        c=citation;quote=c.get('quote_raw') or '';book=c['book'];chapter=c.get('chapter')
        base={'citation':c,'candidates':[],'retrieval_mode':'hybrid_rrf' if self.semantic else 'bm25',
              'warnings':list(c.get('warnings',[]))}
        scope=c.get('locator_scope','unknown')
        if scope=='out_of_corpus' or (chapter is not None and chapter not in self.coverage.get(book,[])):
            return dict(base,status='corpus_missing')
        if not quote:return dict(base,status='locator_only')
        nq,_=normalize(quote)
        if len(nq)<4:return dict(base,status='needs_review',warnings=base['warnings']+['引文过短，无法可靠定位'])
        if len(nq)>400:return dict(base,status='needs_review',warnings=base['warnings']+['引文超过400字，本版不自动截断匹配'])
        candidates=self.candidates(quote,book,chapter)
        broadened=False
        if chapter is not None and (not candidates or candidates[0]['alignment']['coverage']<.75):
            others=self.candidates(quote,book,None)
            for x in others:x['chapter_match']=x['chapter']==chapter
            if others and (not candidates or others[0]['alignment']['coverage']>candidates[0]['alignment']['coverage']):
                candidates=others;broadened=True
        if not candidates:return dict(base,status='not_found_in_available_corpus')
        best=candidates[0]['alignment'];second=candidates[1]['alignment']['coverage'] if len(candidates)>1 else 0
        margin=best['coverage']-second
        warnings=base['warnings']+best.get('warnings',[])+(['已扩大至同书已收录章节，出处尚待确认'] if broadened else [])
        # Auto matched means a textual match, not historical validation or human confirmation.
        raw_warning=any(w in {'repeated_phrase_requires_review','fragment_chain_requires_review','length_limit_exceeded'} for w in best.get('warnings',[]))
        # Parenthetical editorial inserts and punctuation edits require human review,
        # even when character-normalized coverage reaches 1.0.
        matched_raw=' '.join(candidates[0]['raw'][x['start']:x['end']] for x in best.get('spans',[]))
        raw_warning = raw_warning or any(ch in matched_raw for ch in '（）()[]【】〔〕')
        occurrences=None
        if best['method']=='exact' and chapter is not None:
            key=(book,chapter)
            if key not in self.normalized_documents:
                doc=self.conn.execute('SELECT raw FROM documents WHERE book=? AND chapter=?',key).fetchone()
                self.normalized_documents[key]=normalize(doc['raw'])[0] if doc else ''
            full=self.normalized_documents[key];position=0;occurrences=0
            while True:
                position=full.find(nq,position)
                if position<0:break
                occurrences+=1;position+=1
            if occurrences!=1:warnings.append('指定章节全文不满足唯一精确匹配')
        if raw_warning:warnings.append('匹配原文含校勘括号或对齐歧义，需人工核对')
        automatic=(occurrences==1 and best['method']=='exact' and best['coverage']==1 and len(nq)>=20 and margin>=.15
                   and chapter is not None and candidates[0]['chapter_match'] and not warnings and not raw_warning)
        status='auto_matched' if automatic else ('ambiguous' if margin<.05 else 'needs_review')
        return dict(base,status=status,candidates=candidates,margin=margin,exact_occurrences_in_chapter=occurrences,warnings=warnings)


def build_embeddings(conn,model,allow_download=False):
    """使用本地句向量模型对旁路库全部古籍段落编码并写入 `embeddings` 表（无远程推理调用，权重下载需显式允许）。

    Args:
        conn: 旁路库 SQLite 连接。
        model: 本地或 HuggingFace 句向量模型名称／路径。
        allow_download: 是否允许在本地缺失时下载模型权重（默认 False）。
    """
    import numpy as np
    from sentence_transformers import SentenceTransformer
    encoder=SentenceTransformer(model,local_files_only=not allow_download)
    rows=conn.execute('SELECT id,raw FROM passages ORDER BY id').fetchall()
    # Encoder truncation is explicit in provenance; alignment always uses full raw passages.
    vectors=encoder.encode([r['raw'] for r in rows],batch_size=16,normalize_embeddings=True,show_progress_bar=True)
    with conn:
        conn.execute('DELETE FROM embeddings')
        conn.executemany('INSERT INTO embeddings VALUES (?,?)',[(r['id'],json.dumps(v.tolist())) for r,v in zip(rows,vectors)])
        put_meta(conn,'embedding',{'model':model,'dimension':int(vectors.shape[1]),'passages':len(rows),
                                  'max_seq_length':encoder.max_seq_length,'normalized':True})
