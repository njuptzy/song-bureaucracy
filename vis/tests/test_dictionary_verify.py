"""SVS 辞典多词条空间对读核验后端服务与 HTTP 契约单元测试（纯 V2 10 表临时 SQLite 库）。"""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.request
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from dictionary_entries import _build_record_sources
from dictionary_verify import (
    build_dictionary_verify_payload,
    build_entity_change_judgments,
    search_verify_entities,
)  # noqa: E402
import server  # noqa: E402


def _make_dbs(tmp_dir: Path) -> tuple[Path, Path, Path]:
    entries_db = tmp_dir / "entries.db"
    dict_db = tmp_dir / "dict.db"
    batch_json = tmp_dir / "batch.json"

    with closing(sqlite3.connect(entries_db)) as conn, conn:
        conn.executescript(
            """
            CREATE TABLE Entities (
                id INTEGER PRIMARY KEY,
                title TEXT NOT NULL,
                type TEXT NOT NULL,
                canonical_entity_id INTEGER,
                inst_category TEXT,
                identity_note TEXT,
                source_entry_id INTEGER
            );
            CREATE TABLE EntityAliases (
                id INTEGER PRIMARY KEY,
                entity_id INTEGER NOT NULL,
                alias TEXT NOT NULL,
                kind TEXT NOT NULL,
                period TEXT
            );
            CREATE TABLE Events (
                id INTEGER PRIMARY KEY,
                raw_time TEXT NOT NULL,
                summary TEXT NOT NULL,
                participants_json TEXT NOT NULL DEFAULT '[]'
            );
            CREATE TABLE Timepoints (
                id INTEGER PRIMARY KEY,
                entity_id INTEGER NOT NULL,
                event_id INTEGER,
                raw_time TEXT NOT NULL,
                summary TEXT NOT NULL,
                lifecycle_effect TEXT NOT NULL DEFAULT 'attest',
                duty_state TEXT,
                office_role TEXT,
                personnel_track TEXT,
                grade TEXT,
                appointment_note TEXT
            );
            CREATE TABLE NormalizedTimes (
                timepoint_id INTEGER PRIMARY KEY,
                time_type TEXT NOT NULL,
                year_start INTEGER,
                year_end INTEGER,
                month INTEGER,
                day INTEGER,
                is_leap_month INTEGER NOT NULL DEFAULT 0,
                end_month INTEGER,
                end_day INTEGER,
                end_is_leap_month INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER,
                parse_note TEXT
            );
            CREATE TABLE Relationships (
                id INTEGER PRIMARY KEY,
                event_id INTEGER,
                subject_tp_id INTEGER NOT NULL,
                object_tp_id INTEGER NOT NULL,
                relation_type TEXT NOT NULL,
                edge_action TEXT NOT NULL DEFAULT 'attest',
                control_mode TEXT,
                staff_role TEXT,
                quota_min INTEGER,
                quota_max INTEGER,
                quota_text TEXT,
                quota_scope TEXT
            );
            CREATE TABLE AtomicOperations (
                id INTEGER PRIMARY KEY,
                event_id INTEGER NOT NULL,
                timepoint_id INTEGER,
                relation_id INTEGER,
                axis TEXT NOT NULL,
                op TEXT NOT NULL,
                edge_kind TEXT,
                subtype_code INTEGER,
                subtype_label TEXT,
                source_ids_json TEXT NOT NULL DEFAULT '[]',
                target_ids_json TEXT NOT NULL DEFAULT '[]',
                payload_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE Citations (
                id INTEGER PRIMARY KEY,
                target_table TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                dict_entry_id INTEGER NOT NULL,
                citation TEXT NOT NULL,
                quotation TEXT NOT NULL,
                source_doc_id TEXT
            );
            CREATE TABLE DataConflicts (
                id INTEGER PRIMARY KEY,
                entity_id INTEGER,
                timepoint_id INTEGER,
                relation_id INTEGER,
                conflict_type TEXT NOT NULL,
                summary TEXT NOT NULL,
                sources_json TEXT NOT NULL DEFAULT '[]',
                resolution_status TEXT NOT NULL DEFAULT 'open'
            );
            """
        )
        conn.executemany(
            "INSERT INTO Entities VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (173, "太常礼院", "机构", 173, "中央机构", None, 1),
                (170, "太常寺", "机构", 170, "中央机构", None, 2),
                (175, "判太常礼院", "官职", 175, None, None, None),
            ],
        )
        conn.execute("INSERT INTO EntityAliases VALUES (1, 173, '礼院', '简称', NULL)")
        conn.execute("INSERT INTO Events VALUES (10, '北宋元丰五年五月', '罢太常礼院归太常寺', '[173, 170]')")
        conn.executemany(
            "INSERT INTO Timepoints VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (357, 173, None, "宋初", "沿置太常礼院", "attest", "full", None, None, None, None),
                (360, 173, 10, "北宋元丰五年五月", "罢礼院，职事归太常寺", "deactivate", None, None, None, None, None),
                (361, 170, 10, "北宋元丰五年五月", "太常寺承接太常礼院职事", "attest", "full", None, None, None, None),
                (362, 175, None, "宋前期", "主判太常礼院", "attest", None, "差遣", "文官", None, None),
            ],
        )
        conn.executemany(
            "INSERT INTO NormalizedTimes VALUES (?, ?, ?, ?, NULL, NULL, 0, NULL, NULL, 0, ?, ?)",
            [
                (357, "bounded", 960, 997, 96000000, None),
                (360, "exact", 1082, 1082, 108201000, None),
                (361, "exact", 1082, 1082, 108201000, None),
                (362, "bounded", 960, 1081, 96000001, None),
            ],
        )
        conn.executemany(
            "INSERT INTO Relationships VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)",
            [
                (3603, 10, 360, 361, "前后演变", "evolve", None, None, None, None, None),
                (233, None, 357, 362, "编制隶属", "attest", "长官", 1, 1, "一员", "per_office"),
            ],
        )
        conn.executemany(
            "INSERT INTO AtomicOperations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (1, 10, 360, None, "A", "Remove", None, 2, "罢废", "[173]", "[]", "{}"),
                (2, 10, 360, 3603, "C", "Revoke", "E_D", 22, "机构职事移交", "[173]", "[50]", "{}"),
                (3, 10, 361, 3603, "C", "Assign", "E_D", 22, "机构职事移交", "[170]", "[50]", "{}"),
            ],
        )
        conn.executemany(
            "INSERT INTO Citations VALUES (?, ?, ?, ?, ?, ?, NULL)",
            [
                (1, "Timepoints", 357, 1, '《宋代官制辞典》第105页"太常礼院"条', "宋初沿置，名义隶太常寺而专达于上。"),
                (2, "Timepoints", 360, 1, '《宋代官制辞典》第105页"太常礼院"条', "元丰五年五月罢，职事归太常寺。"),
                (3, "Relationships", 3603, 2, '《宋代官制辞典》第297页"太常寺"条', "元丰五年五月罢太常礼院，职事悉归太常寺。"),
            ],
        )

    with closing(sqlite3.connect(dict_db)) as conn, conn:
        conn.execute(
            "CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)"
        )
        conn.executemany(
            "INSERT INTO chapter1t12 VALUES (?, ?, ?, ?, ?, ?)",
            [
                (
                    1, "太常礼院", "第二编/礼仪门", "105", "官司名。",
                    json.dumps({
                        "职源与沿革": "宋初沿置，名义隶太常寺而专达于上。熙宁三年归太常寺置局。元丰五年五月罢，职事归太常寺。参“礼仪院”条。",
                    }, ensure_ascii=False),
                ),
                (
                    2, "太常寺", "第五编/九寺门", "297", "九寺之首。",
                    json.dumps({
                        "职源与沿革": "康定元年十一月，太常寺收回礼院部分职事。元丰五年五月罢太常礼院，职事悉归太常寺。",
                    }, ensure_ascii=False),
                ),
                (
                    3, "礼仪院", "第二编/礼仪门", "106", "北宋前期置。天圣元年罢礼仪院，改同判太常礼院为同知院。", None,
                ),
                (
                    4, "审官西院", "第二编/铨选门", "112", "熙宁三年以太常礼院旧廨舍置审官西院。", None,
                ),
                (
                    5, "占位词条", "第二编/礼仪门", "113", "", json.dumps({"_placeholder": True}),
                ),
            ],
        )

    batch_json.write_text(
        json.dumps(
            {
                "timepoints": {},
                "relations": [
                    {
                        "id": 3603,
                        "source": 173, "target": 170, "sourcePoint": 360, "targetPoint": 361,
                        "sourceTime": "北宋元丰五年五月", "targetTime": "北宋元丰五年五月",
                        "actions": [{"type": "罢废", "reason": "元丰五年罢太常礼院。", "uncertain": None}],
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return entries_db, dict_db, batch_json


class DictionaryVerifyTest(unittest.TestCase):
    def test_current_views_ignore_matching_legacy_cache_and_keep_evidence_and_atomic_ops(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            entries_db, dict_db, cache = _make_dbs(root)
            archive = root / "vis/frontend/src/institution_evolution/batch_change_judgments.json"
            archive.parent.mkdir(parents=True)
            cache.rename(archive)
            with patch.multiple(server, REPO_ROOT=root, ENTRIES_DB=entries_db, DICT_DB=dict_db), \
                 patch.object(server, "_current_draft_preview", return_value=None):
                payload = server.build_dictionary_verify(173)
                judgments = server.build_change_judgments_for_entity(173)
            claim = next(c for c in payload["claims"] if c["claimId"] == "R3603")
            self.assertEqual(claim["modelReasons"], [])
            self.assertEqual(claim["citations"][0]["quotation"], "元丰五年五月罢太常礼院，职事悉归太常寺。")
            self.assertEqual(judgments["relations"]["3603"]["actions"], [])
            self.assertTrue(judgments["relations"]["3603"]["atomicOps"])

    def test_changed_evidence_does_not_return_old_model_notes_but_preserves_v2_atomic_ops(self):
        with tempfile.TemporaryDirectory() as tmp:
            entries_db, dict_db, cache = _make_dbs(Path(tmp))
            kwargs = dict(connect_fn=server._connect, entries_db=entries_db, batch_judgments_path=cache)
            before_rel = build_entity_change_judgments(173, **kwargs)["relations"]["3603"]
            self.assertEqual(before_rel["actions"][0]["reason"], "元丰五年罢太常礼院。")
            self.assertTrue(len(before_rel["atomicOps"]) >= 1)

            with closing(sqlite3.connect(entries_db)) as connection, connection:
                connection.execute("UPDATE Timepoints SET raw_time = '元祐元年' WHERE id = 361")
            after_rel = build_entity_change_judgments(173, **kwargs)["relations"]["3603"]
            self.assertEqual(after_rel["actions"], [])
            self.assertTrue(len(after_rel["atomicOps"]) >= 1)

            payload = build_dictionary_verify_payload(
                173, connect_fn=server._connect, entries_db=entries_db, dict_db=dict_db, batch_json_path=cache,
            )
            row = next(row for row in payload["claims"] if row["claimId"] == "R3603")
            self.assertEqual(row["modelReasons"], [])

    def test_four_tier_recall_provenance_and_source_entry_priority(self):
        with tempfile.TemporaryDirectory() as tmp:
            entries_db, dict_db, batch_json = _make_dbs(Path(tmp))
            payload = build_dictionary_verify_payload(
                173,
                connect_fn=lambda p: sqlite3.connect(f"file:{p}?mode=ro", uri=True),
                entries_db=entries_db,
                dict_db=dict_db,
                batch_json_path=batch_json,
            )

            self.assertEqual(payload["entity"]["title"], "太常礼院")
            self.assertEqual(payload["summary"]["timepointCount"], 2)
            self.assertEqual(payload["summary"]["relationshipCount"], 2)

            tiers = {doc["title"]: doc["tier"] for doc in payload["documents"]}
            self.assertEqual(tiers["太常礼院"], "primary")
            self.assertEqual(tiers["太常寺"], "evidence")
            self.assertEqual(tiers["礼仪院"], "cross_ref")
            self.assertEqual(tiers["审官西院"], "mention")
            self.assertNotIn("占位词条", tiers)

            primary_doc = next(d for d in payload["documents"] if d["title"] == "太常礼院")
            self.assertIn("T357", primary_doc["linkedClaimIds"])
            self.assertIn("T360", primary_doc["linkedClaimIds"])
            t357 = next(c for c in payload["claims"] if c["claimId"] == "T357")
            self.assertEqual(t357["linkedDocIds"], ["太常礼院|105"])

            # Entities.source_entry_id=1 must take Priority 1 without unioning Timepoint citations
            with closing(sqlite3.connect(entries_db)) as ec, closing(sqlite3.connect(dict_db)) as dc:
                ec.row_factory = sqlite3.Row
                dc.row_factory = sqlite3.Row
                ent_sources = _build_record_sources(ec, dc, "Entities", 173)
                self.assertEqual([s["dictEntryId"] for s in ent_sources], [1])
                rel_sources = _build_record_sources(ec, dc, "Relationships", 3603)
                self.assertEqual([s["dictEntryId"] for s in rel_sources], [2])

            taichangsi = next(d for d in payload["documents"] if d["title"] == "太常寺")
            self.assertIn("R3603", taichangsi["linkedClaimIds"])
            unlinked = [s for s in taichangsi["segments"] if s["unlinkedMention"]]
            self.assertTrue(any("康定元年" in s["text"] for s in unlinked))

            r3603 = next(c for c in payload["claims"] if c["claimId"] == "R3603")
            self.assertEqual(r3603["modelReasons"], ["元丰五年罢太常礼院。"])
            self.assertEqual(r3603["relationSubtype"], "职掌·移交")

    def test_search_verify_entities(self):
        with tempfile.TemporaryDirectory() as tmp:
            entries_db, _, _ = _make_dbs(Path(tmp))
            res = search_verify_entities(
                entries_db,
                connect_fn=lambda p: sqlite3.connect(f"file:{p}?mode=ro", uri=True),
                query="礼院",
            )
            titles = [item["title"] for item in res["items"]]
            self.assertIn("太常礼院", titles)
            self.assertEqual(titles[0], "太常礼院")

    def test_http_endpoints_return_verify_payload_and_search(self):
        with tempfile.TemporaryDirectory() as tmp:
            entries_db, dict_db, _ = _make_dbs(Path(tmp))
            old_entries, old_dict = server.ENTRIES_DB, server.DICT_DB
            server.ENTRIES_DB, server.DICT_DB = entries_db, dict_db
            httpd = server.BoundedThreadingHTTPServer(("127.0.0.1", 0), server.make_handler_class(server))
            port = httpd.server_address[1]
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            preview_mock = patch.object(server, "_current_draft_preview", return_value=None)
            preview_mock.start()
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/dictionary/verify/173") as resp:
                    self.assertEqual(resp.status, 200)
                    data = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(data["entity"]["title"], "太常礼院")
                    self.assertGreaterEqual(len(data["documents"]), 4)
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/dictionary/verify/search?q=%E5%A4%AA%E5%B8%B8") as resp:
                    self.assertEqual(resp.status, 200)
                    sdata = json.loads(resp.read().decode("utf-8"))
                    self.assertGreaterEqual(len(sdata["items"]), 2)
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/change-judgments/entity/173") as resp:
                    self.assertEqual(resp.status, 200)
                    jdata = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(jdata["entityId"], 173)
                    self.assertIn("timepoints", jdata)
                    self.assertIn("relations", jdata)
            finally:
                httpd.shutdown()
                httpd.server_close()
                preview_mock.stop()
                server.ENTRIES_DB, server.DICT_DB = old_entries, old_dict


if __name__ == "__main__":
    unittest.main()
