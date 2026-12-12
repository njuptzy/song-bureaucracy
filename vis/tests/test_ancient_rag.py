"""《宋史》+《宋会要辑稿》体例感知古籍 RAG 与 ScribeAgent 引文逐字防伪门控单元测试。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
TESTS_DIR = Path(__file__).resolve().parent
for p in (str(BACKEND_DIR), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from ancient_rag import (  # noqa: E402
    build_ancient_rag_db,
    normalize_for_rag,
    read_ancient_passage,
    search_ancient_sources,
    verify_quote_in_texts,
)
from revision_agent import AgentToolbox  # noqa: E402
from test_revision_agent import _create_sample_v2_dbs  # noqa: E402


def _create_mini_ancient_corpus(root: Path) -> Path:
    corpus_root = root / "song_officials"
    (corpus_root / "修订版").mkdir(parents=True, exist_ok=True)

    songshi_rows = [
        {
            "book": "宋史",
            "section": "职官",
            "volume": 165,
            "url": "https://example.org/songshi/165",
            "text": (
                "◎職官五\n\n"
                "太府寺\n\n"
                "舊置判寺事一人。元豐官制行，置卿、少卿各一人，掌財貨廩藏貿易。左藏東西庫隸焉。\n\n"
                "大理寺\n\n"
                "掌折獄詳刑鞫讞之事。\n"
            ),
        }
    ]
    with (corpus_root / "corpus.jsonl").open("w", encoding="utf-8") as f:
        for row in songshi_rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    huiyao_rows = [
        {
            "title": "食货五一",
            "key": "食货51",
            "volume_key": ["食货", 51],
            "source_url": "https://example.org/huiyao/shihuo51",
            "text": (
                "左藏库\n"
                "【宋会要】\n"
                "真宗大中祥符二年五月，诏左藏库造天长尺以较疋帛。\n"
                "八年十二月二十五日，诏并生色疋帛、杂色疋帛二库为一库，左藏库分南、北二库。\n"
                "是月，又命三司句当官点检帐籍。\n"
            ),
        }
    ]
    with (corpus_root / "修订版" / "corpus.jsonl").open("w", encoding="utf-8") as f:
        for row in huiyao_rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    out_db = root / "historical_sources_rag.db"
    build_ancient_rag_db(corpus_root, out_db, overwrite=True)
    return out_db


class AncientRagAndGroundingTests(unittest.TestCase):
    def test_variant_normalization_preserves_song_bureaucracy_equivalences(self):
        self.assertEqual(normalize_for_rag("疋帛與椿管、句當官"), normalize_for_rag("匹帛与桩管、勾当官"))

    def test_reign_state_machine_recovers_omitted_reign_and_supports_year_ranking(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            rag_db = _create_mini_ancient_corpus(tmp)

            res = search_ancient_sources(
                rag_db,
                "并生色匹帛杂色匹帛为一库 分南北二库",
                entity_hint="左藏库",
                year_hint=1015,
                limit=5,
            )
            self.assertTrue(res["ok"])
            self.assertGreaterEqual(len(res["matches"]), 1)
            top = res["matches"][0]
            self.assertEqual(top["topic"], "左藏库")
            self.assertIn("1015", top["year_hint"])
            self.assertIn("推算", top["year_hint"])

            # 读取上下文应同时带出前一条显式大中祥符二年与后一条“是月”
            detail = read_ancient_passage(rag_db, top["passage_id"], neighbor_window=1)
            self.assertTrue(detail["ok"])
            self.assertEqual(len(detail["context_passages"]), 3)
            years = [p["year_hint"] for p in detail["context_passages"]]
            self.assertTrue(any("1009" in y for y in years))
            self.assertTrue(any("1015" in y for y in years))

    def test_verify_quote_in_texts_accepts_verbatim_and_ellipsis_but_rejects_fabrication(self):
        raw = "元豐官制行，置卿、少卿各一人，掌財貨廩藏貿易。左藏東西庫隸焉。"
        self.assertTrue(verify_quote_in_texts("元丰官制行，置卿、少卿各一人…左藏东西库隶焉。", [raw]))
        self.assertFalse(verify_quote_in_texts("元丰五年诏罢太府寺并归户部左曹。", [raw]))
        self.assertFalse(verify_quote_in_texts("元豐官制行…罢废", [raw], verbatim=True))
        self.assertTrue(verify_quote_in_texts("元豐官制行…隸焉", [raw], verbatim=True))

    def test_scribe_agent_blocks_ungrounded_primary_quote_and_allows_grounded_quote(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            entries_db, dict_db = _create_sample_v2_dbs(tmp)
            rag_db = _create_mini_ancient_corpus(tmp)

            toolbox = AgentToolbox(
                entries_db,
                dict_db,
                ancient_rag_db=rag_db,
                ancient_access="granted",
            )

            # 1) 未查古籍直接凭空编造《宋史》引文 -> 必须被 ANCIENT_QUOTE_UNGROUNDED 拦截
            bad_obs, _ = toolbox.execute(
                "propose_revision",
                {
                    "title": "尝试写入未检索核实的伪造古籍引文",
                    "reason": "测试防伪门控。",
                    "ops": [
                        {
                            "table": "Citations",
                            "action": "insert",
                            "values": {
                                "target_table": "Entities",
                                "target_id": 10,
                                "citation": "《宋史》卷165〈职官志五·太府寺〉",
                                "quotation": "元丰五年诏罢某司并归户部，此句纯属模型臆造。",
                            },
                        }
                    ],
                },
            )
            self.assertFalse(bad_obs["ok"])
            self.assertIn("ANCIENT_QUOTE_UNGROUNDED", bad_obs["error"])

            # 2) 先调 lookup_ancient_sources + read_ancient_passage 取证，再逐字摘录 -> 顺利放行
            s_obs, _ = toolbox.execute(
                "lookup_ancient_sources",
                {"query": "元丰官制行 左藏东西库", "entity_hint": "太府寺"},
            )
            self.assertTrue(s_obs["ok"])
            pid = s_obs["result"]["matches"][0]["passage_id"]
            r_obs, _ = toolbox.execute("read_ancient_passage", {"passage_id": pid})
            self.assertTrue(r_obs["ok"])
            self.assertTrue(toolbox._ungrounded_quote("《宋會要輯稿》", r_obs["raw_text"]))
            self.assertFalse(toolbox._ungrounded_quote("《宋史》", r_obs["raw_text"]))

            good_obs, _ = toolbox.execute(
                "propose_revision",
                {
                    "title": "补充《宋史·职官志》太府寺统辖左藏东西库引证",
                    "reason": "据《宋史》卷一六五补录一手出处。",
                    "ops": [
                        {
                            "table": "Citations",
                            "action": "insert",
                            "values": {
                                "target_table": "Entities",
                                "target_id": 10,
                                "citation": "《宋史》卷165〈职官五·太府寺〉",
                                "quotation": "元豐官制行，置卿、少卿各一人，掌財貨廩藏貿易。左藏東西庫隸焉。",
                            },
                        }
                    ],
                },
            )
            self.assertTrue(good_obs["ok"], msg=str(good_obs))


if __name__ == "__main__":
    unittest.main()
