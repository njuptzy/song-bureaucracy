"""Hierarchy drag revisions use temporary databases only."""
from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path

from vis.tests.test_revision_store import REVISION, make_database, normalize_time


class HierarchyReparentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Path(self.temp.name) / "entries.db"
        make_database(self.db)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.executemany("INSERT INTO Entities(id,title,type) VALUES (?,?,?)",
                             [(4, "丙司", "机构"), (5, "丁司", "机构")])
            for point, entity in [(40, 4), (50, 5)]:
                conn.execute("INSERT INTO Timepoints(id,entity_id,time,event) VALUES (?,?,?,?)",
                             (point, entity, "1010年", "设立"))
                normalized = normalize_time("1010年")
                conn.execute("INSERT INTO NormalizedTimes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                             (point, *normalized.values()))
            conn.executemany("INSERT INTO Relationships VALUES (?,?,?,?,?,?,?)", [
                (200, 10, 20, "上下级机构", None, None, "乙隶甲"),
                (201, 20, 40, "上下级机构", None, None, "丙隶乙"),
            ])
            conn.execute("INSERT INTO Citations VALUES (2000,'Relationships',200,'原出处','乙隶甲','保留原证据',0)")
        self.store = REVISION.RevisionStore(self.db, normalize_time)

    def payload(self, parent):
        return {"label": "拖动改隶", "reason": "核对原文后更正直接上级", "operations": [{
            "action": "update", "target_table": "Relationships", "target_id": 200,
            "after": {"subject_id": parent},
            "evidence": [{"mode": "existing", "citation_id": 2000}],
        }]}

    def row(self, table, key):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            return conn.execute(f"SELECT * FROM {table} WHERE id=?", (key,)).fetchone()

    def test_draft_commit_restore_preserves_child_and_citation(self):
        original = self.row("Relationships", 200)
        citation = self.row("Citations", 2000)
        base = self.store.state()["head"]
        self.store.add_group(self.payload(50))
        self.assertEqual(self.row("Relationships", 200), original, "草稿不可写正式库")
        self.assertEqual(self.store.preview()["validation"]["errors"], [])
        self.store.commit("校正乙司上级", origin="manual")
        updated = self.row("Relationships", 200)
        self.assertEqual(updated[1], 50)
        self.assertEqual(updated[2:], original[2:])
        self.assertEqual(self.row("Citations", 2000), citation)
        self.store.restore(base, "恢复原上级")
        self.assertEqual(self.row("Relationships", 200), original)
        self.assertEqual(self.row("Citations", 2000), citation)

    def test_invalid_endpoints_and_cycles_leave_no_draft(self):
        for parent in (20, 40, 30, 99999):
            with self.subTest(parent=parent):
                with self.assertRaises(REVISION.RevisionError):
                    self.store.add_group(self.payload(parent))
                self.assertEqual(self.store.state()["draft"]["group_count"], 0)
                self.assertEqual(self.row("Relationships", 200)[1], 10)

    def test_existing_citation_must_belong_to_relation(self):
        payload = self.payload(50)
        payload["operations"][0]["evidence"][0]["citation_id"] = 1000
        with self.assertRaises(REVISION.RevisionError) as failure:
            self.store.add_group(payload)
        self.assertEqual(failure.exception.code, "EVIDENCE_TARGET_MISMATCH")

    def test_historical_reverse_edge_replaced_before_new_affiliation_is_allowed(self):
        # B -> C in 1010, replaced by D -> C in 1020. C -> B in 1030
        # has no simultaneous cycle despite the union of historical edges.
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for point, entity, year in [(41, 4, 1030), (51, 5, 1020)]:
                raw = f"{year}年"
                conn.execute("INSERT INTO Timepoints(id,entity_id,time,event) VALUES (?,?,?,?)",
                             (point, entity, raw, "记载"))
                conn.execute("INSERT INTO NormalizedTimes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                             (point, *normalize_time(raw).values()))
            conn.execute("INSERT INTO Relationships VALUES (202,51,40,'上下级机构',NULL,NULL,'丙改隶丁')")
        self.store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "history.revisions.db")
        self.store.add_group(self.payload(41))
        self.store.commit("保留非同时段反向关系")
        self.assertEqual(self.row("Relationships", 200)[1], 41)

    def test_future_cycle_is_rejected_even_if_initial_snapshot_is_valid(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("INSERT INTO Relationships VALUES (202,20,50,'上下级机构',NULL,NULL,'丁隶乙')")
            conn.execute("UPDATE Timepoints SET time='1030年' WHERE id=50")
            conn.execute("UPDATE NormalizedTimes SET raw_time='1030年',year_start=1030,year_end=1030 WHERE timepoint_id=50")
        self.store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "future.revisions.db")
        with self.assertRaisesRegex(REVISION.RevisionError, "循环"):
            self.store.add_group(self.payload(50))

    def test_undated_potential_cycle_is_not_silently_accepted(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE Timepoints SET time='时间未明' WHERE id=40")
            conn.execute("UPDATE NormalizedTimes SET raw_time='时间未明',year_start=NULL,year_end=NULL WHERE timepoint_id=40")
        self.store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "undated.revisions.db")
        with self.assertRaisesRegex(REVISION.RevisionError, "循环"):
            self.store.add_group(self.payload(40))

    def cycle_state(self, later_event="改隶", later_time="1100年", reverse_time="1200年"):
        return {
            "Entities": {str(id): {"id": id, "type": "机构"} for id in (1, 2, 4)},
            "Timepoints": {
                "10": {"id": 10, "entity_id": 1, "time": "1000年"},
                "20": {"id": 20, "entity_id": 2, "time": "1000年"},
                "21": {"id": 21, "entity_id": 2, "time": later_time, "event": later_event},
                "22": {"id": 22, "entity_id": 2, "time": reverse_time},
                "40": {"id": 40, "entity_id": 4, "time": "1000年"},
            },
            "Relationships": {
                "200": {"id": 200, "subject_id": 10, "object_id": 20, "relation_type": "上下级机构"},
                "201": {"id": 201, "subject_id": 40, "object_id": 21, "relation_type": "上下级机构"},
                "202": {"id": 202, "subject_id": 22, "object_id": 10, "relation_type": "上下级机构"},
            },
        }

    def test_additive_parent_does_not_replace_basic_parent(self):
        state = self.cycle_state(later_event="作为附属机构")
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}))
        state["Timepoints"]["21"]["event"] = "附属机构改隶新司"
        self.assertEqual(self.store._hierarchy_errors(state, {"202"}), [])

    def test_bounded_affiliation_uses_upper_year_without_month_day(self):
        state = self.cycle_state(later_time="bounded", reverse_time="1005年")
        self.store.normalizer = lambda raw: ({**normalize_time("1001年"), "time_type": "bounded",
            "year_end": 1010, "month": 12, "day": 29} if raw == "bounded" else normalize_time(raw))
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}), "1010前仍保留旧上级，1005形成环")
        state["Timepoints"]["22"]["time"] = "1010年"
        self.assertEqual(self.store._hierarchy_errors(state, {"202"}), [], "bounded不能错误延后到1010十二月")

    def test_single_dated_endpoint_matches_snapshot_effective_moment(self):
        state = self.cycle_state(later_event="附属机构")
        state["Timepoints"]["22"]["time"] = "时间未明"
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}))

    def test_same_moment_lifecycle_follows_chain_order_then_id(self):
        state = self.cycle_state(later_event="附属机构")
        state["Timepoints"]["23"] = {"id": 23, "entity_id": 2, "time": "1200年", "lifecycle_effect": "deactivate"}
        state["Timepoints"]["24"] = {"id": 24, "entity_id": 2, "time": "1200年", "prev_id": 23, "lifecycle_effect": "activate"}
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}), "同刻先撤再复置必须检测环")
        state["Timepoints"]["24"]["prev_id"] = None
        state["Timepoints"]["23"]["prev_id"] = 24
        self.assertEqual(self.store._hierarchy_errors(state, {"202"}), [], "链顺序优先于id，后撤则不存在环")

    def test_commit_rechecks_cycle_instead_of_trusting_draft_validation(self):
        self.store.add_group(self.payload(50))
        # Simulate a malformed stored draft without touching the formal database.
        import json
        with closing(sqlite3.connect(self.store.revisions_db)) as conn, conn:
            row = conn.execute("SELECT after_json FROM DraftOperations WHERE target_table='Relationships'").fetchone()
            after = json.loads(row[0])
            after["subject_id"] = 40
            conn.execute("UPDATE DraftOperations SET after_json=? WHERE target_table='Relationships'", (json.dumps(after),))
        with self.assertRaisesRegex(REVISION.RevisionError, "循环"):
            self.store.commit("非法草稿不能绕过正式校验")
        self.assertEqual(self.row("Relationships", 200)[1], 10)

    def insert_payload(self, parent_point, child_point):
        return {"label": "补并行隶属", "operations": [{
            "action": "insert", "target_table": "Relationships",
            "after": {"subject_id": parent_point, "object_id": child_point, "relation_type": "上下级机构"},
            "evidence": [{"mode": "new", "citation": "《测试辞典》", "quotation": "丙司分隶乙司、丁司"}],
        }]}

    def test_hierarchy_relation_can_be_inserted(self):
        # 丙司已隶乙司（201）；再补一条丁司→丙司，两上级并存。
        self.store.add_group(self.insert_payload(50, 40))
        self.assertEqual(self.store.preview()["validation"]["errors"], [])
        self.store.commit("补丙司分隶丁司")
        with closing(sqlite3.connect(self.db)) as conn, conn:
            rows = conn.execute(
                "SELECT subject_id, object_id FROM Relationships WHERE relation_type='上下级机构' AND object_id=40"
            ).fetchall()
            self.assertEqual(sorted(rows), [(20, 40), (50, 40)])
            self.assertEqual(conn.execute(
                "SELECT count(*) FROM Citations c JOIN Relationships r ON c.target_table='Relationships' AND c.target_id=r.id "
                "WHERE r.subject_id=50 AND r.object_id=40").fetchone()[0], 1)

    def test_inserted_hierarchy_relation_rejects_cycle_and_self_parent(self):
        # 甲→乙→丙已存在；新增丙→甲成环，丙→丙自指，均不得进入草稿。
        for parent_point, child_point in ((40, 10), (40, 40)):
            with self.subTest(parent=parent_point, child=child_point):
                with self.assertRaises(REVISION.RevisionError):
                    self.store.add_group(self.insert_payload(parent_point, child_point))
                self.assertEqual(self.store.state()["draft"]["group_count"], 0)

if __name__ == "__main__":
    unittest.main()
