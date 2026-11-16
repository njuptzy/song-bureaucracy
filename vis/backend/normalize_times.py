#!/usr/bin/env python3
"""宋代及前朝纪年文本解析、区间折算与 `NormalizedTimes` 派生表构建工具。

源数据库始终只读不修改：主时间轴仅使用公元年份，农历月、闰月与日期仅用于同一年内的先后排序，
原始纪年原文完整保留在 `Timepoints.time` 中。静态年号与帝王在位表拆分在 `song_calendar_tables.py`
并在此重导出以保持向后兼容。
"""

from __future__ import annotations

import argparse
import re
import sqlite3
import sys
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from song_calendar_tables import (  # noqa: E402
    CHINESE_DIGITS,
    DAY_PATTERN,
    ERA_PATTERN,
    ERA_YEARS,
    GANZHI_PATTERN,
    GENERIC_NAMED_SONG_PERIODS,
    KNOWN_INVALID_TIMES,
    MONTH_PATTERN,
    NAMED_EXACT_YEARS,
    NAMED_TIME_RANGES,
    NORMALIZED_TIME_TYPES,
    NUMBER_CHARS,
    PRE_SONG_MARKERS,
    PRE_SONG_TIME_ANCHORS,
    REFERENCE_SOURCES,
    RULE_SUMMARY,
    SONG_EMPEROR_REIGNS,
    SONG_MARKERS,
    TIME_RANGE_PATTERNS,
    YEAR_PATTERN,
    chinese_number,
    make_sort_order,
    parse_month_day,
    range_split,
)

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE = ROOT / "vis/data/song_bureaucracy_best.db"
DEFAULT_OUTPUT = ROOT / "vis/data/song_bureaucracy_visualization.db"
DEFAULT_REPORT = ROOT / "vis/reports/time-normalization-report.md"

NORMALIZATION_VERSION = "1.6.2"

_UPSERT_NORMALIZED_SQL = """
INSERT INTO NormalizedTimes (
    timepoint_id, raw_time, year_start, year_end,
    month, is_leap_month, day,
    end_month, end_is_leap_month, end_day,
    month_text, day_text, end_month_text, end_day_text,
    sort_order, time_type, parse_note
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(timepoint_id) DO UPDATE SET
    raw_time=excluded.raw_time,
    year_start=excluded.year_start,
    year_end=excluded.year_end,
    month=excluded.month,
    is_leap_month=excluded.is_leap_month,
    day=excluded.day,
    end_month=excluded.end_month,
    end_is_leap_month=excluded.end_is_leap_month,
    end_day=excluded.end_day,
    month_text=excluded.month_text,
    day_text=excluded.day_text,
    end_month_text=excluded.end_month_text,
    end_day_text=excluded.end_day_text,
    sort_order=excluded.sort_order,
    time_type=excluded.time_type,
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
            and not re.search(r"(?:后|前|起|以来|以后|以前)$", raw)
        ):
            return make_bounded_range(start, end, note)
        if "以前" not in note:
            return make_exact_year(start, f"{note}；自起始边界之年确定")
        return make_time_anchor(start, f"{note}；按起始边界锚定")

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
        return Normalized(
            endpoint.year, endpoint.year,
            endpoint.month, endpoint.is_leap_month, endpoint.day,
            endpoint.month, endpoint.is_leap_month, endpoint.day,
            endpoint.month_text, endpoint.day_text,
            endpoint.month_text, endpoint.day_text,
            make_sort_order(endpoint.year, endpoint.month, endpoint.is_leap_month, endpoint.day),
            "pre_song" if endpoint.year < 960 else "exact",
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
                return make_exact_year(start, note)
            return make_bounded_range(start, end, note)

    era_matches = list(ERA_PATTERN.finditer(raw))
    if era_matches:
        era = era_matches[-1].group(0)
        start, end = ERA_YEARS[era]
        if "以前" in raw or re.search(rf"{re.escape(era)}前", raw):
            anchor = 960 if any(marker in raw for marker in SONG_MARKERS) else start
            return make_time_anchor(anchor, f"{era}以前，按可用时间范围起点锚定", pre_song=anchor < 960)
        if "以后" in raw or re.search(rf"{re.escape(era)}后", raw):
            if end >= 960:
                return make_exact_year(end, f"{era}以后，自年号末年确定")
            return make_time_anchor(end, f"{era}以后，按年号末年锚定", pre_song=True)
        if "初" in raw:
            return make_bounded_range(start, min(start + 2, end), f"{era}初，约取年号前三年")
        if "末" in raw:
            return make_bounded_range(max(start, end - 2), end, f"{era}末，约取年号后三年")
        if "中" in raw:
            width = end - start + 1
            return make_bounded_range(start + width // 3, end - width // 3, f"{era}中期，约取年号中段")
        return make_bounded_range(start, end, f"仅识别到年号或年号时期：{era}")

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
    """将 `Normalized` 实例展开为与 `NormalizedTimes` 表列顺序一致的参数元组。

    Args:
        timepoint_id: 时间点主键 ID。
        raw_time: 原始时间字符串。
        item: 解析得到的 `Normalized` 实例。

    Returns:
        可直接绑定 INSERT 语句的 17 元组。
    """
    return (
        timepoint_id, raw_time, item.year_start, item.year_end,
        item.month, item.is_leap_month, item.day,
        item.end_month, item.end_is_leap_month, item.end_day,
        item.month_text, item.day_text,
        item.end_month_text, item.end_day_text,
        item.sort_order, item.time_type, item.parse_note,
    )


def create_normalized_times_table(conn: sqlite3.Connection) -> None:
    """在目标连接中创建带完整性检查约束与索引的 `NormalizedTimes` 派生表。

    Args:
        conn: SQLite 数据库连接。
    """
    conn.execute(
        """
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY,
            raw_time TEXT NOT NULL,
            year_start INTEGER,
            year_end INTEGER,
            month INTEGER,
            is_leap_month INTEGER NOT NULL DEFAULT 0,
            day INTEGER,
            end_month INTEGER,
            end_is_leap_month INTEGER NOT NULL DEFAULT 0,
            end_day INTEGER,
            month_text TEXT,
            day_text TEXT,
            end_month_text TEXT,
            end_day_text TEXT,
            sort_order INTEGER,
            time_type TEXT NOT NULL CHECK (
                time_type IN (
                    'exact', 'range', 'bounded', 'undated', 'pre_song', 'unresolved'
                )
            ),
            parse_note TEXT,
            FOREIGN KEY (timepoint_id) REFERENCES Timepoints(id)
        )
        """
    )
    conn.execute(
        "CREATE INDEX idx_normalized_times_year ON NormalizedTimes(year_start, sort_order)"
    )
    conn.execute(
        "CREATE INDEX idx_normalized_times_type ON NormalizedTimes(time_type)"
    )


def ensure_bounded_schema(conn: sqlite3.Connection) -> None:
    """检测旧版 `NormalizedTimes` 表的 `CHECK` 约束是否支持 `'bounded'` 类型，不支持时重建该派生表。

    Args:
        conn: SQLite 数据库连接。
    """
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'NormalizedTimes'"
    ).fetchone()
    if row and "bounded" in (row[0] or ""):
        return
    conn.execute("DROP TABLE IF EXISTS NormalizedTimes")
    create_normalized_times_table(conn)


def ensure_metadata_table(conn: sqlite3.Connection) -> None:
    """确保目标库中存在记录时间标准化元数据的 `TimeNormalizationMetadata` 表。

    Args:
        conn: SQLite 数据库连接。
    """
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS TimeNormalizationMetadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )


def write_normalized_times(output: Path, source: Path) -> dict[str, int]:
    """在工作副本库中全量重建 `NormalizedTimes` 与元数据表，并返回各时间类型计数。

    Args:
        output: 目标工作库路径。
        source: 记录到元数据中的源库路径。

    Returns:
        按 `time_type` 统计的条数字典。
    """
    with closing(sqlite3.connect(output)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("DROP TABLE IF EXISTS NormalizedTimes")
        conn.execute("DROP TABLE IF EXISTS TimeNormalizationMetadata")
        create_normalized_times_table(conn)
        rows = conn.execute("SELECT id, time FROM Timepoints ORDER BY id").fetchall()
        counts: dict[str, int] = {}
        for timepoint_id, raw_time in rows:
            item = normalize_time(raw_time)
            counts[item.time_type] = counts.get(item.time_type, 0) + 1
            conn.execute(_UPSERT_NORMALIZED_SQL, normalized_values(timepoint_id, raw_time, item))
        ensure_metadata_table(conn)
        metadata = {
            "normalization_version": NORMALIZATION_VERSION,
            "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source_database": str(source),
            "rule_summary": RULE_SUMMARY,
            "reference_year_era_table": " | ".join(REFERENCE_SOURCES["year_era_table"]),
            "reference_calendar": " | ".join(REFERENCE_SOURCES["calendar_reference"]),
            "calendar_reference_usage": "仅作为历法转换边界参考；当前版本未进行农历月日到公历日期转换",
        }
        conn.executemany(
            "INSERT INTO TimeNormalizationMetadata(key, value) VALUES (?, ?)",
            metadata.items(),
        )
        conn.commit()
        return counts


def refresh_normalized_times(output: Path) -> tuple[dict[str, int], dict[tuple[str, str], int], int]:
    """在现有工作库内以单事务原子增量刷新 `NormalizedTimes`，不复制或改动其他业务表。

    Args:
        output: 待原地刷新的目标数据库路径。

    Returns:
        三元组 `(counts, transitions, changed)`，分别为各类型计数、旧新类型迁移矩阵与实际变更行数。
    """
    with closing(sqlite3.connect(output)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            conn.execute("BEGIN IMMEDIATE")
            ensure_bounded_schema(conn)
            ensure_metadata_table(conn)
            rows = conn.execute(
                """
                SELECT
                    t.id, COALESCE(t.time, ''), COALESCE(n.time_type, 'missing'),
                    n.raw_time, n.year_start, n.year_end,
                    n.month, n.is_leap_month, n.day,
                    n.end_month, n.end_is_leap_month, n.end_day,
                    n.month_text, n.day_text, n.end_month_text, n.end_day_text,
                    n.sort_order, n.time_type, n.parse_note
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
                "normalization_version": NORMALIZATION_VERSION,
                "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "rule_summary": RULE_SUMMARY,
                "reference_year_era_table": " | ".join(REFERENCE_SOURCES["year_era_table"]),
            }
            conn.executemany(
                """
                INSERT INTO TimeNormalizationMetadata(key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value
                """,
                metadata_updates.items(),
            )
            conn.commit()
            return counts, transitions, changed
        except Exception:
            conn.rollback()
            raise


def write_report(output: Path, report: Path, counts: dict[str, int]) -> None:
    """读取标准化结果并生成包含分类占比与未解析条目明细的 Markdown 运行报告。

    Args:
        output: 已写入 `NormalizedTimes` 的数据库路径。
        report: Markdown 报告输出路径。
        counts: 按 `time_type` 汇总的条数字典。
    """
    with closing(sqlite3.connect(output)) as conn:
        total = conn.execute("SELECT COUNT(*) FROM NormalizedTimes").fetchone()[0]
        unresolved = conn.execute(
            """
            SELECT timepoint_id, raw_time, COALESCE(parse_note, '')
            FROM NormalizedTimes
            WHERE time_type = 'unresolved'
            ORDER BY timepoint_id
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
