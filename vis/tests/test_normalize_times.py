import unittest

from vis.backend.normalize_times import (
    SONG_EMPEROR_REIGNS,
    chinese_number,
    normalize_time,
)


class NormalizeTimesTest(unittest.TestCase):
    def test_song_emperor_reigns_are_complete_and_ordered(self):
        self.assertEqual(
            [reign["name"] for reign in SONG_EMPEROR_REIGNS],
            [
                "太祖", "太宗", "真宗", "仁宗", "英宗", "神宗",
                "哲宗", "徽宗", "钦宗", "高宗", "孝宗", "光宗",
                "宁宗", "理宗", "度宗", "恭帝", "端宗", "帝昺",
            ],
        )
        self.assertEqual(SONG_EMPEROR_REIGNS[0]["start"], 960)
        self.assertEqual(SONG_EMPEROR_REIGNS[-1]["end"], 1279)
        for previous, current in zip(SONG_EMPEROR_REIGNS, SONG_EMPEROR_REIGNS[1:]):
            self.assertLessEqual(current["start"], previous["end"] + 1)

    def test_chinese_numbers(self):
        self.assertEqual(chinese_number("元"), 1)
        self.assertEqual(chinese_number("十"), 10)
        self.assertEqual(chinese_number("二十七"), 27)
        self.assertEqual(chinese_number("三十二"), 32)

    def test_exact_date(self):
        item = normalize_time("南宋绍兴二年四月二十七日")
        self.assertEqual((item.year_start, item.month, item.day), (1132, 4, 27))
        self.assertEqual(item.time_type, "exact")

    def test_leap_month(self):
        regular = normalize_time("南宋绍兴二年四月二十七日")
        leap = normalize_time("南宋绍兴二年闰四月")
        may = normalize_time("南宋绍兴二年五月")
        self.assertEqual((leap.month, leap.is_leap_month), (4, 1))
        self.assertLess(regular.sort_order, leap.sort_order)
        self.assertLess(leap.sort_order, may.sort_order)

    def test_unnumbered_leap_month_preserves_text(self):
        item = normalize_time("南宋绍兴五年闰月丁卯")
        self.assertEqual(item.year_start, 1135)
        self.assertEqual(item.month_text, "闰月")
        self.assertEqual(item.day_text, "丁卯")

    def test_same_era_range(self):
        item = normalize_time("北宋庆历三年五月至五年十月")
        self.assertEqual((item.year_start, item.year_end), (1043, 1045))
        self.assertEqual((item.month, item.end_month), (5, 10))
        self.assertEqual(item.time_type, "range")

    def test_cross_era_range(self):
        item = normalize_time("北宋乾兴元年至明道二年")
        self.assertEqual((item.year_start, item.year_end), (1022, 1033))
        self.assertEqual(item.time_type, "range")

    def test_undated_and_pre_song(self):
        song = normalize_time("宋代（未载具体年月）")
        self.assertEqual((song.year_start, song.year_end), (960, 1279))
        self.assertEqual(song.time_type, "bounded")
        self.assertEqual(normalize_time("魏文帝黄初三年").time_type, "pre_song")

    def test_generic_song_period_is_whole_dynasty_range(self):
        # 只写朝代：记为整个朝代的区间，并标“仅知属于”，供截面计算排除（不锚定到 960）。
        expected = {
            "宋代": (960, 1279), "两宋": (960, 1279), "宋": (960, 1279),
            "宋代（未载具体年月）": (960, 1279), "宋代（左右厢店宅务）": (960, 1279),
            "宋代千户以上县": (960, 1279),
            "北宋": (960, 1127), "北宋时期": (960, 1127), "北宋（未载具体年月）": (960, 1127),
            "北宋（司天监时期）": (960, 1127),
            "南宋": (1127, 1279), "南宋时期": (1127, 1279), "南宋（太府寺八案制）": (1127, 1279),
        }
        for raw, span in expected.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end), span)
                self.assertEqual(item.time_type, "bounded")
                self.assertTrue(item.parse_note.startswith("仅知属于"))

    def test_known_invalid(self):
        self.assertEqual(normalize_time("南宋宣庆二年").time_type, "unresolved")

    def test_reign_and_composite_periods_keep_full_bounds(self):
        expected = {
            "北宋仁宗朝": (1022, 1063),
            "北宋太祖、太宗朝": (960, 997),
            "北宋神宗朝": (1067, 1085),
            "北宋徽宗朝": (1100, 1125),
            "北宋熙丰间": (1068, 1085),
        }
        for raw, bounds in expected.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end), bounds)
                self.assertEqual(item.time_type, "bounded")

    def test_relative_periods_anchor_to_boundary_year(self):
        expected = {
            "北宋景德后": 1007,
            "北宋英宗即位前": 960,
            "北宋英宗即位后": 1063,
            "北宋神宗朝起": 1067,
            "南宋隆兴后": 1164,
        }
        for raw, year in expected.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end), (year, year))
                # “前/以前/后/以后/起”均为单侧边界锚定，统一标记为 bounded，不冒充确切年。
                self.assertEqual(item.time_type, "bounded")
                self.assertIsNone(item.month)

    def test_invalid_era_year_does_not_fall_back_to_era_range(self):
        item = normalize_time("北宋淳化九年")
        self.assertEqual((item.year_start, item.year_end), (None, None))
        self.assertEqual(item.time_type, "unresolved")
        self.assertIn("年号年次超出有效范围", item.parse_note)

    def test_era_period_is_bounded_not_continuous_range(self):
        item = normalize_time("南宋绍兴年间")
        self.assertEqual((item.year_start, item.year_end), (1131, 1162))
        self.assertEqual(item.time_type, "bounded")

    def test_era_ending_and_reign_period_keep_both_boundaries(self):
        item = normalize_time("北宋元丰末")
        self.assertEqual((item.year_start, item.year_end), (1083, 1085))
        self.assertEqual(item.time_type, "bounded")
        reign = normalize_time("北宋神宗朝")
        self.assertEqual((reign.year_start, reign.year_end), (1067, 1085))
        self.assertEqual(reign.time_type, "bounded")

    def test_accession_year_is_exact(self):
        item = normalize_time("北宋英宗即位")
        self.assertEqual((item.year_start, item.year_end), (1063, 1063))
        self.assertEqual(item.time_type, "exact")

    def test_fuzzy_song_periods_become_ranges(self):
        # 模糊时期记为区间；起止相同的是边界年（即位、元丰改制），不是模糊时期。
        expected = {
            "北宋初": (960, 976),
            "宋初": (960, 976),
            "北宋前期": (960, 1081),
            "南宋初": (1127, 1135),
            "南宋前期": (1127, 1189),
            "北宋后期": (1085, 1127),
            "熙宁": (1068, 1077),
        }
        for raw, span in expected.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end), span)
                self.assertEqual(item.time_type, "bounded")

    def test_boundary_years_are_exact(self):
        # 起止同年的确定事件年（即位、元丰改制）为 exact；带“后”的相对表达为单侧 bounded。
        expected = {
            "北宋英宗即位之初": 1063, "北宋徽宗即位": 1100,
            "北宋元丰新制": 1082, "五代、宋": 960,
        }
        for raw, year in expected.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end), (year, year))
                self.assertEqual(item.time_type, "exact")
        for raw, year in {
            "元丰后": 1082,
            "元丰改制后": 1082,
            "北宋元丰改制后": 1082,
            "元丰新制后": 1082,
            "元丰正名后": 1082,
            "景德元年后": 1004,
            "大中祥符七年后": 1014,
        }.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end, item.time_type), (year, year, "bounded"))
                self.assertIsNone(item.month)

    def test_era_ranges_cross_module_parity(self):
        from vis.backend.normalize_times import parse_v3_raw_time
        from vis.backend.v3_schema import parse_raw_time as v3_parse
        from extraction_agent.v6_route_a.db_materializer import parse_raw_time as mat_parse
        from vis.backend.query_planner import HISTORICAL_PERIOD_ANCHORS

        for raw in (
            "宋初", "北宋初", "国初", "南宋初", "南渡初", "北宋前期",
            "元丰后", "元丰改制后", "元丰新制后", "元丰正名后", "元丰改制", "景德元年后",
        ):
            with self.subTest(raw=raw):
                self.assertEqual(parse_v3_raw_time(raw), v3_parse(raw))
                self.assertEqual(parse_v3_raw_time(raw), mat_parse(raw))
        anchor_map = {label: (ys, ye) for label, ys, ye, _ in HISTORICAL_PERIOD_ANCHORS}
        self.assertEqual(anchor_map["宋初"], (960, 976))
        self.assertEqual(anchor_map["北宋初"], (960, 976))
        self.assertEqual(anchor_map["南宋初"], (1127, 1135))

    def test_relative_era_dates_keep_the_boundary_without_claiming_an_exact_year(self):
        for raw, year in {
            "元丰以后": 1085, "北宋元祐以后至南宋": 1094, "南宋绍兴之后": 1162,
            "北宋元丰后": 1082, "北宋英宗即位后": 1063, "北宋神宗朝起": 1067,
        }.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end, item.time_type), (year, year, "bounded"))
                self.assertIsNone(item.month)
        self.assertEqual(normalize_time("唐贞观后").time_type, "pre_song")
        for raw in ("天圣前", "北宋天圣以前（年月未载）", "北宋英宗即位前"):
            with self.subTest(raw=raw):
                self.assertEqual(normalize_time(raw).time_type, "bounded")

    def test_parseable_pre_song_dates_keep_numeric_years(self):
        expected = {
            "东汉建武二十七年": 51,
            "南朝梁天监七年": 508,
            "后梁开平元年五月": 907,
            "后周显德初": 954,
            "西周（前593）": -593,
            "唐天宝七载": 748,
            "唐代宗永泰二年八月二十一日": 766,
            "唐末": 875,
        }
        for raw, year in expected.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual(item.year_start, year)
                self.assertEqual(item.time_type, "pre_song")

    def test_ambiguous_pre_song_era_uses_dynasty_context(self):
        self.assertEqual(normalize_time("北魏太和十五年").year_start, 491)
        self.assertEqual(normalize_time("唐太和九年").year_start, 835)

    def test_institution_name_does_not_collide_with_pre_song_era(self):
        item = normalize_time("北宋（司天监时期）")
        self.assertEqual((item.year_start, item.year_end, item.time_type), (960, 1127, "bounded"))
        self.assertEqual(normalize_time("南朝梁天监七年").year_start, 508)

    def test_era_modifiers_only_inspect_suffix_after_era(self):
        # 年号自身含“中”（大中祥符、建中）或前缀含“初”（唐初武德年间），不应误判为年号中期/初期
        for raw in ("北宋大中祥符间", "北宋真宗大中祥符间", "大中祥符间", "北宋大中祥符年间（1008—1016）", "北宋（大中祥符年间）"):
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.year_start, item.year_end, item.time_type), (1008, 1016, "bounded"))
        mid = normalize_time("北宋大中祥符中")
        self.assertEqual((mid.year_start, mid.year_end, mid.time_type), (1011, 1013, "bounded"))
        before = normalize_time("唐德宗建中之前")
        self.assertEqual((before.year_start, before.year_end, before.time_type), (780, 780, "pre_song"))
        wude = normalize_time("唐初武德年间")
        self.assertEqual((wude.year_start, wude.year_end, wude.time_type), (618, 626, "pre_song"))

    def test_v17_disambiguated_song_and_pre_song_expressions(self):
        # 祥符简称、帝号时期、南渡/熙丰/政宣、宋代泛称与宋前朝代均应准确解析
        exact_cases = {
            "祥符七年十一月": (1014, 11),
            "孝宗即位": (1162, None),
            "宋真宗即位时": (997, None),
            "官制行": (1082, None),
            "官制既行": (1082, None),
        }
        for raw, (yr, mo) in exact_cases.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.time_type, item.year_start, item.month), ("exact", yr, mo))

        bounded_cases = {
            "宋太宗时期（具体年月未载）": (976, 997),
            "宋仁宗以后": (1063, 1279),
            "国朝神宗时": (1067, 1085),
            "熙丰变法期间": (1068, 1085),
            "政宣间": (1111, 1125),
            "南渡初": (1127, 1135),
            "渡江后": (1127, 1279),
            "中兴后": (1127, 1279),
            "高宗内禅后": (1162, 1279),
            "国朝": (960, 1279),
            "本朝旧制": (960, 1279),
            "自宁宗朝开禧北伐失败之后": (1207, 1207),
        }
        for raw, (ys, ye) in bounded_cases.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.time_type, item.year_start, item.year_end), ("bounded", ys, ye))

        pre_song_cases = {
            "唐高宗时": 649,
            "梁": 502,
            "战国": -475,
            "《周礼》所载制度": -1046,
            "王莽新朝": 9,
            "南齐时期": 479,
        }
        for raw, yr in pre_song_cases.items():
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertEqual((item.time_type, item.year_start), ("pre_song", yr))

    def test_only_genuinely_unparseable_values_lack_year(self):
        for raw in ("未知", "修理工程完毕", "北宋淳化九年", "北宋景德五年"):
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertIsNone(item.year_start)
                self.assertEqual(item.time_type, "unresolved")

    def test_explicit_undated_markers_classify_as_undated(self):
        for raw in ("", "原文未载", "原文未载时间", "未载"):
            with self.subTest(raw=raw):
                item = normalize_time(raw)
                self.assertIsNone(item.year_start)
                self.assertIsNone(item.year_end)
                self.assertEqual(item.time_type, "undated")

    def test_yuanfeng_parity_between_normalize_and_v3(self):
        from normalize_times import parse_v3_raw_time
        for raw, expected in [
            ("元丰后", ("bounded", 1082, 1082, None)),
            ("北宋元丰后", ("bounded", 1082, 1082, None)),
            ("元丰改制后", ("bounded", 1082, 1082, None)),
            ("元丰以后", ("bounded", 1085, 1085, None)),
            ("元丰改制", ("exact", 1082, 1082, 5)),
        ]:
            with self.subTest(raw=raw):
                nt = normalize_time(raw)
                v3 = parse_v3_raw_time(raw)
                self.assertEqual((nt.time_type, nt.year_start, nt.year_end, nt.month), expected)
                self.assertEqual((v3[0], v3[1], v3[2], v3[3]), expected)


if __name__ == "__main__":
    unittest.main()
