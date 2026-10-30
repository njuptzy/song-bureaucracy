"""Build an isolated, source-checked five-table dataset from reviewed fact files.

The live database supplies schema and entity identity only, never historical
facts. Fact quotations must match the archived source literally. No network or
formal database writes. Rebuilds keep a consistent backup of the prior output.
"""
import argparse
from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import json
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
DEFAULT = ROOT / 'data/temporary/shangshu_sources_20261030'
TABLES = ('Entities', 'Timepoints', 'Relationships', 'Citations', 'BuildRecords')


def dump(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')


class Builder:
    def __init__(self, conn, scope):
        self.c = conn
        self.scope = {r['title']: r for r in scope}
        self.entities, self.points, self.relations, self.citations = {}, {}, {}, set()
        self.source_cache, self.source_hashes = {}, {}

    def source(self, fact, quotation):
        path = (ROOT / fact['source_file']).resolve()
        if not path.is_relative_to(ROOT / 'data/historical_sources/song_officials'):
            raise ValueError(f'Not an archived source: {path}')
        if path not in self.source_cache:
            content = path.read_bytes()
            self.source_hashes[str(path.relative_to(ROOT))] = hashlib.sha256(content).hexdigest()
            self.source_cache[path] = content.decode()
        text = self.source_cache[path]
        if not quotation or quotation not in text:
            raise ValueError(f'Quotation mismatch: {fact["source_file"]}: {quotation[:100]}')
        return text.index(quotation)

    def record(self, table, rid, fact, reason):
        self.c.execute('INSERT INTO BuildRecords(target_table,target_id,source_entry,source_page,decision) VALUES(?,?,?,?,?)',
                       (table, rid, fact['source_locator'], fact['source_file'], reason))

    def insert(self, table, values, fact, reason):
        rid = self.c.execute(f'INSERT INTO {table} ({",".join(values)}) VALUES ({",".join("?" for _ in values)})',
                             list(values.values())).lastrowid
        self.record(table, rid, fact, reason)
        return rid

    def cite(self, table, rid, fact, quotation):
        offset = self.source(fact, quotation)
        key = (table, rid, fact['source_locator'], fact['source_file'], quotation)
        if key in self.citations:
            return
        self.citations.add(key)
        self.insert('Citations', dict(target_table=table, target_id=rid,
            citation=fact['source_locator'], quotation=quotation,
            conflict_flag=int(bool(fact.get('conflict_flag',False))),
            note=json.dumps({'source_file': fact['source_file'], 'offset': offset,
                             'source_sha256': self.source_hashes[fact['source_file']],
                             'source_time': fact['time'],
                             'extraction_note': fact.get('note', ''),
                             'fact_review_status': 'extracted_not_historian_adjudicated'}, ensure_ascii=False)),
            fact, '逐字原文引用；时间未载和异文不推定。')

    def entity(self, name, kind, fact, quotation):
        key = (name, kind)
        if key not in self.entities:
            values = dict(title=name, type=kind, quotation=quotation)
            if kind == '机构' and name in self.scope:
                values['id'] = self.scope[name]['id']
            self.entities[key] = self.insert('Entities', values, fact, '由两书原文建立实体；沿用主库机构身份，不复制主库时间事实。')
        rid = self.entities[key]
        self.cite('Entities', rid, fact, quotation)
        return rid

    def point(self, name, kind, fact, quotation, event=None, event_type=None, effect=None):
        eid = self.entity(name, kind, fact, quotation)
        time = fact['time']
        event_type = event_type or fact.get('event_type', 'record')
        effect = effect or fact.get('lifecycle_effect', 'preserve')
        event = event or fact['event']
        # Distinct lifecycle effects/types at a coarse date must not overwrite.
        key = (eid, time, event_type, effect)
        if key not in self.points:
            self.points[key] = self.insert('Timepoints', dict(entity_id=eid, time=time, event=event,
                quotation=quotation, event_type=event_type, lifecycle_effect=effect), fact,
                '按原文时间/时期挂载事实；同一粗时间的不同类型或存废效应不互相覆盖。')
        else:
            rid = self.points[key]
            old = self.c.execute('SELECT event FROM Timepoints WHERE id=?', (rid,)).fetchone()[0]
            if event not in old.split('\n'):
                self.c.execute('UPDATE Timepoints SET event=? WHERE id=?', (old+'\n'+event, rid))
                self.record('Timepoints', rid, fact, '同实体同时间同类型追加事实，不丢弃已有事件。')
        rid = self.points[key]
        self.cite('Timepoints', rid, fact, quotation)
        if fact.get('date_quotation'):
            self.cite('Timepoints', rid, fact, fact['date_quotation'])
        return rid

    def relation(self, start, end, kind, fact, quotation, quota=None, staff_type=None):
        if quota is not None and (type(quota) is not int or quota < 0):
            raise ValueError(f'Invalid quota {quota}')
        key = (start, end, kind, quota, staff_type)
        if key not in self.relations:
            self.relations[key] = self.insert('Relationships', dict(subject_id=start, object_id=end,
                relation_type=kind, staff_quota=quota, staff_type=staff_type, quotation=quotation), fact,
                '关系连接本条时间的两端时间点；员额沿用提取复核标注，程序校验整数格式，数值语义仍须回查原文。')
        self.cite('Relationships', self.relations[key], fact, quotation)

    def fact(self, fact):
        if fact['institution'] not in self.scope:
            raise ValueError(f'Institution outside audited scope: {fact["institution"]}')
        quotation = fact['quotation']
        self.source(fact, quotation)
        main = self.point(fact['institution'], '机构', fact, quotation)
        for staff in fact.get('staffing', []):
            q = staff['quotation']
            self.source(fact, q)
            office = self.point(staff['office'], '官职', fact, q,
                                event='编制记载：'+fact['event'], event_type='record', effect='preserve')
            self.relation(main, office, '编制隶属', fact, q, staff.get('quota'), staff.get('staff_type'))
        for rel in fact.get('relations', []):
            q = rel['quotation']
            self.source(fact, q)
            # An explicitly evidenced outside parent/successor is retained as
            # context; it does not expand the original descendant target set.
            parent = self.point(rel['parent'], '机构', fact, q, event='上下级关系记载：'+rel['child'],
                                event_type='record', effect='preserve')
            child = self.point(rel['child'], '机构', fact, q, event='上级机构记载：'+rel['parent'],
                               event_type='record', effect='preserve')
            self.relation(parent, child, '上下级机构', fact, q)


def build(directory):
    scope = json.loads((directory/'scope.json').read_text())
    facts = []
    input_hashes = {}
    annotations_path = directory/'review_annotations.json'
    annotations = json.loads(annotations_path.read_text()) if annotations_path.exists() else []
    for path in sorted(directory.glob('*_facts.jsonl')):
        content = path.read_bytes()
        input_hashes[path.name] = hashlib.sha256(content).hexdigest()
        for line_no, line in enumerate(content.decode().splitlines(), 1):
            if line.strip():
                fact = json.loads(line)
                fact['_fact_file'] = path.name
                fact['_line'] = line_no
                for annotation in annotations:
                    if all(fact.get(k)==v for k,v in annotation['match'].items()):
                        fact['conflict_flag'] = annotation.get('conflict_flag', False)
                        fact['note'] = fact.get('note','')+'；'+annotation['note']
                facts.append(fact)
    if not facts:
        raise ValueError('No reviewed facts')
    all_facts = facts
    partitions = defaultdict(list)
    for fact in all_facts:
        classification = fact.get('record_scope', 'review_required')
        if classification not in ('entity_history','business_context','review_required'):
            raise ValueError(f'Unknown record_scope: {classification}')
        if not fact.get('record_scope'):
            fact['record_scope'] = 'review_required'
            fact['scope_reason'] = '尚未完成口径复审，不默认进入核心库。'
        partitions[classification].append(fact)
    facts = partitions['entity_history']
    if not facts:
        raise ValueError('No facts accepted by scope review')
    destination = directory/'shangshu_sources.db'
    building = directory/'shangshu_sources.building.db'
    if building.exists():
        building.unlink()
    c = sqlite3.connect(building)
    c.execute('PRAGMA foreign_keys=ON')
    c.executescript((directory/'schema.sql').read_text())
    # Reserve main-DB ids before inserting source-only offices.
    c.execute("INSERT INTO sqlite_sequence(name,seq) VALUES('Entities',?)", (max(r['id'] for r in scope),))
    b = Builder(c, scope)
    # Quarantined material is checked too, but never inserted into the five
    # factual tables. Keeping it out must not mean losing the source evidence.
    for fact in all_facts:
        b.source(fact, fact['quotation'])
        for child in fact.get('staffing', [])+fact.get('relations', []):
            b.source(fact, child['quotation'])
        if fact.get('date_quotation'):
            b.source(fact, fact['date_quotation'])
    for fact in facts:
        try:
            b.fact(fact)
        except Exception as exc:
            raise ValueError(f'{fact["_fact_file"]}:{fact["_line"]}: {exc}') from exc
    quota_groups = defaultdict(list)
    for row in c.execute('''SELECT r.id,s.entity_id,s.time,o.entity_id,r.staff_quota
                            FROM Relationships r JOIN Timepoints s ON s.id=r.subject_id
                            JOIN Timepoints o ON o.id=r.object_id
                            WHERE r.relation_type='编制隶属' AND r.staff_quota IS NOT NULL'''):
        quota_groups[(row[1],row[2],row[3])].append((row[0],row[4]))
    quota_variants = []
    for (institution,time,office), entries in quota_groups.items():
        if len({q for _,q in entries}) > 1:
            # Same coarse time may legitimately span different arrangements.
            # Report an adjudication task, not a proven historical contradiction.
            quota_variants.append({'institution_id':institution,'time':time,'office_id':office,
                'relationships':[{'id':rid,'quota':q} for rid,q in entries],
                'status':'同一时间标签有多个员额；保留各条证据，需核对是否异文或时期内变化'})
    c.commit()
    assert c.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert not c.execute('PRAGMA foreign_key_check').fetchall()
    for table in TABLES[:-1]:
        assert not c.execute(f"SELECT id FROM {table} WHERE id NOT IN (SELECT target_id FROM BuildRecords WHERE target_table=?)", (table,)).fetchall()
    for table in ('Entities','Timepoints','Relationships'):
        assert not c.execute(f"SELECT id FROM {table} WHERE id NOT IN (SELECT target_id FROM Citations WHERE target_table=?)", (table,)).fetchall()
    assert not c.execute("SELECT r.id FROM Relationships r JOIN Timepoints s ON s.id=r.subject_id JOIN Timepoints o ON o.id=r.object_id WHERE r.relation_type='编制隶属' AND s.time!=o.time").fetchall()
    counts = {table: c.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0] for table in TABLES}
    point_counts = dict(c.execute('SELECT e.type,COUNT(*) FROM Timepoints t JOIN Entities e ON e.id=t.entity_id GROUP BY e.type'))
    relation_counts = dict(c.execute('SELECT relation_type,COUNT(*) FROM Relationships GROUP BY relation_type'))
    represented = {r[0] for r in c.execute("SELECT title FROM Entities WHERE type='机构'")}
    target_names = {r['title'] for r in scope}
    coverage = [{'id': r['id'], 'title': r['title'],
                 'status': '已提取部分证据，完整性待逐条审查' if r['title'] in represented else '尚未完成提取，不代表史书无记载'} for r in scope]
    c.row_factory = sqlite3.Row
    for filename,digest in input_hashes.items():
        if hashlib.sha256((directory/filename).read_bytes()).hexdigest()!=digest:
            raise RuntimeError(f'Fact input changed during build: {filename}; retry after extraction finishes')
    dump(directory/'dataset.json', {table: [dict(r) for r in c.execute(f'SELECT * FROM {table}')] for table in TABLES})
    c.close()
    if destination.exists():
        backup = directory/'backups'/datetime.now().strftime('%Y%m%d-%H%M%S.db')
        backup.parent.mkdir(exist_ok=True)
        with sqlite3.connect(f'file:{destination}?mode=ro',uri=True) as src, sqlite3.connect(backup) as dst:
            src.backup(dst)
    building.replace(destination)
    dump(directory/'coverage.json', coverage)
    dump(directory/'quota_variants.json',quota_variants)
    for kind,filename in [('entity_history','accepted_records.jsonl'),
                          ('business_context','business_context.jsonl'),
                          ('review_required','review_required.jsonl')]:
        (directory/filename).write_text(''.join(json.dumps(f,ensure_ascii=False)+'\n' for f in partitions[kind]))
    dump(directory/'source_hashes.json', b.source_hashes)
    dump(directory/'input_fact_hashes.json', input_hashes)
    report = {'facts_read':len(facts), 'extracted_records_total':len(all_facts),
              'record_scope_counts':{k:len(partitions[k]) for k in ('entity_history','business_context','review_required')},
              'scope_unreviewed_records':sum(f.get('scope_reason')=='尚未完成口径复审，不默认进入核心库。' for f in all_facts),
              'timepoints_by_entity_type':point_counts, 'relationships_by_type':relation_counts,
              'counts':counts, 'scope_institutions':len(scope),
              'institutions_with_extracted_evidence':len(represented & target_names),
              'additional_relation_endpoints':sorted(represented-target_names),
              'integrity':'ok', 'foreign_keys':'ok', 'quotations':'all exact substrings',
              'staffing_endpoints':'same source date', 'build_record_coverage':'100%',
              'quota_validation':'非负整数或null的格式校验；数值含义来自提取复核，不是程序已证实史实。',
              'complete':False,
              'time_chain':'prev/succ留空；粗时间、未载时间及同年多次变化尚未统一排序，不伪造先后链。',
              'formal_database_modified':False}
    dump(directory/'validation.json',report)
    print(json.dumps(report,ensure_ascii=False))


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory',type=Path,default=DEFAULT)
    build(parser.parse_args().directory)
