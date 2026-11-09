import unittest
from source_linking.citations import extract_citations, chinese_number


class CitationTests(unittest.TestCase):
    def test_numbers(self):
        for raw, number in [('一六一', 161), ('一百六十一', 161), ('十二', 12), ('二五', 25), ('161', 161)]:
            self.assertEqual(chinese_number(raw), number)

    def test_offsets_nested_and_multiple(self):
        text = '甲《宋史·职官志》二：“掌‘军国’机务。”《宋会要·职官》三之二五：“原字不改。”'
        records = extract_citations(text)
        self.assertEqual(len(records), 2)
        self.assertEqual([r['chapter'] for r in records], [162, 3])
        self.assertEqual(records[0]['quote_raw'], '掌‘军国’机务。')
        for r in records:
            self.assertEqual(text[r['quote_start']:r['quote_end']], r['quote_raw'])
            self.assertEqual(text[r['citation_start']:r['citation_end']], r['locator_raw'])

    def test_ibid_and_other_book(self):
        text = '《宋史·职官志》4：“甲。”同前书5：“乙。”《长编》卷三：“丙。”同前书6：“丁。”'
        records = extract_citations(text)
        self.assertEqual(len(records), 2)
        self.assertEqual(records[1]['chapter'], 165)
        self.assertEqual(extract_citations('同前书5：“乙。”'), [])

    def test_distinct_books_do_not_inherit(self):
        for other in ['宋史全文', '宋史纪事本末', '宋会要考证']:
            text = '《宋史·职官志》三：“甲。”《' + other + '》卷一百六十一：“乙。”同前书四：“丙。”'
            self.assertEqual(len(extract_citations(text)), 1)
        self.assertEqual(extract_citations('《宋史全文》卷一百六十一：“不能当成宋史。”'), [])

    def test_whitespace_scope(self):
        for text in ['《宋史· 职官志》', '《宋史·职官志》', '《宋会要· 职官》']:
            self.assertEqual(extract_citations(text)[0]['locator_scope'], 'unknown')
        self.assertEqual(extract_citations('《宋史· 职官志》 二')[0]['chapter'], 162)

    def test_attached_heading(self):
        records = extract_citations('《宋史·职官志》三《尚书省》：“甲。”同前书四：“乙。”')
        self.assertEqual(records[0]['quote_raw'], '甲。')
        self.assertEqual(records[1]['chapter'], 164)

    def test_preceding_quote(self):
        text = '“皇帝之居曰殿。”（《宋史·舆服志》6）'
        record = extract_citations(text)[0]
        self.assertEqual(record['quote_raw'], '皇帝之居曰殿。')
        self.assertEqual(record['locator_scope'], 'out_of_corpus')

    def test_no_guess(self):
        r = extract_citations('参《宋史·职官志》二，设三省。下一句“别处引文”。')[0]
        self.assertIsNone(r['quote_raw'])

    def test_huiyao_categories_are_isolated(self):
        records = extract_citations('《宋会要·仪制》3之38，《宋会要·食货》52之13，《宋会要·职官》三')
        self.assertEqual([(r['book'], r['chapter']) for r in records],
                         [('huiyao_yizhi',3),('huiyao_shihuo',52),('huiyao',3)])

    def test_scopes(self):
        cases = [('《宋史》', None, 'unknown'), ('《宋史》卷一百六十一', 161, 'chapter'),
                 ('《宋会要辑稿》职官三之二五', 3, 'chapter'),
                 ('《宋会要辑稿》食货三', 3, 'chapter'),
                 ('《宋史·王安石传》', None, 'out_of_corpus'),
                 ('《宋会要·食货》三', 3, 'chapter'),
                 ('《宋会要·职官》五十五', 55, 'chapter'),
                 ('《宋史·职官志》一至三', None, 'unknown')]
        for text, chapter, scope in cases:
            with self.subTest(text=text):
                r = extract_citations(text)[0]
                self.assertEqual((r['chapter'], r['locator_scope']), (chapter, scope))


if __name__ == '__main__':
    unittest.main()
