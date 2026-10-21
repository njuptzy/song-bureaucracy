"""依据辞典明确隶属合并六组重复机构，保留全部引文及迁移追溯。

三司总述的列举不能当直属证据；另一提举司的同名催驱司保守分开。
只接受已核对的ID/名称/关系组合，不作全库模糊合并。
"""
import argparse
import sqlite3
from datetime import datetime
from pathlib import Path

PAIRS = [
    (414, 574, '拘收司', 636, 946, '138'),
    (419, 565, '发放司', 641, 934, '137'),
    (420, 566, '勾凿司', 642, 935, '137'),
    (421, 567, '催驱司', 643, 936, '137'),
    (422, 568, '受事司', 644, 937, '137'),
    (3778, 523, '修造案', None, None, '135'),
]
TAG = 'sansi-duplicate-20261021'


def integrity(db):
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert not db.execute('PRAGMA foreign_key_check').fetchall()
    for table in ('Entities', 'Timepoints', 'Relationships'):
        assert not db.execute(f'SELECT c.id FROM Citations c WHERE target_table=? AND NOT EXISTS(SELECT 1 FROM {table} t WHERE t.id=c.target_id)', (table,)).fetchall()


def log(db, table, ident, source, page, decision):
    db.execute('INSERT INTO BuildRecords(target_table,target_id,source_entry,source_page,decision) VALUES(?,?,?,?,?)', (table, ident, source, page, decision))


def redirect(db, table, old, new, reason):
    # Citations keep IDs and original wording; only the target changes.
    db.execute('UPDATE Citations SET target_id=? WHERE target_table=? AND target_id=?', (new, table, old))
    db.execute("UPDATE BuildRecords SET target_id=?,decision=decision||? WHERE target_table=? AND target_id=?", (new, '；本次校订：' + reason, table, old))
    db.execute('UPDATE MergeSources SET merged_id=? WHERE target_table=? AND merged_id=?', (new, table, old))
    db.execute('INSERT INTO MergeSources(target_table,source_group,source_id,merged_id,action) VALUES(?,?,?,?,?)', (table, TAG, old, new, reason))


def repair(path):
    db = sqlite3.connect(path, timeout=30)
    db.execute('PRAGMA foreign_keys=ON')
    integrity(db)
    if db.execute('SELECT COUNT(*) FROM MergeSources WHERE source_group=? AND target_table=?', (TAG, 'Entities')).fetchone()[0] == len(PAIRS):
        print('已完成，无重复写入', path)
        return
    backup = Path(path).with_name('before-sansi-merge-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.db')
    with sqlite3.connect(backup) as dest:
        db.backup(dest)
    quotes = db.execute('SELECT id,citation,quotation FROM Citations ORDER BY id').fetchall()
    point_ids = db.execute('SELECT id FROM Timepoints ORDER BY id').fetchall()
    with db:
        db.execute('BEGIN IMMEDIATE')
        assert db.execute('SELECT entity_id,prev_id,succ_id FROM Timepoints WHERE id=1254').fetchone() == (567,1145,None)
        assert db.execute('SELECT object_id FROM Relationships WHERE id=1013').fetchone() == (1254,)
        quote = db.execute('SELECT quotation FROM Timepoints WHERE id=1254').fetchone()[0]
        new_id = db.execute('INSERT INTO Entities(title,type,quotation) VALUES(?,?,?)', ('提举三司帐司勾院磨勘司催驱司', '机构', quote)).lastrowid
        db.execute('UPDATE Timepoints SET entity_id=?,prev_id=NULL WHERE id=1254', (new_id,))
        db.execute('UPDATE Timepoints SET succ_id=NULL WHERE id=1145')
        why = '提举司编制明确载附属催驱司；没有与开拆司催驱司转隶或同一实体的证据，分开保存并断开误串时间链；名称前缀仅用于消歧。'
        for table, ident in [('Entities',new_id), ('Timepoints',1254), ('Timepoints',1145), ('Relationships',1013)]:
            log(db, table, ident, '提举三司帐司、勾院磨勘司', '140', why)
        for old, new, title, old_rel, new_rel, page in PAIRS:
            assert db.execute('SELECT title FROM Entities WHERE id=?',(old,)).fetchone() == ('三司'+title,)
            assert db.execute('SELECT title FROM Entities WHERE id=?',(new,)).fetchone() == (title,)
            source_points = db.execute('SELECT id,prev_id,succ_id FROM Timepoints WHERE entity_id=?',(old,)).fetchall()
            assert len(source_points) == 1 and source_points[0][1:] == (None,None)
            head = db.execute('SELECT id FROM Timepoints WHERE entity_id=? AND prev_id IS NULL',(new,)).fetchall()
            assert len(head) == 1
            old_point = source_points[0][0]
            reason = f'三司{title}与独立词条{title}为同一机构，实体{old}合并至{new}，保留所有时间点、引文；旧总述不得用作直属三司依据。'
            db.execute('UPDATE Timepoints SET entity_id=?,succ_id=? WHERE id=?',(new,head[0][0],old_point))
            db.execute('UPDATE Timepoints SET prev_id=? WHERE id=?',(old_point,head[0][0]))
            if old_rel is not None:
                endpoints = db.execute('''SELECT s.entity_id,o.entity_id FROM Relationships r JOIN Timepoints s ON s.id=r.subject_id JOIN Timepoints o ON o.id=r.object_id WHERE r.id=?''',(old_rel,)).fetchone()
                assert endpoints == (406,new)
                expected_parent = 412 if title == '拘收司' else 418
                assert db.execute('''SELECT s.entity_id,o.entity_id FROM Relationships r JOIN Timepoints s ON s.id=r.subject_id JOIN Timepoints o ON o.id=r.object_id WHERE r.id=?''',(new_rel,)).fetchone() == (expected_parent,new)
                redirect(db, 'Relationships', old_rel, new_rel, '总述列举关系撤销；来源移存于明确隶属关系，总述本身不证明直接隶属。')
                db.execute('DELETE FROM Relationships WHERE id=?',(old_rel,))
                log(db,'Relationships',new_rel,title,page,reason)
            redirect(db,'Entities',old,new,reason)
            db.execute('DELETE FROM Entities WHERE id=?',(old,))
            log(db,'Entities',new,title,page,reason)
            log(db,'Timepoints',old_point,title,page,reason)
        assert quotes == db.execute('SELECT id,citation,quotation FROM Citations ORDER BY id').fetchall()
        assert point_ids == db.execute('SELECT id FROM Timepoints ORDER BY id').fetchall()
        affected = [p[1] for p in PAIRS] + [new_id]
        for eid in affected:
            points = db.execute('SELECT id,prev_id,succ_id FROM Timepoints WHERE entity_id=?',(eid,)).fetchall()
            rows = {r[0]:r for r in points}
            heads = [r[0] for r in points if r[1] is None]
            assert len(heads)==1
            seen=set(); current=heads[0]
            while current is not None:
                assert current not in seen
                seen.add(current)
                nxt=rows[current][2]
                if nxt is not None: assert rows[nxt][1]==current
                current=nxt
            assert len(seen)==len(rows)
        integrity(db)
    print('合并6组；分离提举司催驱司:',new_id,'；备份:',backup,'；引文/时间点ID全部保留')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('database')
    repair(parser.parse_args().database)
