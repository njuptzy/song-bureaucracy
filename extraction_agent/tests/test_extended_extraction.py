"""New core extraction fields round-trip through temporary SQLite databases only."""
import ast
from contextlib import closing
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from database import Database
from agent_state import AgentState
from utils import upsert_entity_timepoint, upsert_relationship, get_entity, entity_to_str


class ExtendedExtractionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.dictionary = root / 'dictionary.db'
        self.entries = root / 'entries.db'
        with closing(sqlite3.connect(self.dictionary)) as conn, conn:
            conn.execute('CREATE TABLE chapter1t12(id INTEGER PRIMARY KEY,title TEXT,page TEXT,text TEXT,fields TEXT,catalog TEXT)')
            conn.execute('INSERT INTO chapter1t12 VALUES(1,?,?,?,?,?)', ('测试机构', '1', '掌文书。省，简称。', '{}', '测试编'))
        self.db = Database(str(self.dictionary), 'chapter1t12', str(self.entries))
        self.entity = self.db.insert_entity('测试机构', '机构')
        self.office = self.db.insert_entity('测试官职', '官职')

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def test_timepoint_new_fields_roundtrip_and_update(self):
        tid = self.db.insert_timepoint(self.office, time='元丰新制', event='改为职事官',
            attr_nature='职事官', attr_system='文官', attr_grade='从二品',
            event_type='reorganize', lifecycle_effect='preserve', quotation='元丰新制，为职事官')
        row = self.db.get_timepoint_by_id(tid)
        for key, value in {'attr_nature':'职事官','attr_system':'文官','attr_grade':'从二品',
                           'event_type':'reorganize','lifecycle_effect':'preserve','quotation':'元丰新制，为职事官'}.items():
            self.assertEqual(row[key], value)
        self.db.update_timepoint(tid, attr_grade='正二品', attr_system='武官',
                                 event_type='record', lifecycle_effect='ignore', quotation='另条证据')
        row = self.db.get_timepoints_by_entity_id(self.office)[0]
        self.assertEqual(row['attr_nature'], '职事官')
        self.assertEqual(row['attr_system'], '武官')
        self.assertEqual(row['event_type'], 'record')
        self.assertEqual(row['lifecycle_effect'], 'ignore')

    def test_new_fact_undated_not_attached_to_existing_point(self):
        self.db.insert_timepoint(self.entity, time='元丰五年', event='已有记载')
        fid = self.db.create_fact(self.entity, 'duty', {'text':'掌文书'}, '掌文书')
        facts = self.db.get_facts_by_entity_id(self.entity)
        self.assertEqual(len(facts), 1)
        self.assertEqual(facts[0]['id'], fid)
        self.assertIsNone(facts[0]['timepoint_id'])
        self.assertIsNone(facts[0]['raw_time'])

    def test_fact_dedup_respects_time_scope_and_evidence(self):
        args = (self.office, 'duty', {'text':'监官印'}, '令史监官印')
        a = self.db.create_fact(*args, context_org='尚书省', raw_time='宋前期')
        again = self.db.create_fact(*args, context_org='尚书省', raw_time='宋前期')
        b = self.db.create_fact(*args, context_org='门下省', raw_time='宋前期')
        c = self.db.create_fact(*args, context_org='尚书省', raw_time='元丰新制')
        d = self.db.create_fact(self.office, 'duty', {'text':'监官印'}, '别条引文：监官印', context_org='尚书省', raw_time='宋前期')
        self.assertEqual(a, again)
        self.assertEqual(len({a,b,c,d}), 4)

    def test_fact_cannot_attach_to_other_entity_timepoint(self):
        tid = self.db.insert_timepoint(self.entity, time='元丰五年')
        with self.assertRaises((ValueError, sqlite3.IntegrityError)):
            self.db.create_fact(self.office, 'duty', {'text':'掌文书'}, '掌文书', timepoint_id=tid)
        self.assertEqual(self.db.get_facts_by_entity_id(self.office), [])

    def test_alias_dedup_preserves_period_scope_and_source(self):
        a = self.db.create_alias(self.entity, '省', '省，机构之简称', raw_time='宋前期', context_org='中央')
        again = self.db.create_alias(self.entity, '省', '省，机构之简称', raw_time='宋前期', context_org='中央')
        b = self.db.create_alias(self.entity, '省', '省，机构之简称', raw_time='南宋', context_org='中央')
        c = self.db.create_alias(self.entity, '省', '另条记载称省', raw_time='宋前期', context_org='中央')
        self.assertEqual(a, again)
        self.assertEqual(len({a,b,c}), 3)
        self.assertEqual(len(self.db.get_aliases_by_entity_id(self.entity)), 3)

    def test_new_facts_require_quotations(self):
        with self.assertRaises(ValueError):
            self.db.create_fact(self.entity, 'duty', {'text':'职责'}, '')
        with self.assertRaises(ValueError):
            self.db.create_alias(self.entity, '省', '')

    def test_entry_transaction_rolls_back_facts_aliases_and_provenance(self):
        before = self.db._entry_conn.execute('SELECT COUNT(*) FROM BuildRecords').fetchone()[0]
        with self.assertRaisesRegex(RuntimeError, 'abort'):
            with self.db.entry_transaction():
                self.db.create_fact(self.entity, 'staffing_total', {'quota':7}, '吏额七人',
                                    source_entry='测试机构', source_page='1', decision='原文载吏额七人')
                self.db.create_alias(self.entity, '省', '省为简称', source_entry='测试机构',
                                     source_page='1', decision='原文载简称')
                raise RuntimeError('abort')
        self.assertEqual(self.db.get_facts_by_entity_id(self.entity), [])
        self.assertEqual(self.db.get_aliases_by_entity_id(self.entity), [])
        self.assertEqual(self.db._entry_conn.execute('SELECT COUNT(*) FROM BuildRecords').fetchone()[0], before)

    def test_staffing_total_does_not_create_generic_office(self):
        count = self.db._entry_conn.execute('SELECT COUNT(*) FROM Entities').fetchone()[0]
        self.db.create_fact(self.entity, 'staffing_total', {'quota':64,'quota_text':'吏额六十四人'}, '吏额六十四人')
        self.assertEqual(self.db._entry_conn.execute('SELECT COUNT(*) FROM Entities').fetchone()[0], count)

    def test_relationship_new_fields_and_types_roundtrip(self):
        a = self.db.insert_timepoint(self.entity, time='元丰新制')
        b = self.db.insert_timepoint(self.office, time='元丰新制')
        rel = self.db.insert_relationship(a,b,'编制隶属',1,'官',staff_role='长官',quota_text='一人',quotation='长官一人')
        row = self.db.get_relationship_by_id(rel)
        self.assertEqual(row['staff_role'],'长官')
        self.assertEqual(row['quota_text'],'一人')
        self.assertEqual(row['quotation'],'长官一人')
        self.db.update_relationship(rel,staff_role='副贰',quota_text='二人',quotation='副贰二人')
        row = self.db.get_relationship_by_id(rel)
        self.assertEqual(row['staff_role'],'副贰')
        self.assertEqual(row['quota_text'],'二人')
        second = self.db.insert_timepoint(self.db.insert_entity('另一官职','官职'),time='元丰新制')
        role = self.db.insert_relationship(b,second,'官职上下级',staff_role='副贰',quotation='某官为其佐贰')
        concurrent = self.db.insert_relationship(b,a,'兼管',quotation='兼管本司')
        self.assertEqual(self.db.get_relationship_by_id(role)['relation_type'],'官职上下级')
        self.assertEqual(self.db.get_relationship_by_id(concurrent)['relation_type'],'兼管')

    def test_conversion_relation_is_rejected(self):
        a = self.db.insert_timepoint(self.entity)
        b = self.db.insert_timepoint(self.office)
        with self.assertRaises(ValueError):
            self.db.insert_relationship(a,b,'前后演变',relation_subtype='换阶',quotation='其阶易为某官')
        self.assertEqual(self.db.get_relationships_by_timepoint_id(a), [])

    def test_old_schema_is_migrated_additively(self):
        self.db.close()
        old = Path(self.tmp.name)/'old.db'
        with closing(sqlite3.connect(old)) as c, c:
            c.executescript('''
              CREATE TABLE Entities(id INTEGER PRIMARY KEY,title TEXT,type TEXT);
              CREATE TABLE Timepoints(id INTEGER PRIMARY KEY,entity_id INTEGER,time TEXT,event TEXT,
                 prev_id INTEGER,succ_id INTEGER,attr_category TEXT,attr_officer_type TEXT,attr_grade TEXT);
              CREATE TABLE Relationships(id INTEGER PRIMARY KEY,subject_id INTEGER,object_id INTEGER,
                 relation_type TEXT,staff_quota INTEGER,staff_type TEXT);
              CREATE TABLE Citations(id INTEGER PRIMARY KEY,target_table TEXT,target_id INTEGER,
                 citation TEXT,quotation TEXT,note TEXT,conflict_flag INTEGER DEFAULT 0);
              INSERT INTO Entities VALUES(9,'旧机构','机构');
              INSERT INTO Timepoints VALUES(17,9,'宋前期','旧人工记载',NULL,NULL,'原分类',NULL,'从三品');
            ''')
        self.db = Database(str(self.dictionary),'chapter1t12',str(old))
        row = self.db.get_timepoint_by_id(17)
        self.assertEqual(row['event'],'旧人工记载')
        self.assertEqual(row['attr_category'],'原分类')
        self.assertEqual(row['attr_grade'],'从三品')
        self.assertIn('attr_nature',row)
        self.assertIn('lifecycle_effect',row)
        self.assertEqual(self.db._entry_conn.execute('PRAGMA foreign_key_check').fetchall(), [])


    def test_legacy_buildrecord_check_expands_without_losing_history(self):
        self.db.close()
        with closing(sqlite3.connect(self.entries)) as c, c:
            c.executescript("""
              DROP TABLE BuildRecords;
              CREATE TABLE BuildRecords(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                target_table TEXT NOT NULL CHECK(target_table IN ('Entities','Timepoints','Relationships','Citations')),
                target_id INTEGER NOT NULL,source_entry TEXT,source_page TEXT,decision TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP);
              CREATE INDEX idx_legacy_source ON BuildRecords(source_entry);
              INSERT INTO BuildRecords(target_table,target_id,source_entry,source_page,decision)
                VALUES('Entities',1,'原词条','9','人工保留的旧理由');
            """)
        self.db = Database(str(self.dictionary),'chapter1t12',str(self.entries))
        fid = self.db.create_fact(self.entity,'duty',{'text':'掌文书'},'掌文书',
            source_entry='测试机构',source_page='1',decision='补入职掌')
        aid = self.db.create_alias(self.entity,'省','省，简称',source_entry='测试机构',
            source_page='1',decision='补入简称')
        rows = self.db._entry_conn.execute('SELECT target_table,target_id,source_entry,decision FROM BuildRecords ORDER BY id').fetchall()
        self.assertEqual(rows[0],('Entities',1,'原词条','人工保留的旧理由'))
        self.assertTrue(any(r[:2]==('TimepointFacts',fid) for r in rows))
        self.assertTrue(any(r[:2]==('EntityAliases',aid) for r in rows))
        self.assertIsNotNone(self.db._entry_conn.execute("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_legacy_source'").fetchone())
        self.assertEqual(self.db._entry_conn.execute('PRAGMA foreign_key_check').fetchall(),[])

    def test_utils_upsert_reads_all_new_timepoint_fields(self):
        result = upsert_entity_timepoint(self.db,'测试职事官','官职','元丰新制','改为职事官',
            attributes={'attr_nature':'职事官','attr_system':'文官','attr_grade':'从二品'},
            event_type='reorganize',lifecycle_effect='preserve',quotation='元丰新制，为职事官')
        self.assertNotIn('error',result,result)
        tid = result['timepoint_id']
        view = get_entity(self.db,result['entity']['id'])
        tp = next(x for x in view['timepoints'] if x['id']==tid)
        self.assertEqual(tp['attributes']['attr_nature'],'职事官')
        self.assertEqual(tp['attributes']['attr_system'],'文官')
        self.assertEqual(tp['attributes']['event_type'],'reorganize')
        self.assertEqual(tp['attributes']['lifecycle_effect'],'preserve')
        self.assertEqual(tp['attributes']['quotation'],'元丰新制，为职事官')
        self.assertIn('职事官',entity_to_str(view))
        # Reusing the point must not silently replace a prior classification.
        conflict = upsert_entity_timepoint(self.db,'测试职事官','官职','元丰新制','改为职事官',
            attributes={'attr_nature':'寄禄官'},quotation='另条证据')
        self.assertIn('error',conflict)
        self.assertEqual(self.db.get_timepoint_by_id(tid)['attr_nature'],'职事官')

    def test_utils_new_relationship_types_preserve_metadata(self):
        for name,typ in [('甲官','官职'),('乙官','官职'),('甲司','机构')]:
            result=upsert_entity_timepoint(self.db,name,typ,'宋前期','有记载',quotation='宋前期有记载')
            self.assertNotIn('error',result,result)
        hierarchy = upsert_relationship(self.db,'甲官','官职','宋前期','乙官','官职','宋前期',
            '官职上下级',staff_role='副贰',quota_text='二人',quotation='乙官为甲官之佐贰，二人')
        self.assertNotIn('error',hierarchy,hierarchy)
        row = self.db.get_relationship_by_id(hierarchy['relationship_id'])
        self.assertEqual(row['staff_role'],'副贰')
        self.assertEqual(row['quota_text'],'二人')
        concurrent = upsert_relationship(self.db,'甲官','官职','宋前期','甲司','机构','宋前期',
            '兼管',quotation='甲官兼管甲司')
        self.assertNotIn('error',concurrent,concurrent)
        self.assertEqual(self.db.get_relationship_by_id(concurrent['relationship_id'])['relation_type'],'兼管')

    def test_agentstate_actions_write_facts_aliases_and_refresh_context(self):
        state = AgentState(self.db,'测试机构-1')
        state.prepare_new_round()
        state.append_input_entry('测试机构-1')
        state.prepare_for_update()
        state.tool_get_entity(str(self.entity))
        tools={'create_fact':state.tool_create_fact,'create_alias':state.tool_create_alias}
        actions=[
            {'tool':'create_fact','parameters':{'entity_id':str(self.entity),'fact_type':'duty',
             'content':{'text':'掌文书'},'quotation':'掌文书','context_org':'测试机构'}},
            {'tool':'create_alias','parameters':{'entity_id':str(self.entity),'alias':'省',
             'quotation':'省，简称','alias_kind':'简称','raw_time':'宋前期','time_role':'usage_witness','scope':'song'}}]
        finished=state.parse_cot(json.dumps({'thought':'按原文补充','action':actions},ensure_ascii=False),tools)
        self.assertFalse(finished)
        facts=self.db.get_facts_by_entity_id(self.entity);aliases=self.db.get_aliases_by_entity_id(self.entity)
        self.assertEqual(len(facts),1)
        self.assertIsNone(facts[0]['timepoint_id'])
        self.assertEqual(len(aliases),1)
        data=next(v for k,v in state.loaded_data_items.items.items() if str(k)==str(self.entity))
        self.assertEqual(len(data['facts']),1)
        self.assertEqual(len(data['aliases']),1)
        self.assertTrue(state.parse_cot(json.dumps({'action':'Tasks All Finished'}),tools))
        tables={r[0] for r in self.db._entry_conn.execute('SELECT target_table FROM BuildRecords')}
        self.assertTrue({'TimepointFacts','EntityAliases'} <= tables)

    def test_main_agent_registers_fact_and_alias_tools(self):
        tree=ast.parse((Path(__file__).resolve().parent.parent / 'agent.py').read_text())
        registrations=[]
        for node in ast.walk(tree):
            if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='tools_facts2data' for t in node.targets):
                registrations.extend(k.value for k in node.value.keys if isinstance(k,ast.Constant))
        self.assertIn('create_fact',registrations)
        self.assertIn('create_alias',registrations)


    def test_invalid_officer_attributes_reject_before_insert(self):
        before = self.db._entry_conn.execute('SELECT COUNT(*) FROM Timepoints').fetchone()[0]
        for kwargs in ({'attr_nature':'宫人女官名'}, {'attr_nature':'女官'}, {'attr_system':'职事官'}):
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    self.db.insert_timepoint(self.office,time='未载',event='候选',**kwargs)
        self.assertEqual(self.db._entry_conn.execute('SELECT COUNT(*) FROM Timepoints').fetchone()[0],before)

    def test_invalid_officer_attribute_update_preserves_complete_row(self):
        tid=self.db.insert_timepoint(self.office,time='宋前期',event='旧事件',attr_nature='吏职',attr_system='吏人')
        before=self.db.get_timepoint_by_id(tid)
        with self.assertRaises(ValueError):
            self.db.update_timepoint(tid,event='不应写入',attr_nature='宫人女官名')
        self.assertEqual(self.db.get_timepoint_by_id(tid),before)
        self.db.update_timepoint(tid,attr_nature='职事官',attr_system='女官')
        row=self.db.get_timepoint_by_id(tid)
        self.assertEqual(row['attr_nature'],'职事官')
        self.assertEqual(row['attr_system'],'女官')

    def test_old_non_enum_value_survives_reopen_and_unrelated_update(self):
        tid=self.db.insert_timepoint(self.office,time='宋前期',event='旧人工事件')
        self.db._entry_conn.execute('UPDATE Timepoints SET attr_nature=?,attr_system=? WHERE id=?',
            ('旧人工分类未标准化','旧人员体系',tid))
        self.db._entry_conn.commit()
        self.db.close()
        self.db=Database(str(self.dictionary),'chapter1t12',str(self.entries))
        self.assertEqual(self.db.get_timepoint_by_id(tid)['attr_nature'],'旧人工分类未标准化')
        self.db.update_timepoint(tid,attr_grade='从三品')
        row=self.db.get_timepoint_by_id(tid)
        self.assertEqual(row['attr_nature'],'旧人工分类未标准化')
        self.assertEqual(row['attr_system'],'旧人员体系')
        self.assertEqual(row['attr_grade'],'从三品')


if __name__ == '__main__':
    unittest.main()
