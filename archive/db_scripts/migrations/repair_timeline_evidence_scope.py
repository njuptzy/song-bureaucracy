"""Repair only derived event evidence lists; preserve traceability and all event fields."""
import argparse
import json
import sqlite3
import sys
from collections import defaultdict
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from vis.backend.timeline_contract import direct_evidence_sources


def repair(connection):
    """收窄既有 `TimelineEvents` 中关系事件与推导终止事件的直接核验引文范围，剔除混入的主体泛引文。

    Args:
        connection: 目标 SQLite 数据库连接。

    Returns:
        发生引文 ID 列表变更的事件修订摘要字典列表。
    """
    connection.row_factory = sqlite3.Row
    citations = defaultdict(list)
    for row in connection.execute('SELECT id,target_table,target_id FROM Citations'):
        citations[(row['target_table'],row['target_id'])].append(row['id'])
    changes = []
    for row in connection.execute('SELECT * FROM TimelineEvents').fetchall():
        if not (row['source_key'].startswith('R') or row['source_key'].startswith('X:')):
            continue
        sources = [(ref['table'],ref['id']) for ref in json.loads(row['source_record_ids'])]
        selected = direct_evidence_sources(row['source_key'], sources)
        ids = sorted({i for ref in selected for i in citations[ref]} | set(citations[('TimelineEvents',row['id'])]))
        old = json.loads(row['event_evidence_ids'])
        if old != ids:
            connection.execute('UPDATE TimelineEvents SET event_evidence_ids=? WHERE id=?',(json.dumps(ids),row['id']))
            changes.append({'id':row['id'],'before':len(old),'after':len(ids)})
    return changes

if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('database',type=Path)
    parser.add_argument('--backup',type=Path,required=True)
    args=parser.parse_args()
    if args.backup.exists(): raise SystemExit('Backup already exists; choose a new path')
    with closing(sqlite3.connect(args.database)) as connection:
        with closing(sqlite3.connect(args.backup)) as backup: connection.backup(backup)
        with connection: changes=repair(connection)
        assert connection.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
        print(json.dumps({'changed':len(changes),'removed_links':sum(r['before']-r['after'] for r in changes)},ensure_ascii=False))
