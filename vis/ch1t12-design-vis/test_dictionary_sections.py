import sqlite3
import unittest

import server


def row(text="", fields="{}", title="某条", page="1"):
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    return connection.execute(
        "SELECT ? AS title, ? AS catalog, ? AS page, ? AS text, ? AS fields",
        (title, "宋代官制辞典/四、三司门", page, text, fields),
    ).fetchone()


class DictionarySectionsTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
