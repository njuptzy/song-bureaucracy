import http.client
import importlib.util
import json
from contextlib import closing
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from http.server import ThreadingHTTPServer


import sys

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
SERVER_PATH = ROOT / "vis/backend/server.py"
SPEC = importlib.util.spec_from_file_location("server_contract", SERVER_PATH)
SERVER = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(SERVER)


from extraction_agent.v2_clean.schema_v2 import SCHEMA_V2_SQL


def make_connection() -> sqlite3.Connection:
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.executescript(SCHEMA_V2_SQL)
    connection.executemany(
        "INSERT INTO Entities(id, title, type, canonical_entity_id, inst_category) VALUES (?, ?, ?, ?, ?)",
        [
            (1, "甲", "机构", 1, "中央机构"),
            (2, "乙", "机构", 2, "中央机构"),
            (3, "丙", "机构", 3, "中央机构"),
        ],
    )
    connection.executemany(
        "INSERT INTO Timepoints(id, entity_id, raw_time, summary, lifecycle_effect) VALUES (?, ?, ?, ?, ?)",
        [
            (10, 1, "北宋太平兴国八年三月七日", "甲发生变化", "preserve"),
            (11, 1, "北宋淳化四年十月", "甲的后续状态", "preserve"),
            (20, 2, "北宋淳化五年十二月二十四日", "乙发生变化", "preserve"),
            (30, 3, "宋代（未载具体年月）", "丙发生变化", "preserve"),
        ],
    )
    return connection


def normalized_times(connection: sqlite3.Connection) -> dict[int, dict]:
    return {
        row["id"]: SERVER._normalized_time_payload(row["raw_time"])
        for row in connection.execute("SELECT id, raw_time FROM Timepoints")
    }


class ServerContractTest(unittest.TestCase):
    def test_composite_event_payload_is_cached_by_focus_year_and_detail_mode(self):
        previous_builder = SERVER.build_composite_events_payload
        previous_fingerprint = SERVER._database_fingerprint
        calls = []
        try:
            SERVER._cache.clear()
            SERVER._database_fingerprint = lambda: "stable-test-fingerprint"
            SERVER.build_composite_events_payload = lambda focus, year, details: (
                calls.append((focus, year, details))
                or {"focus": focus, "year": year, "details": details}
            )
            first = SERVER.get_composite_events_payload(1, 1050, True)
            second = SERVER.get_composite_events_payload(1, 1050, True)
            third = SERVER.get_composite_events_payload(1, 1051, True)
            self.assertEqual(first, second)
            self.assertNotEqual(second, third)
            self.assertEqual(calls, [(1, 1050, True), (1, 1051, True)])
        finally:
            SERVER.build_composite_events_payload = previous_builder
            SERVER._database_fingerprint = previous_fingerprint
            SERVER._cache.clear()

    def test_composite_events_endpoint_returns_three_bands(self):
        payload = {
            "entities": [
                {"id": 1, "title": "甲机构", "type": "机构"},
                {"id": 2, "title": "乙官职", "type": "官职"},
                {"id": 3, "title": "丙机构", "type": "机构"},
                {"id": 4, "title": "丁机构", "type": "机构"},
            ],
            "hierarchyEdges": [{
                "id": 40, "parent": 3, "child": 1,
                "periods": [{"start": 1040, "end": 1049}],
                "states": [{
                    "id": 40, "subject_timepoint_id": 30, "object_timepoint_id": 10,
                }],
            }, {
                "id": 41, "parent": 4, "child": 1,
                "periods": [{"start": 1050, "end": 1100}],
                "states": [{
                    "id": 41, "subject_timepoint_id": 40, "object_timepoint_id": 12,
                }],
            }],
            "staffEdges": [{
                "id": 20, "org": 1, "official": 2,
                "staff_quota": "二员", "staff_type": "官",
                "periods": [{"start": 1000, "end": 1100}],
                "states": [{
                    "id": 20, "subject_timepoint_id": 10, "object_timepoint_id": 20,
                }],
            }],
            "changeRelations": [{
                "id": 30, "relation_type": "职掌·移交",
                "display_relation_type": "职掌·移交",
                "source": 1, "target": 1,
                "source_time": {"year_start": 1050, "year_end": 1050, "raw_time": "1050年"},
                "target_time": {"year_start": 1050, "year_end": 1050},
                "evidence_key": "R30", "quotation": "甲机构移交职掌",
            }, {
                "id": 31, "relation_type": "前后演变",
                "display_relation_type": "前后演变（未分类）",
                "source": 1, "target": 3,
                "source_time": {"year_start": 1050, "year_end": 1050, "raw_time": "1050年"},
                "target_time": {"year_start": 1050, "year_end": 1050},
                "evidence_key": "R31", "quotation": "甲机构旧称原文改为丙机构",
            }],
            "timepoints": {
                "1": [{
                    "id": 10, "entity_id": 1, "year_start": 1040, "year_end": 1040,
                    "raw_time": "1040年", "event": "始置甲机构",
                }, {
                    "id": 12, "entity_id": 1, "year_start": 1050, "year_end": 1050,
                    "raw_time": "1050年", "event": "改隶丁机构",
                    "event_type": "affiliation_change",
                }, {
                    "id": 13, "entity_id": 1, "year_start": 1060, "year_end": 1060,
                    "raw_time": "1060年", "event": "罢置",
                    "event_type": "abolish",
                }],
                2: [{
                    "id": 20, "entity_id": 2, "year_start": 1055, "year_end": 1055,
                    "raw_time": "1055年", "event": "改为从七品",
                    "event_type": "staffing_change", "attr_grade": "从七品",
                }],
                3: [{
                    "id": 30, "entity_id": 3, "year_start": 1040, "year_end": 1040,
                    "raw_time": "1040年", "event": "丙机构统属甲机构",
                }],
                4: [{
                    "id": 40, "entity_id": 4, "year_start": 1050, "year_end": 1050,
                    "raw_time": "1050年", "event": "丁机构统属甲机构",
                }],
            },
            "citations": {
                "R30": [{"citation": "出处", "quotation": "甲机构移交职掌"}],
                "R31": [{"citation": "出处二", "quotation": "甲机构旧称原文改为丙机构"}],
                "R40": [{"citation": "旧隶属出处", "quotation": "甲机构旧隶丙机构"}],
                "R41": [{"citation": "新隶属出处", "quotation": "甲机构改隶丁机构"}],
            },
        }
        previous = SERVER.build_payload
        SERVER.build_payload = lambda include_details=True: payload
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), SERVER.Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        connection = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=5)
        try:
            connection.request("GET", "/api/composite-events?focus_entity_id=1&year=1050&include_details=1")
            response = connection.getresponse()
            result = json.loads(response.read())
            self.assertEqual(response.status, 200)
            self.assertEqual(set(result["bands"]), {"institution", "staff", "duty"})
            self.assertEqual(result["bands"]["staff"][0]["displaySummary"], "二员，官")
            self.assertEqual(result["bands"]["staff"][0]["editableTarget"], {
                "table": "Relationships",
                "id": 20,
                "editorType": "staff_relation",
                "values": {
                    "subject_id": 10,
                    "object_id": 20,
                    "relation_type": "编制隶属",
                    "staff_quota": "二员",
                    "staff_type": "官",
                },
            })
            rank_event = next(event for event in result["bands"]["staff"] if event["id"] == "T20")
            self.assertEqual(rank_event["editableTarget"]["editorType"], "staff_timepoint")
            self.assertEqual(rank_event["editableTarget"]["values"]["attr_grade"], "从七品")
            self.assertEqual(rank_event["sourceEndpoints"][0]["entityId"], 1)
            self.assertEqual(rank_event["targetEndpoints"][0]["entityId"], 2)
            self.assertEqual(result["bands"]["duty"][0]["evidenceKeys"], ["R30"])
            institution = next(
                event for event in result["bands"]["institution"] if event["id"] == "R31"
            )
            self.assertEqual(institution["displayTitle"], "甲机构 → 丙机构")
            self.assertEqual(institution["displaySummary"], "前后演变")
            self.assertEqual(institution["iconType"], "affiliation_change")
            self.assertEqual(institution["uncertainty"], "具体类型未定")
            self.assertEqual(institution["editableTarget"]["table"], "Relationships")
            self.assertEqual(institution["editableTarget"]["id"], 31)
            institution_point = next(
                event for event in result["bands"]["institution"] if event["id"] == "T10"
            )
            self.assertEqual(institution_point["editableTarget"]["id"], 10)
            affiliation = next(
                event for event in result["bands"]["institution"] if event["id"] == "T12"
            )
            self.assertEqual(affiliation["iconType"], "affiliation_change")
            self.assertEqual(affiliation["displayTitle"], "丙机构 → 丁机构")
            self.assertEqual(
                [item["entityId"] for item in affiliation["sourceEndpoints"]], [3]
            )
            self.assertEqual(
                [item["entityId"] for item in affiliation["targetEndpoints"]], [4]
            )
            self.assertEqual(affiliation["evidenceKeys"], ["T12", "R40", "R41"])
            self.assertFalse(any(
                event["id"] == "T13" for event in result["bands"]["institution"]
            ))
            self.assertEqual(
                [item["quotation"] for item in affiliation["citations"]],
                ["甲机构旧隶丙机构", "甲机构改隶丁机构"],
            )
            self.assertNotIn("旧称原文", institution["displaySummary"])
            self.assertEqual(institution["citations"][0]["quotation"], "甲机构旧称原文改为丙机构")
        finally:
            connection.close()
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)
            SERVER.build_payload = previous

    def test_entity_detail_dictionary_sections_are_not_truncated(self):
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE dictionary (title, catalog, page, text, fields)"
        )
        long_duty = "职掌原文" * 120
        connection.execute(
            "INSERT INTO dictionary VALUES (?, ?, ?, ?, ?)",
            ("尚书省", "第一编/尚书省", "192", "官署名。", json.dumps({
                "职掌": long_duty,
                "简称与别名": "尚书都省" * 200,
            }, ensure_ascii=False)),
        )
        row = connection.execute("SELECT * FROM dictionary").fetchone()
        try:
            summary = SERVER._dictionary_row_payload(row)
            detail = SERVER._dictionary_row_payload(row, full_sections=True)
        finally:
            connection.close()

        self.assertEqual(len(summary["duty"]), SERVER.SECTION_LEN)
        self.assertEqual(detail["duty"], long_duty)
        self.assertGreater(len(detail["aliases"]), SERVER.SECTION_LEN)

    def test_normalized_time_payload_keeps_calendar_ordering_fields(self):
        payload = SERVER._normalized_time_payload("北宋太平兴国八年三月七日")
        self.assertEqual(payload["raw_time"], "北宋太平兴国八年三月七日")
        self.assertEqual((payload["year_start"], payload["year_end"]), (983, 983))
        self.assertEqual((payload["month"], payload["day"]), (3, 7))
        self.assertEqual(payload["is_leap_month"], 0)
        self.assertEqual(payload["end_month"], 3)
        self.assertEqual(payload["end_day"], 7)
        self.assertEqual(payload["month_text"], "三月")
        self.assertEqual(payload["day_text"], "七日")
        self.assertIsInstance(payload["sort_order"], int)
        self.assertEqual(payload["time_type"], "exact")

    def test_v2_schema_emits_atomic_unclassified_change_relations(self):
        connection = make_connection()
        try:
            connection.executemany(
                """
                INSERT INTO Relationships(id, event_id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (1, None, 10, 20, "前后演变", "evolve"),
                    (4, None, 10, 20, "上下级机构", "attach"),
                    (5, None, 10, 11, "前后演变", "evolve"),
                ],
            )
            relations = SERVER._build_change_relations(connection, normalized_times(connection))
        finally:
            connection.close()

        self.assertEqual([relation["id"] for relation in relations], [1, 5])
        unclassified = relations[0]
        self.assertEqual(unclassified["relation_type"], "前后演变")
        self.assertIsNone(unclassified["relation_subtype"])
        self.assertEqual(unclassified["classification_status"], "unclassified")
        self.assertEqual(unclassified["display_relation_type"], "前后演变（未分类）")
        self.assertEqual((unclassified["source"], unclassified["target"]), (1, 2))
        self.assertEqual((unclassified["source_timepoint_id"], unclassified["target_timepoint_id"]), (10, 20))
        self.assertEqual(unclassified["source_time"]["year_start"], 983)
        self.assertEqual(unclassified["target_time"]["year_start"], 994)
        self.assertEqual(unclassified["evidence_key"], "R1")
        self.assertIsNone(unclassified["change_event_id"])
        self.assertIsNone(unclassified["relation_group_id"])
        self.assertNotIn("periods", unclassified)
        self.assertNotIn("effective_year", unclassified)
        self.assertEqual(relations[1]["source"], relations[1]["target"])

    def test_v2_atomic_operations_classify_change_relations_without_cross_edge_pollution(self):
        connection = make_connection()
        try:
            connection.execute(
                "INSERT INTO Events(id, raw_time, summary, participants_json) VALUES (?, ?, ?, ?)",
                (91, "北宋大中祥符八年十二月", "复合演变事件", "[]"),
            )
            connection.executemany(
                """
                INSERT INTO Relationships(id, event_id, subject_tp_id, object_tp_id, relation_type, edge_action)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (7, 91, 10, 20, "前后演变", "evolve"),
                    (8, 91, 30, 20, "前后演变", "evolve"),
                ],
            )
            connection.executemany(
                """
                INSERT INTO AtomicOperations(
                    id, event_id, timepoint_id, relation_id, axis, op, edge_kind,
                    subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (501, 91, 20, None, "A", "Transform", "E_T", 5, "分出独立机构", "[1]", "[2]", "{}"),
                    (502, 91, 20, None, "A", "Transform", "E_T", 12, "合成新机构", "[3]", "[2]", "{}"),
                ],
            )
            relations = SERVER._build_change_relations(
                connection, normalized_times(connection)
            )
        finally:
            connection.close()

        by_id = {r["id"]: r for r in relations}
        self.assertEqual(by_id[7]["relation_subtype"], "演变·分拆")
        self.assertEqual(by_id[7]["change_type"], "分出独立机构")
        self.assertEqual(by_id[7]["classification_status"], "classified")
        self.assertEqual(by_id[7]["display_relation_type"], "演变·分拆")
        self.assertEqual(by_id[7]["change_event_id"], 91)
        self.assertEqual(by_id[7]["source_time"]["year_start"], 983)
        self.assertEqual(by_id[7]["target_time"]["year_start"], 994)

        self.assertEqual(by_id[8]["relation_subtype"], "演变·合并")
        self.assertEqual(by_id[8]["change_type"], "合成新机构")
        self.assertEqual(by_id[8]["display_relation_type"], "演变·合并")

    def test_entity_delete_preview_route_reports_scope_without_database_or_draft_writes(self):
        from vis.tests.test_revision_store import make_database

        with tempfile.TemporaryDirectory() as temporary:
            database = Path(temporary) / "entries.db"
            make_database(database)
            previous_store = SERVER._revision_store
            store = SERVER.RevisionStore(database, SERVER._normalized_time_payload)
            SERVER._revision_store = store
            with closing(sqlite3.connect(database)) as formal, formal:
                original = list(formal.iterdump())
            original_state = store.state()
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), SERVER.Handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            connection = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=5)
            try:
                connection.request("GET", "/api/revisions/entities/1/delete-preview")
                response = connection.getresponse()
                preview = json.loads(response.read())
                self.assertEqual(response.status, 200)
                self.assertEqual(preview["entity"]["id"], 1)
                self.assertEqual(preview["entity"]["title"], "甲司")
                self.assertEqual(preview["counts"], {
                    "Entities": 1, "EntityAliases": 0, "Events": 0,
                    "Timepoints": 2, "NormalizedTimes": 2, "Relationships": 2,
                    "Duties": 0, "DutyAssignments": 0, "DutyEvolutions": 0,
                    "AtomicOperations": 1, "Citations": 3, "DataConflicts": 0,
                    "SchemaMeta": 0,
                })
                self.assertEqual(preview["total"], 11)
                self.assertEqual(preview["updated_records"], 1)
                connection.request("GET", "/api/revisions/entities/999/delete-preview")
                response = connection.getresponse()
                missing = json.loads(response.read())
                self.assertEqual(response.status, 404)
                self.assertEqual(missing["code"], "ROW_NOT_FOUND")
                self.assertEqual(store.state(), original_state)
                with closing(sqlite3.connect(database)) as formal, formal:
                    self.assertEqual(list(formal.iterdump()), original)
            finally:
                connection.close()
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)
                SERVER._revision_store = previous_store

    def test_revision_routes_persist_small_draft_patch_without_touching_formal_database(self):
        from vis.tests.test_revision_store import make_database

        with tempfile.TemporaryDirectory() as temporary:
            database = Path(temporary) / "entries.db"
            make_database(database)
            previous_store = SERVER._revision_store
            SERVER._revision_store = SERVER.RevisionStore(database, SERVER._normalized_time_payload)
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), SERVER.Handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            connection = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=5)
            try:
                connection.request("GET", "/api/revisions/state")
                response = connection.getresponse()
                state = json.loads(response.read())
                self.assertEqual(response.status, 200)
                self.assertEqual(state["draft"]["group_count"], 0)

                operation = {
                    "reason": "核对原文后校正",
                    "operations": [{
                        "action": "update",
                        "target_table": "Timepoints",
                        "target_id": 10,
                        "after": {"time": "1005年"},
                        "evidence": [{"mode": "existing", "citation_id": 1000}],
                    }],
                }
                connection.request(
                    "POST",
                    "/api/revisions/draft/operations",
                    body=json.dumps(operation, ensure_ascii=False).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                )
                response = connection.getresponse()
                created = json.loads(response.read())
                self.assertEqual(response.status, 200)
                self.assertTrue(created["preview"]["validation"]["valid"])

                connection.request("GET", "/api/revisions/draft/preview")
                response = connection.getresponse()
                raw_preview = response.read()
                preview = json.loads(raw_preview)
                self.assertEqual(response.status, 200)
                self.assertLess(len(raw_preview), 100_000)
                self.assertEqual(preview["patch"]["timepoints"]["upsert"][0]["time"], "1005年")
                with closing(sqlite3.connect(database)) as formal, formal:
                    self.assertEqual(
                        formal.execute("SELECT raw_time FROM Timepoints WHERE id=10").fetchone()[0],
                        "1000年",
                    )
            finally:
                connection.close()
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)
                SERVER._revision_store = previous_store

    def test_query_plan_endpoint_contract_and_security_guards(self):
        previous_planner = SERVER.plan_dynamic_query
        previous_rate = SERVER.allow_evidence_request
        captured = []
        try:
            SERVER.allow_evidence_request = lambda *_args: True
            SERVER.plan_dynamic_query = lambda payload: (
                captured.append(payload)
                or {
                    "ok": True,
                    "source": "rule_fallback",
                    "model": None,
                    "querySpec": {"version": 1, "rawQuery": payload.get("query", "")},
                    "explanation": "mocked",
                    "warnings": [],
                    "fallbackReason": "",
                    "audit": {"messages": [], "rawResponse": None, "elapsedMs": 1},
                }
            )
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), SERVER.Handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=5)
            try:
                # 1. 合法同源 JSON 请求
                body = json.dumps({"query": "元丰改制并入户部"}, ensure_ascii=False).encode("utf-8")
                conn.request("POST", "/api/query-plan", body=body, headers={"Content-Type": "application/json"})
                resp = conn.getresponse()
                data = json.loads(resp.read())
                self.assertEqual(resp.status, 200)
                self.assertTrue(data["ok"])
                self.assertEqual(captured[-1]["query"], "元丰改制并入户部")

                # 2. 跨站拦截
                conn.request(
                    "POST",
                    "/api/query-plan",
                    body=body,
                    headers={"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site"},
                )
                resp2 = conn.getresponse()
                resp2.read()
                self.assertEqual(resp2.status, 403)

                # 3. 非 JSON 拦截
                conn.request("POST", "/api/query-plan", body=b"query=test", headers={"Content-Type": "text/plain"})
                resp3 = conn.getresponse()
                resp3.read()
                self.assertEqual(resp3.status, 415)
            finally:
                conn.close()
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)
        finally:
            SERVER.plan_dynamic_query = previous_planner
            SERVER.allow_evidence_request = previous_rate


if __name__ == "__main__":
    unittest.main()
