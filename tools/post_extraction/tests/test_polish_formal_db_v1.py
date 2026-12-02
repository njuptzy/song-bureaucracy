"""Offline unit tests for polish_formal_db_v1.py (0 writes to formal DB)."""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import polish_formal_db_v1 as POL  # noqa: E402


def _make_polish_fixture(work_db: Path, bak_db: Path, sdb: Path) -> None:
    conn = sqlite3.connect(work_db)
    conn.executescript("""
        CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT, quotation TEXT, canonical_entity_id INTEGER, identity_note TEXT);
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
            event_type TEXT, lifecycle_effect TEXT, duty_state TEXT,
            change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER, relation_type TEXT,
            relation_subtype TEXT, edge_action TEXT, change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER,
            citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER, source_tier TEXT, source_doc_id TEXT
        );
        CREATE TABLE NormalizedTimes (timepoint_id INTEGER PRIMARY KEY, time_type TEXT, year_start INTEGER);
        CREATE TABLE TimepointFacts (id INTEGER PRIMARY KEY, timepoint_id INTEGER, fact_type TEXT, content TEXT);
        CREATE TABLE BuildRecords (id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER, source_entry TEXT, source_page TEXT);
        CREATE TABLE TimelineEvents (
            id INTEGER PRIMARY KEY, source_key TEXT, entity_id INTEGER, relation_type TEXT,
            event_type TEXT, field_overrides TEXT, active INTEGER
        );
        CREATE TABLE Duties (id INTEGER PRIMARY KEY AUTOINCREMENT, canonical_name TEXT, category TEXT, description TEXT, parent_duty_id INTEGER, notes TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE DutyAssignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, duty_id INTEGER, holder_timepoint_id INTEGER,
            holder_entity_id INTEGER, holder_type TEXT, edge_action TEXT, is_shared INTEGER,
            scope_note TEXT, evidence_precision TEXT, citation_id INTEGER, created_at TEXT
        );
        CREATE TABLE AtomicOperations (
            id INTEGER PRIMARY KEY AUTOINCREMENT, timepoint_id INTEGER, relation_id INTEGER,
            axis TEXT, op TEXT, edge_kind TEXT, subtype_code INTEGER, subtype_label TEXT,
            source_ids_json TEXT, target_ids_json TEXT, payload_json TEXT,
            evidence_precision TEXT, source_run TEXT, review_status TEXT, created_at TEXT
        );
        CREATE TABLE DataConflicts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, entity_id INTEGER, timepoint_id INTEGER, relation_id INTEGER,
            conflict_type TEXT, summary TEXT, sources_json TEXT, resolution_status TEXT, created_at TEXT, updated_at TEXT
        );

        INSERT INTO Entities VALUES (1, '比部司', '机构', '', 1, NULL);
        INSERT INTO Entities VALUES (2, '勾覆案', '机构', '', 2, NULL);
        INSERT INTO Entities VALUES (3, '漆作', '机构', '', 3, NULL);
        INSERT INTO Entities VALUES (4, '漆作', '机构', '', 4, NULL);

        INSERT INTO Timepoints VALUES (10, 1, '宋前期', '宋前期无职事', 'record', 'attest', 'none', '存废变化', '始置', '已归类');
        INSERT INTO Timepoints VALUES (11, 2, '北宋初', '置勾覆案', 'establish', 'activate', '', '存废变化', '始置', '已归类');
        INSERT INTO Timepoints VALUES (12, 3, '北宋', '东作坊漆作', 'record', 'attest', '', NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (13, 4, '北宋', '后苑作漆作', 'record', 'attest', '', NULL, NULL, NULL);

        INSERT INTO Relationships VALUES (100, 10, 11, '上下级机构', '', NULL, NULL, NULL, NULL);
        INSERT INTO Citations VALUES (201, 'Relationships', 999, '《宋会要·职官》2之26', '分案五', '', 0, 'primary_source', NULL);
        INSERT INTO Citations VALUES (202, 'TimepointFacts', 888, '《宋代官制辞典》第251页"比部司"条', '宋前期无职事（《宋史·职官志》2）', '', 0, 'dictionary', NULL);
        INSERT INTO NormalizedTimes VALUES (10, 'bounded', 960);
        INSERT INTO NormalizedTimes VALUES (11, 'exact', 960);
        INSERT INTO BuildRecords VALUES (1, 'Entities', 3, '东、西作坊五十一作', '404');
        INSERT INTO BuildRecords VALUES (2, 'Entities', 4, '后苑作', '74');

        INSERT INTO TimelineEvents VALUES (1, 'R999', 1, '编制隶属', 'observed', '{}', 1);
        INSERT INTO TimelineEvents VALUES (2, 'T11', 2, NULL, 'unclassified', '{}', 1);
        INSERT INTO TimelineEvents VALUES (3, 'T10', 1, NULL, 'unclassified', '{"event_type":"observed"}', 1);
    """)
    conn.commit()
    conn.close()

    bconn = sqlite3.connect(bak_db)
    bconn.execute("CREATE TABLE Relationships (id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER)")
    bconn.execute("INSERT INTO Relationships VALUES (999, 10, 11)")
    bconn.commit()
    bconn.close()

    sconn = sqlite3.connect(sdb)
    sconn.execute("CREATE TABLE documents (id TEXT PRIMARY KEY, book TEXT, chapter INTEGER)")
    sconn.execute("INSERT INTO documents VALUES ('doc_hy_2', 'huiyao', 2)")
    sconn.execute("INSERT INTO documents VALUES ('doc_ss_162', 'songshi', 162)")
    sconn.commit()
    sconn.close()


class TestPolishFormalDbV1(unittest.TestCase):
    def test_polish_all_tasks_and_idempotency(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            work_db, bak_db, sdb = td / "work.db", td / "bak.db", td / "src.db"
            _make_polish_fixture(work_db, bak_db, sdb)

            r1 = POL.run_polish(work_db, pre_p1_backup=bak_db, source_links_db=sdb)
            r2 = POL.run_polish(work_db, pre_p1_backup=bak_db, source_links_db=sdb)

            self.assertEqual(r1["verification"]["integrity_check"], ["ok"])
            self.assertEqual(r1["verification"]["orphan_relationship_citations"], 0)
            self.assertEqual(r1["verification"]["orphan_timepointfact_citations"], 0)
            self.assertEqual(r1["verification"]["null_relationship_edge_action"], 0)
            self.assertEqual(r1["verification"]["classified_inst_missing_atomic_ops"], 0)
            self.assertEqual(r1["verification"]["active_orphan_timeline_events"], 0)
            self.assertEqual(r1["verification"]["citations_with_source_doc_id"], 2)
            self.assertEqual(r1["verification"]["entities_with_identity_note"], 2)
            # 二次幂等
            self.assertEqual(r1["verification"]["atomic_operations_total"], r2["verification"]["atomic_operations_total"])

            conn = sqlite3.connect(work_db)
            # 确认 field_overrides 中的 event_type 未被覆盖
            te3 = conn.execute("SELECT event_type FROM TimelineEvents WHERE id=3").fetchone()[0]
            self.assertEqual(te3, "unclassified")
            te2 = conn.execute("SELECT event_type FROM TimelineEvents WHERE id=2").fetchone()[0]
            self.assertEqual(te2, "establish")
            te1 = conn.execute("SELECT active FROM TimelineEvents WHERE id=1").fetchone()[0]
            self.assertEqual(te1, 0)
            conn.close()


if __name__ == "__main__":
    unittest.main()
