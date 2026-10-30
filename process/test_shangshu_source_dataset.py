import sqlite3
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_shangshu_source_dataset as m


class DatasetTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.patch = patch.object(m, 'ROOT', self.root)
        self.patch.start()
        self.path = self.root/'data/historical_sources/song_officials/test.txt'
        self.path.parent.mkdir(parents=True)
        self.path.write_text('元丰元年，甲司主事二人。元祐元年，甲司主事一人。又记主事三人。')
        self.c = sqlite3.connect(':memory:')
        self.schema = '''
        CREATE TABLE Entities(id INTEGER PRIMARY KEY AUTOINCREMENT,title,type,quotation);
        CREATE TABLE Timepoints(id INTEGER PRIMARY KEY,entity_id,time,event,quotation,event_type,lifecycle_effect);
        CREATE TABLE Relationships(id INTEGER PRIMARY KEY,subject_id,object_id,relation_type,staff_quota,staff_type,quotation);
        CREATE TABLE Citations(id INTEGER PRIMARY KEY,target_table,target_id,citation,quotation,note,conflict_flag);
        CREATE TABLE BuildRecords(id INTEGER PRIMARY KEY,target_table,target_id,source_entry,source_page,decision);
        '''
        self.c.executescript(self.schema)
        self.b = m.Builder(self.c,[{'id':1,'title':'甲司'}])

    def tearDown(self):
        self.c.close()
        self.patch.stop()
        self.tmp.cleanup()

    def fact(self, time, q, quota):
        return {'source_file':str(self.path.relative_to(self.root)), 'source_locator':'测试卷',
                'institution':'甲司','time':time,'event':'主事员额记载', 'quotation':q,
                'staffing':[{'office':'甲司主事','quota':quota,'staff_type':'吏','quotation':q}]}

    def test_quota_is_attached_to_each_date(self):
        self.b.fact(self.fact('元丰元年','元丰元年，甲司主事二人。',2))
        self.b.fact(self.fact('元祐元年','元祐元年，甲司主事一人。',1))
        rows=self.c.execute('SELECT s.time,o.time,r.staff_quota FROM Relationships r JOIN Timepoints s ON s.id=r.subject_id JOIN Timepoints o ON o.id=r.object_id ORDER BY r.id').fetchall()
        self.assertEqual(rows,[('元丰元年','元丰元年',2),('元祐元年','元祐元年',1)])

    def test_different_quotas_do_not_silently_overwrite(self):
        self.b.fact(self.fact('时间未载','又记主事三人。',3))
        self.b.fact(self.fact('时间未载','元丰元年，甲司主事二人。',2))
        self.assertEqual(self.c.execute('SELECT staff_quota FROM Relationships ORDER BY id').fetchall(),[(3,),(2,)])

    def test_nonliteral_quotation_rejected(self):
        with self.assertRaises(ValueError):
            self.b.fact(self.fact('元丰元年','元丰元年，甲司主事一人。',1))

    def test_repeat_fact_is_idempotent(self):
        f=self.fact('元丰元年','元丰元年，甲司主事二人。',2)
        self.b.fact(f)
        counts=[self.c.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0] for t in m.TABLES]
        self.b.fact(f)
        self.assertEqual(counts,[self.c.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0] for t in m.TABLES])

    def test_business_and_unreviewed_material_stays_out_of_core_database(self):
        directory=self.root/'output'
        directory.mkdir()
        (directory/'schema.sql').write_text(self.schema)
        (directory/'scope.json').write_text(json.dumps([{'id':1,'title':'甲司'}]))
        core=self.fact('元丰元年','元丰元年，甲司主事二人。',2)
        core['record_scope']='entity_history'
        business=self.fact('元祐元年','元祐元年，甲司主事一人。',1)
        business['record_scope']='business_context'
        pending=self.fact('时间未载','又记主事三人。',3)
        (directory/'test_facts.jsonl').write_text('\n'.join(json.dumps(f) for f in (core,business,pending)))
        m.build(directory)
        with sqlite3.connect(directory/'shangshu_sources.db') as c:
            self.assertEqual(c.execute('SELECT DISTINCT time FROM Timepoints').fetchall(),[('元丰元年',)])
        report=json.loads((directory/'validation.json').read_text())
        self.assertEqual(report['record_scope_counts'],{'entity_history':1,'business_context':1,'review_required':1})
        self.assertEqual(len((directory/'business_context.jsonl').read_text().splitlines()),1)
        self.assertIn('尚未完成口径复审',(directory/'review_required.jsonl').read_text())


if __name__=='__main__':
    unittest.main()
