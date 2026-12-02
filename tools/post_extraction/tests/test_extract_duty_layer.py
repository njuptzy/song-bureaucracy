"""Offline unit tests for extract_duty_layer.py (0 real LLM calls)."""

from __future__ import annotations

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import extract_duty_layer as D  # noqa: E402


class TestDutyLayerExtraction(unittest.TestCase):
    def test_validate_duty_extraction_enforces_whitelists_arity_and_quotes(self) -> None:
        parsed = {
            "duties": [
                {"local_id": "D1", "canonical_name": "供御汤药", "category": "宫禁供奉", "description": "合和供御药品", "parent_local_id": None},
                {"local_id": "D2", "canonical_name": "京师东城缮修", "category": "营造", "description": "东城土木", "parent_local_id": None},
                {"local_id": "D3", "canonical_name": "京师西城缮修", "category": "营造", "description": "西城土木", "parent_local_id": None},
                {"local_id": "D4", "canonical_name": "孤立未挂职事", "category": "综合政务", "description": "测试孤儿检查", "parent_local_id": "D99"},
            ],
            "assignments": [
                {
                    "duty_local_id": "D1", "holder_entity_id": 1953, "holder_type": "institution",
                    "holder_timepoint_id": 17867, "edge_action": "revoke", "is_shared": False,
                    "scope_note": "转出至尚药局", "quotes": ["供御汤药事划归尚药局"],
                },
                {
                    "duty_local_id": "D1", "holder_entity_id": 999999, "holder_type": "institution",
                    "holder_timepoint_id": 17867, "edge_action": "assign", "is_shared": False,
                    "scope_note": "幻觉实体应被过滤", "quotes": ["供御汤药事划归尚药局"],
                },
            ],
            "evolutions": [
                {
                    "op_type": "split", "source_duty_ids": ["D1"], "target_duty_ids": ["D2", "D3"],
                    "timepoint_id": 17867, "quotes": ["分东、西两司各掌缮修"],
                },
                {
                    "op_type": "merge", "source_duty_ids": ["D2"], "target_duty_ids": ["D1"],
                    "timepoint_id": 17867, "quotes": ["非法一元合并应被拒"],
                },
            ],
            "nominal_shells": [
                {
                    "entity_id": 1867, "timepoint_id": 10001, "duty_state": "residual",
                    "delegated_to_entity_ids": [1953, 888888], "quotes": ["宋前期殿中省名存实废"],
                }
            ],
        }
        haystacks = ["崇宁二年五月九日，供御汤药事划归尚药局。", "分东、西两司各掌缮修。", "宋前期殿中省名存实废。"]
        res = D.validate_duty_extraction(
            parsed,
            allowed_entity_ids={1953, 1867},
            allowed_tp_ids={17867, 10001},
            entity_types={1953: "机构", 1867: "机构"},
            haystacks=haystacks,
        )
        self.assertEqual(len(res["duties"]), 4)
        self.assertEqual(len(res["assignments"]), 1)
        self.assertEqual(res["assignments"][0]["quote_verbatim"], 1)
        self.assertEqual(len(res["evolutions"]), 1)
        self.assertEqual(res["evolutions"][0]["op_type"], "split")
        self.assertEqual(res["nominal_shells"][0]["delegated_to_entity_ids"], [1953])
        self.assertIn("ASSIGN_OUT_OF_CLUSTER_ENTITY:999999", res["warnings"])
        self.assertIn("EVOL_BAD_ARITY:merge(1->1)", res["warnings"])
        self.assertIn("INVALID_PARENT_DUTY:D99", res["warnings"])
        self.assertIn("ORPHAN_DUTY:D4", res["warnings"])
        # quote totals include assignments (1) + evolutions (1) + nominal_shells (1) = 3
        self.assertEqual(res["quote_ok_count"], 3)
        self.assertEqual(res["quote_total_count"], 3)

    def test_shell_unverified_quote_emits_warning_and_counts(self) -> None:
        parsed = {
            "duties": [],
            "assignments": [],
            "evolutions": [],
            "nominal_shells": [
                {
                    "entity_id": 1867, "timepoint_id": 10001, "duty_state": "none",
                    "delegated_to_entity_ids": [], "quotes": ["概括语句不在原文"],
                }
            ],
        }
        res = D.validate_duty_extraction(
            parsed,
            allowed_entity_ids={1867},
            allowed_tp_ids={10001},
            entity_types={1867: "机构"},
            haystacks=["宋沿存其名。"],
        )
        self.assertEqual(res["quote_ok_count"], 0)
        self.assertEqual(res["quote_total_count"], 1)
        self.assertIn("SHELL_QUOTE_UNVERIFIED:E1867", res["warnings"])

    def test_build_cluster_messages_prints_timepoint_citations(self) -> None:
        snap = {
            "entities": {1876: {"id": 1876, "title": "尚药局", "type": "机构"}},
            "tps_by_ent": {
                1876: [{
                    "id": 17868, "time": "北宋崇宁二年五月九日", "event_type": "duty_transfer",
                    "duty_state": "", "change_type": "", "event": "接收御药院供御汤药事",
                    "duty_facts": [],
                    "citations": [{"citation": "《宋代官制辞典》第293页\"内药局\"条", "quotation": "因御药院供御汤药事划归尚药局"}],
                }]
            },
            "relations": [],
        }
        cl = {"cluster_key": "test_cl", "focal_entity_id": 1876, "focal_title": "尚药局", "all_entity_ids": [1876]}
        msgs, hays = D.build_cluster_messages(cl, snap, {})
        user_txt = msgs[1]["content"]
        self.assertIn("* 引文：因御药院供御汤药事划归尚药局", user_txt)
        self.assertIn("因御药院供御汤药事划归尚药局", hays)

    def test_sidecar_db_roundtrip_is_idempotent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "duty.db"
            conn = D.open_duty_output_db(db)
            cl = {"cluster_key": "case01_yuyaoyuan", "focal_entity_id": 1953, "focal_title": "御药院", "all_entity_ids": [1953]}
            val = {
                "duties": [{"local_id": "D1", "canonical_name": "供御汤药", "category": "宫禁供奉", "description": "合和御药", "parent_local_id": None}],
                "assignments": [{"duty_local_id": "D1", "holder_entity_id": 1953, "holder_type": "institution", "holder_timepoint_id": 11216, "edge_action": "assign", "is_shared": 0, "scope_note": "始置", "quotes": [], "quote_verbatim": 1}],
                "evolutions": [],
                "nominal_shells": [],
                "warnings": [],
                "quote_ok_count": 1,
                "quote_total_count": 1,
            }
            D.save_cluster_result(conn, cluster=cl, model="gpt-6-sol", fingerprint="fp1", validated=val, parsed={}, usage={}, elapsed=1.2, error="")
            D.save_cluster_result(conn, cluster=cl, model="gpt-6-sol", fingerprint="fp1", validated=val, parsed={}, usage={}, elapsed=1.1, error="")
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM ExtractedDuties").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM ExtractedDutyAssignments").fetchone()[0], 1)
            conn.close()


if __name__ == "__main__":
    unittest.main()
