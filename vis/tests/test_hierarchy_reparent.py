"""Hierarchy drag revisions use temporary V2 10-table databases only."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from vis.tests.test_revision_store import (
    REVISION,
    insert_normalized_time,
    make_database,
    normalize_time,
)


class HierarchyReparentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Path(self.temp.name) / "entries_v2.db"
        make_database(self.db)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.executemany(
                "INSERT INTO Entities(id,title,type,canonical_entity_id,inst_category) VALUES (?,?,?,?,?)",
                [
                    (4, "丙司", "机构", 4, "中央机构"),
                    (5, "丁司", "机构", 5, "中央机构"),
                ],
            )
            for point, entity in [(40, 4), (50, 5)]:
                conn.execute(
                    "INSERT INTO Timepoints(id,entity_id,raw_time,summary,lifecycle_effect) VALUES (?,?,?,?,?)",
                    (point, entity, "1010年", "设立", "preserve"),
                )
                insert_normalized_time(conn, point, "1010年")
            conn.executemany(
                """
                INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action)
                VALUES (?,?,?,?,?)
                """,
                [
                    (200, 10, 20, "上下级机构", "attach"),
                    (201, 20, 40, "上下级机构", "attach"),
                ],
            )
            conn.execute(
                "INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) "
                "VALUES (2000,'Relationships',200,101,'原出处','乙隶甲')"
            )
        self.store = REVISION.RevisionStore(self.db, normalize_time)

    def payload(self, parent):
        return {
            "label": "拖动改隶",
            "reason": "核对原文后更正直接上级",
            "operations": [{
                "action": "update",
                "target_table": "Relationships",
                "target_id": 200,
                "after": {"subject_id": parent},
                "evidence": [{"mode": "existing", "citation_id": 2000}],
            }],
        }

    def row(self, table, key):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            return conn.execute(f'SELECT * FROM "{table}" WHERE id=?', (key,)).fetchone()

    def test_draft_commit_restore_preserves_child_and_citation(self):
        original = self.row("Relationships", 200)
        citation = self.row("Citations", 2000)
        base = self.store.state()["head"]
        self.store.add_group(self.payload(50))
        self.assertEqual(self.row("Relationships", 200), original, "草稿不可写正式库")
        self.assertEqual(self.store.preview()["validation"]["errors"], [])
        self.store.commit("校正乙司上级", origin="manual")
        updated = self.row("Relationships", 200)
        # V2 Relationships columns: (id, event_id, subject_tp_id, object_tp_id, ...)
        self.assertEqual(updated[2], 50)
        self.assertEqual(updated[3:], original[3:])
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
                self.assertEqual(self.row("Relationships", 200)[2], 10)

    def test_existing_citation_must_belong_to_relation(self):
        payload = self.payload(50)
        payload["operations"][0]["evidence"][0]["citation_id"] = 1000
        with self.assertRaises(REVISION.RevisionError) as failure:
            self.store.add_group(payload)
        self.assertEqual(failure.exception.code, "EVIDENCE_TARGET_MISMATCH")

    def test_historical_reverse_edge_replaced_before_new_affiliation_is_allowed(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for point, entity, year in [(41, 4, 1030), (51, 5, 1020)]:
                raw = f"{year}年"
                conn.execute(
                    "INSERT INTO Timepoints(id,entity_id,raw_time,summary,lifecycle_effect) VALUES (?,?,?,?,?)",
                    (point, entity, raw, "记载", "preserve"),
                )
                insert_normalized_time(conn, point, raw)
            conn.execute(
                "INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action) "
                "VALUES (202,51,40,'上下级机构','attach')"
            )
        self.store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "history.revisions.db")
        self.store.add_group(self.payload(41))
        self.store.commit("保留非同时段反向关系")
        self.assertEqual(self.row("Relationships", 200)[2], 41)

    def test_detach_hierarchy_edge_is_ignored_in_cycle_check(self):
        # 201 is 乙(20) -> 丙(40). If 201 is edge_action='detach' (丙脱离乙), setting 丙(40) -> 乙(20) must NOT report a cycle!
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE Relationships SET edge_action='detach' WHERE id=201")
        store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "detach.revisions.db")
        store.add_group(self.payload(40))
        self.assertEqual(store.preview()["validation"]["errors"], [])
        store.commit("脱离边不计入活跃层级环")
        self.assertEqual(self.row("Relationships", 200)[2], 40)

    def test_future_cycle_is_rejected_even_if_initial_snapshot_is_valid(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute(
                "INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action) "
                "VALUES (202,20,50,'上下级机构','attach')"
            )
            conn.execute("UPDATE Timepoints SET raw_time='1030年' WHERE id=50")
            conn.execute("UPDATE NormalizedTimes SET year_start=1030,year_end=1030,sort_order=10300000 WHERE timepoint_id=50")
        self.store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "future.revisions.db")
        with self.assertRaisesRegex(REVISION.RevisionError, "循环"):
            self.store.add_group(self.payload(50))

    def test_undated_potential_cycle_is_not_silently_accepted(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE Timepoints SET raw_time='时间未明' WHERE id=40")
            conn.execute(
                "UPDATE NormalizedTimes SET time_type='unresolved',year_start=NULL,year_end=NULL,sort_order=NULL "
                "WHERE timepoint_id=40"
            )
        self.store = REVISION.RevisionStore(self.db, normalize_time, Path(self.temp.name) / "undated.revisions.db")
        with self.assertRaisesRegex(REVISION.RevisionError, "循环"):
            self.store.add_group(self.payload(40))

    def cycle_state(self, later_event="改隶", later_time="1100年", reverse_time="1200年"):
        return {
            "Entities": {str(id): {"id": id, "type": "机构"} for id in (1, 2, 4)},
            "Timepoints": {
                "10": {"id": 10, "entity_id": 1, "raw_time": "1000年"},
                "20": {"id": 20, "entity_id": 2, "raw_time": "1000年"},
                "21": {"id": 21, "entity_id": 2, "raw_time": later_time, "summary": later_event},
                "22": {"id": 22, "entity_id": 2, "raw_time": reverse_time},
                "40": {"id": 40, "entity_id": 4, "raw_time": "1000年"},
            },
            "Relationships": {
                "200": {"id": 200, "subject_tp_id": 10, "object_tp_id": 20, "relation_type": "上下级机构", "edge_action": "attach"},
                "201": {"id": 201, "subject_tp_id": 40, "object_tp_id": 21, "relation_type": "上下级机构", "edge_action": "attach"},
                "202": {"id": 202, "subject_tp_id": 22, "object_tp_id": 10, "relation_type": "上下级机构", "edge_action": "attach"},
            },
        }

    def test_additive_parent_does_not_replace_basic_parent(self):
        state = self.cycle_state(later_event="作为附属机构")
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}))
        state["Timepoints"]["21"]["summary"] = "附属机构改隶新司"
        self.assertEqual(self.store._hierarchy_errors(state, {"202"}), [])

    def test_bounded_affiliation_uses_upper_year_without_month_day(self):
        state = self.cycle_state(later_time="bounded", reverse_time="1005年")
        self.store.normalizer = lambda raw: (
            {**normalize_time("1001年"), "time_type": "bounded", "year_end": 1010, "month": 12, "day": 29}
            if raw == "bounded"
            else normalize_time(raw)
        )
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}), "1010前仍保留旧上级，1005形成环")
        state["Timepoints"]["22"]["raw_time"] = "1010年"
        self.assertEqual(self.store._hierarchy_errors(state, {"202"}), [], "bounded不能错误延后到1010十二月")

    def test_single_dated_endpoint_matches_snapshot_effective_moment(self):
        state = self.cycle_state(later_event="附属机构")
        state["Timepoints"]["22"]["raw_time"] = "时间未明"
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}))

    def test_same_moment_lifecycle_follows_chain_order_then_id(self):
        state = self.cycle_state(later_event="附属机构")
        state["Timepoints"]["23"] = {"id": 23, "entity_id": 2, "raw_time": "1200年", "lifecycle_effect": "deactivate"}
        state["Timepoints"]["24"] = {"id": 24, "entity_id": 2, "raw_time": "1200年", "prev_id": 23, "lifecycle_effect": "activate"}
        self.assertTrue(self.store._hierarchy_errors(state, {"202"}), "同刻先撤再复置必须检测环")
        state["Timepoints"]["24"]["prev_id"] = None
        state["Timepoints"]["23"]["prev_id"] = 24
        self.assertEqual(self.store._hierarchy_errors(state, {"202"}), [], "链顺序优先于id，后撤则不存在环")

    def test_commit_rechecks_cycle_instead_of_trusting_draft_validation(self):
        self.store.add_group(self.payload(50))
        with closing(sqlite3.connect(self.store.revisions_db)) as conn, conn:
            row = conn.execute(
                "SELECT after_json FROM DraftOperations WHERE target_table='Relationships'"
            ).fetchone()
            after = json.loads(row[0])
            after["subject_tp_id"] = 40
            conn.execute(
                "UPDATE DraftOperations SET after_json=? WHERE target_table='Relationships'",
                (json.dumps(after),),
            )
        with self.assertRaisesRegex(REVISION.RevisionError, "循环"):
            self.store.commit("非法草稿不能绕过正式校验")
        self.assertEqual(self.row("Relationships", 200)[2], 10)

    def insert_payload(self, parent_point, child_point):
        return {
            "label": "补并行隶属",
            "operations": [{
                "action": "insert",
                "target_table": "Relationships",
                "after": {
                    "subject_id": parent_point,
                    "object_id": child_point,
                    "relation_type": "上下级机构",
                },
                "evidence": [{"mode": "new", "citation": "《测试辞典》", "quotation": "丙司分隶乙司、丁司"}],
            }],
        }

    def test_hierarchy_relation_can_be_inserted(self):
        self.store.add_group(self.insert_payload(50, 40))
        self.assertEqual(self.store.preview()["validation"]["errors"], [])
        self.store.commit("补丙司分隶丁司")
        with closing(sqlite3.connect(self.db)) as conn, conn:
            rows = conn.execute(
                "SELECT subject_tp_id, object_tp_id FROM Relationships "
                "WHERE relation_type='上下级机构' AND object_tp_id=40"
            ).fetchall()
            self.assertEqual(sorted(rows), [(20, 40), (50, 40)])
            self.assertEqual(
                conn.execute(
                    "SELECT count(*) FROM Citations c JOIN Relationships r "
                    "ON c.target_table='Relationships' AND c.target_id=r.id "
                    "WHERE r.subject_tp_id=50 AND r.object_tp_id=40"
                ).fetchone()[0],
                1,
            )

    def test_inserted_hierarchy_relation_rejects_cycle_and_self_parent(self):
        for parent_point, child_point in ((40, 10), (40, 40)):
            with self.subTest(parent=parent_point, child=child_point):
                with self.assertRaises(REVISION.RevisionError):
                    self.store.add_group(self.insert_payload(parent_point, child_point))
                self.assertEqual(self.store.state()["draft"]["group_count"], 0)


if __name__ == "__main__":
    unittest.main()
