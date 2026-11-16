"""关系复核独立纪年换算与算术校验单元测试。"""

import sys
from pathlib import Path
import unittest

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from relation_calendar import calendar_reference, exact_year, validate_calendar_claim  # noqa: E402


class CalendarTests(unittest.TestCase):
    def test_accession_not_successor_year(self):
        self.assertEqual(exact_year('北宋英宗即位之初'), 1063)
        self.assertEqual(exact_year('神宗即位'), 1067)
        self.assertTrue(validate_calendar_claim({'raw_time':'北宋英宗即位之初','earliest_year':1067,'latest_year':1067,'precision':'exact'}))
        self.assertFalse(validate_calendar_claim({'raw_time':'北宋英宗即位之初','earliest_year':1063,'latest_year':1063,'precision':'exact'}))

    def test_explicit_year_and_month(self):
        self.assertEqual(exact_year('北宋淳化元年'),990)
        self.assertEqual(exact_year('太平兴国五年正月二十八日'),980)
        self.assertEqual(exact_year('北宋神宗熙宁三年五月'),1070)
        self.assertEqual(exact_year('淳化1年'),990)

    def test_no_visualization_anchors(self):
        for raw in ['宋初','元丰改制后','英宗即位前','英宗即位后','雍熙四年后','端拱后','淳化元年至二年','太和元年']:
            with self.subTest(raw=raw):self.assertIsNone(exact_year(raw))
        for raw in ['宋初','元丰改制后','英宗即位后','端拱后','北宋','淳化']:
            self.assertTrue(validate_calendar_claim({'raw_time':raw,'precision':'exact','earliest_year':960,'latest_year':960}))

    def test_out_of_era(self):
        self.assertIsNone(exact_year('淳化六年'))
        self.assertTrue(validate_calendar_claim({'raw_time':'淳化六年','precision':'exact','earliest_year':995,'latest_year':995}))
        self.assertTrue(validate_calendar_claim({'raw_time':'淳化零年'}))

    def test_one_sided_bound(self):
        self.assertFalse(validate_calendar_claim({'raw_time':'淳化元年','precision':'fuzzy','earliest_year':990,'latest_year':None,'role':'not_before'}))

    def test_unknown_does_not_invent(self):
        self.assertIsNone(exact_year('未知'))
        self.assertFalse(validate_calendar_claim({'raw_time':None,'earliest_year':None}))
        self.assertIsNone(exact_year('唐太宗即位'))
        self.assertTrue(validate_calendar_claim({'raw_time':'南宋英宗即位'}))

    def test_reference_longest_era_name(self):
        ref=calendar_reference({'sources':[{'text':'建中靖国元年'}]})
        self.assertEqual([r['era'] for r in ref['eras']], ['建中靖国'])

    def test_reference_relevant_only(self):
        ref=calendar_reference({'sources':[{'text':'英宗即位，淳化元年'}], 'timepoints':[{'time':'太平兴国五年'}]})
        self.assertEqual([r['name'] for r in ref['emperors']],['英宗'])
        self.assertEqual(ref['emperors'][0]['accession_year'],1063)
        self.assertEqual({r['era'] for r in ref['eras']},{'淳化','太平兴国'})


if __name__=='__main__':unittest.main()
