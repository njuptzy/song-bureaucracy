#!/usr/bin/env python3
"""Back up and populate the canonical timeline table without changing source facts."""
import argparse
import json
import sqlite3
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'vis/backend'))
from timeline_contract import migrate
sys.path.insert(0,str(ROOT/'vis/ch1t12-design-vis'))
from revision_store import RevisionStore

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--db',type=Path,default=ROOT/'data/database/song_bureaucracy_entries_ch1t12.db')
    args=parser.parse_args()
    path=args.db.resolve()
    if not path.is_file(): parser.error('数据库不存在')
    revisions=path.with_suffix('.revisions.db')
    store=RevisionStore(path,lambda raw:{},revisions) if revisions.exists() else None
    if store:
        state=store.state()
        if state['draft']['total_group_count'] or state['edit_locked']:
            raise RuntimeError('修订工作区存在草稿或版本冲突，迁移未执行')
        with sqlite3.connect(revisions) as src, sqlite3.connect(revisions.with_name('before-timeline-contract-revisions-latest.db')) as dst: src.backup(dst)
    backup=path.with_name('before-timeline-contract-latest.db')
    with sqlite3.connect(path) as source, sqlite3.connect(backup) as target: source.backup(target)
    with sqlite3.connect(path) as conn:
        conn.execute('PRAGMA foreign_keys=ON')
        result=migrate(conn)
        if conn.execute('PRAGMA integrity_check').fetchone()[0]!='ok': raise RuntimeError('integrity_check failed')
        if conn.execute('PRAGMA foreign_key_check').fetchall(): raise RuntimeError('foreign_key_check failed')
    if store: store.register_schema_baseline('统一事件字段迁移基线；旧历史保留查阅')
    print(json.dumps({'backup':str(backup),**result},ensure_ascii=False))
if __name__=='__main__':main()
