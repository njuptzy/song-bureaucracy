import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('yearly_export',Path(__file__).with_name('export_data.py'))
export=importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)


class ExportTests(unittest.TestCase):
    def test_live_sources_win_and_derived_events_do_not_duplicate(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'test.db'
            with sqlite3.connect(path) as c:
                c.executescript('''
                CREATE TABLE Entities(id INTEGER,title TEXT,type TEXT);
                CREATE TABLE Timepoints(id INTEGER,entity_id INTEGER,time TEXT,event TEXT,event_type TEXT,lifecycle_effect TEXT,quotation TEXT);
                CREATE TABLE Relationships(id INTEGER,subject_id INTEGER,object_id INTEGER,relation_type TEXT,quotation TEXT);
                CREATE TABLE TimelineEvents(id INTEGER,source_key TEXT,active INTEGER,field_overrides TEXT,description TEXT);
                INSERT INTO Entities VALUES(1,'甲司','机构'),(2,'乙司','机构');
                INSERT INTO Timepoints VALUES(1,1,'北宋太平兴国八年','仍总三部','staffing_change','preserve','新引文'),(2,2,'北宋太平兴国八年','设乙司','establish','activate','乙引文'),(3,1,'北宋淳化四年','复置使官','record','preserve','新记录');
                INSERT INTO Relationships VALUES(1,1,2,'上下级机构','关系原文'),(2,1,3,'前后演变','不同年份关系');
                INSERT INTO TimelineEvents VALUES(1,'T1',1,'{}','旧错误撤销'),(2,'T99',1,'{}','已删除'),(3,'E:T1:deactivate',1,'{}','重复状态'),(4,'X:end',1,'{}','重复终止');
                ''')
                c.execute('INSERT INTO TimelineEvents VALUES(5,?,1,?,?)',('R2',json.dumps({'time_type':'exact','event_time':'993'}),'旧文本'))
            before=path.read_bytes()
            data,evidence=export.build_export(path)
            rows={r['id']:r for r in data['records']}
            self.assertEqual(len(rows),5)
            self.assertEqual(rows['T1']['description'],'仍总三部')
            self.assertEqual(rows['T1']['eventType'],'staffing_change')
            self.assertEqual(rows['R1']['year'],983)
            self.assertIn('不代表关系始年',rows['R1']['timeNote'])
            self.assertEqual(rows['R2']['year'],993)
            self.assertEqual(rows['T3']['status'],'unclassified')
            self.assertTrue(rows['T3']['changeHint'])
            self.assertEqual(evidence['R1']['quotations'],['关系原文'])
            self.assertEqual([r['id'] for r in data['records'] if r['year']==983],['T1','T2','R1'])
            self.assertEqual(path.read_bytes(),before)

    def test_uncertain_dates_not_promoted(self):
        self.assertEqual(export.normalized_date('宋初')['timeKind'],'uncertain')
        self.assertIsNone(export.normalized_date('宋初')['year'])
        self.assertIsNone(export.relation_date({'time':'北宋淳化四年'},{'time':'北宋太平兴国八年'})['year'])
        self.assertIsNone(export.relation_date({'time':'北宋淳化四年'},{'time':'未知'})['year'])
        self.assertEqual(export.normalized_date('北宋淳化四年十月十六日')['sort'],[993,20,16])

    def test_latest_soft_deletion_log_wins(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'test.db'
            with sqlite3.connect(path) as c:
                c.executescript('''
                CREATE TABLE Entities(id INTEGER,title TEXT,type TEXT);
                CREATE TABLE Timepoints(id INTEGER,entity_id INTEGER,time TEXT,event TEXT,event_type TEXT);
                CREATE TABLE Relationships(id INTEGER,subject_id INTEGER,object_id INTEGER,relation_type TEXT);
                CREATE TABLE RelationshipDeletions(id INTEGER,relationship_id INTEGER,action TEXT);
                INSERT INTO Entities VALUES(1,'甲司','机构');
                INSERT INTO Timepoints VALUES(1,1,'北宋淳化四年','记载','record');
                INSERT INTO Relationships VALUES(1,1,1,'上下级机构'),(2,1,1,'上下级机构');
                INSERT INTO RelationshipDeletions VALUES(1,1,'delete'),(2,1,'restore'),(3,2,'delete');
                ''')
            data,_=export.build_export(path)
            self.assertEqual({r['id'] for r in data['records']},{'T1','R1'})
            self.assertEqual(data['meta']['counts']['excludedDeletedRelationships'],1)

    def test_boundaries_and_partial_ranges_are_not_exact_years(self):
        for raw in ['北宋太平兴国八年前','北宋政和二年之后',
                    '宋太宗太平兴国八年（983）稍后','北宋熙宁八年数月后',
                    '北宋元丰五年改制后','北宋（政和三年改称前）',
                    '宋初至北宋太平兴国八年三月','南宋初至绍兴五年六月九日',
                    '南宋绍兴十三至十四年','北宋天禧五年至次年',
                    '五代后梁乾德二年（912）']:
            with self.subTest(raw=raw):
                result=export.normalized_date(raw)
                self.assertEqual(result['timeKind'],'uncertain')
                self.assertIsNone(result['year'])
                self.assertTrue(result['timeNote'])
        self.assertIsNone(export.relation_date({'time':'北宋太平兴国八年前'},
                                               {'time':'北宋太平兴国八年'})['year'])

    def test_reign_names_and_within_year_qualifiers_remain_valid(self):
        for raw,year in [('北宋至道二年',996),('北宋至和元年',1054),
                         ('北宋大中祥符二年',1009),('南宋建炎三年（中书后省）',1129),
                         ('北宋太平兴国八年三月初',983),
                         ('北宋崇宁二年（1103）五月四日或八日（两说）',1103)]:
            with self.subTest(raw=raw):
                result=export.normalized_date(raw)
                self.assertEqual(result['timeKind'],'exact')
                self.assertEqual(result['year'],year)
        self.assertEqual(export.normalized_date('北宋熙宁元年至九年')['timeKind'],'range')
        self.assertEqual(export.normalized_date('唐肃宗至德二年')['timeKind'],'outside')
        self.assertEqual(export.normalized_date('公元前221年')['timeKind'],'outside')


if __name__=='__main__':
    unittest.main()
