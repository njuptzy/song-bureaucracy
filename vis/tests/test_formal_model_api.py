"""Unit tests for P5 formal model read-only APIs and backward-compatible degradation."""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.request import urlopen

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "vis/backend"
for p in (str(REPO_ROOT), str(BACKEND_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import dictionary_verify as DV  # noqa: E402
import formal_model_api as FMA  # noqa: E402
import http_server as HS  # noqa: E402
import payload_builder as PB  # noqa: E402


def _make_formal_test_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE Entities (
            id INTEGER PRIMARY KEY, title TEXT, type TEXT, quotation TEXT,
            canonical_entity_id INTEGER, identity_note TEXT
        );
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT,
            event_type TEXT, lifecycle_effect TEXT, duty_state TEXT,
            change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER, relation_type TEXT,
            relation_subtype TEXT, change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY, target_table TEXT, target_id INTEGER,
            citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER
        );
        CREATE TABLE NormalizedTimes (timepoint_id INTEGER PRIMARY KEY, time_type TEXT, year_start INTEGER);
        CREATE TABLE Duties (
            id INTEGER PRIMARY KEY, canonical_name TEXT NOT NULL, category TEXT,
            description TEXT, parent_duty_id INTEGER, notes TEXT, created_at TEXT, updated_at TEXT
        );
        CREATE TABLE DutyAssignments (
            id INTEGER PRIMARY KEY, duty_id INTEGER NOT NULL, holder_timepoint_id INTEGER,
            holder_entity_id INTEGER NOT NULL, holder_type TEXT NOT NULL, edge_action TEXT NOT NULL,
            is_shared INTEGER NOT NULL DEFAULT 0, scope_note TEXT, evidence_precision TEXT,
            citation_id INTEGER, created_at TEXT
        );
        CREATE TABLE DutyEvolutions (
            id INTEGER PRIMARY KEY, source_duty_id INTEGER NOT NULL, target_duty_id INTEGER NOT NULL,
            timepoint_id INTEGER, op_type TEXT NOT NULL, citation_id INTEGER, created_at TEXT
        );
        CREATE TABLE AtomicOperations (
            id INTEGER PRIMARY KEY, timepoint_id INTEGER, relation_id INTEGER,
            axis TEXT NOT NULL, op TEXT NOT NULL, edge_kind TEXT, subtype_code INTEGER,
            subtype_label TEXT, source_ids_json TEXT, target_ids_json TEXT, payload_json TEXT,
            evidence_precision TEXT, source_run TEXT, review_status TEXT, created_at TEXT
        );
        CREATE TABLE DataConflicts (
            id INTEGER PRIMARY KEY, entity_id INTEGER, timepoint_id INTEGER, relation_id INTEGER,
            conflict_type TEXT NOT NULL, summary TEXT NOT NULL, sources_json TEXT,
            resolution_status TEXT NOT NULL, created_at TEXT, updated_at TEXT
        );

        INSERT INTO Entities VALUES (1, '御药院', '机构', '', 1, NULL);
        INSERT INTO Entities VALUES (2, '内药局', '机构', '', 1, NULL);
        INSERT INTO Entities VALUES (3, '尚药局', '机构', '', 3, NULL);

        INSERT INTO Timepoints VALUES (101, 1, '北宋崇宁二年五月九日', '供御汤药划归尚药局并改名内药局', 'rename', 'attest', '', '改名与改置', '改名', '已归类');
        INSERT INTO Timepoints VALUES (102, 3, '北宋崇宁二年五月九日', '接收御药院供御汤药事', 'duty_transfer', 'attest', '', '职责与职掌变化', '机构职事移交与共掌', '已归类');
        INSERT INTO Timepoints VALUES (103, 2, '北宋崇宁二年五月九日', '由御药院改名', 'rename', 'activate', '', '改名与改置', '改名', '已归类');

        INSERT INTO Relationships VALUES (201, 101, 103, '前后演变', '演变·改称', '改名与改置', '改名', '已归类');
        INSERT INTO Citations VALUES (301, 'Timepoints', 101, '《宋代官制辞典》第293页', '因御药院供御汤药事划归尚药局', '', 0);
        INSERT INTO NormalizedTimes VALUES (101, 'exact', 1103);
        INSERT INTO NormalizedTimes VALUES (102, 'exact', 1103);
        INSERT INTO NormalizedTimes VALUES (103, 'exact', 1103);

        INSERT INTO Duties VALUES (10, '供御汤药', '宫禁供奉', '合和供奉御药', NULL, 'provenance=c1:D1', '2026-12-02', '2026-12-02');
        INSERT INTO Duties VALUES (11, '生药配制', '宫禁供奉', '配制生药', 10, 'provenance=c1:D2', '2026-12-02', '2026-12-02');
        INSERT INTO DutyAssignments VALUES (1, 10, 101, 1, 'institution', 'revoke', 0, '转出', 'exact', 301, '2026-12-02');
        INSERT INTO DutyAssignments VALUES (2, 10, 102, 3, 'institution', 'assign', 1, '接收并共掌', 'exact', 301, '2026-12-02');
        INSERT INTO DutyEvolutions VALUES (1, 10, 11, 101, 'split', 301, '2026-12-02');

        INSERT INTO AtomicOperations VALUES (1, 101, NULL, 'D', 'Rename', NULL, 29, '机构改名', '["御药院"]', '["内药局"]', '{}', 'exact', 'atomic-4axis-v2.5:tp', '已归类', '2026-12-02');
        INSERT INTO AtomicOperations VALUES (2, NULL, 201, 'D', 'Rename', NULL, 29, '机构改名', '["御药院"]', '["内药局"]', '{}', 'exact', 'atomic-4axis-v2.5:rel', '已归类', '2026-12-02');
        INSERT INTO DataConflicts VALUES (1, 1, 101, 201, 'dictionary_conflict', '测试辞典冲突', '[]', 'open', '2026-12-02', '2026-12-02');
    """)
    conn.commit()
    conn.close()


def _make_minimal_dict_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.execute('CREATE TABLE chapter1t12 (title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)')
    conn.execute('INSERT INTO chapter1t12 VALUES ("御药院", "内侍门", "293", "御药院正文", "{}")')
    conn.commit()
    conn.close()


class TestFormalModelAPI(unittest.TestCase):
    def test_entity_profile_and_formal_queries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "entries.db"
            ddb = Path(tmp) / "dict.db"
            _make_formal_test_db(db)
            _make_minimal_dict_db(ddb)

            # 1. /api/details/entity/<id> embeds dutyFlows, canonicalSiblings, conflicts
            details = PB.build_entity_details_from_dbs(1, entries_db=db, dict_db=ddb)
            prof = details["entityProfiles"]["1"]
            self.assertEqual(len(prof["dutyFlows"]), 1)
            self.assertEqual(prof["dutyFlows"][0]["canonicalName"], "供御汤药")
            self.assertEqual(len(prof["dutyFlows"][0]["flow"]), 2)
            self.assertEqual(prof["dutyFlows"][0]["evolutions"][0]["opType"], "split")
            self.assertEqual([s["title"] for s in prof["canonicalSiblings"]], ["内药局"])
            self.assertEqual(len(prof["conflicts"]), 1)

            # 2. /api/change-judgments/entity/<id> includes AtomicOperations without needing old JSON
            judgments = DV.build_entity_change_judgments(1, connect_fn=PB._connect, entries_db=db, batch_judgments_path=None)
            self.assertIn("101", judgments["timepoints"])
            self.assertEqual(judgments["timepoints"]["101"]["atomicOps"][0]["subtypeLabel"], "机构改名")
            self.assertIn("201", judgments["relations"])
            self.assertEqual(judgments["relations"]["201"]["atomicOps"][0]["subtypeCode"], 29)

            # 3. Direct search & duty detail & conflicts APIs
            search = FMA.search_duties(db, query="尚药局", connect_fn=PB._connect)
            self.assertEqual(search["total"], 1)
            self.assertEqual(search["items"][0]["canonicalName"], "供御汤药")

            duty_det = FMA.build_duty_detail(db, 10, connect_fn=PB._connect)
            self.assertEqual(duty_det["childDuties"][0]["canonicalName"], "生药配制")
            self.assertEqual(len(duty_det["flow"]), 2)

            conflicts = FMA.list_data_conflicts(db, entity_id=1, connect_fn=PB._connect)
            self.assertEqual(conflicts["total"], 1)

    def test_legacy_db_gracefully_degrades(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "legacy.db"
            conn = sqlite3.connect(db)
            conn.executescript("""
                CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT);
                CREATE TABLE Timepoints (id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT, event_type TEXT);
                CREATE TABLE Relationships (id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER, relation_type TEXT);
                INSERT INTO Entities VALUES (1, '旧机构', '机构');
            """)
            conn.commit()
            conn.close()

            res = FMA.build_entity_duty_flows(db, 1, connect_fn=PB._connect)
            self.assertEqual(res["duties"], [])
            self.assertEqual(res["canonicalSiblings"], [])
            self.assertEqual(res["conflicts"], [])
            self.assertEqual(FMA.search_duties(db, connect_fn=PB._connect)["total"], 0)
            self.assertEqual(FMA.list_data_conflicts(db, connect_fn=PB._connect)["total"], 0)

    def test_http_routes_return_200_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "entries.db"
            _make_formal_test_db(db)

            class _StubRuntime:
                SOURCE_LINKS_DB = None
                REPO_ROOT = REPO_ROOT
                DESIGN_HIERARCHY_SVG = Path("h.svg")
                DESIGN_COMPOSITION_SVG = Path("c.svg")
                DESIGN_TIMELINE_SVG = Path("t.svg")
                DESIGN_FZQING_FONT = Path("f.ttf")
                DESIGN_ADOBE_SONG_FONT = Path("a.otf")
                def build_formal_entity_duties(self, eid):
                    return FMA.build_entity_duty_flows(db, eid, connect_fn=PB._connect)
                def search_formal_duties(self, q="", category="", limit=40):
                    return FMA.search_duties(db, query=q, category=category, limit=limit, connect_fn=PB._connect)
                def build_formal_duty_detail(self, did):
                    return FMA.build_duty_detail(db, did, connect_fn=PB._connect)
                def list_formal_conflicts(self, entity_id=None, status=""):
                    return FMA.list_data_conflicts(db, entity_id=entity_id, status=status, connect_fn=PB._connect)

            server = HS.BoundedThreadingHTTPServer(("127.0.0.1", 0), HS.make_handler_class(_StubRuntime()))
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                for path in (
                    "/api/formal/entity/1/duties",
                    "/api/formal/duties?q=%E4%BE%9B%E5%BE%A1",
                    "/api/formal/duties/10",
                    "/api/formal/conflicts?entity_id=1",
                ):
                    with urlopen(f"http://127.0.0.1:{port}{path}") as resp:
                        self.assertEqual(resp.status, 200)
                        payload = json.loads(resp.read().decode("utf-8"))
                        self.assertIsInstance(payload, dict)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
