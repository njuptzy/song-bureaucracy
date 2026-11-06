import unittest
from score_manual_reference import time_key, time_support


class MatchContractTests(unittest.TestCase):
    def test_anchors_cannot_match_dates(self):
        for text in ['宋沿置', '宋前期', '元丰改制', '崇宁间', '未知']:
            self.assertIsNone(time_key(text))
        self.assertFalse(time_support(time_key('元丰五年'), time_key('元丰改制')))

    def test_same_era_date_ignores_emperor_and_parenthetical_year(self):
        self.assertEqual(time_key('北宋哲宗元祐三年（1088）闰十二月十八日（庚申）'),
                         time_key('元祐三年闰十二月十八日'))

    def test_precision_and_leap_month(self):
        day = time_key('元祐三年闰十二月十八日')
        self.assertFalse(time_support(day, time_key('元祐三年')))
        self.assertFalse(time_support(day, time_key('元祐三年十二月十八日')))
        self.assertTrue(time_support(time_key('元祐三年'), day))

    def test_eras_not_collapsed(self):
        self.assertFalse(time_support(time_key('元丰五年'), time_key('元祐五年')))

    def test_bounds_and_multiple_dates_are_not_exact_dates(self):
        for text in ['北宋政和二年之后', '北宋淳化四年至淳化五年', '元丰五年初', '元丰新制，绍兴三年']:
            self.assertIsNone(time_key(text))
        self.assertIsNotNone(time_key('至和二年五月初三日'))


if __name__ == '__main__':
    unittest.main()
