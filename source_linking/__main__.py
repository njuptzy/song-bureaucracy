"""《宋代官制辞典》引文与《宋史》《宋会要辑稿》古籍原文关联工具的命令行入口。"""

import argparse
from collections import Counter
import json
from pathlib import Path
import sqlite3
from . import __version__
from .citations import extract_citations
from .corpus import import_corpus
from .retrieval import Retriever, build_embeddings
from .store import create,connect,checkpoint,digest,put_meta,get_meta


def build(args):
    """从只读辞典快照抽取全部古籍引文并导入古籍语料，初始化独立的原文关联旁路库。

    Args:
        args: 含 `dictionary`、`corpus`、`db` 路径参数的命令行命名空间。
    """
    source=Path(args.dictionary).resolve()
    if source==Path(args.db).resolve():raise ValueError('Output must differ from dictionary.')
    # Read-only URI and one read transaction provide a coherent dictionary snapshot.
    src=sqlite3.connect(source.as_uri()+'?mode=ro',uri=True)
    src.execute('BEGIN')
    rows=src.execute('SELECT id,title,text,fields FROM chapter1t12 ORDER BY id').fetchall();src.close()
    conn=create(args.db)
    try:
        with conn:
            coverage=import_corpus(conn,args.corpus)
            count=0;hasher=[]
            for entry_id,title,text,fields in rows:
                payload=json.loads(fields or '{}')
                fields_to_scan=[('text',text or '')]+[(k,v) for k,v in payload.items() if isinstance(v,str)]
                hasher.append([entry_id,title,text,fields])
                for field,value in fields_to_scan:
                    for c in extract_citations(value):
                        key=digest(json.dumps([entry_id,field,digest(value),c['citation_start'],c['citation_end']],ensure_ascii=False))
                        conn.execute('INSERT INTO citations VALUES (?,?,?,?,?,?)',
                                     (key,entry_id,title,field,value,json.dumps(c,ensure_ascii=False)))
                        count+=1
            put_meta(conn,'dictionary',{'path':str(source),'entries':len(rows),
                     'content_sha256':digest(json.dumps(hasher,ensure_ascii=False))})
            put_meta(conn,'version',__version__)
        print(json.dumps({'database':str(Path(args.db).resolve()),'coverage':coverage,'citations':count,
                          'passages':conn.execute('SELECT count(*) FROM passages').fetchone()[0]},ensure_ascii=False,indent=2))
    finally:conn.close()


def match(args):
    """对旁路库中的辞典引文执行词法（BM25）或词法+向量混合检索对齐，并记录运行批次与匹配统计。

    Args:
        args: 含 `db`、`entry`、`limit`、`hybrid`、`covered_sample` 参数的命令行命名空间。
    """
    conn=connect(args.db);checkpoint(conn,args.db)
    retriever=Retriever(conn,semantic=args.hybrid)
    sql='SELECT * FROM citations';params=[]
    if args.entry is not None:sql+=' WHERE entry_id=?';params.append(args.entry)
    sql+=' ORDER BY entry_id,field,id'
    if args.limit and not args.covered_sample:sql+=' LIMIT ?';params.append(args.limit)
    rows=conn.execute(sql,params).fetchall()
    if args.covered_sample:
        rows=[r for r in rows if (lambda c: bool(c.get('quote_raw')) and c.get('chapter') in retriever.coverage.get(c['book'],[]) and c.get('locator_scope')=='chapter')(json.loads(r['payload']))]
        # Stable hash order distributes the pilot over entries, chapters, and books.
        rows=sorted(rows,key=lambda r:r['id'])[:args.limit or None]
    with conn:
        run=conn.execute('INSERT INTO runs(config) VALUES (?)',(json.dumps({'version':__version__,'hybrid':args.hybrid,
             'entry':args.entry,'limit':args.limit,'covered_sample':args.covered_sample,'coverage':get_meta(conn,'coverage'),
             'embedding':get_meta(conn,'embedding') if args.hybrid else None},ensure_ascii=False),)).lastrowid
        counter=Counter()
        for i,row in enumerate(rows,1):
            c=json.loads(row['payload']);result=retriever.match(c)
            counter[result['status']]+=1
            conn.execute('INSERT INTO results VALUES (?,?,?,?)',(run,row['id'],result['status'],json.dumps(result,ensure_ascii=False)))
            if i%20==0:print(f'Processed {i}/{len(rows)}',flush=True)
        conn.execute('UPDATE runs SET summary=? WHERE id=?',(json.dumps(counter),run))
    print(json.dumps({'run_id':run,'results':dict(counter)},ensure_ascii=False,indent=2));conn.close()


def query(args):
    """针对单条命令行输入的书名、卷次与引文执行只读即时检索对齐并打印 JSON 结果。

    Args:
        args: 含 `db`、`book`、`chapter`、`quote`、`hybrid` 参数的命令行命名空间。
    """
    conn=connect(args.db,readonly=True)
    c={'book':args.book,'chapter':args.chapter,'quote_raw':args.quote,
       'locator_scope':'chapter' if args.chapter else 'unknown','warnings':[]}
    result=Retriever(conn,semantic=args.hybrid).match(c)
    print(json.dumps(result,ensure_ascii=False,indent=2));conn.close()


def report(args):
    """将指定（或最新完成）匹配批次的结果导出为可视化审阅 HTML 报告。

    Args:
        args: 含 `db`、`run`、`output` 参数的命令行命名空间。
    """
    from .report import write_report
    conn=connect(args.db,readonly=True);run=args.run or conn.execute('SELECT max(id) FROM runs').fetchone()[0]
    if run is None:raise ValueError('No completed run.')
    write_report(conn,run,Path(args.output));conn.close();print(str(Path(args.output).resolve()))


def review(args):
    """将人工对某条引文候选匹配的确认（`confirm`）或驳回（`reject`）审阅意见写入旁路库（修改前自动留存回滚检查点）。

    Args:
        args: 含 `db`、`run`、`citation`、`candidate`、`action`、`reason` 参数的命令行命名空间。
    """
    conn=connect(args.db)
    row=conn.execute('SELECT payload FROM results WHERE run_id=? AND citation_id=?',(args.run,args.citation)).fetchone()
    if not row:raise ValueError('No such result.')
    result=json.loads(row[0])
    if args.action=='confirm' and args.candidate not in {c['candidate_id'] for c in result['candidates']}:
        raise ValueError('Confirm requires a candidate_id belonging to this result.')
    if args.action=='reject' and args.candidate:raise ValueError('Reject applies to the result; omit candidate.')
    if not args.reason.strip():raise ValueError('Review reason is required.')
    checkpoint(conn,args.db)
    with conn:conn.execute('INSERT INTO decisions(run_id,citation_id,candidate_id,action,reason) VALUES (?,?,?,?,?)',
                          (args.run,args.citation,args.candidate,args.action,args.reason))
    conn.close();print('Review saved to sidecar only.')


def embed(args):
    """使用显式指定的本地句向量模型为旁路库中的全部古籍段落构建稠密向量索引。

    Args:
        args: 含 `db`、`model`、`download_model` 参数的命令行命名空间。
    """
    conn=connect(args.db);checkpoint(conn,args.db)
    build_embeddings(conn,args.model,args.download_model);conn.close()


def main():
    """解析 `source_linking` 子命令（`build`、`match`、`query`、`embed`、`report`、`review`）并分发执行。
    """
    p=argparse.ArgumentParser(description='辞典引文→古籍证据关联（独立旁路库）')
    sub=p.add_subparsers(dest='command',required=True)
    b=sub.add_parser('build');b.add_argument('--dictionary',required=True);b.add_argument('--corpus',required=True)
    m=sub.add_parser('match');m.add_argument('--entry',type=int);m.add_argument('--limit',type=int,default=100);m.add_argument('--hybrid',action='store_true');m.add_argument('--covered-sample',action='store_true',help='Stable sample of direct quotes from available chapters; excludes missing coverage')
    q=sub.add_parser('query');q.add_argument('--book',choices=['songshi','huiyao'],required=True);q.add_argument('--chapter',type=int);q.add_argument('--quote',required=True);q.add_argument('--hybrid',action='store_true')
    e=sub.add_parser('embed');e.add_argument('--model',required=True);e.add_argument('--download-model',action='store_true',help='Allow model weight download; source texts remain local')
    r=sub.add_parser('report');r.add_argument('--run',type=int);r.add_argument('--output',required=True)
    v=sub.add_parser('review');v.add_argument('--run',type=int,required=True);v.add_argument('--citation',required=True);v.add_argument('--candidate');v.add_argument('--action',choices=['confirm','reject'],required=True);v.add_argument('--reason',required=True)
    for x in [b,m,q,e,r,v]:x.add_argument('--db',required=True)
    args=p.parse_args()
    if getattr(args,'limit',0)<0:p.error('--limit must be nonnegative (0 means all)')
    globals()[args.command](args)


if __name__=='__main__':main()
