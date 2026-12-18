"""In-memory cross-entry provenance and transaction checks."""
import json
import sqlite3
import unittest

from extraction_agent.graph.schema import populate_normalized_times, schema_sql
from extraction_agent.v1_2.resolve import _ask, _enforce_disjoint_links, entity_choices, event_choices
from extraction_agent.v1_2.writer import append_graph, consolidate_graph


class WriterTests(unittest.TestCase):
    def database(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript(schema_sql(local_identity=True))
        return db

    def setUp(self):
        self.db, self.piece = self.database(), self.database()
        self.db.executescript("""
            INSERT INTO Entities(id,title,type) VALUES (10,'甲院','机构'),(11,'乙局','机构');
            INSERT INTO EntityAliases(id,entity_id,alias,kind) VALUES(7,10,'甲','简称');
            INSERT INTO Events VALUES(5,'天禧三年','置局','[{"entity_id":10,"role":"parent","title":"甲院"}]');
            INSERT INTO Timepoints(id,entity_id,event_id,raw_time,summary) VALUES(8,10,5,'天禧三年','置局');
            INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation)
                VALUES('Events',5,111,'甲条','天禧三年置局。');
            INSERT INTO Duties(id,canonical_name) VALUES(20,'修史');
        """)
        self.piece.executescript("""
            INSERT INTO Entities(id,title,type) VALUES(1,'甲','机构'),(2,'乙局','机构');
            INSERT INTO EntityAliases(id,entity_id,alias,kind) VALUES(1,1,'甲','简称');
            INSERT INTO Events VALUES(1,'天禧三年正月','置乙局',
                '[{"entity_id":1,"role":"parent","title":"甲"},{"entity_id":2,"role":"child","title":"乙局"}]');
            INSERT INTO Timepoints(id,entity_id,event_id,raw_time,summary)
                VALUES(1,1,1,'天禧三年正月','置局'),(2,2,1,'天禧三年正月','置局');
            INSERT INTO Relationships(id,event_id,subject_tp_id,object_tp_id,relation_type,edge_action)
                VALUES(1,1,1,2,'上下级机构','attach');
            INSERT INTO Duties(id,canonical_name) VALUES(1,'藏书');
            INSERT INTO DutyAssignments(event_id,duty_id,timepoint_id,entity_id,action)
                VALUES(1,1,2,2,'assign');
            INSERT INTO AtomicOperations(event_id,timepoint_id,relation_id,axis,op,edge_kind,
                                         source_ids_json,target_ids_json,payload_json)
                VALUES(1,1,1,'B','Attach','E_H','[1]','[2]','{"parent":"甲","child":"乙局","quote":"甲置乙局"}'),
                      (1,2,NULL,'C','Assign','E_D','[2]','[1]','{"holder":"乙局","duty_id":1}');
            INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_spans_json)
                VALUES('Events',1,222,'乙条','天禧三年正月甲置乙局。','[{"start":0}]'),
                      ('EntityAliases',1,222,'乙条','甲',NULL),
                      ('Timepoints',2,222,'乙条','甲置乙局',NULL);
        """)
        for db in (self.db, self.piece):
            populate_normalized_times(db)
            db.commit()

    def append(self, links, pending=None):
        return append_graph(self.db, self.piece, entity_links=links, event_links={1: 5},
                            pending=pending or {}, entry_id=222)

    def test_merge_preserves_both_witnesses_and_remaps_ids(self):
        db = self.db
        mapping = self.append({1: 10, 2: 11})
        self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        [(raw, actors)] = db.execute("SELECT raw_time,participants_json FROM Events")
        self.assertEqual(raw, "天禧三年正月")
        self.assertEqual([a["entity_id"] for a in json.loads(actors)], [10, 11])
        self.assertEqual(list(db.execute("SELECT month FROM NormalizedTimes ORDER BY timepoint_id")),
                         [(None,), (1,), (1,)])
        self.assertEqual(list(db.execute("SELECT target_id,dict_entry_id FROM Citations ORDER BY id")),
                         [(5, 111), (5, 222), (7, 222), (mapping["Timepoints"][2], 222)])
        self.assertEqual(db.execute("SELECT source_spans_json FROM Citations WHERE id=2").fetchone()[0],
                         '[{"start":0}]')
        a, b = db.execute("SELECT source_ids_json,target_ids_json,payload_json FROM AtomicOperations ORDER BY id")
        self.assertEqual(a[:2], ("[10]", "[11]"))
        self.assertEqual(json.loads(a[2]), {"parent":"甲院", "child":"乙局", "quote":"甲置乙局"})
        self.assertEqual(b[:2], ("[11]", "[21]"))
        self.assertEqual(json.loads(b[2])["duty_id"], 21)
        db.rollback()
        self.assertEqual(db.execute("SELECT raw_time FROM Events").fetchone(), ("天禧三年",))
        self.assertEqual(db.execute("SELECT count(*) FROM Citations").fetchone(), (1,))

    def test_incompatible_event_link_preserves_both_sources(self):
        for incoming in ("天禧四年五月初一", "天禧三年六月初一",
                         "天禧三年闰五月初一", "天禧三年五月初二"):
            with self.subTest(incoming=incoming):
                self.db.execute("UPDATE Events SET raw_time='天禧三年五月初一'")
                self.piece.execute("UPDATE Events SET raw_time=?", (incoming,))
                new = self.append({1: 10, 2: 11})["Events"][1]
                self.assertNotEqual(new, 5)
                self.assertEqual(list(self.db.execute("SELECT id,raw_time FROM Events ORDER BY id")),
                                 [(5, "天禧三年五月初一"), (new, incoming)])
                self.assertEqual(list(self.db.execute("SELECT target_id,dict_entry_id FROM Citations "
                                                      "WHERE target_table='Events' ORDER BY id")),
                                 [(5, 111), (new, 222)])
                [(info,)] = self.db.execute("SELECT sources_json FROM DataConflicts "
                                            "WHERE conflict_type='date_conflict' AND resolution_status='open'")
                self.assertEqual(json.loads(info)["event_ids"], [5, new])
                self.assertEqual(json.loads(info)["entry_ids"], [111, 222])
                self.db.rollback()

    def test_pending_is_not_collapsed_and_self_links_are_blocked(self):
        with self.assertRaises(ValueError):
            self.append({1: 10, 2: 10})
        with self.assertRaises(ValueError):
            self.append({1: 10, 2: 11}, {2: "另条待核"})
        local = self.append({1: 10}, {2: "另条待核"})["Entities"][2]
        self.assertNotEqual(local, 11)
        self.assertEqual(self.db.execute("SELECT e.source_entry_id,e.identity_status,c.resolution_status "
                         "FROM Entities e JOIN DataConflicts c ON e.id=c.entity_id WHERE e.id=?", (local,)).fetchone(),
                         (222, "local", "open"))

    def test_suffix_candidate_recall_distinguishes_qualified_institutions(self):
        self.db.executescript("""
            INSERT INTO Entities(id,title,type) VALUES (30,'尚书省户部','机构'),(31,'三司户部','机构');
        """)
        piece = self.database()
        piece.execute("INSERT INTO Entities(id,title,type) VALUES (1,'户部','机构')")
        choices = entity_choices(self.db, piece)
        self.assertEqual(len(choices), 1)
        cand_titles = {c["title"] for c in choices[0]["candidates"]}
        self.assertEqual(cand_titles, {"尚书省户部", "三司户部"})

    def test_consolidate_graph_folds_same_event_and_placeholder_attests(self):
        db = self.db
        self.append({1: 10, 2: 11})
        # Add two duplicate static '原文未载' attest anchors on entity 10
        db.executescript("""
            INSERT INTO Timepoints(id,entity_id,event_id,raw_time,lifecycle_effect,summary)
                VALUES (90,10,NULL,'原文未载','attest','静1'),(91,10,NULL,'原文未载','attest','静2'),
                       (92,10,NULL,'景德元年','attest','景德员额');
            INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation)
                VALUES ('Timepoints',90,333,'丙条','引文一'),('Timepoints',91,334,'丁条','引文二');
        """)
        populate_normalized_times(db)
        stats = consolidate_graph(db)
        self.assertEqual(stats["same_event_folded"], 1)
        self.assertEqual(stats["static_attest_folded"], 1)
        self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        # Entity 10 in Event 5 upgraded from '天禧三年' -> '天禧三年正月' with single TP
        ev_tps = db.execute("SELECT raw_time FROM Timepoints WHERE entity_id=10 AND event_id=5").fetchall()
        self.assertEqual(ev_tps, [("天禧三年正月",)])
        # Distinct dated attest '景德元年' preserved alongside single '原文未载' anchor
        att_tps = db.execute("SELECT raw_time FROM Timepoints WHERE entity_id=10 AND event_id IS NULL ORDER BY raw_time").fetchall()
        self.assertEqual(att_tps, [("原文未载",), ("景德元年",)])

    def test_disjoint_edge_prevents_alias_self_loop(self):
        # e.g. entry 982 总计司: L1='三司', L2='总计司' (with alias '三司'), edge L1 -> L2
        self.db.execute("INSERT INTO Entities(id,title,type) VALUES (100,'三司','机构')")
        piece = self.database()
        piece.executescript("""
            INSERT INTO Entities(id,title,type) VALUES (1,'三司','机构'),(2,'总计司','机构');
            INSERT INTO EntityAliases(id,entity_id,alias,kind) VALUES (1,2,'三司','别称');
            INSERT INTO Timepoints(id,entity_id,raw_time,summary) VALUES (1,1,'淳化四年','改名'),(2,2,'淳化四年','改名');
            INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action)
                VALUES (1,1,2,'前后演变','evolve');
        """)
        choices = {c["local"]: c for c in entity_choices(self.db, piece)}
        # Neighbor L1's title '三司' must not leak into L2's candidate lookup
        self.assertIn(1, choices)
        self.assertNotIn(2, choices)
        # Even if LLM linked both to 100, _enforce_disjoint_links keeps exact match L1 and separates L2
        decisions = {
            1: {"local": 1, "action": "link", "target": 100, "reason": "同名"},
            2: {"local": 2, "action": "link", "target": 100, "reason": "别名"},
        }
        _enforce_disjoint_links(self.db, piece, decisions)
        self.assertEqual(decisions[1]["action"], "link")
        self.assertEqual(decisions[2]["action"], "new")
        self.assertIsNone(decisions[2]["target"])

    def test_ask_ignores_uncandidated_new_id_and_handles_cross_item_pool_and_invalid_targets(self):
        class StubRunner:
            def __init__(self, decisions):
                self.decisions = decisions
            def call_json(self, messages, tag=""):
                return {"decisions": self.decisions}

        items = [
            {"local": 1, "type": "机构", "candidates": [{"id": 129}]},
            {"local": 4, "type": "机构", "candidates": [{"id": 17}]},
        ]
        entry = {"entry_id": 1097, "title": "蠲纳司", "full_text": "蠲纳司"}
        ok = _ask(
            StubRunner([
                {"local": 1, "action": "link", "target": 129, "reason": "同体"},
                {"local": 4, "action": "link", "target": 129, "reason": "同批次同类型合法候选（追称异名）"},
                {"local": 6, "action": "new", "target": None, "reason": "无候选新实体"},
            ]),
            "entities", entry, items,
        )
        self.assertEqual(ok[1]["target"], 129)
        self.assertEqual(ok[4]["target"], 129)
        # Truly out-of-pool target resolves via V1 binary fallback ('new' or unique institution 'link'), never 'pending'
        safe = _ask(
            StubRunner([
                {"local": 1, "action": "link", "target": 9999, "reason": "越界候选"},
                {"local": 4, "action": "pending", "target": None, "reason": "旧待核动作自动转二选一"},
            ]),
            "entities", entry, items,
        )
        self.assertEqual(safe[1]["action"], "new")
        self.assertIsNone(safe[1]["target"])
        self.assertEqual(safe[4]["action"], "new")
        self.assertIsNone(safe[4]["target"])
        # Non-allowed local ID attempting link is still strictly rejected
        with self.assertRaises(ValueError):
            _ask(
                StubRunner([
                    {"local": 1, "action": "link", "target": 129, "reason": "同体"},
                    {"local": 4, "action": "new", "target": None, "reason": "新建"},
                    {"local": 6, "action": "link", "target": 129, "reason": "非法越权连接"},
                ]),
                "entities", entry, items,
            )

    def test_entity_and_event_choices_include_relations_timeline_and_fuzzy_event_recall(self):
        self.db.executescript("""
            INSERT INTO Entities(id,title,type) VALUES (30,'尚书省','机构'),(31,'尚书省户部','机构'),(32,'三司','机构'),(33,'三司户部','机构');
            INSERT INTO Events VALUES (99,'元丰五年五月','行新官制罢三司','[{"entity_id":32,"role":"source","title":"三司"}]');
            INSERT INTO Timepoints(id,entity_id,event_id,raw_time,lifecycle_effect,summary)
                VALUES (300,30,NULL,'宋初','attest','省'),(301,31,NULL,'宋初','attest','六部之一'),
                       (302,32,NULL,'宋初','attest','三司'),(303,33,NULL,'宋初','attest','三司三部之一'),
                       (304,32,99,'元丰五年五月','deactivate','罢三司');
            INSERT INTO Relationships(subject_tp_id,object_tp_id,relation_type,edge_action)
                VALUES (300,301,'上下级机构','attest'),(302,303,'上下级机构','attest');
        """)
        populate_normalized_times(self.db)

        piece = self.database()
        piece.executescript("""
            INSERT INTO Entities(id,title,type) VALUES (1,'户部','机构'),(2,'三司','机构');
            INSERT INTO Events VALUES (1,'原文未载','三司罢后改隶','[{"entity_id":2,"role":"source","title":"三司"}]');
            INSERT INTO Timepoints(id,entity_id,event_id,raw_time,lifecycle_effect,summary)
                VALUES (1,2,1,'原文未载','deactivate','三司罢');
        """)
        populate_normalized_times(piece)

        echoices = {c["local"]: c for c in entity_choices(self.db, piece)}
        cands_hubu = {c["title"]: c for c in echoices[1]["candidates"]}
        self.assertEqual(cands_hubu["尚书省户部"]["relations"]["parents"], ["尚书省"])
        self.assertEqual(cands_hubu["三司户部"]["relations"]["parents"], ["三司"])
        cands_sansi = {c["title"]: c for c in echoices[2]["candidates"]}
        self.assertIn("三司户部", cands_sansi["三司"]["relations"]["children"])
        self.assertTrue(any("元丰五年五月[deactivate]" in t for t in cands_sansi["三司"]["timeline"]))

        # Undated/fuzzy event on linked 三司 recalls Event 99 ('元丰五年五月')
        ev_choices = event_choices(self.db, piece, {2: 32})
        self.assertEqual(len(ev_choices), 1)
        self.assertEqual([c["id"] for c in ev_choices[0]["candidates"]], [99])
