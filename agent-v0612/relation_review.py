"""Read-only LLM relationship review. Explicit IDs only; never writes the source DB.

Uses the supplementation model helper and an independently resumable candidate store.
Without --execute, saves the full requests and reports the pilot plan without calling a model.
"""
from __future__ import annotations
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import fcntl
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sqlite3
import time
from relation_time_contract import build_messages, validate_result


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def read_only(path):
    con = sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)
    con.row_factory = sqlite3.Row
    con.execute('BEGIN')
    return con


def table_rows(con, table):
    return [dict(row) for row in con.execute('SELECT * FROM ' + table)]


class Corpus:
    def __init__(self, entries_db, dictionary_db):
        with read_only(entries_db) as con:
            self.entities = {row['id']: row for row in table_rows(con, 'Entities')}
            self.points = {row['id']: row for row in table_rows(con, 'Timepoints')}
            self.relations = {row['id']: row for row in table_rows(con, 'Relationships')}
            self.citations = defaultdict(list)
            for row in table_rows(con, 'Citations'):
                self.citations[(row['target_table'], row['target_id'])].append(row)
            self.records = defaultdict(list)
            if con.execute("SELECT 1 FROM sqlite_master WHERE name='BuildRecords'").fetchone():
                for row in table_rows(con, 'BuildRecords'):
                    self.records[(row['target_table'], row['target_id'])].append(row)
        with read_only(dictionary_db) as con:
            self.sources = {}
            self.by_title = defaultdict(list)
            for row in table_rows(con, 'chapter1t12'):
                row['fields'] = json.loads(row.get('fields') or '{}')
                self.sources[row['id']] = row
                self.by_title[row['title']].append(row['id'])
        self.points_by_entity = defaultdict(list)
        self.by_pair = defaultdict(list)
        for row in self.points.values():
            self.points_by_entity[row['entity_id']].append(row)
        for row in self.relations.values():
            a, b = self.points.get(row['subject_id']), self.points.get(row['object_id'])
            if a and b:
                self.by_pair[(a['entity_id'], b['entity_id'])].append(row)
        self.counts = dict(entities=len(self.entities), timepoints=len(self.points), relationships=len(self.relations), dictionary_entries=len(self.sources))

    def bundle(self, relation_id):
        relation = self.relations[relation_id]
        selected_points = [self.points.get(relation[key]) for key in ('subject_id', 'object_id')]
        entity_ids = {p['entity_id'] for p in selected_points if p}
        pair = tuple(p['entity_id'] for p in selected_points if p)
        context_relations = self.by_pair.get(pair, []) + self.by_pair.get(tuple(reversed(pair)), [])
        context_relations = list({r['id']: r for r in context_relations}.values())
        point_ids = {relation['subject_id'], relation['object_id']}
        for row in context_relations:
            point_ids.update((row['subject_id'], row['object_id']))
        for point_id in list(point_ids):
            point = self.points.get(point_id) or {}
            point_ids.update(value for value in (point.get('prev_id'), point.get('succ_id')) if value is not None)
        refs = {('Relationships', r['id']) for r in context_relations} | {('Timepoints', i) for i in point_ids} | {('Entities', i) for i in entity_ids}
        refs.add(('Relationships', relation_id))
        citations = [row for ref in sorted(refs) for row in self.citations[ref]]
        records = [row for ref in sorted(refs) for row in self.records[ref]]
        titles = {self.entities[i]['title'] for i in entity_ids}
        titles.update(row.get('source_entry') for row in records if row.get('source_entry'))
        for row in citations:
            titles.update(re.findall(r'[“「\"]([^”」\"]+)[”」\"]\s*条', row.get('citation') or ''))
        source_ids = {sid for title in titles for sid in self.by_title.get(title, [])}
        # Complete, explicit cross-references only; no truncation or unrecorded web facts.
        for source_id in sorted(source_ids):
            source = self.sources[source_id]
            text = str(source['text']) + dumps(source['fields'])
            for title in re.findall(r'(?:详参|参见|详见|参)[“「《\"]([^”」》\"]+)[”」》\"]', text):
                source_ids.update(self.by_title.get(title, []))
        lifecycle = []
        for entity_id in sorted(entity_ids):
            for row in self.points_by_entity[entity_id]:
                lifecycle.append({k: row.get(k) for k in ('id', 'entity_id', 'time', 'event', 'event_type', 'lifecycle_effect', 'prev_id', 'succ_id')})
        def resolved(row):
            result = dict(row)
            for side in ('subject', 'object'):
                point = self.points.get(row[side + '_id']) or {}
                entity = self.entities.get(point.get('entity_id')) or {}
                result[side + '_entity_id'] = entity.get('id')
                result[side + '_title'] = entity.get('title')
            return result
        return {
            'relations': [resolved(relation)],
            'entities': [self.entities[i] for i in sorted(entity_ids)],
            'timepoints': [self.points[i] for i in sorted(point_ids) if i in self.points],
            'entity_timeline_context': lifecycle,
            'context_relationships': [resolved(r) for r in sorted(context_relations, key=lambda r: r['id'])],
            'schema_note': 'Relationships.subject_id/object_id连接Timepoints.id；subject_entity_id/object_entity_id为解析所得Entities.id，不能混用。',
            'citations': citations, 'build_records': records,
            'sources': [self.sources[i] for i in sorted(source_ids)],
            'scope_note': '只复核relations中的指定关系。其余旧抽取记录及构建决策是待审上下文，不是独立史料。未提供旧端点的标准化锚点或max计算年。完整辞典原文不截断；若来源不足须说明未知。',
        }


def init_store(path):
    con = sqlite3.connect(path)
    con.executescript('''
    CREATE TABLE IF NOT EXISTS Requests(request_hash TEXT PRIMARY KEY, relation_id INTEGER,
      model TEXT, messages TEXT, status TEXT, raw TEXT, error TEXT, elapsed REAL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS Reviews(request_hash TEXT, relation_id INTEGER, payload TEXT,
      status TEXT, issues TEXT, PRIMARY KEY(request_hash,relation_id));
    CREATE TABLE IF NOT EXISTS Attempts(id INTEGER PRIMARY KEY, request_hash TEXT, status TEXT,
      raw TEXT, error TEXT, elapsed REAL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS RunMetadata(key TEXT PRIMARY KEY,value TEXT);
    ''')
    con.commit()
    return con


def request_key(messages, model):
    return hashlib.sha256(dumps({'model': model, 'messages': messages}).encode()).hexdigest()


def parse_response(raw):
    result = json.loads(raw[raw.find('{'):raw.rfind('}')+1])
    if not isinstance(result, dict):
        raise ValueError('response must be a JSON object')
    return result


def save_result(store, key, bundle, raw, error, elapsed):
    issues, result = [], None
    if not error:
        try:
            result = parse_response(raw)
            issues = validate_result(result, bundle)
        except (ValueError, TypeError, KeyError) as exc:
            error = 'response_error: ' + str(exc)[:400]
    if not error and any(issue.get('severity') == 'error' for issue in issues):
        error = 'validation_error: ' + dumps(issues)
    status = 'failed' if error else 'completed'
    store.execute('UPDATE Requests SET status=?,raw=?,error=?,elapsed=?,updated_at=CURRENT_TIMESTAMP WHERE request_hash=?', (status, raw, error, elapsed, key))
    store.execute('INSERT INTO Attempts(request_hash,status,raw,error,elapsed) VALUES(?,?,?,?,?)', (key,status,raw,error,elapsed))
    store.execute('DELETE FROM Reviews WHERE request_hash=?', (key,))
    if isinstance(result, dict) and isinstance(result.get('reviews'), list):
        for item in result['reviews']:
            if not isinstance(item, dict): continue
            rid = item.get('relation_id')
            if type(rid) is not int or rid not in {r['id'] for r in bundle['relations']}:
                continue  # Invalid IDs remain auditable in the raw Attempts response.
            found = [issue for issue in issues if issue.get('relation_id') in (None,rid)]
            assessment = item.get('assessment', {})
            disputed = any(assessment.get(k, {}).get('verdict') in ('incorrect', 'uncertain', 'partial', 'insufficient', 'conflict', 'duplicate', 'overlapping') for k in ('endpoints', 'direction', 'relation_type', 'evidence_support', 'duplicates'))
            uncertain_boundary = any(item.get(k, {}).get('status') in ('unknown', 'conflict') for k in ('start', 'end'))
            candidate_status = 'quarantined' if error else 'needs_review' if found or disputed or uncertain_boundary or item.get('relation_support') != 'supported' else 'candidate'
            store.execute('INSERT OR REPLACE INTO Reviews VALUES(?,?,?,?,?)', (key,rid,dumps(item),candidate_status,dumps(found)))
    store.commit()
    return status, issues


def export_results(store, folder, keys, manifest):
    rows = []
    for key in keys:
        req = store.execute('SELECT relation_id,status,error,elapsed FROM Requests WHERE request_hash=?',(key,)).fetchone()
        candidates = store.execute('SELECT payload,status,issues FROM Reviews WHERE request_hash=?',(key,)).fetchall()
        rows.append({'relation_id':req[0], 'request_hash':key, 'request_status':req[1], 'error':req[2], 'elapsed':req[3],
                     'reviews':[{'assessment':json.loads(r[0]),'candidate_status':r[1],'validation_issues':json.loads(r[2])} for r in candidates]})
    (folder/'results.jsonl').write_text(''.join(dumps(row)+'\n' for row in rows))
    manifest.update(completed=sum(r['request_status']=='completed' for r in rows), failed=sum(r['request_status']=='failed' for r in rows), pending=sum(r['request_status']=='planned' for r in rows))
    temp = folder/'progress.json.tmp'
    temp.write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
    temp.replace(folder/'progress.json')
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--entries-db', required=True)
    parser.add_argument('--dictionary-db', required=True)
    parser.add_argument('--output', required=True, help='Independent result SQLite path')
    parser.add_argument('--ids', required=True, help='Explicit relationship IDs, comma-separated; no implicit full run')
    parser.add_argument('--llm-helper', required=True)
    parser.add_argument('--model', default='gpt-5.6-sol')
    parser.add_argument('--workers', type=int, default=3)
    parser.add_argument('--attempts', type=int, default=2)
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    if args.workers < 1 or args.attempts < 1: parser.error('workers and attempts must be positive')
    output = Path(args.output).resolve()
    inputs = [Path(args.entries_db).resolve(),Path(args.dictionary_db).resolve()]
    if output in inputs or output.exists() and any(output.samefile(p) for p in inputs): parser.error('output must not overwrite an input database')
    ids = sorted(set(int(value) for value in args.ids.split(',')))
    corpus = Corpus(*inputs)
    if set(ids)-corpus.relations.keys(): parser.error('unknown relationship IDs')
    output.parent.mkdir(parents=True,exist_ok=True)
    lock = open(str(output)+'.lock','a+')
    try: fcntl.flock(lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError: parser.error('result database is already in use')
    store = init_store(output)
    jobs, keys = [], []
    for relation_id in ids:
        bundle = corpus.bundle(relation_id)
        messages = build_messages(bundle)
        key = request_key(messages,args.model); keys.append(key)
        old = store.execute('SELECT status FROM Requests WHERE request_hash=?',(key,)).fetchone()
        if old and old[0]=='completed': continue
        store.execute("INSERT OR REPLACE INTO Requests(request_hash,relation_id,model,messages,status) VALUES(?,?,?,?, 'planned')",(key,relation_id,args.model,dumps(messages)))
        jobs.append((key,bundle,messages))
    manifest = {'scope':'explicit_ids_pilot','relation_ids':ids,'total':len(ids),'model':args.model,'workers':args.workers,'input_paths':[str(p) for p in inputs], 'input_counts':corpus.counts,'created_at':datetime.now(timezone.utc).isoformat(),'confidence_semantics':'model_self_assessment_not_calibrated_probability','formal_database_modified':False,'state':'planned'}
    store.execute('INSERT OR REPLACE INTO RunMetadata VALUES(?,?)',('last_run',dumps(manifest)));store.commit()
    export_results(store,output.parent,keys,manifest)
    print(dumps({'relations':len(ids),'scheduled':len(jobs),'cached':len(ids)-len(jobs),'output':str(output)}),flush=True)
    if not args.execute: return
    spec=importlib.util.spec_from_file_location('relationship_review_model_helper',args.llm_helper)
    api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
    secret=api.read_env_key('SUB2API_API_KEY')
    if not secret: raise RuntimeError('SUB2API_API_KEY missing')
    def call(job):
        key,bundle,messages=job;started=time.monotonic()
        try:
            raw=api.call_model(messages,url=api.DEFAULT_URL,key=secret,model=args.model,attempts=args.attempts)
            return job,raw,None,time.monotonic()-started
        except Exception as exc:
            return job,'',str(exc).replace(secret,'[REDACTED]')[:500],time.monotonic()-started
    manifest['state']='running'
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures=[pool.submit(call,job) for job in jobs]
        for future in as_completed(futures):
            (key,bundle,messages),raw,error,elapsed=future.result()
            status,issues=save_result(store,key,bundle,raw,error,elapsed)
            export_results(store,output.parent,keys,manifest)
            print(dumps({'relation_id':bundle['relations'][0]['id'],'status':status,'seconds':round(elapsed,1),'validation_issues':issues}),flush=True)
    manifest['state']='finished'
    result=export_results(store,output.parent,keys,manifest)
    store.close()
    return 2 if any(row['request_status']!='completed' for row in result) else 0


if __name__=='__main__':
    raise SystemExit(main())
