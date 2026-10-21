"""拆分误合并的司农寺常平案；保留三司常平案及全部原始引用。"""
import argparse
import sqlite3
from datetime import datetime
from pathlib import Path


def repair(path):
    db = sqlite3.connect(path)
    db.execute('PRAGMA foreign_keys=ON')
    backup = Path(path).with_name('before-changping-split-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.db')
    with sqlite3.connect(backup) as dest:
        db.backup(dest)
    before_fk = db.execute('PRAGMA foreign_key_check').fetchall()
    before_citations = db.execute('SELECT * FROM Citations ORDER BY id').fetchall()
    with db:
        db.execute('BEGIN IMMEDIATE')
        owner = db.execute('SELECT entity_id FROM Timepoints WHERE id=6162').fetchone()[0]
        if owner != 530:
            assert db.execute('SELECT title FROM Entities WHERE id=?', (owner,)).fetchone()[0] == '司农寺常平案'
            print('已拆分', owner)
            return
        assert db.execute('SELECT prev_id FROM Timepoints WHERE id=1022').fetchone() == (6162,)
        assert db.execute('SELECT subject_id,object_id FROM Relationships WHERE id=5235').fetchone() == (4005, 6162)
        quote = db.execute('SELECT quotation FROM Timepoints WHERE id=6162').fetchone()[0]
        assert '设案一，即常平案' in quote
        new_id = db.execute('INSERT INTO Entities(title,type,quotation) VALUES(?,?,?)', ('司农寺常平案','机构',quote)).lastrowid
        db.execute('UPDATE Timepoints SET entity_id=?,prev_id=NULL,succ_id=NULL WHERE id=6162', (new_id,))
        db.execute('UPDATE Timepoints SET prev_id=NULL WHERE id=1022')
        reason = '依据司农寺条编制“设案一，即常平案”，将司农寺常平案与三司度支部常平案（实体530）拆分；现有证据不支持两者为同一实体或转隶，保留时间点及关系、引用ID，断开误串的时间链。司农寺前缀用于同名消歧。'
        for table, target in [('Entities',new_id), ('Timepoints',6162), ('Timepoints',1022), ('Relationships',5235)]:
            db.execute('INSERT INTO BuildRecords(target_table,target_id,source_entry,source_page,decision) VALUES(?,?,?,?,?)', (table,target,'常平案' if target == 1022 else '司农寺','135' if target == 1022 else '358',reason))
        assert db.execute('SELECT * FROM Citations ORDER BY id').fetchall() == before_citations
        assert db.execute('PRAGMA foreign_key_check').fetchall() == before_fk
        assert not db.execute('SELECT t.id FROM Timepoints t JOIN Timepoints p ON p.id=t.prev_id WHERE t.id IN (6162,1022,15841) AND t.entity_id<>p.entity_id').fetchall()
        assert db.execute('SELECT entity_id,prev_id,succ_id FROM Timepoints WHERE id=6162').fetchone() == (new_id,None,None)
        assert db.execute('SELECT prev_id,succ_id FROM Timepoints WHERE id=1022').fetchone() == (None,15841)
    assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    print('新增实体:', new_id, '备份:', backup, '外键问题:', len(before_fk), '引用全部保持原样')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('database')
    repair(parser.parse_args().database)
