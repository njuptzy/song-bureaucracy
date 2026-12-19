#!/usr/bin/env python3
"""宋代及前朝纪年文本解析、区间折算与 `NormalizedTimes` 派生表构建工具。"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

ERA_RANGES_PATH = Path(__file__).resolve().parent.parent / "shared" / "era_ranges.json"


def load_era_ranges() -> dict:
    """加载全仓单一真源 `vis/shared/era_ranges.json`。"""
    return json.loads(ERA_RANGES_PATH.read_text(encoding="utf-8"))


ERA_RANGES_CONFIG = load_era_ranges()
SONG_YEAR_START = int(ERA_RANGES_CONFIG["songBounds"]["start"])
SONG_YEAR_END = int(ERA_RANGES_CONFIG["songBounds"]["end"])
_FUZZY_PERIOD_MAP: dict[str, tuple[int, int, str]] = {
    tok: (int(entry["yearStart"]), int(entry["yearEnd"]), str(entry["note"]))
    for entry in ERA_RANGES_CONFIG["fuzzyPeriods"]
    for tok in entry["tokens"]
}
_ONE_SIDED_ANCHOR_MAP: dict[str, tuple[int, str, str]] = {
    tok: (int(entry["year"]), str(entry["side"]), str(entry["note"]))
    for entry in ERA_RANGES_CONFIG["oneSidedAnchors"]
    for tok in entry["tokens"]
}
_EXACT_EVENT_ANCHOR_MAP: dict[str, tuple[int, int | None, str]] = {
    tok: (int(entry["year"]), entry.get("month"), str(entry["note"]))
    for entry in ERA_RANGES_CONFIG["exactEventAnchors"]
    for tok in entry["tokens"]
}
_PRE_SONG_PERIOD_MAP: dict[str, tuple[int, int, str]] = {
    tok: (int(entry["yearStart"]), int(entry["yearEnd"]), str(entry["note"]))
    for entry in ERA_RANGES_CONFIG["preSongPeriods"]
    for tok in entry["tokens"]
}
PRE_SONG_PREFIXES: tuple[str, ...] = tuple(ERA_RANGES_CONFIG["preSongPrefixes"])
_ONE_SIDED_SUFFIX_RE = re.compile(r"(?:以后|之后|以来|以前|之前|[前后起])$")
_EXACT_EVENT_ANCHOR_RE = re.compile(r"元丰(?:改制|新制)$")
_ONE_SIDED_YUANFENG_AFTER_RE = re.compile(r"元丰(?:改制|新制|正名)(?:以后|之后|后)|^(?:北宋)?元丰后$")
_ONE_SIDED_YUANFENG_BEFORE_RE = re.compile(r"元丰(?:改制|新制|正名)(?:以前|之前|前)|^(?:北宋)?元丰前$")


REFERENCE_SOURCES = {
    "year_era_table": (
        "教育部《重编国语辞典修订本》附录：中国历代年号表（宋，960—1279）",
        "https://dict.revised.moe.edu.tw/appendix.jsp?ID=3&page=4&la=0&powerMode=0&SN=%E5%AE%8B%20(%E8%A5%BF%E5%85%83960%EF%BD%9E1279)",
    ),
    "calendar_reference": (
        "中央研究院数位文化中心：两千年中西历转换",
        "https://sinocal.sinica.edu.tw/",
    ),
    "emperor_reign_table": (
        "《宋史》本纪一至四十七（帝王次序与在位边界；公元年与年号表交叉核对）",
        "https://zh.wikisource.org/wiki/宋史",
    ),
}

NORMALIZED_TIME_TYPES = ("exact", "range", "bounded", "undated", "pre_song", "unresolved")

RULE_SUMMARY = (
    "年号换算公元年；原文明示起止的时间为range；宋代、两宋、北宋、南宋等无边界"
    "表达保留为undated；宋初、帝王在位期、改制前后及其他有边界的"
    "模糊阶段词取可审计的起始或事件边界年作为bounded锚点；"
    "宋前年号与朝代源流保留为pre_song但同时写入数值年；"
    "非法年号年次不退化为年号范围；"
    "农历月、闰月、日仅用于同年排序；原始 Timepoints.time 保持不变"
)

# 仅记录年号首年与末年公元年份；农历月日不折算为公历月日。
ERA_YEARS: dict[str, tuple[int, int]] = {
    # 宋前辞典源流中实际出现、且年次可可靠换算的年号。
    "太初": (-104, -101),
    "元寿": (-2, -1),
    "建武": (25, 56),
    "延熹": (158, 167),
    "建安": (196, 220),
    "黄初": (220, 226),
    "元康": (291, 299),
    "北魏太和": (477, 499),
    "唐太和": (827, 835),
    "太和": (477, 499),
    "南朝梁天监": (502, 519),
    "开皇": (581, 600),
    "大业": (605, 618),
    "武德": (618, 626),
    "贞观": (627, 649),
    "永徽": (650, 655),
    "显庆": (656, 661),
    "龙朔": (661, 663),
    "仪凤": (676, 679),
    "永淳": (682, 683),
    "光宅": (684, 684),
    "垂拱": (685, 688),
    "永昌": (689, 689),
    "万岁通天": (696, 697),
    "久视": (700, 700),
    "长安": (701, 704),
    "神龙": (705, 707),
    "景龙": (707, 710),
    "开元": (713, 741),
    "天宝": (742, 756),
    "至德": (756, 758),
    "乾元": (758, 760),
    "永泰": (765, 766),
    "大历": (766, 779),
    "建中": (780, 783),
    "兴元": (784, 784),
    "贞元": (785, 805),
    "元和": (806, 820),
    "大和": (827, 835),
    "咸通": (860, 874),
    "天复": (901, 904),
    "天祐": (904, 907),
    "开平": (907, 910),
    "同光": (923, 926),
    "天成": (926, 930),
    "长兴": (930, 933),
    "天福": (936, 944),
    "开运": (944, 947),
    "显德": (954, 960),
    "建隆": (960, 963),
    "乾德": (963, 968),
    "开宝": (968, 976),
    "太平兴国": (976, 984),
    "雍熙": (984, 987),
    "端拱": (988, 989),
    "淳化": (990, 994),
    "至道": (995, 997),
    "咸平": (998, 1003),
    "景德": (1004, 1007),
    "大中祥符": (1008, 1016),
    "祥符": (1008, 1016),
    "天禧": (1017, 1021),
    "乾兴": (1022, 1022),
    "天圣": (1023, 1032),
    "明道": (1032, 1033),
    "景祐": (1034, 1038),
    "宝元": (1038, 1040),
    "康定": (1040, 1041),
    "庆历": (1041, 1048),
    "皇祐": (1049, 1054),
    "至和": (1054, 1056),
    "嘉祐": (1056, 1063),
    "治平": (1064, 1067),
    "熙宁": (1068, 1077),
    "元丰": (1078, 1085),
    "元祐": (1086, 1094),
    "绍圣": (1094, 1098),
    "元符": (1098, 1100),
    "建中靖国": (1101, 1101),
    "崇宁": (1102, 1106),
    "大观": (1107, 1110),
    "政和": (1111, 1118),
    "重和": (1118, 1118),
    "宣和": (1119, 1125),
    "靖康": (1126, 1127),
    "建炎": (1127, 1130),
    "绍兴": (1131, 1162),
    "隆兴": (1163, 1164),
    "乾道": (1165, 1173),
    "淳熙": (1174, 1189),
    "绍熙": (1190, 1194),
    "庆元": (1195, 1200),
    "嘉泰": (1201, 1204),
    "开禧": (1205, 1207),
    "嘉定": (1208, 1224),
    "宝庆": (1225, 1227),
    "绍定": (1228, 1233),
    "端平": (1234, 1236),
    "嘉熙": (1237, 1240),
    "淳祐": (1241, 1252),
    "宝祐": (1253, 1258),
    "开庆": (1259, 1259),
    "景定": (1260, 1264),
    "咸淳": (1265, 1274),
    "德祐": (1275, 1276),
    "景炎": (1276, 1278),
    "祥兴": (1278, 1279),
}

# 宋代时间轴按年末截面显示在位君主。交接发生在同一公元年时，相邻记录
# 可共享边界年；前端以后一位君主的起始年作为前一段的视觉右边界。
SONG_EMPEROR_REIGNS: tuple[dict[str, str | int], ...] = (
    {"name": "太祖", "personal_name": "赵匡胤", "start": 960, "end": 976, "phase": "北宋"},
    {"name": "太宗", "personal_name": "赵炅", "start": 976, "end": 997, "phase": "北宋"},
    {"name": "真宗", "personal_name": "赵恒", "start": 997, "end": 1022, "phase": "北宋"},
    {"name": "仁宗", "personal_name": "赵祯", "start": 1022, "end": 1063, "phase": "北宋"},
    {"name": "英宗", "personal_name": "赵曙", "start": 1063, "end": 1067, "phase": "北宋"},
    {"name": "神宗", "personal_name": "赵顼", "start": 1067, "end": 1085, "phase": "北宋"},
    {"name": "哲宗", "personal_name": "赵煦", "start": 1085, "end": 1100, "phase": "北宋"},
    {"name": "徽宗", "personal_name": "赵佶", "start": 1100, "end": 1125, "phase": "北宋"},
    {"name": "钦宗", "personal_name": "赵桓", "start": 1126, "end": 1127, "phase": "北宋"},
    {"name": "高宗", "personal_name": "赵构", "start": 1127, "end": 1162, "phase": "南宋"},
    {"name": "孝宗", "personal_name": "赵昚", "start": 1162, "end": 1189, "phase": "南宋"},
    {"name": "光宗", "personal_name": "赵惇", "start": 1189, "end": 1194, "phase": "南宋"},
    {"name": "宁宗", "personal_name": "赵扩", "start": 1194, "end": 1224, "phase": "南宋"},
    {"name": "理宗", "personal_name": "赵昀", "start": 1224, "end": 1264, "phase": "南宋"},
    {"name": "度宗", "personal_name": "赵禥", "start": 1264, "end": 1274, "phase": "南宋"},
    {"name": "恭帝", "personal_name": "赵㬎", "start": 1274, "end": 1276, "phase": "南宋"},
    {"name": "端宗", "personal_name": "赵昰", "start": 1276, "end": 1278, "phase": "南宋"},
    {"name": "帝昺", "personal_name": "赵昺", "start": 1278, "end": 1279, "phase": "南宋"},
)

ERA_PATTERN = re.compile(
    "|".join(re.escape(name) for name in sorted(ERA_YEARS, key=len, reverse=True))
)
NUMBER_CHARS = "元〇零一二三四五六七八九十廿卅两"
CHINESE_DIGITS = {
    "零": 0, "一": 1, "二": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
}
YEAR_PATTERN = re.compile(rf"([{NUMBER_CHARS}]+)[年载]")
MONTH_PATTERN = re.compile(rf"(?P<leap>闰)?(?P<month>正|冬|腊|[{NUMBER_CHARS}]+)月")
DAY_PATTERN = re.compile(rf"(?P<day>[初{NUMBER_CHARS}]+)日")
GANZHI_PATTERN = re.compile(r"([甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥])")

SONG_MARKERS = (
    "宋代", "北宋", "南宋", "两宋", "宋初", "宋前期", "宋末",
    "太宗朝", "真宗朝", "仁宗朝", "英宗", "神宗朝", "哲宗朝", "徽宗朝",
    "孝宗朝", "宁宗",
)
PRE_SONG_MARKERS = (
    "西汉", "秦", "魏", "晋", "北周", "隋", "唐", "五代",
    "后唐", "后晋", "后汉", "南唐", "黄初", "开元", "大历", "贞元", "长安",
)
KNOWN_INVALID_TIMES = {"北宋东京", "南宋官品", "南宋宣庆二年"}
GENERIC_NAMED_SONG_PERIODS = {
    "两宋", "北宋", "北宋时期", "北宋（未载具体年月）",
    "南宋", "南宋时", "南宋时期", "南宋（未载具体年月）",
    "南宋临安府（未载具体年月）", "宋代", "宋代千户以上县",
    "宋代逐县置一员", "宋代（县分十等）", "宋代（未载具体年月）",
}

# 模糊时期记为区间（bounded）：只知事件落在区间内某一年，不把原文升级为精确纪年。
# 起止相同的确定边界年（如“元丰改制”指元丰五年、“英宗即位”指即位年）记为 exact；
# 带“前/后/以前/以后/之前/之后/起/以来”的相对表达统一记为单侧 bounded（不虚构月份）。
# 规则从具体到一般匹配，避免“北宋元丰改制后”先被“北宋”截获、“南宋前期”被“宋前期”截获。
TIME_RANGE_PATTERNS: tuple[tuple[re.Pattern[str], int, int, str], ...] = (
    (re.compile(r"五代、宋"), 960, 960, "跨五代、宋的时间按进入宋朝的960年锚定"),
    (_ONE_SIDED_YUANFENG_BEFORE_RE, 1081, 1081, "元丰改制以前（单侧上界锚定 1081）"),
    (_ONE_SIDED_YUANFENG_AFTER_RE, 1082, 1082, "元丰改制以后（单侧下界锚定 1082）"),
    (re.compile(r"元丰(?:改制|新制)$"), 1082, 1082, "元丰改制按元丰五年锚定"),
    (re.compile(r"^(?:官制(?:既)?行|自厘正百司|直至罢三司)$"), 1082, 1082, "元丰五年官制改制与罢三司之年"),
    (re.compile(r"南宋中兴以来"), 1127, 1127, "南宋中兴以来，按南宋起点锚定"),
    (re.compile(r"北宋末、?南宋初|南宋初|南渡初"), *_FUZZY_PERIOD_MAP["南宋初"]),
    (re.compile(r"南宋前期"), *_FUZZY_PERIOD_MAP["南宋前期"]),
    (re.compile(r"宋金议和(?:之)?后"), 1141, 1279, "绍兴和议以后，约束在南宋"),
    (re.compile(r"高宗内禅(?:后|以后|之后)?"), 1162, 1279, "高宗内禅（1162）以后，约束在南宋"),
    (re.compile(r"中兴(?:后|以后|之后)|南渡(?:以来|后|以后|之后)|渡江(?:后|以后|之后)|及南渡"), 1127, 1279, "南渡／中兴以后，约束在南宋"),
    (re.compile(r"宋立国之初|北宋建国之初|宋开国之初|宋初|北宋初|^国初$"), *_FUZZY_PERIOD_MAP["宋初"]),
    (re.compile(r"宋前期|北宋前期"), *_FUZZY_PERIOD_MAP["宋前期"]),
    (re.compile(r"(?:北宋)?熙丰(?:变法)?(?:期间|间|时期|时)"), *_FUZZY_PERIOD_MAP["熙丰"]),
    (re.compile(r"(?:北宋)?政宣(?:间|时期|时)"), *_FUZZY_PERIOD_MAP["政宣"]),
    (re.compile(r"(?:宋|北宋)?真宗即位(?:时|之初)?"), 997, 997, "真宗即位年"),
    (re.compile(r"(?:北宋)?英宗即位"), 1063, 1063, "英宗即位年"),
    (re.compile(r"(?:北宋)?徽宗即位"), 1100, 1100, "徽宗即位年"),
    (re.compile(r"(?:宋|南宋)?孝宗即位(?:时|之初)?"), 1162, 1162, "孝宗即位年"),
    (re.compile(r"(?:宋|北宋)?仁宗(?:朝)?(?:以后|之后|后)"), 1063, 1279, "仁宗以后，约自仁宗末年起"),
    (re.compile(r"^祖宗(?:朝)?$"), 960, 1127, "祖宗朝泛指北宋"),
    (re.compile(r"^(?:国朝(?:（指宋朝）)?|宋制|本朝(?:旧制|旧法)?|入宋后)$"), 960, 1279, "仅知属于宋代，未载具体年份"),
)

# 仅在未检出更精确年号时才回退匹配的帝号在位期（避免“宁宗朝开禧北伐”被宽泛的“宁宗朝”吞没）
EMPEROR_REIGN_FALLBACK_PATTERNS: tuple[tuple[re.Pattern[str], int, int, str], ...] = (
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?太祖(?:朝|时期|时)|^太祖$"), 960, 976, "太祖在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?太宗(?:朝|时期|时)|^太宗$"), 976, 997, "太宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?真宗(?:朝|时期|时)|^真宗$"), 997, 1022, "真宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?仁宗(?:朝|时期|时)|^仁宗$"), 1022, 1063, "仁宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?英宗(?:朝|时期|时)|^英宗$"), 1063, 1067, "英宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?神宗(?:朝|时期|时)|^神宗$"), 1067, 1085, "神宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?哲宗(?:朝|时期|时)|^哲宗$"), 1085, 1100, "哲宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:北宋|国朝|宋)?徽宗(?:朝|时期|时)|^徽宗$"), 1100, 1125, "徽宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:南宋|国朝|宋)?高宗(?:朝|时期|时)|^高宗$"), 1127, 1162, "高宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:南宋|国朝|宋)?孝宗(?:朝|时期|时)|^孝宗$"), 1162, 1189, "孝宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:南宋|国朝|宋)?宁宗(?:朝|时期|时)|^宁宗$"), 1194, 1224, "宁宗在位期"),
    (re.compile(r"(?<![唐汉晋魏隋辽金明清])(?:南宋|国朝|宋)?理宗(?:朝|时期|时)|^理宗$"), 1224, 1264, "理宗在位期"),
)

PRE_SONG_TIME_ANCHORS: tuple[tuple[re.Pattern[str], int, str], ...] = (
    (re.compile(r"鲁襄公二十七年"), -546, "鲁襄公二十七年，公元前546年"),
    (re.compile(r"战国秦武王二年"), -309, "秦武王二年，公元前309年"),
    (re.compile(r"战国秦昭王"), -306, "秦昭襄王即位年，公元前306年"),
    (re.compile(r"战国(?:时期)?"), -475, "战国时期起点，公元前475年"),
    (re.compile(r"王莽新朝"), 9, "新朝起点，公元9年"),
    (re.compile(r"三国吴(?:时期)?"), 222, "三国吴起点，公元222年"),
    (re.compile(r"汉武帝时"), -141, "汉武帝即位年，公元前141年"),
    (re.compile(r"西汉高后元年"), -187, "高后元年，公元前187年"),
    (re.compile(r"西汉文帝时"), -180, "汉文帝即位年，公元前180年"),
    (re.compile(r"西汉成帝时"), -33, "汉成帝即位年，公元前33年"),
    (re.compile(r"西晋武帝时"), 266, "晋武帝即位年，公元266年"),
    (re.compile(r"隋文帝六年"), 586, "隋文帝六年，公元586年"),
    (re.compile(r"西魏废帝元年"), 552, "西魏废帝元年，公元552年"),
    (re.compile(r"隋文帝时"), 581, "隋文帝开皇元年，公元581年"),
    (re.compile(r"隋炀帝"), 604, "隋炀帝即位年，公元604年"),
    (re.compile(r"唐高祖|唐初|唐代|唐朝|^唐$"), 618, "唐朝起点，公元618年"),
    (re.compile(r"唐高宗(?:即位)?(?:之)?(?:初|时|朝)"), 649, "唐高宗即位年，公元649年"),
    (re.compile(r"唐玄宗朝"), 712, "唐玄宗即位年，公元712年"),
    (re.compile(r"唐德宗"), 779, "唐德宗即位年，公元779年"),
    (re.compile(r"唐宪宗"), 805, "唐宪宗即位年，公元805年"),
    (re.compile(r"唐宣宗朝"), 846, "唐宣宗即位年，公元846年"),
    (re.compile(r"唐昭宗"), 888, "唐昭宗即位年，公元888年"),
    (re.compile(r"唐末"), 875, "唐末按乾符元年后时段锚定，公元875年"),
    (re.compile(r"后梁末帝"), 913, "后梁末帝即位年，公元913年"),
    (re.compile(r"西汉初|西汉"), -202, "西汉起点，公元前202年"),
    (re.compile(r"西周初|西周|周代|^周$|《周礼》所载制度|周朝中叶"), -1046, "西周起点，公元前1046年"),
    (re.compile(r"两汉|汉代|汉朝"), -202, "汉朝起点，公元前202年"),
    (re.compile(r"东汉初|东汉"), 25, "东汉起点，公元25年"),
    (re.compile(r"春秋"), -770, "春秋时期起点，公元前770年"),
    (re.compile(r"先秦|秦汉|秦代|^秦$"), -221, "秦朝起点，公元前221年"),
    (re.compile(r"三国魏|曹魏|^魏$"), 220, "曹魏起点，公元220年"),
    (re.compile(r"魏晋|晋代|晋朝|两晋|^晋$|西晋"), 266, "西晋起点，公元266年"),
    (re.compile(r"东晋"), 317, "东晋起点，公元317年"),
    (re.compile(r"北魏|后魏"), 386, "北魏起点，公元386年"),
    (re.compile(r"西魏"), 535, "西魏起点，公元535年"),
    (re.compile(r"北周"), 557, "北周起点，公元557年"),
    (re.compile(r"隋唐|隋初|隋代|隋朝|^隋$"), 581, "隋朝起点，公元581年"),
    (re.compile(r"南朝宋齐以后"), 502, "南朝齐结束后的边界，公元502年"),
    (re.compile(r"南朝宋、北齐|南朝宋"), 420, "南朝宋起点，公元420年"),
    (re.compile(r"南朝齐|南齐(?:时期)?"), 479, "南朝齐起点，公元479年"),
    (re.compile(r"南朝梁|梁武帝|^梁$"), 502, "南朝梁起点，公元502年"),
    (re.compile(r"南朝陈"), 557, "南朝陈起点，公元557年"),
    (re.compile(r"北齐"), 550, "北齐起点，公元550年"),
    (re.compile(r"唐、五代|汉至唐"), 618, "复合时期按最早朝代起点锚定"),
    (re.compile(r"五代、宋|五代十国|五代藩镇|^五代$"), 907, "五代起点，公元907年"),
    (re.compile(r"后梁"), 907, "后梁起点，公元907年"),
    (re.compile(r"后唐"), 923, "后唐起点，公元923年"),
    (re.compile(r"后晋"), 936, "后晋起点，公元936年"),
    (re.compile(r"后汉"), 947, "后汉起点，公元947年"),
    (re.compile(r"后蜀"), 934, "后蜀起点，公元934年"),
    (re.compile(r"后周"), 951, "后周起点，公元951年"),
    (re.compile(r"殷商|三代时期"), -1600, "商代／三代约始于公元前1600年"),
)

NAMED_TIME_RANGES: dict[str, tuple[int, int, str]] = {
    # 朝代范围
    "两宋": (960, 1279, "两宋朝代范围"),
    "北宋": (960, 1127, "北宋朝代范围"),
    "北宋时期": (960, 1127, "北宋朝代范围"),
    "北宋（未载具体年月）": (960, 1127, "未载具体年月，仅能约束在北宋"),
    "南宋": (1127, 1279, "南宋朝代范围"),
    "南宋时": (1127, 1279, "南宋朝代范围"),
    "南宋时期": (1127, 1279, "南宋朝代范围"),
    "南宋（未载具体年月）": (1127, 1279, "未载具体年月，仅能约束在南宋"),
    "南宋临安府（未载具体年月）": (1127, 1279, "未载具体年月，仅能约束在南宋"),
    "宋代": (960, 1279, "宋代朝代范围"),
    "宋代千户以上县": (960, 1279, "时间字段含宋代制度描述，仅能约束在宋代"),
    "宋代逐县置一员": (960, 1279, "时间字段含宋代制度描述，仅能约束在宋代"),
    "宋代（县分十等）": (960, 1279, "时间字段含宋代制度描述，仅能约束在宋代"),
    "宋代（未载具体年月）": (960, 1279, "未载具体年月，仅能约束在宋代"),

    # 帝王在位期与复合年号期
    "北宋仁宗朝": (1022, 1063, "仁宗在位期，按公元年粒度"),
    "北宋哲宗朝": (1085, 1100, "哲宗在位期，按公元年粒度"),
    "北宋太宗、真宗亲王时期": (976, 1022, "太宗至真宗在位期，按公元年粒度"),
    "北宋太祖、太宗朝": (960, 997, "太祖至太宗在位期，按公元年粒度"),
    "北宋太祖太宗朝": (960, 997, "太祖至太宗在位期，按公元年粒度"),
    "北宋徽宗朝": (1100, 1125, "徽宗在位期，按公元年粒度"),
    "徽宗朝": (1100, 1125, "徽宗在位期，按公元年粒度"),
    "北宋真宗朝": (997, 1022, "真宗在位期，按公元年粒度"),
    "真宗朝": (997, 1022, "真宗在位期，按公元年粒度"),
    "北宋神宗朝": (1067, 1085, "神宗在位期，按公元年粒度"),
    "北宋熙丰间": (1068, 1085, "熙宁、元丰复合时期"),
    "北宋熙丰时期": (1068, 1085, "熙宁、元丰复合时期"),

    # 有明确朝代上下文的相对时间。边界年保留重叠以反映年粒度。
    "元祐后": (1094, 1127, "元祐以后，约束在北宋"),
    "元祐后（约北宋哲宗元祐年间及以后）": (1094, 1127, "元祐以后，约束在北宋"),
    "北宋元丰后": (1082, 1082, "元丰改制以后（单侧下界锚定 1082）"),
    "北宋太宗朝后": (997, 1127, "太宗朝以后，约束在北宋"),
    "北宋徽宗朝后": (1125, 1127, "徽宗朝以后，约束在北宋"),
    "北宋景德后": (1007, 1127, "景德以后，约束在北宋"),
    "北宋熙宁后": (1077, 1127, "熙宁以后，约束在北宋"),
    "北宋真宗朝后": (1022, 1127, "真宗朝以后，约束在北宋"),
    "北宋神宗朝起": (1067, 1127, "自神宗朝起，约束在北宋"),
    "北宋英宗即位前": (960, 1063, "英宗即位以前，约束在北宋"),
    "北宋英宗即位后": (1063, 1127, "英宗即位以后，约束在北宋"),
    "北宋英宗治平后": (1067, 1127, "治平以后，约束在北宋"),
    "南宋乾道以后": (1173, 1279, "乾道以后，约束在南宋"),
    "南宋孝宗朝以后": (1189, 1279, "孝宗朝以后，约束在南宋"),
    "南宋开禧后": (1207, 1279, "开禧以后，约束在南宋"),
    "南宋绍兴后": (1162, 1279, "绍兴以后，约束在南宋"),
    "南宋绍熙后": (1194, 1279, "绍熙以后，约束在南宋"),
    "南宋隆兴后": (1164, 1279, "隆兴以后，约束在南宋"),
    "隆兴以后": (1164, 1279, "隆兴以后，约束在南宋"),
    "天圣前": (960, 1023, "天圣以前，约束在北宋"),
    "政和前": (960, 1111, "政和以前，约束在北宋"),
}

NAMED_EXACT_YEARS: dict[str, tuple[int, str]] = {
    "北宋英宗即位": (1063, "英宗即位年，当前仅精确到公元年"),
}


def chinese_number(text: str) -> int | None:
    """将年号年次与月日中的小型汉字数字（含元、正、廿、卅、十等）转换为整数。

    Args:
        text: 汉字数字字符串。

    Returns:
        转换后的整数；空串或无法解析时返回 None。
    """
    text = text.strip().replace("初", "").replace("两", "二")
    if not text:
        return None
    if text in {"元", "正"}:
        return 1
    text = text.replace("〇", "零")
    if text.startswith("卅"):
        return 30 + (chinese_number(text[1:]) or 0)
    if text.startswith("廿"):
        return 20 + (chinese_number(text[1:]) or 0)
    if "十" in text:
        left, right = text.split("十", 1)
        tens = CHINESE_DIGITS.get(left, 1) if left else 1
        ones = CHINESE_DIGITS.get(right, 0) if right else 0
        return tens * 10 + ones
    if all(ch in CHINESE_DIGITS for ch in text):
        value = 0
        for ch in text:
            value = value * 10 + CHINESE_DIGITS[ch]
        return value
    return None


def parse_month_day(text: str) -> tuple[int | None, int, int | None, str | None, str | None]:
    """从纪年片段中解析农历月份、闰月标记、日期（数字日或干支日）及原始月日文本。

    对仅写“闰月”而未指明月序的记载保留 `is_leap_month=1` 与 `'闰月'` 文本，不虚构数字月份参与排序。

    Args:
        text: 年号年次之后的月日文本片段。

    Returns:
        五元组 `(month, is_leap_month, day, month_text, day_text)`。
    """
    month_match = MONTH_PATTERN.search(text)
    if not month_match:
        if "闰月" in text:
            ganzhi_match = GANZHI_PATTERN.search(text.split("闰月", 1)[1])
            return None, 1, None, "闰月", ganzhi_match.group(1) if ganzhi_match else None
        return None, 0, None, None, None

    raw_month = month_match.group("month")
    if raw_month == "正":
        month = 1
    elif raw_month == "冬":
        month = 11
    elif raw_month == "腊":
        month = 12
    else:
        month = chinese_number(raw_month)

    suffix = text[month_match.end():]
    day_match = DAY_PATTERN.search(suffix)
    if day_match:
        raw_day = day_match.group("day")
        day = chinese_number(raw_day)
        day_text = raw_day + "日"
    else:
        ganzhi_match = GANZHI_PATTERN.search(suffix)
        day = None
        day_text = ganzhi_match.group(1) if ganzhi_match else None

    return (
        month,
        1 if month_match.group("leap") else 0,
        day,
        ("闰" if month_match.group("leap") else "") + raw_month + "月",
        day_text,
    )


def range_split(raw: str) -> tuple[str, str] | None:
    """在不误拆“至和”“至道”等含“至”字年号的前提下，按区间连词“至”切分起止纪年字符串。

    Args:
        raw: 原始纪年字符串。

    Returns:
        切分成功返回 `(left, right)` 二元组，否则返回 None。
    """
    for index, char in enumerate(raw):
        if char == "至" and "年" in raw[:index] and "年" in raw[index + 1:]:
            return raw[:index], raw[index + 1:]
    return None


def make_sort_order(year: int, month: int | None, leap: int, day: int | None) -> int:
    """根据公元年、月份、闰月标记与日期计算单调递增的整数排序键（平月排在同月闰月之前）。

    Args:
        year: 公元年份整数。
        month: 农历月份（1–12）或 None。
        leap: 闰月标记（0 或 1）。
        day: 农历日（1–30）或 None。

    Returns:
        用于时间线排序的整数键值。
    """
    month_order = (month or 0) * 2 + (leap if month else 0)
    return year * 100_000 + month_order * 100 + (day or 0)


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE = ROOT / "output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.db"
DEFAULT_OUTPUT = ROOT / "vis/data/song_bureaucracy_v2_normalized.db"
DEFAULT_REPORT = ROOT / "vis/reports/time-normalization-report.md"

NORMALIZATION_VERSION = "1.7.0"

_UPSERT_NORMALIZED_SQL = """
INSERT INTO NormalizedTimes (
    timepoint_id, time_type, year_start, year_end,
    month, day, is_leap_month,
    end_month, end_day, end_is_leap_month,
    sort_order, parse_note
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(timepoint_id) DO UPDATE SET
    time_type=excluded.time_type,
    year_start=excluded.year_start,
    year_end=excluded.year_end,
    month=excluded.month,
    day=excluded.day,
    is_leap_month=excluded.is_leap_month,
    end_month=excluded.end_month,
    end_day=excluded.end_day,
    end_is_leap_month=excluded.end_is_leap_month,
    sort_order=excluded.sort_order,
    parse_note=excluded.parse_note
"""


@dataclass(frozen=True)
class Endpoint:
    """单个明确年号纪年端点的解析结果数据结构（含年号、年次、公元年、月、闰月标记、日及原文月日文本）。"""

    era: str
    era_year: int
    year: int
    month: int | None
    is_leap_month: int
    day: int | None
    month_text: str | None
    day_text: str | None


@dataclass(frozen=True)
class Normalized:
    """时间点原始纪年文本标准化后的完整结构（区分 `exact`、`range`、`bounded`、`pre_song`、`undated`、`unresolved`）。"""

    year_start: int | None
    year_end: int | None
    month: int | None
    is_leap_month: int
    day: int | None
    end_month: int | None
    end_is_leap_month: int
    end_day: int | None
    month_text: str | None
    day_text: str | None
    end_month_text: str | None
    end_day_text: str | None
    sort_order: int | None
    time_type: str
    parse_note: str | None = None


def parse_endpoint(text: str, default_era: str | None = None) -> Endpoint | None:
    """解析单个带年号（或继承前一年号）的纪年端点并校验年次未超出该年号存续范围。

    Args:
        text: 单个端点纪年字符串。
        default_era: 起止区间右端点省略年号时继承的左端点年号，可选。

    Returns:
        解析合法时返回 `Endpoint` 实例，否则返回 None。
    """
    era_matches = list(ERA_PATTERN.finditer(text))
    era = era_matches[-1].group(0) if era_matches else default_era
    if era is None:
        return None

    search_start = era_matches[-1].end() if era_matches else 0
    year_match = YEAR_PATTERN.search(text, search_start)
    if not year_match:
        return None
    era_year = chinese_number(year_match.group(1))
    if era_year is None:
        return None

    start, end = ERA_YEARS[era]
    year = start + era_year - 1
    if not start <= year <= end:
        return None

    month, leap, day, month_text, day_text = parse_month_day(text[year_match.end():])
    return Endpoint(era, era_year, year, month, leap, day, month_text, day_text)


def make_year_range(
    start: int,
    end: int,
    note: str | None = None,
    *,
    time_type: str = "range",
) -> Normalized:
    """构造起止公元年已知的区间型 `Normalized` 记录。

    Args:
        start: 起始公元年。
        end: 结束公元年。
        note: 可选解析说明。
        time_type: 时间类型标识（默认 `'range'`）。

    Returns:
        对应的 `Normalized` 数据实例。
    """
    return Normalized(
        start, end, None, 0, None, None, 0, None,
        None, None, None, None,
        make_sort_order(start, None, 0, None), time_type, note,
    )


def make_time_anchor(year: int, note: str, *, pre_song: bool = False) -> Normalized:
    """构造带数值排序边界但非精确发生年的 `Normalized` 锚点（区分宋前 `pre_song` 与宋代有界 `bounded`）。

    Args:
        year: 边界锚点公元年份。
        note: 边界换算依据说明。
        pre_song: 是否属于北宋建国（960 年）之前的时代锚点。

    Returns:
        对应的 `Normalized` 数据实例。
    """
    return Normalized(
        year, year, None, 0, None, None, 0, None,
        None, None, None, None,
        make_sort_order(year, None, 0, None),
        "pre_song" if pre_song else "bounded",
        note,
    )


def make_exact_year(year: int, note: str) -> Normalized:
    """构造由明确制度事件或年号边界（如“元丰改制”）确定的单一年份 `exact` 记录。

    Args:
        year: 确定的公元年份。
        note: 定年依据说明。

    Returns:
        `time_type='exact'` 的 `Normalized` 实例。
    """
    return Normalized(
        year, year, None, 0, None, None, 0, None,
        None, None, None, None,
        make_sort_order(year, None, 0, None), "exact", note,
    )


def make_bounded_range(start: int, end: int, note: str) -> Normalized:
    """构造起止历史边界均已知但具体发生年不确定的有界时期 `Normalized` 记录。

    Args:
        start: 下界公元年。
        end: 上界公元年。
        note: 时期边界依据说明。

    Returns:
        `time_type` 为 `'bounded'`（或 960 年前为 `'pre_song'`）的 `Normalized` 实例。
    """
    return Normalized(
        start, end, None, 0, None, None, 0, None,
        None, None, None, None,
        make_sort_order(start, None, 0, None),
        "pre_song" if end < 960 else "bounded", note,
    )


def make_undated(note: str) -> Normalized:
    """构造仅能确认属宋代、无可用年份边界的 `undated` 标准化记录。

    Args:
        note: 未定年原因说明。

    Returns:
        `time_type='undated'` 的 `Normalized` 实例。
    """
    return Normalized(
        None, None, None, 0, None, None, 0, None,
        None, None, None, None,
        None, "undated", note,
    )


def is_generic_song_period(raw: str) -> bool:
    """判断原始时间表述是否仅泛指“宋代／北宋／南宋／两宋”而无更细的时期或年号边界。

    Args:
        raw: 原始时间字符串。

    Returns:
        属于纯朝代泛称时返回 True，否则返回 False。
    """
    if raw in ("宋", "宋时", "宋朝"):
        return True
    if not raw.startswith(("宋代", "两宋", "北宋", "南宋")):
        return False
    if raw in NAMED_TIME_RANGES and raw not in GENERIC_NAMED_SONG_PERIODS:
        return False
    if ERA_PATTERN.search(raw) or YEAR_PATTERN.search(raw):
        return False
    return not any(marker in raw for marker in (
        "初", "前期", "中期", "后期", "末", "改制", "新制", "朝", "即位",
    ))


def invalid_era_year(raw: str) -> tuple[str, int] | None:
    """检测原始纪年中是否存在明确写出但超出该年号实际存续年数的越界年次。

    Args:
        raw: 原始时间字符串。

    Returns:
        发现越界年次时返回 `(年号名, 越界年次)` 二元组，否则返回 None。
    """
    for era_match in ERA_PATTERN.finditer(raw):
        year_match = YEAR_PATTERN.search(raw, era_match.end())
        if not year_match:
            continue
        next_era = ERA_PATTERN.search(raw, era_match.end())
        if next_era and next_era.start() < year_match.start():
            continue
        era_year = chinese_number(year_match.group(1))
        if era_year is None:
            continue
        start, end = ERA_YEARS[era_match.group(0)]
        if not start <= start + era_year - 1 <= end:
            return era_match.group(0), era_year
    return None


def normalize_time(raw: str) -> Normalized:
    """将单条原始纪年字符串解析为结构化 `Normalized` 对象（严格区分精确年、区间、计算有界期、宋前、未载年月与解析失败）。

    Args:
        raw: `Timepoints.time` 原始纪年字符串。

    Returns:
        解析后的 `Normalized` 实例。
    """
    raw = raw.strip()
    if raw in ("", "原文未载", "原文未载时间", "未载", "无载"):
        return make_undated("原文未载时间")
    if raw in KNOWN_INVALID_TIMES:
        return Normalized(
            None, None, None, 0, None, None, 0, None,
            None, None, None, None, None, "unresolved",
            "字段内容不是可直接使用的宋代纪年",
        )

    named_exact = NAMED_EXACT_YEARS.get(raw)
    if named_exact:
        return make_exact_year(*named_exact)

    if is_generic_song_period(raw):
        if raw.startswith("北宋"):
            return make_bounded_range(960, 1127, "仅知属于北宋，未载具体年份")
        if raw.startswith("南宋"):
            return make_bounded_range(1127, 1279, "仅知属于南宋，未载具体年份")
        return make_bounded_range(960, 1279, "仅知属于宋代，未载具体年份")

    named_range = NAMED_TIME_RANGES.get(raw)
    if named_range:
        start, end, note = named_range
        if (
            re.search(r"(?:朝|间|时期)$", raw)
            and not _ONE_SIDED_SUFFIX_RE.search(raw)
        ):
            return make_bounded_range(start, end, note)
        if _ONE_SIDED_SUFFIX_RE.search(raw) or "以前" in note or "以后" in note:
            return make_time_anchor(start, f"{note}；单侧边界锚定", pre_song=start < SONG_YEAR_START)
        return make_exact_year(start, f"{note}；自起始边界之年确定")

    split = range_split(raw)
    if split:
        left_text, right_text = split
        left = parse_endpoint(left_text)
        right = parse_endpoint(right_text, left.era if left else None)
        if left and right and left.year <= right.year:
            return Normalized(
                left.year, right.year,
                left.month, left.is_leap_month, left.day,
                right.month, right.is_leap_month, right.day,
                left.month_text, left.day_text, right.month_text, right.day_text,
                make_sort_order(left.year, left.month, left.is_leap_month, left.day),
                "range",
            )

    endpoint = parse_endpoint(raw)
    if endpoint:
        if _ONE_SIDED_SUFFIX_RE.search(raw):
            return make_time_anchor(endpoint.year, f"{raw}，单侧边界锚定", pre_song=endpoint.year < SONG_YEAR_START)
        return Normalized(
            endpoint.year, endpoint.year,
            endpoint.month, endpoint.is_leap_month, endpoint.day,
            endpoint.month, endpoint.is_leap_month, endpoint.day,
            endpoint.month_text, endpoint.day_text,
            endpoint.month_text, endpoint.day_text,
            make_sort_order(endpoint.year, endpoint.month, endpoint.is_leap_month, endpoint.day),
            "pre_song" if endpoint.year < SONG_YEAR_START else "exact",
        )

    invalid = invalid_era_year(raw)
    if invalid:
        era, era_year = invalid
        return Normalized(
            None, None, None, 0, None, None, 0, None,
            None, None, None, None, None, "unresolved",
            f"年号年次超出有效范围：{era}{era_year}年",
        )

    bce_match = re.search(r"前\s*(\d{1,4})", raw)
    if bce_match:
        year = -int(bce_match.group(1))
        return make_time_anchor(year, f"原文公元前年份：前{abs(year)}年", pre_song=True)

    for pattern, start, end, note in TIME_RANGE_PATTERNS:
        if pattern.search(raw):
            if start == end:
                if _ONE_SIDED_SUFFIX_RE.search(raw) or "单侧" in note:
                    return make_time_anchor(start, note, pre_song=start < SONG_YEAR_START)
                mo = _EXACT_EVENT_ANCHOR_MAP.get(raw, (None, None, None))[1]
                return make_exact_year(start, note) if mo is None else Normalized(
                    start, start, mo, 0, None, mo, 0, None,
                    None, None, None, None,
                    make_sort_order(start, mo, 0, None),
                    "pre_song" if start < SONG_YEAR_START else "exact",
                    note,
                )
            return make_bounded_range(start, end, note)

    era_matches = list(ERA_PATTERN.finditer(raw))
    if era_matches:
        era_match = era_matches[-1]
        era = era_match.group(0)
        suffix = raw[era_match.end():]
        start, end = ERA_YEARS[era]
        if "以前" in raw or "之前" in suffix or re.search(rf"{re.escape(era)}前", raw):
            anchor = SONG_YEAR_START if any(marker in raw for marker in SONG_MARKERS) else start
            return make_time_anchor(anchor, f"{era}以前，按可用时间范围起点锚定", pre_song=anchor < SONG_YEAR_START)
        if "以后" in raw or "之后" in suffix or re.search(rf"{re.escape(era)}后", raw):
            return make_time_anchor(end, f"{era}以后，按年号末年锚定", pre_song=end < SONG_YEAR_START)
        # 初/末/中 必须出现在年号之后，避免“大中祥符间”“建中之前”“唐初武德年间”误判为年号初/中/末
        if "初" in suffix:
            return make_bounded_range(start, min(start + 2, end), f"{era}初，约取年号前三年")
        if "末" in suffix:
            return make_bounded_range(max(start, end - 2), end, f"{era}末，约取年号后三年")
        if "中" in suffix:
            width = end - start + 1
            return make_bounded_range(start + width // 3, end - width // 3, f"{era}中期，约取年号中段")
        return make_bounded_range(start, end, f"仅识别到年号或年号时期：{era}")

    for pattern, start, end, note in EMPEROR_REIGN_FALLBACK_PATTERNS:
        if pattern.search(raw):
            return make_bounded_range(start, end, note)

    if "北宋后期" in raw:
        return make_bounded_range(1085, 1127, "北宋后期，约取哲宗朝至北宋末")
    if "南宋后期" in raw:
        return make_bounded_range(1189, 1279, "南宋后期，约取光宗朝至宋亡")
    if "宋代后期" in raw:
        return make_bounded_range(1127, 1279, "宋代后期，约取南宋")
    if "宋末" in raw:
        return make_bounded_range(1264, 1279, "宋末，约取度宗朝至宋亡")
    if "南宋" in raw:
        return make_bounded_range(1127, 1279, "南宋模糊时间，约束在南宋")
    if any(marker in raw for marker in SONG_MARKERS) or "宋立国" in raw:
        return make_bounded_range(960, 1279, "宋代模糊时间，约束在宋代")

    for pattern, year, note in PRE_SONG_TIME_ANCHORS:
        if pattern.search(raw):
            return make_time_anchor(year, note, pre_song=True)
    if any(marker in raw for marker in PRE_SONG_MARKERS):
        return Normalized(
            None, None, None, 0, None, None, 0, None,
            None, None, None, None, None, "pre_song",
        )
    return Normalized(
        None, None, None, 0, None, None, 0, None,
        None, None, None, None, None, "unresolved",
    )


def parse_v3_raw_time(
    raw_time: str,
) -> tuple[
    str,
    int | None,
    int | None,
    int | None,
    int | None,
    int,
    int | None,
    int | None,
    int,
    int | None,
    str | None,
]:
    """纯 V3 统一时间解析入口（读取 `vis/shared/era_ranges.json` 单一真源，供 v3_schema 与 db_materializer 共用）。"""
    rt = (raw_time or "").strip() or "原文未载"
    if rt in ("原文未载", "未载", "无", "不详"):
        return ("undated", None, None, None, None, 0, None, None, 0, None, None)
    if rt in _FUZZY_PERIOD_MAP:
        ys, ye, note = _FUZZY_PERIOD_MAP[rt]
        return ("bounded", ys, ye, None, None, 0, None, None, 0, make_sort_order(ys, None, 0, None), note)
    if rt in _ONE_SIDED_ANCHOR_MAP:
        yr, _side, note = _ONE_SIDED_ANCHOR_MAP[rt]
        return ("bounded", yr, yr, None, None, 0, None, None, 0, make_sort_order(yr, None, 0, None), note)
    if rt in _EXACT_EVENT_ANCHOR_MAP:
        yr, mo, note = _EXACT_EVENT_ANCHOR_MAP[rt]
        return ("exact", yr, yr, mo, None, 0, mo, None, 0, make_sort_order(yr, mo, 0, None), note)
    if rt in _PRE_SONG_PERIOD_MAP:
        ys, ye, note = _PRE_SONG_PERIOD_MAP[rt]
        return ("pre_song", ys, ye, None, None, 0, None, None, 0, make_sort_order(ys, None, 0, None), note)
    for pre in PRE_SONG_PREFIXES:
        if rt.startswith(pre):
            nt = normalize_time(rt)
            return (
                "pre_song", nt.year_start, nt.year_end, nt.month, nt.day,
                int(bool(nt.is_leap_month)), nt.end_month, nt.end_day,
                int(bool(nt.end_is_leap_month)), nt.sort_order, f"宋前源流：{rt}",
            )
    nt = normalize_time(rt)
    return (
        nt.time_type, nt.year_start, nt.year_end, nt.month, nt.day,
        int(bool(nt.is_leap_month)), nt.end_month, nt.end_day,
        int(bool(nt.end_is_leap_month)), nt.sort_order, nt.parse_note,
    )


def create_working_copy(source: Path, output: Path) -> None:
    """通过 SQLite 在线备份接口从只读源库生成一致性的工作副本数据库。

    Args:
        source: 只读源数据库路径。
        output: 目标工作副本数据库路径。
    """
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        output.chmod(0o644)
        output.unlink()
    with (
        closing(sqlite3.connect(f"file:{source.resolve()}?mode=ro", uri=True)) as source_conn,
        closing(sqlite3.connect(output)) as output_conn,
    ):
        source_conn.backup(output_conn)


def normalized_values(timepoint_id: int, raw_time: str, item: Normalized) -> tuple:
    """将 `Normalized` 实例展开为与 V2 `NormalizedTimes` 表列顺序一致的 12 元组。"""
    del raw_time
    return (
        timepoint_id,
        item.time_type,
        item.year_start,
        item.year_end,
        item.month,
        item.day,
        int(bool(item.is_leap_month)),
        item.end_month,
        item.end_day,
        int(bool(item.end_is_leap_month)),
        item.sort_order,
        item.parse_note,
    )


def create_normalized_times_table(conn: sqlite3.Connection) -> None:
    """在目标连接中创建与 V2 10 表一致的 `NormalizedTimes` 表与索引。"""
    conn.execute(
        """
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY REFERENCES Timepoints(id),
            time_type TEXT NOT NULL CHECK (
                time_type IN (
                    'exact', 'range', 'bounded', 'undated', 'pre_song', 'unresolved'
                )
            ),
            year_start INTEGER,
            year_end INTEGER,
            month INTEGER,
            day INTEGER,
            is_leap_month INTEGER NOT NULL DEFAULT 0,
            end_month INTEGER,
            end_day INTEGER,
            end_is_leap_month INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER,
            parse_note TEXT
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_normalized_times_year ON NormalizedTimes(year_start, sort_order)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_normalized_times_type ON NormalizedTimes(time_type)"
    )


def ensure_bounded_schema(conn: sqlite3.Connection) -> None:
    """检测 `NormalizedTimes` 表是否对齐 V2 12 列结构与 `'bounded'` 约束，不符时重建。"""
    cols = {r[1] for r in conn.execute("PRAGMA table_info(NormalizedTimes)")}
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'NormalizedTimes'"
    ).fetchone()
    if row and "bounded" in (row[0] or "") and "raw_time" not in cols:
        return
    conn.execute("DROP TABLE IF EXISTS NormalizedTimes")
    create_normalized_times_table(conn)


def ensure_metadata_table(conn: sqlite3.Connection) -> None:
    """确保目标库中存在记录时间标准化元数据的 V2 `SchemaMeta` 表。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS SchemaMeta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )


def write_normalized_times(output: Path, source: Path) -> dict[str, int]:
    """在 V2 工作副本库中全量重建 `NormalizedTimes` 并更新 `SchemaMeta`。"""
    with closing(sqlite3.connect(output)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("DROP TABLE IF EXISTS NormalizedTimes")
        create_normalized_times_table(conn)
        rows = conn.execute("SELECT id, raw_time FROM Timepoints ORDER BY id").fetchall()
        counts: dict[str, int] = {}
        for timepoint_id, raw_time in rows:
            item = normalize_time(raw_time or "")
            counts[item.time_type] = counts.get(item.time_type, 0) + 1
            conn.execute(_UPSERT_NORMALIZED_SQL, normalized_values(timepoint_id, raw_time or "", item))
        ensure_metadata_table(conn)
        metadata = {
            "time_normalizer_version": NORMALIZATION_VERSION,
            "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source_database": str(source),
            "time_rule_summary": RULE_SUMMARY,
            "reference_year_era_table": " | ".join(REFERENCE_SOURCES["year_era_table"]),
            "reference_calendar": " | ".join(REFERENCE_SOURCES["calendar_reference"]),
            "calendar_reference_usage": "仅作为历法转换边界参考；当前版本未进行农历月日到公历日期转换",
        }
        conn.executemany(
            "INSERT OR REPLACE INTO SchemaMeta(key, value) VALUES (?, ?)",
            metadata.items(),
        )
        conn.commit()
        return counts


def refresh_normalized_times(output: Path) -> tuple[dict[str, int], dict[tuple[str, str], int], int]:
    """在现有 V2 工作库内以单事务原子增量刷新 `NormalizedTimes`，不复制或改动其他业务表。"""
    with closing(sqlite3.connect(output)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            conn.execute("BEGIN IMMEDIATE")
            ensure_bounded_schema(conn)
            ensure_metadata_table(conn)
            rows = conn.execute(
                """
                SELECT
                    t.id, COALESCE(t.raw_time, ''), COALESCE(n.time_type, 'missing'),
                    n.time_type, n.year_start, n.year_end,
                    n.month, n.day, n.is_leap_month,
                    n.end_month, n.end_day, n.end_is_leap_month,
                    n.sort_order, n.parse_note
                FROM Timepoints t
                LEFT JOIN NormalizedTimes n ON n.timepoint_id = t.id
                ORDER BY t.id
                """
            ).fetchall()
            counts: dict[str, int] = {}
            transitions: dict[tuple[str, str], int] = {}
            changed = 0
            for row in rows:
                timepoint_id, raw_time, old_type = row[:3]
                item = normalize_time(raw_time)
                counts[item.time_type] = counts.get(item.time_type, 0) + 1
                transition = (old_type, item.time_type)
                transitions[transition] = transitions.get(transition, 0) + 1
                new_values = normalized_values(timepoint_id, raw_time, item)
                if (timepoint_id, *row[3:]) != new_values:
                    changed += 1
                conn.execute(_UPSERT_NORMALIZED_SQL, new_values)
            metadata_updates = {
                "time_normalizer_version": NORMALIZATION_VERSION,
                "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "time_rule_summary": RULE_SUMMARY,
                "reference_year_era_table": " | ".join(REFERENCE_SOURCES["year_era_table"]),
            }
            conn.executemany(
                "INSERT OR REPLACE INTO SchemaMeta(key, value) VALUES (?, ?)",
                metadata_updates.items(),
            )
            conn.commit()
            return counts, transitions, changed
        except Exception:
            conn.rollback()
            raise


def write_report(output: Path, report: Path, counts: dict[str, int]) -> None:
    """读取 V2 标准化结果并生成包含分类占比与未解析条目明细的 Markdown 运行报告。"""
    with closing(sqlite3.connect(output)) as conn:
        total = conn.execute("SELECT COUNT(*) FROM NormalizedTimes").fetchone()[0]
        unresolved = conn.execute(
            """
            SELECT n.timepoint_id, t.raw_time, COALESCE(n.parse_note, '')
            FROM NormalizedTimes n
            JOIN Timepoints t ON t.id = n.timepoint_id
            WHERE n.time_type = 'unresolved'
            ORDER BY n.timepoint_id
            """
        ).fetchall()

    report.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "# 时间标准化运行报告",
        "",
        f"- 版本：`{NORMALIZATION_VERSION}`",
        f"- 生成时间（UTC）：`{datetime.now(timezone.utc).isoformat(timespec='seconds')}`",
        f"- 工作数据库：`{output}`",
        f"- 时间节点总数：{total}",
        "",
        "## 转换结果",
        "",
        "| 类型 | 数量 |",
        "| --- | ---: |",
        *[f"| `{key}` | {counts.get(key, 0)} |" for key in NORMALIZED_TIME_TYPES],
        "",
        "## 待复核项",
        "",
        "| Timepoint ID | 原始时间 | 说明 |",
        "| ---: | --- | --- |",
        *[f"| {tid} | {raw_time} | {note} |" for tid, raw_time, note in unresolved],
        "",
        "## 使用资料",
        "",
        f"- [{REFERENCE_SOURCES['year_era_table'][0]}]({REFERENCE_SOURCES['year_era_table'][1]})",
        f"- [{REFERENCE_SOURCES['calendar_reference'][0]}]({REFERENCE_SOURCES['calendar_reference'][1]})",
        "",
        "当前版本未进行农历月日到公历月日转换。",
        "",
    ]
    report.write_text("\n".join(lines), encoding="utf-8")


def validate(output: Path) -> None:
    """校验目标库中 `NormalizedTimes` 与 `Timepoints` 行数一致且起止年、月、日约束全部合法。

    Args:
        output: 待校验的数据库路径。

    Raises:
        RuntimeError: 当数量不匹配、起止年颠倒、月日越界、可解析类型缺少年份或完整性检查失败时抛出。
    """
    with closing(sqlite3.connect(output)) as conn:
        timepoints = conn.execute("SELECT COUNT(*) FROM Timepoints").fetchone()[0]
        normalized = conn.execute("SELECT COUNT(*) FROM NormalizedTimes").fetchone()[0]
        if timepoints != normalized:
            raise RuntimeError(f"时间点数量不一致: Timepoints={timepoints}, NormalizedTimes={normalized}")
        bad_ranges = conn.execute(
            "SELECT COUNT(*) FROM NormalizedTimes WHERE year_start > year_end"
        ).fetchone()[0]
        if bad_ranges:
            raise RuntimeError(f"发现 {bad_ranges} 条开始年晚于结束年的记录")
        bad_months = conn.execute(
            "SELECT COUNT(*) FROM NormalizedTimes WHERE month NOT BETWEEN 1 AND 12"
        ).fetchone()[0]
        bad_days = conn.execute(
            "SELECT COUNT(*) FROM NormalizedTimes WHERE day NOT BETWEEN 1 AND 30"
        ).fetchone()[0]
        if bad_months or bad_days:
            raise RuntimeError(f"非法月日: months={bad_months}, days={bad_days}")
        missing_parseable_years = conn.execute(
            """
            SELECT COUNT(*) FROM NormalizedTimes
            WHERE time_type NOT IN ('unresolved', 'undated', 'pre_song')
              AND year_start IS NULL
            """
        ).fetchone()[0]
        if missing_parseable_years:
            raise RuntimeError(f"仍有 {missing_parseable_years} 条可解析类型缺少年份")
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"数据库完整性检查失败: {integrity}")


def main() -> None:
    """命令行入口：支持复制源库重建或 `--in-place` 原地原子刷新 `NormalizedTimes`，并执行校验与报告输出。

    Raises:
        FileNotFoundError: 当源数据库或原地刷新目标库不存在时抛出。
        ValueError: 当输出路径与源数据库路径相同时抛出。
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument(
        "--in-place",
        action="store_true",
        help="仅原子刷新现有工作库的 NormalizedTimes，不复制源库或重建业务表",
    )
    args = parser.parse_args()

    output = args.output.resolve()
    if args.in_place:
        if not output.exists():
            raise FileNotFoundError(output)
        counts, transitions, changed = refresh_normalized_times(output)
        validate(output)
        write_report(output, args.report.resolve(), counts)
        print(f"已原子刷新可视化工作库: {output}")
        print(f"实际变化的标准化记录: {changed}")
        print("类型迁移:")
        for (old_type, new_type), count in sorted(transitions.items()):
            print(f"  {old_type} -> {new_type}: {count}")
        print("转换结果:")
        for key in NORMALIZED_TIME_TYPES:
            print(f"  {key}: {counts.get(key, 0)}")
        return

    source = args.source.resolve()
    if not source.exists():
        raise FileNotFoundError(source)
    if source == output:
        raise ValueError("输出数据库不能覆盖源数据库")

    create_working_copy(source, output)
    counts = write_normalized_times(output, source)
    validate(output)
    write_report(output, args.report.resolve(), counts)

    print(f"源数据库: {source}")
    print(f"可视化工作库: {output}")
    print(f"运行报告: {args.report.resolve()}")
    print("转换结果:")
    for key in NORMALIZED_TIME_TYPES:
        print(f"  {key}: {counts.get(key, 0)}")


if __name__ == "__main__":
    main()
