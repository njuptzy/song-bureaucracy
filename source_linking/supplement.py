"""Build an expanded sidecar from an existing one, preserving the original.

Usage: python -m source_linking.supplement OLD NEW JSON_DIRECTORY
JSON documents contain book, chapter, title, url, paragraphs, edition.
"""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
from .store import connect, digest, put_meta, get_meta
from .alignment import normalize
from .corpus import grams
from .citations import extract_citations
from .retrieval import Retriever


def supplement(old, new, directory):
    """在不修改原旁路库的前提下，在线备份生成新旁路库，追加导入新增古籍 JSON 卷次并重跑受影响的《宋会要》引文匹配。

    Args:
        old: 原有旁路库路径。
        new: 待新建的扩展旁路库路径（若已存在则拒绝覆盖）。
        directory: 存放新增古籍章节 JSON 文件的目录路径。
    """
    target = Path(new)
    # Exclusive reservation prevents overwriting any previous artifact.
    with target.open('xb'): pass
    with closing(connect(old, readonly=True)) as source, closing(sqlite3.connect(target)) as dest:
        source.backup(dest)
    with closing(connect(target)) as conn, conn:
        files = get_meta(conn, 'corpus_files', [])
        for path in sorted(Path(directory).glob('*.json')):
            data = json.loads(path.read_text())
            raw = '\n\n'.join(data['paragraphs'])
            if not raw.strip(): raise ValueError('Empty source document')
            doc_id = digest(json.dumps([data['book'], data['chapter'], data['url'], digest(raw)], ensure_ascii=False))
            conn.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)',
                         (doc_id,data['book'],data['chapter'],data['title'],data['url'],None,data['edition'],raw,digest(raw)))
            for start in range(0,len(raw),600):
                end=min(len(raw),start+1200);part=raw[start:end];norm,_=normalize(part)
                row=conn.execute('INSERT INTO passages(document_id,start,end,raw,normalized) VALUES (?,?,?,?,?)',(doc_id,start,end,part,norm))
                conn.execute('INSERT INTO passage_fts(rowid,grams) VALUES (?,?)',(row.lastrowid,' '.join(grams(norm))))
                if end==len(raw):break
            files.append({'file':path.name,'book':data['book'],'chapter':data['chapter'],'source':data['url'],'document_id':doc_id,'source_file_sha256':digest(path.read_text())})
        coverage={r[0]:[x[0] for x in conn.execute('SELECT chapter FROM documents WHERE book=? ORDER BY chapter',(r[0],))] for r in conn.execute('SELECT DISTINCT book FROM documents').fetchall()}
        put_meta(conn,'coverage',coverage);put_meta(conn,'corpus_files',files)
        previous=conn.execute('SELECT id FROM runs WHERE summary IS NOT NULL ORDER BY id DESC LIMIT 1').fetchone()[0]
        run=conn.execute('INSERT INTO runs(config) VALUES (?)',(json.dumps({'supplement_from':previous,'coverage':coverage}),)).lastrowid
        conn.execute('INSERT INTO results SELECT ?,citation_id,status,payload FROM results WHERE run_id=?',(run,previous))
        retriever=Retriever(conn)
        changed=0
        for row in conn.execute('SELECT * FROM citations').fetchall():
            original=json.loads(row['payload'])
            if not original['book'].startswith('huiyao'):continue
            parsed=next((c for c in extract_citations(row['field_text']) if c['citation_start']==original['citation_start']),None)
            if not parsed or parsed['book'] not in ('huiyao_yizhi','huiyao_shihuo'):continue
            conn.execute('UPDATE citations SET payload=? WHERE id=?',(json.dumps(parsed,ensure_ascii=False),row['id']))
            result=retriever.match(parsed)
            conn.execute('INSERT OR REPLACE INTO results VALUES (?,?,?,?)',(run,row['id'],result['status'],json.dumps(result,ensure_ascii=False)))
            changed+=1
        summary={r[0]:r[1] for r in conn.execute('SELECT status,count(*) FROM results WHERE run_id=? GROUP BY status',(run,))}
        conn.execute('UPDATE runs SET summary=? WHERE id=?',(json.dumps(summary),run))
        print(json.dumps({'run':run,'updated_citations':changed,'summary':summary},ensure_ascii=False))

if __name__ == '__main__':
    supplement(*sys.argv[1:])
