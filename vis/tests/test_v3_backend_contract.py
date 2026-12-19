"""纯 V3 后端载荷契约、仓储层、稳定 DT 键、安全门禁与核验对齐单元测试（临时库隔离）。"""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

VIS_BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(VIS_BACKEND) not in sys.path:
    sys.path.insert(0, str(VIS_BACKEND))

from extraction_agent.v6_route_a.db_materializer import RouteAMaterializer  # noqa: E402
from v3_dictionary_verify import (  # noqa: E402
    build_v3_entity_change_judgments,
    collect_v3_verify_claims,
)
from v3_evolution_evidence import read_v3_evolution_evidence  # noqa: E402
from v3_payload_builder import (  # noqa: E402
    PAYLOAD_SCHEMA_VERSION,
    build_v3_payload_from_connections,
)
from v3_queries import (  # noqa: E402
    build_v3_duty_transfers,
    fetch_v3_atomic_ops,
    get_schema_version,
    is_duty_transfer_id,
    make_duty_transfer_id,
)
from v3_revision_store import RevisionError, V3RevisionStore  # noqa: E402
from v3_schema import (  # noqa: E402
    PRODUCTION_V3_DDL,
    RelationType,
    compile_atomic_operations,
    ensure_time_expression,
)


def _seed_v3_db(path: Path) -> None:
    con = sqlite3.connect(str(path))
    con.row_factory = sqlite3.Row
    con.executescript(PRODUCTION_V3_DDL)
    t_980, _ = ensure_time_expression(con, "太平兴国五年")
    t_990, _ = ensure_time_expression(con, "淳化元年")

    con.execute("INSERT INTO Entities(id, title, type, inst_category, source_entry_id) VALUES (1, '甲司', '机构', '中央机构', 10)")
    con.execute("INSERT INTO Entities(id, title, type, inst_category, source_entry_id) VALUES (2, '乙司', '机构', '中央机构', 11)")
    con.execute("INSERT INTO Entities(id, title, type, inst_category, source_entry_id) VALUES (3, '丙司', '机构', '中央机构', 12)")
    con.execute("INSERT INTO Entities(id, title, type, source_entry_id) VALUES (101, '甲司使', '官职', 13)")

    con.execute("INSERT INTO Events(id, time_id, summary) VALUES (1, ?, '甲司与乙司移交财赋')", (t_990,))
    con.execute("INSERT INTO Events(id, time_id, summary) VALUES (2, ?, '甲司见存')", (t_980,))

    con.execute("INSERT INTO EntityStates(id, entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (1, 1, ?, 2, '甲司见存', 'attest')", (t_980,))
    con.execute("INSERT INTO EntityStates(id, entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (2, 1, ?, 1, '甲司移交', 'preserve')", (t_990,))
    con.execute("INSERT INTO EntityStates(id, entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (3, 1, ?, 1, '甲司改额', 'preserve')", (t_990,))

    con.execute(
        """INSERT INTO Relations(id, event_id, time_id, subject_entity_id, object_entity_id,
                                 relation_type, edge_action, staff_role, quota_min, quota_max, quota_text, summary)
           VALUES (1, 1, ?, 1, 101, ?, 'assign', '长官', 1, 1, '一人', '甲司置甲司使')""",
        (t_980, RelationType.STAFFING),
    )

    con.execute("INSERT INTO Duties(id, canonical_name, category) VALUES (1, '掌财赋', '财赋')")
    con.execute("INSERT INTO Duties(id, canonical_name, category) VALUES (2, '上殿奏事', '综合政务')")
    con.execute(
        "INSERT INTO DutyAssignments(id, event_id, time_id, entity_id, duty_id, action, is_shared, summary) VALUES (1, 1, ?, 1, 1, 'revoke', 0, '甲司撤掌')",
        (t_990,),
    )
    con.execute(
        "INSERT INTO DutyAssignments(id, event_id, time_id, entity_id, duty_id, action, is_shared, summary) VALUES (2, 1, ?, 2, 1, 'assign', 0, '乙司接掌')",
        (t_990,),
    )
    con.execute(
        "INSERT INTO DutyAssignments(id, event_id, time_id, entity_id, duty_id, action, is_shared, summary) VALUES (3, 2, ?, 101, 2, 'attest', 0, '甲司使奏事')",
        (t_980,),
    )

    con.execute(
        """INSERT INTO Citations(id, target_table, target_id, dict_entry_id, citation, quotation)
           VALUES (1, 'Events', 1, 10, '《中国历代官制大辞典·宋代卷》#10《甲司》(p.12)', '甲司移交乙司财赋。')"""
    )
    con.execute(
        """INSERT INTO Citations(id, target_table, target_id, dict_entry_id, citation, quotation)
           VALUES (2, 'DutyAssignments', 3, 13, '《中国历代官制大辞典·宋代卷》#13《甲司使》(p.15)', '上殿奏事。')"""
    )
    compile_atomic_operations(con)
    con.commit()
    con.close()


def _seed_dict_db(path: Path) -> None:
    con = sqlite3.connect(str(path))
    con.execute("CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)")
    con.executemany(
        "INSERT INTO chapter1t12(id, title, catalog, page, text, fields) VALUES (?, ?, ?, ?, ?, ?)",
        [
            (10, "甲司", "宋代官制辞典/第三编", "12", "甲司移交乙司财赋。", "{}"),
            (11, "乙司", "宋代官制辞典/第三编", "13", "乙司接掌财赋。", "{}"),
            (12, "丙司", "宋代官制辞典/第三编", "14", "丙司。", "{}"),
            (13, "甲司使", "宋代官制辞典/第三编", "15", "上殿奏事。", "{}"),
        ],
    )
    con.commit()
    con.close()


class V3BackendContractTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.entries_db = self.dir / "cluster.db"
        self.dict_db = self.dir / "dict.db"
        _seed_v3_db(self.entries_db)
        _seed_dict_db(self.dict_db)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_schema_version_payload_and_dt_key_stability(self) -> None:
        self.assertEqual(get_schema_version(self.entries_db), 3)
        econ = sqlite3.connect(str(self.entries_db))
        econ.row_factory = sqlite3.Row
        dcon = sqlite3.connect(str(self.dict_db))
        dcon.row_factory = sqlite3.Row
        try:
            payload = build_v3_payload_from_connections(econ, dcon, entries_db_name="cluster.db")
            self.assertEqual(payload["schemaVersion"], PAYLOAD_SCHEMA_VERSION)
            self.assertEqual(payload["meta"]["payloadSchemaVersion"], PAYLOAD_SCHEMA_VERSION)
            # 多状态同事件（event=1, entity=1 有 state 2 和 3）不再盲取第一条
            staff_state = payload["staffEdges"][0]["states"][0]
            self.assertIsNone(staff_state["subject_timepoint_id"])
            self.assertIn("atomicOpIds", staff_state)
            # DT 键稳定
            expected_dt = make_duty_transfer_id(1, 1, 1, 2)
            dt_edges = [e for e in payload["evolutionEdges"] if is_duty_transfer_id(e["id"])]
            self.assertEqual([e["id"] for e in dt_edges], [expected_dt])

            # 插入一条更早事件的新 DA，原有 DT 键必须保持不变
            t_975, _ = ensure_time_expression(econ, "开宝八年")
            econ.execute("INSERT INTO Events(id, time_id, summary) VALUES (3, ?, '早期')", (t_975,))
            econ.execute("INSERT INTO DutyAssignments(id, event_id, time_id, entity_id, duty_id, action, is_shared, summary) VALUES (4, 3, ?, 1, 2, 'revoke', 0, '撤')", (t_975,))
            econ.execute("INSERT INTO DutyAssignments(id, event_id, time_id, entity_id, duty_id, action, is_shared, summary) VALUES (5, 3, ?, 3, 2, 'assign', 0, '受')", (t_975,))
            econ.commit()
            payload2 = build_v3_payload_from_connections(econ, dcon, entries_db_name="cluster.db")
            dt_ids2 = {e["id"] for e in payload2["evolutionEdges"] if is_duty_transfer_id(e["id"])}
            self.assertIn(expected_dt, dt_ids2)
            self.assertIn(make_duty_transfer_id(3, 2, 4, 5), dt_ids2)
        finally:
            econ.close()
            dcon.close()

    def test_verify_claims_event_scope_and_change_judgments_align(self) -> None:
        con = sqlite3.connect(str(self.entries_db))
        con.row_factory = sqlite3.Row
        try:
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            _st, _rl, claims, _sd, _cd, _ch, _cn = collect_v3_verify_claims(
                con,
                1,
                entity_title="甲司",
                existing_tables=tables,
                normalize_match_text=lambda s: str(s or "").strip(),
                parse_citation_refs=lambda _c: [],
            )
            rel_claim = next(c for c in claims if c["claimId"] == "R1")
            self.assertEqual(rel_claim["changeReviewStatus"], "auto_v3")
            self.assertTrue(rel_claim["citations"])
            # R1 没有自有引文，回退自 Events#1，必须显式标注 scope="event"
            self.assertTrue(all(c["scope"] == "event" for c in rel_claim["citations"]))
            self.assertEqual(rel_claim["citations"][0]["entryTitle"], "甲司")
            self.assertEqual(rel_claim["citations"][0]["page"], 12)

            da3_claim = next(c for c in claims if c["claimId"] == "DA3")
            self.assertEqual(da3_claim["citations"][0]["scope"], "own")

            judgments = build_v3_entity_change_judgments(con, 1, tables)
            # 附属官职甲司使的 DA3 也应出现在 change_judgments 中
            self.assertIn("3", judgments["dutyAssignments"])

            ev_data = read_v3_evolution_evidence(con, {"orgs": [1, 2], "officials": [101], "links": [], "visibleRelations": []})
            expected_dt = make_duty_transfer_id(1, 1, 1, 2)
            ev_rel_ids = {r["id"] for r in ev_data["relations"]}
            self.assertIn(expected_dt, ev_rel_ids)
            self.assertIn(expected_dt, ev_data["citations"])
            self.assertEqual(ev_data["citations"][expected_dt][0]["scope"], "event")
            self.assertEqual(ev_data["citations"]["R1"][0]["scope"], "event")
        finally:
            con.close()

    def test_v3_revision_store_dfs_3_cycle_and_conflict_guard(self) -> None:
        store = V3RevisionStore(
            self.entries_db,
            revisions_db=self.dir / "rev.db",
            dict_db=self.dict_db,
        )
        con = sqlite3.connect(str(self.entries_db))
        t_990 = con.execute("SELECT id FROM TimeExpressions LIMIT 1").fetchone()[0]
        con.execute("INSERT INTO Relations(id, event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action) VALUES (10, 1, ?, 1, 2, '上下级机构', 'attach')", (t_990,))
        con.execute("INSERT INTO Relations(id, event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action) VALUES (11, 1, ?, 2, 3, '上下级机构', 'attach')", (t_990,))
        con.execute("INSERT INTO Relations(id, event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action) VALUES (12, 1, ?, 3, 1, '上下级机构', 'attach')", (t_990,))
        con.commit()
        with self.assertRaises(RevisionError) as ctx:
            store._verify_v3_invariants(con)
        self.assertEqual(ctx.exception.code, "HIERARCHY_CYCLE")
        con.close()

    def test_db_materializer_refuses_overwrite_without_flag(self) -> None:
        with self.assertRaises(FileExistsError):
            RouteAMaterializer(self.entries_db, {}, {})

    def test_v3_search_verify_entities_and_evidence_review_and_dict_fallback(self) -> None:
        from dictionary_entries import _resolve_target_dict_entry_ids
        from dictionary_verify import search_verify_entities
        from evidence_review import load_evidence

        def _connect(path: Path) -> sqlite3.Connection:
            c = sqlite3.connect(str(path))
            c.row_factory = sqlite3.Row
            return c

        # 1. search_verify_entities on pure V3 (both keyword and empty query)
        res_q = search_verify_entities(self.entries_db, connect_fn=_connect, query="甲司")
        self.assertGreaterEqual(len(res_q["items"]), 1)
        jia = next(it for it in res_q["items"] if it["id"] == 1)
        self.assertEqual(jia["timepointCount"], 3)
        res_all = search_verify_entities(self.entries_db, connect_fn=_connect, query="")
        self.assertEqual(len(res_all["items"]), 4)

        # 2. load_evidence on pure V3 EntityStates + Events citation
        ev = load_evidence(
            self.entries_db,
            2,
            1,
            dictionary_db_path=self.dict_db,
            dictionary_table="chapter1t12",
        )
        self.assertEqual(ev.timepoint_id, 2)
        self.assertEqual(ev.entity, "甲司")
        self.assertIn("甲司移交乙司财赋", ev.quotation)

        # 3. _resolve_target_dict_entry_ids fallback on V3 entity with NULL source_entry_id
        con = _connect(self.entries_db)
        try:
            con.execute("UPDATE Entities SET source_entry_id = NULL WHERE id = 1")
            ids = _resolve_target_dict_entry_ids(con, "Entities", 1)
            self.assertEqual(ids, [10])
            self.assertEqual(_resolve_target_dict_entry_ids(con, "Timepoints", 2), [10])
            self.assertEqual(_resolve_target_dict_entry_ids(con, "Relationships", 1), [10])
        finally:
            con.close()


if __name__ == "__main__":
    unittest.main()
