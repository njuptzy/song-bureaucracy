import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
from contextlib import closing
import json
import sqlite3
import unittest

import server


def row(text="", fields="{}", title="某条", page="1"):
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.row_factory = sqlite3.Row
        return connection.execute(
            "SELECT ? AS title, ? AS catalog, ? AS page, ? AS text, ? AS fields",
            (title, "宋代官制辞典/四、三司门", page, text, fields),
        ).fetchone()


class DictionarySectionsTest(unittest.TestCase):
    def test_saved_order_and_unusual_labels_survive_without_splitting_combined_fields(self):
        fields = {
            "官品": " 从六品。 ",
            "设置地点": "京师。",
            "职掌与编制": "掌钱谷，官二员。",
            "职掌": "另载职掌。",
            "职源与沿革": "始置于宋。",
            "_校订记录": "不展示。",
            "空栏": "  ",
            "结构数据": {"value": "不展示"},
            "数字": 3,
        }
        entry = row(text="官署名。", fields=json.dumps(fields, ensure_ascii=False))
        sections = [
            {"label": "官品", "text": "从六品。"},
            {"label": "设置地点", "text": "京师。"},
            {"label": "职掌与编制", "text": "掌钱谷，官二员。"},
            {"label": "职掌", "text": "另载职掌。"},
            {"label": "职源与沿革", "text": "始置于宋。"},
        ]
        payload = server._dictionary_row_payload(entry, full_sections=True)
        self.assertEqual(payload["orderedSections"], sections)
        # Legacy normalized fields remain available to existing consumers.
        self.assertEqual(payload["duty"], "另载职掌。")
        self.assertEqual(payload["composition"], "掌钱谷，官二员。")
        original = server._dictionary_full_original(entry)
        self.assertEqual(original, "官署名。\n" + "\n".join(
            f"{item['label']}：{item['text']}" for item in sections
        ))
        self.assertEqual(original.count("掌钱谷，官二员。"), 1)

    def test_ordered_full_sections_and_original_are_not_truncated(self):
        long_text = "考订原文。" * server.SECTION_LEN
        entry = row(fields=json.dumps({"其他考订": long_text}))
        summary = server._dictionary_row_payload(entry)
        full = server._dictionary_row_payload(entry, full_sections=True)
        self.assertEqual(summary["orderedSections"][0]["text"], long_text[:server.SECTION_LEN])
        self.assertEqual(full["orderedSections"], [{"label": "其他考订", "text": long_text}])
        self.assertEqual(server._dictionary_full_original(entry), "其他考订：" + long_text)

    def test_invalid_fields_have_no_ordered_sections(self):
        for raw in ("", "not JSON", "[]", "null"):
            with self.subTest(raw=raw):
                entry = row(text="官署名。", fields=raw)
                self.assertEqual(server._dictionary_row_payload(entry)["orderedSections"], [])
                self.assertEqual(server._dictionary_full_original(entry), "官署名。")

    def test_variant_field_names_map_to_sections(self):
        parsed = server.dictionary_sections({"职能": "掌钱谷。", "省称": "勾院。", "官品": "从六品。"})
        self.assertEqual(parsed["sections"]["duty"], "掌钱谷。")
        self.assertEqual(parsed["sections"]["aliases"], "勾院。")
        self.assertEqual(parsed["sections"]["rank"], "从六品。")
        self.assertEqual(parsed["merged"], {})

    def test_combined_field_fills_each_section_and_records_merge(self):
        parsed = server.dictionary_sections({"职源与沿革、职掌": "参“勾院”条。"})
        self.assertEqual(parsed["sections"]["origin"], "参“勾院”条。")
        self.assertEqual(parsed["sections"]["duty"], "参“勾院”条。")
        self.assertEqual(parsed["merged"], {"duty": {"key": "职源与沿革、职掌", "with": "origin"}})

    def test_single_field_wins_over_combined(self):
        parsed = server.dictionary_sections({"职掌与编制": "合写。", "职掌": "单写职掌。"})
        self.assertEqual(parsed["sections"]["duty"], "单写职掌。")
        self.assertEqual(parsed["sections"]["composition"], "合写。")
        self.assertEqual(parsed["merged"], {})

    def test_multiple_single_fields_are_joined_with_names(self):
        parsed = server.dictionary_sections({"简称": "甲。", "别称": "乙。"})
        self.assertEqual(parsed["sections"]["aliases"], "简称：甲。\n别称：乙。")

    def test_unknown_fields_are_kept_and_private_fields_skipped(self):
        parsed = server.dictionary_sections({"reason": "说明。", "__status__": "x", "_placeholder": "y"})
        self.assertEqual(parsed["extra"], [("reason", "说明。")])

    def test_payload_and_full_original_keep_head_text_and_merge_once(self):
        entry = row(
            text="①官司名，隶三司。太平兴国五年十月，三部勾院合而为一。",
            fields='{"编制": "判院二人。", "职掌": "统纠钱粮。", "职源与沿革、职掌": "不应覆盖单写职掌"}',
        )
        payload = server._dictionary_row_payload(entry, full_sections=True)
        self.assertEqual(payload["text"], "①官司名，隶三司。太平兴国五年十月，三部勾院合而为一。")
        self.assertEqual(payload["duty"], "统纠钱粮。")
        self.assertEqual(payload["origin"], "不应覆盖单写职掌")
        original = server._dictionary_full_original(
            row(fields='{"职源与沿革、职掌": "参“勾院”条。"}', text="官司名。")
        )
        self.assertEqual(original, "官司名。\n职源与沿革、职掌：参“勾院”条。")


class HomonymousDictionaryEntryTest(unittest.TestCase):
    """辞典同名词条（如殿中省、光禄寺两条“太官令”）按页码取出处所指的那一条。"""

    def setUp(self):
        import tempfile
        from dictionary_entries import build_dictionary_entry_from_db
        self.build = build_dictionary_entry_from_db
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = _Path(self.tmp.name) / "dict.db"
        with closing(sqlite3.connect(self.db)) as connection:
            connection.execute("CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)")
            connection.execute("INSERT INTO chapter1t12 VALUES (1,'太官令','五、殿中省门','289','殿中省太官令。','{}')")
            connection.execute("INSERT INTO chapter1t12 VALUES (2,'太官令','四、光禄寺门','327','光禄寺太官令。','{}')")
            connection.commit()

    def connect(self, path):
        connection = sqlite3.connect(path)
        connection.row_factory = sqlite3.Row
        return connection

    def test_page_selects_homonymous_entry(self):
        self.assertEqual(self.build("太官令", connect_fn=self.connect, dict_db=self.db, page="327")["text"], "光禄寺太官令。")

    def test_without_or_unknown_page_falls_back_to_first_entry(self):
        self.assertEqual(self.build("太官令", connect_fn=self.connect, dict_db=self.db)["text"], "殿中省太官令。")
        self.assertEqual(self.build("太官令", connect_fn=self.connect, dict_db=self.db, page="999")["text"], "殿中省太官令。")


if __name__ == "__main__":
    unittest.main()
