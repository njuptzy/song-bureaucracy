"""以现有录文补三司衙司有日期的记载，不推定机构建废。"""
import argparse
import json
import sqlite3
from pathlib import Path
from datetime import datetime

EVIDENCE = Path(__file__).with_name('yasi_timeline_evidence_20261021.json')


def apply(path):
    evidence=json.loads(EVIDENCE.read_text())
    db=sqlite3.connect(path,timeout=30)
    db.execute('PRAGMA foreign_keys=ON')
    assert db.execute('SELECT title FROM Entities WHERE id=423').fetchone()==('三司衙司',)
    existing=db.execute('SELECT id,time FROM Timepoints WHERE entity_id=423').fetchall()
    if set(t for _,t in existing)=={'宋初',*(r['time'] for r in evidence['records'])}:
        print('已补录，未重复写入',path);return
    assert existing==[(821,'宋初')],existing
    backup=Path(path).with_name('before-yasi-timeline-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f')+'.db')
    with sqlite3.connect(backup) as dest:db.backup(dest)
    with db:
        db.execute('BEGIN IMMEDIATE')
        assert db.execute('SELECT id FROM Timepoints WHERE entity_id=423').fetchall()==[(821,)]
        prev=821
        for r in evidence['records']:
            tid=db.execute('''INSERT INTO Timepoints(entity_id,time,event,prev_id,quotation,event_type,lifecycle_effect) VALUES(423,?,?,?,?,?,'preserve')''',(r['time'],r['event'],prev,r['quotation'],r['event_type'])).lastrowid
            db.execute('UPDATE Timepoints SET succ_id=? WHERE id=?',(tid,prev))
            note=r['date_note']+' 来源：'+evidence['source']+'；'+evidence['edition']+'；未对照爱如生核校。机构存废不作推断。'
            if r['year']==1029:note+=' 省罢对象为衙佐，非衙司。'
            if r['year']==1074:note+=' 一千五百人为三司所管大将、军将总额，非衙司自身吏额。'
            cid=db.execute("INSERT INTO Citations(target_table,target_id,citation,quotation,note,conflict_flag) VALUES('Timepoints',?,?,?,?,0)",(tid,evidence['citation'],r['quotation'],note)).lastrowid
            for table,ident in [('Timepoints',tid),('Citations',cid)]:
                db.execute('INSERT INTO BuildRecords(target_table,target_id,source_entry,source_page,decision) VALUES(?,?,?,?,?)',(table,ident,'三司衙司','137','据辞典所引《宋会要》职官五衙司段补充原典记载（非辞典逐字记载）：'+r['event']+'。'+note))
            prev=tid
        assert db.execute('SELECT COUNT(*) FROM Timepoints WHERE entity_id=423').fetchone()[0]==8
        assert not db.execute('PRAGMA foreign_key_check').fetchall()
        assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
        for table in ('Entities','Timepoints','Relationships'):
            assert not db.execute(f'SELECT id FROM Citations c WHERE target_table=? AND NOT EXISTS(SELECT 1 FROM {table} t WHERE t.id=c.target_id)',(table,)).fetchall()
    print('三司衙司新增7个时间点；备份:',backup)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('database');apply(p.parse_args().database)
