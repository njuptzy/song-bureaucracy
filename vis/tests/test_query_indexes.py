import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
from payload_builder import ensure_indexes


class QueryIndexesTests(unittest.TestCase):
    def test_preview_backup_wal_and_idempotence_preserve_rows(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / 'data.db'
            c = sqlite3.connect(db)
            self.addCleanup(c.close)
            c.execute('PRAGMA journal_mode=WAL')
            c.execute('CREATE TABLE Timepoints(id INTEGER PRIMARY KEY,entity_id INTEGER,event_id INTEGER)')
            c.execute('CREATE TABLE Relationships(id INTEGER PRIMARY KEY,event_id INTEGER,subject_tp_id INTEGER,object_tp_id INTEGER)')
            c.execute('CREATE TABLE Citations(id INTEGER PRIMARY KEY,target_table TEXT,target_id INTEGER,dict_entry_id INTEGER,quotation TEXT)')
            c.execute("INSERT INTO Citations VALUES(1,'Timepoints',2,10,'原文')")
            c.commit()
            before = c.execute('SELECT * FROM Citations').fetchall()
            self.assertFalse(ensure_indexes(db)['applied'])
            self.assertFalse(c.execute('PRAGMA index_list(Citations)').fetchall())
            result = ensure_indexes(db, apply=True)
            self.assertTrue(result['applied'])
            self.assertIn('idx_song_relationships_subject', result['indexes'])
            self.assertIn('idx_song_relationships_object', result['indexes'])
            with closing(sqlite3.connect(result['backup'])) as backup, backup:
                self.assertEqual(backup.execute('SELECT * FROM Citations').fetchall(), before)
                self.assertFalse(backup.execute('PRAGMA index_list(Citations)').fetchall())
            self.assertEqual(c.execute('SELECT * FROM Citations').fetchall(), before)
            plan = c.execute("EXPLAIN QUERY PLAN SELECT * FROM Citations WHERE target_table='Timepoints' AND target_id=2").fetchall()
            self.assertIn('USING INDEX', str(plan))
            self.assertFalse(ensure_indexes(db, apply=True)['applied'])

    def test_missing_database_does_not_create_file(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / 'missing.db'
            with self.assertRaises(FileNotFoundError):
                ensure_indexes(db, apply=True)
            self.assertFalse(db.exists())


if __name__ == '__main__':
    unittest.main()
