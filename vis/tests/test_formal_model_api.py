"""Unit tests for V2 formal model read-only APIs (`Duties` / `DutyAssignments` / `DutyEvolutions` / `AtomicOperations` / `DataConflicts`)."""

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
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL,
            canonical_entity_id INTEGER, inst_category TEXT, identity_note TEXT, source_entry_id INTEGER
        );
        CREATE TABLE Events (
            id INTEGER PRIMARY KEY, raw_time TEXT NOT NULL, summary TEXT NOT NULL, participants_json TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL, event_id INTEGER,
            raw_time TEXT NOT NULL, summary TEXT NOT NULL, lifecycle_effect TEXT NOT NULL DEFAULT 'attest',
            duty_state TEXT, office_role TEXT, personnel_track TEXT, grade TEXT, appointment_note TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY, event_id INTEGER, subject_tp_id INTEGER NOT NULL, object_tp_id INTEGER NOT NULL,
            relation_type TEXT NOT NULL, edge_action TEXT NOT NULL DEFAULT 'evolve',
            control_mode TEXT, staff_role TEXT, quota_min INTEGER, quota_max INTEGER, quota_text TEXT, quota_scope TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY, target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
            dict_entry_id INTEGER NOT NULL, citation TEXT NOT NULL, quotation TEXT NOT NULL, source_doc_id TEXT
        );
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY, time_type TEXT NOT NULL,
            year_start INTEGER, year_end INTEGER, month INTEGER, day INTEGER, is_leap_month INTEGER DEFAULT 0,
            end_month INTEGER, end_day INTEGER, end_is_leap_month INTEGER DEFAULT 0, sort_order INTEGER, parse_note TEXT
        );
        CREATE TABLE Duties (
            id INTEGER PRIMARY KEY, canonical_name TEXT NOT NULL, category TEXT NOT NULL,
            description TEXT, parent_duty_id INTEGER
        );
        CREATE TABLE DutyAssignments (
            id INTEGER PRIMARY KEY, event_id INTEGER, duty_id INTEGER NOT NULL, timepoint_id INTEGER,
            entity_id INTEGER NOT NULL, action TEXT NOT NULL, is_shared INTEGER NOT NULL DEFAULT 0, scope_note TEXT
        );
        CREATE TABLE DutyEvolutions (
            id INTEGER PRIMARY KEY, event_id INTEGER, source_duty_id INTEGER NOT NULL, target_duty_id INTEGER NOT NULL,
            timepoint_id INTEGER, op_type TEXT NOT NULL
        );
        CREATE TABLE AtomicOperations (
            id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL, timepoint_id INTEGER, relation_id INTEGER,
            axis TEXT NOT NULL, op TEXT NOT NULL, edge_kind TEXT, subtype_code INTEGER,
            subtype_label TEXT, source_ids_json TEXT NOT NULL, target_ids_json TEXT NOT NULL, payload_json TEXT NOT NULL
        );
        CREATE TABLE DataConflicts (
            id INTEGER PRIMARY KEY, entity_id INTEGER, timepoint_id INTEGER, relation_id INTEGER,
            conflict_type TEXT NOT NULL, summary TEXT NOT NULL, sources_json TEXT NOT NULL DEFAULT '[]',
            resolution_status TEXT NOT NULL
        );

        INSERT INTO Entities VALUES (1, '御药院', '机构', 1, '内廷机构', NULL, 293);
        INSERT INTO Entities VALUES (2, '内药局', '机构', 1, '内廷机构', NULL, 293);
        INSERT INTO Entities VALUES (3, '尚药局', '机构', 3, '中央机构', NULL, 294);
        INSERT INTO Entities VALUES (4, '御药院使', '官职', 1, NULL, NULL, 293);

        INSERT INTO Events VALUES (50, '北宋崇宁二年五月九日', '供御汤药划归尚药局并改名内药局', '[1, 2, 3]');

        INSERT INTO Timepoints VALUES (101, 1, 50, '北宋崇宁二年五月九日', '供御汤药划归尚药局并改名内药局', 'attest', NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (102, 3, 50, '北宋崇宁二年五月九日', '接收御药院供御汤药事', 'attest', NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Timepoints VALUES (103, 2, 50, '北宋崇宁二年五月九日', '由御药院改名', 'activate', NULL, NULL, NULL, NULL, NULL);

        INSERT INTO Relationships VALUES (201, 50, 101, 103, '前后演变', 'evolve', NULL, NULL, NULL, NULL, NULL, NULL);
        INSERT INTO Citations VALUES (301, 'Timepoints', 101, 293, '《宋代官制辞典》第293页', '因御药院供御汤药事划归尚药局', NULL);
        INSERT INTO Citations VALUES (302, 'DutyAssignments', 1, 293, '《宋代官制辞典》第293页', '因御药院供御汤药事划归尚药局', NULL);
        INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, sort_order) VALUES (101, 'exact', 1103, 1103, 11030509);
        INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, sort_order) VALUES (102, 'exact', 1103, 1103, 11030509);
        INSERT INTO NormalizedTimes (timepoint_id, time_type, year_start, year_end, sort_order) VALUES (103, 'exact', 1103, 1103, 11030509);

        INSERT INTO Duties VALUES (10, '供御汤药', '宫禁供奉', '合和供奉御药', NULL);
        INSERT INTO Duties VALUES (11, '生药配制', '宫禁供奉', '配制生药', 10);
        INSERT INTO DutyAssignments VALUES (1, 50, 10, 101, 1, 'revoke', 0, '转出');
        INSERT INTO DutyAssignments VALUES (2, 50, 10, 102, 3, 'assign', 1, '接收并共掌');
        INSERT INTO DutyEvolutions VALUES (1, 50, 10, 11, 101, 'split');

        INSERT INTO AtomicOperations VALUES (1, 50, 101, NULL, 'D', 'Rename', 'E_T', 29, '机构改名', '[1]', '[2]', '{}');
        INSERT INTO AtomicOperations VALUES (2, 50, NULL, 201, 'D', 'Rename', 'E_T', 29, '机构改名', '[1]', '[2]', '{}');
        INSERT INTO DataConflicts VALUES (1, 1, 101, 201, 'fact_conflict', '测试辞典冲突', '[]', 'open');
        INSERT INTO DataConflicts VALUES (2, NULL, NULL, NULL, 'date_conflict', '来源词条反解冲突', '{"entities": ["尚药局"], "entry_ids": [294]}', 'coexist');
    """)
    conn.commit()
    conn.close()


def _make_minimal_dict_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.execute('CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)')
    conn.execute('INSERT INTO chapter1t12 VALUES (293, "御药院", "第一编/内侍门", "293", "御药院正文", "{}")')
    conn.execute('INSERT INTO chapter1t12 VALUES (294, "尚药局", "第五编/九寺门", "294", "尚药局正文", "{}")')
    conn.commit()
    conn.close()


class TestFormalModelAPI(unittest.TestCase):
    def test_local_identity_uses_its_entry_even_with_an_existing_headword(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "entries.db"
            ddb = Path(tmp) / "dict.db"
            _make_formal_test_db(db)
            _make_minimal_dict_db(ddb)
            old = PB.build_entity_details_from_dbs(1, entries_db=db, dict_db=ddb)
            self.assertNotIn("identityStatus", old["entityProfiles"]["1"])
            conn = sqlite3.connect(db)
            try:
                conn.executescript("""
                    ALTER TABLE Entities ADD COLUMN identity_status TEXT DEFAULT 'global';
                    INSERT INTO Entities VALUES (5, '御药院', '机构', NULL, '中央机构', '见尚药局条', 294, 'local');
                    INSERT INTO Entities VALUES (6, '检校', '官职', NULL, NULL, '见御药院条', 293, 'local');
                    INSERT INTO Entities VALUES (7, '未定门类', '机构', NULL, NULL, '见未分类条', 295, 'local');
                    INSERT INTO DataConflicts VALUES (3, NULL, NULL, NULL, 'fact_conflict', '同名待核',
                        '{"entities":["御药院"]}', 'open');
                    INSERT INTO DataConflicts VALUES (4, 5, NULL, NULL, 'fact_conflict', '局部实体待核', '[]', 'open');
                """)
            finally:
                conn.close()
            payload = PB.build_payload_from_dbs(entries_db=db, dict_db=ddb, include_details=False)
            entities = {r["id"]: r for r in payload["entities"]}
            self.assertEqual(entities[1]["identityStatus"], "global")
            self.assertEqual(entities[7]["category"], "门类待核")
            self.assertIn(7, payload["meta"]["categoryUnresolvedIds"])
            self.assertEqual(entities[1]["title"], entities[5]["title"])
            local = FMA.list_data_conflicts(db, entity_id=5, connect_fn=PB._connect)
            self.assertEqual([c["summary"] for c in local["items"]], ["局部实体待核"])
            for eid, entry, title in ((5, 294, "尚药局"), (6, 293, "御药院")):
                details = PB.build_entity_details_from_dbs(eid, entries_db=db, dict_db=ddb)
                brief = PB.build_entity_dictionary_bundle_from_dbs(eid, entries_db=db, dict_db=ddb)
                for item in (entities[eid], details["entityProfiles"][str(eid)]):
                    self.assertEqual(item["identityStatus"], "local")
                    self.assertEqual(item["sourceEntryId"], entry)
                    self.assertEqual(item["identityNote"], f"见{title}条")
                for item in (details, brief):
                    self.assertEqual(item["dictionary"], {})
                    record, = item["entityDictionarySources"][str(eid)]
                    self.assertEqual(record["dictEntryId"], entry)
                    self.assertEqual(record["entries"][0]["title"], title)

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
            self.assertIn("内药局", [s["title"] for s in prof["canonicalSiblings"]])
            self.assertEqual(len(prof["conflicts"]), 1)

            # 2. /api/change-judgments/entity/<id> includes V2 AtomicOperations
            judgments = DV.build_entity_change_judgments(1, connect_fn=PB._connect, entries_db=db, batch_judgments_path=None)
            self.assertIn("101", judgments["timepoints"])
            self.assertEqual(judgments["timepoints"]["101"]["atomicOps"][0]["subtypeLabel"], "机构改名")
            self.assertIn("201", judgments["relations"])
            self.assertEqual(judgments["relations"]["201"]["atomicOps"][0]["subtypeCode"], 29)

            # 3. Direct search & duty detail & conflicts APIs (including entity_id IS NULL resolution!)
            search = FMA.search_duties(db, query="尚药局", connect_fn=PB._connect)
            self.assertEqual(search["total"], 1)
            self.assertEqual(search["items"][0]["canonicalName"], "供御汤药")

            duty_det = FMA.build_duty_detail(db, 10, connect_fn=PB._connect)
            self.assertEqual(duty_det["childDuties"][0]["canonicalName"], "生药配制")
            self.assertEqual(len(duty_det["flow"]), 2)

            conflicts_1 = FMA.list_data_conflicts(db, entity_id=1, connect_fn=PB._connect)
            self.assertEqual(conflicts_1["total"], 1)
            conflicts_3 = FMA.list_data_conflicts(db, entity_id=3, connect_fn=PB._connect)
            self.assertEqual(conflicts_3["total"], 1)
            self.assertEqual(conflicts_3["items"][0]["entityId"], 3)

    def test_legacy_db_gracefully_degrades(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "legacy.db"
            conn = sqlite3.connect(db)
            conn.executescript("""
                CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT, type TEXT);
                CREATE TABLE Timepoints (id INTEGER PRIMARY KEY, entity_id INTEGER, raw_time TEXT, summary TEXT);
                CREATE TABLE Relationships (id INTEGER PRIMARY KEY, subject_tp_id INTEGER, object_tp_id INTEGER, relation_type TEXT);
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
