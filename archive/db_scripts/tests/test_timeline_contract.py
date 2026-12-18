import json
from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
from vis.backend.timeline_contract import migrate, event_time, validate_event, direct_evidence_sources
from vis.tests.test_revision_store import make_database, normalize_time, REVISION

class TimelineContractTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'data.db'
        make_database(self.path)
        with closing(sqlite3.connect(self.path)) as c, c:
            migrate(c)

    def test_relation_evidence_does_not_include_endpoint_background(self):
        refs=[('Relationships',633),('Timepoints',788),('Timepoints',809)]
        self.assertEqual(direct_evidence_sources('R633',refs),[('Relationships',633)])
        refs.append(('Timepoints',999))
        self.assertEqual(direct_evidence_sources('X:上下级机构:406:410:T999:end',refs),[('Relationships',633),('Timepoints',999)])

    def test_evidence_repair_is_idempotent_and_preserves_traceability(self):
        from archive.db_scripts.migrations.repair_timeline_evidence_scope import repair
        with closing(sqlite3.connect(self.path)) as c, c:
            c.row_factory=sqlite3.Row
            before=[tuple(row) for row in c.execute('SELECT id,source_record_ids,field_overrides,event_type,event_time FROM TimelineEvents ORDER BY id')]
            repair(c)
            self.assertEqual(repair(c),[])
            self.assertEqual(before,[tuple(row) for row in c.execute('SELECT id,source_record_ids,field_overrides,event_type,event_time FROM TimelineEvents ORDER BY id')])

    def test_time_and_validation(self):
        self.assertEqual(event_time('宋初'),('unknown',None))
        self.assertEqual(event_time('咸平六年'),('exact','1003'))
        with closing(sqlite3.connect(self.path)) as c, c:
            c.row_factory=sqlite3.Row
            e=dict(c.execute('SELECT * FROM TimelineEvents LIMIT 1').fetchone())
        for fields in ({'time_type':'unknown','event_time':'1000'},{'time_type':'range','event_time':'1050—1000'},{'staff_quota':-1},{'event_type':'made_up'}):
            self.assertTrue(validate_event({**e,**fields}))

    def test_idempotence_sources_and_overrides(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.row_factory=sqlite3.Row
            sources=[tuple(r) for r in c.execute('SELECT * FROM Timepoints')]
            ids=list(c.execute('SELECT id,source_key FROM TimelineEvents'))
            e=dict(c.execute('SELECT * FROM TimelineEvents LIMIT 1').fetchone())
            overrides={'time_type':'exact','event_time':'1100','review_status':'confirmed'}
            c.execute('UPDATE TimelineEvents SET field_overrides=? WHERE id=?',(json.dumps(overrides),e['id']))
            migrate(c)
            after=dict(c.execute('SELECT * FROM TimelineEvents WHERE id=?',(e['id'],)).fetchone())
            self.assertEqual(after['event_time'],'1100')
            self.assertEqual(after['review_status'],'confirmed')
            self.assertEqual(ids,list(c.execute('SELECT id,source_key FROM TimelineEvents')))
            self.assertEqual(sources,[tuple(r) for r in c.execute('SELECT * FROM Timepoints')])
            self.assertFalse(c.execute('PRAGMA foreign_key_check').fetchall())

    def test_relation_end_uses_real_entity_event_and_unknown_boundaries_block_projection(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.execute("UPDATE Timepoints SET time='大中祥符三年' WHERE id=10")
            c.execute("UPDATE Timepoints SET event_type='establish',time='大中祥符三年' WHERE id=20")
            c.execute("UPDATE Relationships SET relation_type='上下级机构' WHERE id=100")
            c.execute("INSERT INTO Timepoints(id,entity_id,time,event,event_type) VALUES (21,2,'皇祐二年','结束','abolish')")
            migrate(c)
            c.row_factory=sqlite3.Row
            opening=dict(c.execute("SELECT * FROM TimelineEvents WHERE source_key='R100'").fetchone())
            ending=dict(c.execute("SELECT * FROM TimelineEvents WHERE source_key LIKE 'X:%' AND target_entity_id=2 AND active=1").fetchone())
            self.assertEqual(opening['event_type'],'affiliation_start')
            self.assertEqual(ending['event_time'],'1050')
            self.assertIn({'table':'Timepoints','id':21},json.loads(ending['source_record_ids']))
            c.execute("UPDATE Timepoints SET time='未知' WHERE id=21")
            migrate(c)
            self.assertEqual(c.execute("SELECT count(*) FROM TimelineEvents WHERE source_key LIKE 'X:%' AND target_entity_id=2 AND active=1").fetchone()[0],0)

    def test_child_event_repeated_on_parent_is_not_parent_lifecycle(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.execute("UPDATE Timepoints SET time='大中祥符三年',event_type='establish' WHERE id IN (10,20)")
            c.execute("DELETE FROM Citations WHERE target_table='Timepoints' AND target_id IN (10,20)")
            c.executemany(
                "INSERT INTO Citations(target_table,target_id,citation,quotation) VALUES ('Timepoints',?,?,?)",
                [(10, '测试志', '同一原文'), (20, '测试志', '同一原文')],
            )
            c.execute("UPDATE Relationships SET relation_type='上下级机构' WHERE id=100")
            migrate(c)
            self.assertIsNone(c.execute("SELECT lane FROM TimelineEvents WHERE source_key='T10'").fetchone()[0])
            self.assertEqual(c.execute("SELECT lane FROM TimelineEvents WHERE source_key='T20'").fetchone()[0],'evolution')
            self.assertEqual(c.execute("SELECT event_type FROM TimelineEvents WHERE source_key='R100'").fetchone()[0],'affiliation_start')

    def test_compound_effects_preserve_distinct_participants(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            if 'lifecycle_effect' not in [r[1] for r in c.execute('pragma table_info(Timepoints)')]:
                c.execute('ALTER TABLE Timepoints ADD COLUMN lifecycle_effect TEXT')
            c.execute("UPDATE Relationships SET relation_type='上下级机构' WHERE id=100")
            c.execute("UPDATE Timepoints SET time='咸平六年',event_type='merge',lifecycle_effect='preserve' WHERE id IN (10,20)")
            c.execute("DELETE FROM Citations WHERE target_table='Timepoints' AND target_id IN (10,20)")
            c.executemany(
                "INSERT INTO Citations(target_table,target_id,citation,quotation) VALUES ('Timepoints',?,?,?)",
                [(10, '测试志', '同一次合并'), (20, '测试志', '同一次合并')],
            )
            c.execute("UPDATE Timepoints SET lifecycle_effect='activate' WHERE id=10")
            c.execute("INSERT INTO Timepoints(id,entity_id,time,event,event_type,lifecycle_effect) VALUES(91,1,'元丰五年','结束并移交职责','duty_transfer','deactivate')")
            migrate(c)
            self.assertEqual(c.execute("SELECT lane FROM TimelineEvents WHERE source_key='T10'").fetchone()[0],'evolution')
            self.assertEqual(c.execute("SELECT event_type,event_time FROM TimelineEvents WHERE source_key='E:T10:activate'").fetchone()[:],('establish','1003'))
            self.assertEqual(c.execute("SELECT event_type FROM TimelineEvents WHERE source_key='E:T91:deactivate'").fetchone()[0],'abolish')
            self.assertEqual(c.execute("SELECT lane FROM TimelineEvents WHERE source_key='T91'").fetchone()[0],'duty')
            self.assertEqual(c.execute("SELECT count(*) FROM TimelineEvents WHERE source_key='E:T20:activate'").fetchone()[0],0)
            # Direct child establishment remains contextual even when old effects differ.
            c.execute("UPDATE Timepoints SET event_type='establish' WHERE id IN (10,20)")
            migrate(c)
            self.assertIsNone(c.execute("SELECT lane FROM TimelineEvents WHERE source_key='T10'").fetchone()[0])

    def test_existing_source_evidence_is_accepted_for_event_edit(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            event_id=c.execute("SELECT id FROM TimelineEvents WHERE source_key='T10'").fetchone()[0]
        store=REVISION.RevisionStore(self.path,normalize_time)
        store.add_group({'label':'核验','reason':'原文确认','operations':[{'action':'update','target_table':'TimelineEvents','target_id':event_id,'after':{'review_status':'confirmed'},'evidence':[{'mode':'existing','citation_id':1000}]}]})
        self.assertTrue(store.preview()['validation']['valid'])
        store.commit('核验事件')
        self.assertFalse(store.state()['edit_locked'])

    def test_removing_earlier_event_draft_rebases_later_group_and_commits(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.row_factory=sqlite3.Row
            event=dict(c.execute("SELECT * FROM TimelineEvents WHERE source_key='T10'").fetchone())
        store=REVISION.RevisionStore(self.path,normalize_time)
        first=store.add_group({'label':'先改分类','reason':'测试连续草稿','operations':[{
            'action':'update','target_table':'TimelineEvents','target_id':event['id'],
            'after':{'lane':'evolution','event_type':'establish','time_type':'exact','event_time':'960'},
            'evidence':[{'mode':'existing','citation_id':1000}],
        }]})
        store.add_group({'label':'再做核验','reason':'只修改核验状态','operations':[{
            'action':'update','target_table':'TimelineEvents','target_id':event['id'],
            'after':{'review_status':'confirmed'},
            'evidence':[{'mode':'existing','citation_id':1000}],
        }]})

        store.remove_group(first['group_id'])
        preview=store.preview()
        changed=next(row for row in preview['patch']['timeline_events']['upsert'] if row['id']==event['id'])
        self.assertEqual(changed['lane'],event['lane'])
        self.assertEqual(changed['event_type'],event['event_type'])
        self.assertEqual(changed['time_type'],event['time_type'])
        self.assertEqual(changed['event_time'],event['event_time'])
        self.assertEqual(changed['review_status'],'confirmed')
        self.assertEqual(json.loads(changed['field_overrides']),{'review_status':'confirmed'})

        result=store.commit('只提交剩余核验修改')
        operation=next(row for row in result['commit']['operations'] if row['target_table']=='TimelineEvents')
        self.assertEqual(operation['before']['event_type'],event['event_type'])
        self.assertEqual(operation['after']['event_type'],event['event_type'])
        with closing(sqlite3.connect(self.path)) as c, c:
            c.row_factory=sqlite3.Row
            saved=dict(c.execute('SELECT * FROM TimelineEvents WHERE id=?',(event['id'],)).fetchone())
        self.assertEqual(saved['event_type'],event['event_type'])
        self.assertEqual(saved['review_status'],'confirmed')
        self.assertEqual(json.loads(saved['field_overrides']),{'review_status':'confirmed'})

    def test_edit_preview_commit_and_undo_with_evidence(self):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.row_factory=sqlite3.Row
            e=dict(c.execute('SELECT * FROM TimelineEvents LIMIT 1').fetchone())
        store=REVISION.RevisionStore(self.path,normalize_time)
        store.add_group({'label':'时间校订','reason':'核对原文','operations':[{'action':'update','target_table':'TimelineEvents','target_id':e['id'],'after':{'time_type':'exact','event_time':'1100','review_status':'confirmed'},'evidence':[{'mode':'new','citation':'测试出处','quotation':'某年设置'}]}]})
        preview=store.preview()
        self.assertTrue(preview['validation']['valid'],preview)
        self.assertEqual(preview['patch']['timeline_events']['upsert'][0]['event_time'],'1100')
        store.undo()
        self.assertEqual(store.preview()['patch']['timeline_events']['upsert'],[])
        store.redo()
        baseline=store.state()['head']
        store.commit('校订事件时间')
        with closing(sqlite3.connect(self.path)) as c, c:
            self.assertEqual(c.execute('SELECT event_time FROM TimelineEvents WHERE id=?',(e['id'],)).fetchone()[0],'1100')
            self.assertEqual(c.execute("SELECT count(*) FROM Citations WHERE target_table='TimelineEvents'").fetchone()[0],1)
        store.restore(baseline)
        with closing(sqlite3.connect(self.path)) as c, c:
            self.assertEqual(c.execute('SELECT event_time FROM TimelineEvents WHERE id=?',(e['id'],)).fetchone()[0],e['event_time'])
            self.assertEqual(c.execute("SELECT count(*) FROM Citations WHERE target_table='TimelineEvents'").fetchone()[0],0)

if __name__=='__main__':unittest.main()
