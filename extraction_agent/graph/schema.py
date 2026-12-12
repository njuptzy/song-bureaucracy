#!/usr/bin/env python3
"""时序图谱建库器。

按用途划分为以下十组：
  1. Entities (V_I ⊔ V_O)
  2. EntityAliases
  3. Events (同一次历史变化的一等分组标识 event_id)
  4. Timepoints (无冗余演变分类列)
  5. NormalizedTimes (1:1 历法换算与唯一证据精度源)
  6. Relationships (7 类明确边，无冗余演变分类列)
  7. Duties / DutyAssignments / DutyEvolutions (V_D, E_D)
  8. AtomicOperations (全库唯一演变分类权威源：4 轴 8 个标准动词 → 1–25 细类)
  9. Citations (直连 dict_entry_id，彻底取代 BuildRecords)
 10. DataConflicts (+ SchemaMeta)
"""

from __future__ import annotations

import re
import sqlite3
import sys
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT / "vis" / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import normalize_times as NT  # noqa: E402

def schema_sql(*, local_identity: bool) -> str:
    extra = """,
    identity_status TEXT NOT NULL DEFAULT 'global' CHECK(identity_status IN ('global','local')),
    CHECK(identity_status != 'local' OR source_entry_id IS NOT NULL)""" if local_identity else ""
    return """
PRAGMA foreign_keys = ON;

CREATE TABLE Entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('机构', '官职')),
    canonical_entity_id INTEGER REFERENCES Entities(id),
    inst_category TEXT CHECK(inst_category IS NULL OR inst_category IN (
        '内廷机构', '中央机构', '路级机构', '州县机构', '军队机构'
    )),
    identity_note TEXT,
    source_entry_id INTEGER""" + extra + """
);

CREATE TABLE EntityAliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    alias TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('简称', '全称', '别称', '旧称')),
    period TEXT,
    UNIQUE(entity_id, alias)
);

CREATE TABLE Events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    raw_time TEXT NOT NULL,
    summary TEXT NOT NULL,
    participants_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE Timepoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    event_id INTEGER REFERENCES Events(id),
    raw_time TEXT NOT NULL,
    summary TEXT NOT NULL,
    lifecycle_effect TEXT NOT NULL DEFAULT 'attest' CHECK(lifecycle_effect IN (
        'activate', 'attest', 'preserve', 'deactivate', 'ignore'
    )),
    duty_state TEXT CHECK(duty_state IS NULL OR duty_state IN (
        'full', 'residual', 'none', 'added'
    )),
    office_role TEXT CHECK(office_role IS NULL OR office_role IN (
        '职事官', '差遣', '寄禄官', '职名', '勋爵', '吏役'
    )),
    personnel_track TEXT CHECK(personnel_track IS NULL OR personnel_track IN (
        '文官', '武官', '内侍', '吏人', '技术官', '女官', '宗室', '僧道'
    )),
    grade TEXT,
    appointment_note TEXT
);

CREATE TABLE NormalizedTimes (
    timepoint_id INTEGER PRIMARY KEY REFERENCES Timepoints(id),
    time_type TEXT NOT NULL CHECK(time_type IN (
        'exact', 'range', 'bounded', 'undated', 'pre_song', 'unresolved'
    )),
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
);

CREATE TABLE Relationships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    subject_tp_id INTEGER NOT NULL REFERENCES Timepoints(id),
    object_tp_id INTEGER NOT NULL REFERENCES Timepoints(id),
    relation_type TEXT NOT NULL CHECK(relation_type IN (
        '上下级机构', '官职上下级', '编制隶属', '兼管', '官职兼任', '前后演变', '统称与实例'
    )),
    edge_action TEXT NOT NULL CHECK(edge_action IN (
        'attach', 'detach', 'assign', 'revoke', 'evolve', 'attest'
    )),
    control_mode TEXT CHECK(control_mode IS NULL OR control_mode IN (
        'actual', 'nominal', 'dual'
    )),
    staff_role TEXT CHECK(staff_role IS NULL OR staff_role IN (
        '长官', '副贰', '属官', '吏人', '兵匠'
    )),
    quota_min INTEGER CHECK(quota_min IS NULL OR quota_min >= 0),
    quota_max INTEGER CHECK(quota_max IS NULL OR quota_max >= 0),
    quota_text TEXT,
    quota_scope TEXT CHECK(quota_scope IS NULL OR quota_scope IN (
        'per_office', 'institution_total', 'per_sub_unit', 'indeterminate', 'unrecorded'
    ))
);

CREATE TABLE Duties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canonical_name TEXT NOT NULL,
    category TEXT CHECK(category IN (
        '财赋', '综合政务', '军政', '礼乐', '文书机要', '宫禁供奉', '司法监察', '铨选', '营造'
    )),
    description TEXT,
    parent_duty_id INTEGER REFERENCES Duties(id),
    identity_scope TEXT,
    UNIQUE(canonical_name, category, identity_scope)
);

CREATE TABLE DutyAssignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    duty_id INTEGER NOT NULL REFERENCES Duties(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    action TEXT NOT NULL CHECK(action IN ('assign', 'revoke', 'attest')),
    is_shared INTEGER NOT NULL DEFAULT 0 CHECK(is_shared IN (0, 1)),
    scope_note TEXT
);

CREATE TABLE DutyEvolutions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    source_duty_id INTEGER NOT NULL REFERENCES Duties(id),
    target_duty_id INTEGER NOT NULL REFERENCES Duties(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    op_type TEXT NOT NULL CHECK(op_type IN ('split', 'merge'))
);

CREATE TABLE AtomicOperations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES Events(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    relation_id INTEGER REFERENCES Relationships(id),
    axis TEXT NOT NULL CHECK(axis IN ('A', 'B', 'C', 'D')),
    op TEXT NOT NULL CHECK(op IN (
        'Add', 'Remove', 'Transform',
        'Attach', 'Detach',
        'Assign', 'Revoke',
        'UpdateAttr'
    )),
    edge_kind TEXT CHECK(edge_kind IS NULL OR edge_kind IN ('E_H', 'E_S', 'E_D', 'E_T')),
    subtype_code INTEGER CHECK(subtype_code IS NULL OR (subtype_code BETWEEN 1 AND 25)),
    subtype_label TEXT,
    source_ids_json TEXT NOT NULL DEFAULT '[]',
    target_ids_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE Citations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_table TEXT NOT NULL CHECK(target_table IN (
        'Entities', 'EntityAliases', 'Events', 'Timepoints',
        'Relationships', 'DutyAssignments', 'DutyEvolutions', 'AtomicOperations'
    )),
    target_id INTEGER NOT NULL,
    dict_entry_id INTEGER NOT NULL,
    citation TEXT NOT NULL,
    quotation TEXT NOT NULL,
    source_doc_id TEXT,
    source_spans_json TEXT DEFAULT NULL
);

CREATE TABLE DataConflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER REFERENCES Entities(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    relation_id INTEGER REFERENCES Relationships(id),
    conflict_type TEXT NOT NULL CHECK(conflict_type IN (
        'date_conflict', 'lifecycle_conflict', 'fact_conflict'
    )),
    summary TEXT NOT NULL,
    sources_json TEXT NOT NULL DEFAULT '[]',
    resolution_status TEXT NOT NULL DEFAULT 'coexist' CHECK(resolution_status IN (
        'open', 'coexist', 'resolved'
    ))
);

CREATE TABLE SchemaMeta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX idx_tp_entity ON Timepoints(entity_id);
CREATE INDEX idx_tp_event ON Timepoints(event_id);
CREATE INDEX idx_rel_event ON Relationships(event_id);
CREATE INDEX idx_rel_sub ON Relationships(subject_tp_id);
CREATE INDEX idx_rel_obj ON Relationships(object_tp_id);
CREATE INDEX idx_da_event ON DutyAssignments(event_id);
CREATE INDEX idx_da_entity ON DutyAssignments(entity_id);
CREATE INDEX idx_ao_event ON AtomicOperations(event_id);
CREATE INDEX idx_cite_target ON Citations(target_table, target_id);
CREATE INDEX idx_cite_entry ON Citations(dict_entry_id);
"""


def init_db(db_path: Path, *, sql: str, schema_version: str, pipeline_version: str) -> sqlite3.Connection:
    """Create a fresh clean-schema SQLite DB strictly matching 03_数据库字段.md."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    if str(db_path) != ":memory:":
        # Exclusive creation protects a previous successful run, including concurrent rebuilds.
        db_path.touch(exist_ok=False)
    conn = sqlite3.connect(str(db_path))
    conn.executescript(sql)
    now_iso = datetime.now(timezone.utc).isoformat()
    meta = [
        ("schema_version", schema_version),
        ("pipeline_version", pipeline_version),
        ("time_normalizer_version", "1.7.0"),
        ("time_rule_summary", NT.RULE_SUMMARY),
        ("built_at", now_iso),
    ]
    conn.executemany("INSERT OR REPLACE INTO SchemaMeta (key, value) VALUES (?, ?)", meta)
    conn.commit()
    return conn


UNDATED_RAW_TIMES = {"", "原文未载", "未载", "无纪年", "不详", "无"}
BCE_YEAR_RE = re.compile(r"^(?:公元)?前\s*(\d{1,4})\s*年?$")
BARE_AD_YEAR_RE = re.compile(r"^(?:公元)?\s*(\d{3,4})\s*年?$")
BOOK_STRIP_RE = re.compile(r"《[^》]+》[中内外前后]?")
LEAD_PAREN_ERA_RE = re.compile(r"^[（(]([\u4e00-\u9fff]{2,4})[）)]")
BOUND_AFTER_DATE = re.compile(r"(?<=[年月日])\s*(前后|之前|以前|之后|以后|以来|前|后)")
BOUND_BEFORE_DATE = re.compile(r"^\s*(约在|约于|大约|约|不早于|晚于|不晚于|早于)")


def _relative_date(raw: str) -> NT.Normalized | None:
    """Recognize open bounds before the endpoint parser can discard their qualifiers."""
    if not BOUND_AFTER_DATE.search(raw) and not BOUND_BEFORE_DATE.search(raw):
        return None

    range_parts = NT.range_split(raw)
    pieces = range_parts or re.split(r"[、，,；;]", raw)
    bounds = {"lower": None, "upper": None}
    previous_era = None
    for index, piece in enumerate(pieces):
        markers = list(BOUND_AFTER_DATE.finditer(piece))
        prefix = BOUND_BEFORE_DATE.match(piece)
        if len(markers) > 1 or (markers and prefix):
            break
        if markers:
            marker = markers[0].group(1)
            date = piece[:markers[0].start()]
        elif prefix:
            marker, date = prefix.group(1), piece[prefix.end():]
        elif range_parts:
            marker, date = ("之后" if index == 0 else "之前"), piece
        else:
            continue

        endpoint = NT.parse_endpoint(date, previous_era)
        if endpoint is None:
            simple_year = BARE_AD_YEAR_RE.fullmatch(date.strip())
            if not simple_year:
                break
            endpoint = NT.Endpoint("", 0, int(simple_year.group(1)), None, 0, None, None, None)
        previous_era = endpoint.era or previous_era
        if marker in {"之后", "以后", "以来", "后", "不早于", "晚于"}:
            sides = ("lower",)
        elif marker in {"之前", "以前", "前", "不晚于", "早于"}:
            sides = ("upper",)
        else:
            sides = ("lower", "upper")
        for side in sides:
            if bounds[side] is not None:
                return replace(NT.make_undated("原文纪年含多个边界，尚未确定其范围"), time_type="unresolved")
            bounds[side] = endpoint
    else:
        lower, upper = bounds.values()
        if lower or upper:
            if lower and upper and NT.make_sort_order(lower.year, lower.month, lower.is_leap_month, lower.day) > NT.make_sort_order(
                upper.year, upper.month, upper.is_leap_month, upper.day
            ):
                return replace(NT.make_undated("原文纪年上下界顺序待核"), time_type="unresolved")
            return NT.Normalized(
                year_start=lower.year if lower else None,
                year_end=upper.year if upper else None,
                month=lower.month if lower else None,
                is_leap_month=lower.is_leap_month if lower else 0,
                day=lower.day if lower else None,
                end_month=upper.month if upper else None,
                end_is_leap_month=upper.is_leap_month if upper else 0,
                end_day=upper.day if upper else None,
                month_text=lower.month_text if lower else None,
                day_text=lower.day_text if lower else None,
                end_month_text=upper.month_text if upper else None,
                end_day_text=upper.day_text if upper else None,
                sort_order=NT.make_sort_order(lower.year, lower.month, lower.is_leap_month, lower.day) if lower else None,
                time_type="pre_song" if upper and upper.year < 960 else "bounded",
                parse_note="按原文相对纪年保存边界，发生时刻未定",
            )
    return replace(NT.make_undated("原文相对纪年尚未取得确定边界"), time_type="unresolved")


def normalize_time(raw_time: str | None) -> NT.Normalized:
    """Normalize a raw_time string via vis/backend/normalize_times.py with clean undated & bare AD/BCE handling."""
    raw = (raw_time or "").strip()
    if raw in UNDATED_RAW_TIMES:
        return NT.make_undated("原文未载时间")
    cleaned = LEAD_PAREN_ERA_RE.sub(r"\1", BOOK_STRIP_RE.sub("", raw).strip()).strip()
    if not cleaned or cleaned in UNDATED_RAW_TIMES:
        return NT.make_undated("原文未载时间")
    relative = _relative_date(cleaned)
    if relative is not None:
        return relative
    n = NT.normalize_time(cleaned)
    if n.time_type == "unresolved":
        m_bce = BCE_YEAR_RE.match(cleaned)
        if m_bce:
            yr = -int(m_bce.group(1))
            return NT.Normalized(
                year_start=yr, year_end=yr, month=None, is_leap_month=False, day=None,
                end_month=None, end_is_leap_month=False, end_day=None,
                month_text=None, day_text=None, end_month_text=None, end_day_text=None,
                sort_order=yr * 10000, time_type="pre_song", parse_note="宋前公元前纪年",
            )
        m_ad = BARE_AD_YEAR_RE.match(cleaned)
        if m_ad:
            yr = int(m_ad.group(1))
            if 960 <= yr <= 1279:
                return NT.Normalized(
                    year_start=yr, year_end=yr, month=None, is_leap_month=False, day=None,
                    end_month=None, end_is_leap_month=False, end_day=None,
                    month_text=None, day_text=None, end_month_text=None, end_day_text=None,
                    sort_order=yr * 10000, time_type="exact", parse_note="公历年份",
                )
            if yr < 960:
                return NT.Normalized(
                    year_start=yr, year_end=yr, month=None, is_leap_month=False, day=None,
                    end_month=None, end_is_leap_month=False, end_day=None,
                    month_text=None, day_text=None, end_month_text=None, end_day_text=None,
                    sort_order=yr * 10000, time_type="pre_song", parse_note="宋前公历年份",
                )
    return n


def populate_normalized_times(conn: sqlite3.Connection) -> int:
    """Populate 1:1 NormalizedTimes for all Timepoints using vis/backend/normalize_times.py.

    Explicitly maps missing/unrecorded raw_time ('原文未载' or '') to time_type='undated'
    with NULL year_start/year_end so dateless records are NEVER conflated with '宋代' (960-1279)
    nor with 'unresolved' parse failures.
    """
    conn.execute("DELETE FROM NormalizedTimes")
    rows = conn.execute("SELECT id, raw_time FROM Timepoints").fetchall()
    for tp_id, raw_time in rows:
        n = normalize_time(raw_time)
        conn.execute(
            """
            INSERT INTO NormalizedTimes (
                timepoint_id, time_type, year_start, year_end,
                month, day, is_leap_month,
                end_month, end_day, end_is_leap_month,
                sort_order, parse_note
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                tp_id,
                n.time_type,
                n.year_start,
                n.year_end,
                n.month,
                n.day,
                int(bool(n.is_leap_month)),
                n.end_month,
                n.end_day,
                int(bool(n.end_is_leap_month)),
                n.sort_order,
                n.parse_note,
            ),
        )
    conn.commit()
    return len(rows)


CN_DIGIT = dict(zip("零一二三四五六七八九", range(10))) | {"〇": 0, "两": 2, "兩": 2}
CN_UNIT = {"十": 10, "百": 100, "千": 1000}
QUOTA_NUMBER = r"(?:\d{1,3}(?:[,，]\d{3})+|[零〇一二两兩三四五六七八九十百千万萬\d]+(?:[有又][一二两兩三四五六七八九十百千\d]+)*)"
QUOTA_COUNTER = r"[员員人名职職辈輩]"
QUOTA_RANGE = re.compile(rf"({QUOTA_NUMBER})\s*(?:{QUOTA_COUNTER}\s*)?(?:至|或|到|[-－–—~～])\s*({QUOTA_NUMBER})\s*{QUOTA_COUNTER}")
QUOTA_SINGLE = re.compile(rf"({QUOTA_NUMBER})\s*{QUOTA_COUNTER}")
QUOTA_BARE_RANGE = re.compile(rf"^({QUOTA_NUMBER})\s*(?:至|或|到|[-－–—~～])\s*({QUOTA_NUMBER})$")
QUOTA_BARE_SINGLE = re.compile(rf"^({QUOTA_NUMBER})$")
INDEFINITE_QUOTA = re.compile(r"无定[员員额額]|无常[员員额額]|不定[员員额額]|不常|若干|[余餘]\s*[员員人名职職辈輩]")
UNRECORDED_QUOTA = re.compile(r"^(?:原文)?(?:未载|未載|无记载|无記載|不详|不詳)$")
CLASSICAL_NUM_CONNECTOR_RE = re.compile(r"(?<=[十百千万萬])[有又](?=[一二两兩三四五六七八九十百千])")


def _parse_count_group(text: str) -> int | None:
    if not text:
        return 0
    if text.isdecimal():
        return int(text)
    if text in CN_DIGIT:
        return CN_DIGIT[text]
    total = 0
    remaining = text
    previous_unit = 10000
    for match in re.finditer(r"([^十百千]*)([十百千])", text):
        digits, unit_character = match.groups()
        unit = CN_UNIT[unit_character]
        if unit >= previous_unit:
            return None
        digits = digits.lstrip("零〇")
        if not digits:
            value = 1 if (match.start() == 0 and not match.group(1)) or unit_character == "十" else None
        else:
            value = int(digits) if digits.isdecimal() else CN_DIGIT.get(digits)
        if value is None or not 0 < value <= 9:
            return None
        total += value * unit
        previous_unit = unit
        remaining = text[match.end():]
    if not remaining:
        return total
    # A final bare digit after a hundred or thousand is ambiguous without a zero marker.
    if previous_unit > 10 and not remaining.startswith(("零", "〇")):
        return None
    tail = remaining.lstrip("零〇")
    return total + CN_DIGIT[tail] if tail in CN_DIGIT else (total if not tail else None)


def _parse_cn_or_int(text: str) -> int | None:
    text = text.replace(",", "").replace("，", "")
    text = CLASSICAL_NUM_CONNECTOR_RE.sub("", text)
    if not text or len(text) > 19:
        return None
    groups = re.split(r"[万萬]", text)
    if len(groups) == 1:
        return _parse_count_group(text)
    if len(groups) == 2 and groups[0]:
        head, tail = _parse_count_group(groups[0]), _parse_count_group(groups[1])
        if head is not None and tail is not None and tail < 10000:
            return head * 10000 + tail
    return None


def parse_quota(quota_text: str | None, quota_scope: str | None = None) -> tuple[int | None, int | None, str]:
    """Read an unambiguous personnel count or range while preserving its declared scope."""
    text = (quota_text or "").strip()
    scope = quota_scope if quota_scope in {"per_office", "institution_total", "per_sub_unit", "indeterminate", "unrecorded"} else None
    if not text or UNRECORDED_QUOTA.fullmatch(text) or scope == "unrecorded":
        return None, None, "unrecorded"
    if INDEFINITE_QUOTA.search(text) or scope == "indeterminate":
        return None, None, "indeterminate"

    # Prefer explicit personnel counters; accept bare numbers/ranges only when the whole field is numeric.
    ranges = list(QUOTA_RANGE.finditer(text))
    points = [
        match for match in QUOTA_SINGLE.finditer(text)
        if not any(start.start() <= match.start() < start.end() for start in ranges)
    ]
    if len(ranges) + len(points) == 0:
        bare = QUOTA_BARE_RANGE.fullmatch(text) or QUOTA_BARE_SINGLE.fullmatch(text)
        if bare is None:
            return None, None, "indeterminate"
        values = [_parse_cn_or_int(group) for group in bare.groups()]
        if any(value is None or value > (2**63 - 1) for value in values):
            return None, None, "indeterminate"
        return min(values), max(values), scope or "per_office"
    if len(ranges) + len(points) != 1:
        return None, None, "indeterminate"
    quantity = (ranges or points)[0]
    prefix = text[:quantity.start()].rstrip()
    if prefix.endswith("第") or re.search(r"\d[,，]$", prefix):
        return None, None, "indeterminate"
    values = [_parse_cn_or_int(group) for group in quantity.groups()]
    if any(value is None or value > (2**63 - 1) for value in values):
        return None, None, "indeterminate"

    if re.search(r"(?:共|合计|合計|总计|總計)$", prefix):
        explicit_scope = "institution_total"
    elif re.search(r"(?:各|每[^、，。；;]{0,8})$", prefix):
        explicit_scope = "per_sub_unit"
    else:
        explicit_scope = None
    if scope and explicit_scope and scope != explicit_scope:
        return None, None, "indeterminate"
    return min(values), max(values), explicit_scope or scope or "per_office"
