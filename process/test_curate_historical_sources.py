"""Evidence-boundary tests; synthetic texts, no corpus or network required."""
import unittest

from curate_historical_sources import (
    corroborated_repairs, finish_corroborated_repairs, normalize, render_document,
)


def reference(*texts):
    parts, ends, rows = [], [], []
    for i, text in enumerate(texts):
        parts.append(normalize(text)[0] + '|')
        ends.append(sum(map(len, parts)))
        rows.append({'docId': str(i), 'title': '测试', 'raw_file': 'fixture'})
    return ''.join(parts), ends, rows


class EvidenceRepairTests(unittest.TestCase):
    def test_multiple_repairs_converge_without_changing_clean_text(self):
        left = '甲乙丙丁戊己庚辛壬癸子丑'
        middle = '寅卯辰巳午未申酉戌亥乾坤'
        right = '天地玄黄宇宙洪荒日月盈昃'
        target = left + '斗' + middle + '斛' + right
        source = left + '\ue349' + middle + '\ue134' + right
        result, changes = finish_corroborated_repairs(source, reference(target))
        self.assertEqual(result, target)
        self.assertEqual(len(changes), 2)
        self.assertEqual(finish_corroborated_repairs(result, reference(target)), (target, []))

    def test_ambiguous_or_different_context_is_not_repaired(self):
        text = '甲' * 12 + '\ue349' + '乙' * 12
        target = text.replace('\ue349', '斗')
        self.assertEqual(corroborated_repairs(text, reference(target, target)), (text, []))
        self.assertEqual(corroborated_repairs(text, reference(target[:-1] + '丙')), (text, []))

    def test_codepoint_is_not_a_global_character_mapping(self):
        first = '甲' * 12 + '\ue134' + '乙' * 12
        second = '丙' * 12 + '\ue134' + '丁' * 12
        result, changes = finish_corroborated_repairs(
            first + '\n' + second, reference(first.replace('\ue134', '斗')))
        self.assertEqual(result, first.replace('\ue134', '斗') + '\n' + second)
        self.assertEqual(len(changes), 1)

    def test_editorial_comment_is_not_source_body(self):
        row = {'source_title_unverified': '卷八/旧页码', 'historical_time': None,
               'text': '原文', 'variants': [],
               'editorial_notes': [{'display_text': '二手引文，非影印核对'}]}
        self.assertIn('原文\n【整理说明】二手引文，非影印核对', render_document(row))
        self.assertEqual(row['text'], '原文')


if __name__ == '__main__':
    unittest.main()
