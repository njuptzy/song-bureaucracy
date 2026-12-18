"""关系复核执行器与旁路存储单元测试。"""

import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from relation_review import Corpus, init_store, save_result, request_key  # noqa: E402


class RelationReviewRunnerTests(unittest.TestCase):
    def test_borrowed_source_full_fields_and_pair_context_are_kept(self):
        with tempfile.TemporaryDirectory() as folder:
            entries=Path(folder)/'entries.db';dictionary=Path(folder)/'dictionary.db'
            con=sqlite3.connect(entries)
            con.executescript('''CREATE TABLE Entities(id INTEGER,title TEXT,type TEXT);
              CREATE TABLE Timepoints(id INTEGER,entity_id INTEGER,time TEXT,event TEXT,prev_id INTEGER,succ_id INTEGER);
              CREATE TABLE Relationships(id INTEGER,subject_id INTEGER,object_id INTEGER,relation_type TEXT,quotation TEXT);
              CREATE TABLE Citations(id INTEGER,target_table TEXT,target_id INTEGER,citation TEXT,quotation TEXT);
              CREATE TABLE BuildRecords(id INTEGER,target_table TEXT,target_id INTEGER,source_entry TEXT,decision TEXT);
              INSERT INTO Entities VALUES(1,'三司','机构'),(2,'大通门水磨务','机构');
              INSERT INTO Timepoints VALUES(10,1,'宋初','沿置',NULL,NULL),(20,2,'淳化元年','始置',NULL,21),(21,2,'元丰改制后','改隶',20,NULL);
              INSERT INTO Relationships VALUES(30,10,20,'上下级机构','先隶三司'),(31,10,21,'上下级机构','后隶他处');
              INSERT INTO Citations VALUES(40,'Relationships',30,'第361页“水碾磨务”条','先隶三司');
              INSERT INTO BuildRecords VALUES(50,'Relationships',30,'水碾磨务','旧抽取判断不是史料');
              INSERT INTO BuildRecords VALUES(51,'Timepoints',10,'郊社斋郎','链指针修改 prev 1->2, succ 3->4：插入无关节点');''');con.commit();con.close()
            con=sqlite3.connect(dictionary)
            con.execute('CREATE TABLE chapter1t12(id INTEGER,title TEXT,text TEXT,fields TEXT)')
            con.execute('INSERT INTO chapter1t12 VALUES(?,?,?,?)',(7,'水碾磨务','先隶三司。',json.dumps({'职源与沿革':'淳化元年又设大通门水磨务。'+'原字'*5000})))
            con.execute('INSERT INTO chapter1t12 VALUES(?,?,?,?)',(8,'郊社斋郎','无关词条。',json.dumps({})))
            con.commit();con.close()
            before=entries.read_bytes()
            bundle=Corpus(entries,dictionary).bundle(30)
            self.assertEqual([r['id'] for r in bundle['relations']],[30])
            self.assertEqual(bundle['relations'][0]['subject_id'],10)
            self.assertEqual(bundle['relations'][0]['subject_entity_id'],1)
            self.assertEqual(bundle['relations'][0]['object_title'],'大通门水磨务')
            self.assertEqual([r['id'] for r in bundle['context_relationships']],[30,31])
            self.assertGreater(len(bundle['sources'][0]['fields']['职源与沿革']),10000)
            self.assertEqual([s['id'] for s in bundle['sources']],[7])
            self.assertEqual([r['id'] for r in bundle['build_records']],[50])
            self.assertNotIn('normalized_times',bundle)
            self.assertEqual(entries.read_bytes(),before)

    def test_invalid_result_not_marked_complete_and_raw_response_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            store=init_store(Path(folder)/'result.db')
            store.execute("INSERT INTO Requests(request_hash,relation_id,status) VALUES('key',1,'planned')")
            bundle={'relations':[{'id':1}], 'sources':[], 'entities':[]}
            status,issues=save_result(store,'key',bundle,'{"reviews":[]}',None,1.2)
            self.assertEqual(status,'failed')
            self.assertTrue(any(i['code']=='missing_relation_id' for i in issues))
            self.assertEqual(store.execute('SELECT raw FROM Attempts').fetchone()[0],'{"reviews":[]}')
            self.assertEqual(store.execute('SELECT count(*) FROM Reviews').fetchone()[0],0)
            store.close()

    def test_malformed_id_preserves_raw_attempt(self):
        with tempfile.TemporaryDirectory() as folder:
            store=init_store(Path(folder)/'result.db')
            store.execute("INSERT INTO Requests(request_hash,relation_id,status) VALUES('key',1,'planned')")
            raw='{"reviews":[{"relation_id":[]}]}'
            status,_=save_result(store,'key',{'relations':[{'id':1}]},raw,None,0.1)
            self.assertEqual(status,'failed')
            self.assertEqual(store.execute('SELECT raw FROM Attempts').fetchone()[0],raw)
            store.close()

    def test_cache_keys_change_with_model_prompt_or_input(self):
        original=[{'role':'user','content':'原文甲'}]
        self.assertEqual(request_key(original,'model'),request_key(original,'model'))
        self.assertNotEqual(request_key(original,'model'),request_key(original,'other'))
        self.assertNotEqual(request_key(original,'model'),request_key([{'role':'user','content':'原文乙'}],'model'))


if __name__=='__main__':unittest.main()
