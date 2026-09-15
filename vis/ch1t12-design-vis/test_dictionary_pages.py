import unittest
from dictionary_pages import entry_pages, MANIFEST

class DictionaryPagesTest(unittest.TestCase):
    def test_single_and_multiple_pages(self):
        self.assertEqual(entry_pages('三司','125'), [125])
        self.assertEqual(entry_pages('皇帝','1'), [1,2])
        self.assertEqual(entry_pages('不存在的词条','1'), [])

    def test_all_buttons_have_scan_locators(self):
        for pages in MANIFEST['entries'].values():
            self.assertEqual(pages, sorted(set(pages)))
            for page in pages:
                self.assertIn(str(page), MANIFEST['pages'])
                self.assertGreater(MANIFEST['pages'][str(page)]['index'], 0)
