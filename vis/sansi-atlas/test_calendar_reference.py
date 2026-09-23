import unittest

from calendar_reference import convert_time_query


class CalendarReferenceTests(unittest.TestCase):
    def test_original_regnal_date_resolves_year_and_preserves_month_day(self):
        result = convert_time_query("淳化四年五月二十一日")
        self.assertEqual((result["type"], result["start"], result["end"]), ("exact", 993, 993))
        self.assertEqual((result["month_text"], result["day_text"]), ("五月", "二十一日"))
        self.assertEqual(convert_time_query("太平兴国五年十月")["start"], 980)

    def test_uncertain_and_invalid_dates_do_not_become_exact(self):
        self.assertEqual(convert_time_query("淳化年间")["type"], "bounded")
        self.assertEqual(convert_time_query("淳化九年")["type"], "unresolved")
        self.assertEqual(convert_time_query("宋初")["type"], "bounded")
        self.assertEqual(convert_time_query("唐天祐三年三月")["start"], 906)

    def test_gregorian_lookup_is_limited_to_visible_song_axis(self):
        self.assertEqual(convert_time_query("1127年")["start"], 1127)
        self.assertEqual(convert_time_query("1300年")["type"], "outside")
        with self.assertRaises(ValueError):
            convert_time_query("")


if __name__ == "__main__":
    unittest.main()
