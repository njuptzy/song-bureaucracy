"""Deterministic Song dynasty calendar normalization, relative-year anchoring, and compatibility checks."""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Any

from extraction_agent.graph.schema import NT, normalize_time

RELATIVE_TIME_RE = re.compile(
    rf"(?:[于在至]?(是岁|是年|同年|次年|明年|翌年|[{NT.NUMBER_CHARS}]+年)"
    rf"((?:闰?[正冬腊{NT.NUMBER_CHARS}]+月)?(?:[初{NT.NUMBER_CHARS}]+日)?)"
    rf"|[于在]?()(闰?[正冬腊{NT.NUMBER_CHARS}]+月(?:[初{NT.NUMBER_CHARS}]+日)?))"
)
LEADING_PREP_RE = re.compile(r"^[于在]+")
GUOCHAO_CHU_RE = re.compile(r"^国朝(?:之)?初$")
PAREN_YEAR_RANGE_RE = re.compile(r"[（(]\s*(\d{3,4})\s*[-–—~～]\s*(\d{3,4})\s*[）)]")


@dataclass(frozen=True)
class NormalizedDate:
    """Normalized temporal record matching V2 NormalizedTimes columns 1:1."""

    time_type: str
    year_start: int | None
    year_end: int | None
    month: int | None
    day: int | None
    is_leap_month: int
    end_month: int | None
    end_day: int | None
    end_is_leap_month: int
    sort_order: int | None
    parse_note: str | None

    def as_tuple(self) -> tuple[Any, ...]:
        return (
            self.time_type,
            self.year_start,
            self.year_end,
            self.month,
            self.day,
            self.is_leap_month,
            self.end_month,
            self.end_day,
            self.end_is_leap_month,
            self.sort_order,
            self.parse_note,
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "time_type": self.time_type,
            "year_start": self.year_start,
            "year_end": self.year_end,
            "month": self.month,
            "day": self.day,
            "is_leap_month": self.is_leap_month,
            "end_month": self.end_month,
            "end_day": self.end_day,
            "end_is_leap_month": self.end_is_leap_month,
            "sort_order": self.sort_order,
            "parse_note": self.parse_note,
        }


def resolve_anchored_time(
    raw_time: str,
    anchor_time: str,
    *,
    anchor_id: str | int | None = None,
) -> NormalizedDate | None:
    """Deterministically resolve a relative date from an explicit single-year anchor.

    Inherits only year or era name from anchor_time; NEVER borrows month or day.
    """
    base = (anchor_time or "").strip()
    raw = (raw_time or "").strip()
    if not base or not raw:
        return None
    base_norm = normalize_time(base)
    if (
        base_norm.time_type != "exact"
        or base_norm.year_start is None
        or base_norm.year_start != base_norm.year_end
    ):
        return None
    match = RELATIVE_TIME_RE.fullmatch(raw)
    if not match:
        return None
    if match.group(1) is not None:
        term, suffix = match.group(1), match.group(2)
        if term in ("是岁", "是年", "同年", "次年", "明年", "翌年"):
            year = base_norm.year_start + int(term in ("次年", "明年", "翌年"))
        else:
            origin = NT.parse_endpoint(base)
            target = NT.parse_endpoint(term, origin.era) if origin else None
            if target is None or target.year is None:
                return None
            year = target.year
    else:
        suffix = match.group(4)
        year = base_norm.year_start
    month, leap, day, *_ = NT.parse_month_day(suffix)
    anchor_tag = f"{anchor_id}" if anchor_id is not None else "上文"
    return NormalizedDate(
        time_type="exact",
        year_start=year,
        year_end=year,
        month=month,
        day=day,
        is_leap_month=int(bool(leap)),
        end_month=None,
        end_day=None,
        end_is_leap_month=0,
        sort_order=NT.make_sort_order(year, month, leap, day),
        parse_note=f"据{anchor_tag}「{base}」推得「{raw}」的年份，原文未直书完整纪年",
    )


def _try_mixed_range(raw: str) -> NormalizedDate | None:
    """Parse mixed bounded/exact ranges like '宋初至太平兴国八年三月七日'."""
    for idx, ch in enumerate(raw):
        if ch != "至" or idx == 0 or NT.ERA_PATTERN.match(raw, idx):
            continue
        left, right = raw[:idx].strip(), raw[idx + 1 :].strip()
        if not left or not right:
            continue
        lower, upper = normalize_time(left), normalize_time(right)
        if lower.time_type not in ("bounded", "exact") or upper.time_type not in ("exact", "bounded"):
            continue
        if lower.time_type == upper.time_type == "exact":
            continue
        first, last = lower.year_start, upper.year_end
        if first is None or last is None or first > last:
            continue
        pair = PAREN_YEAR_RANGE_RE.search(raw)
        if pair and tuple(map(int, pair.groups())) == (first, last):
            kind, note = "range", "原文括注给出起止年"
        else:
            kind, note = "bounded", "模糊端点采用计算边界，非确切发生年"
        left_note = f"（{lower.parse_note}）" if lower.parse_note else ""
        right_note = f"（{upper.parse_note}）" if upper.parse_note else ""
        return NormalizedDate(
            time_type=kind,
            year_start=first,
            year_end=last,
            month=lower.month,
            day=lower.day,
            is_leap_month=int(bool(lower.is_leap_month)),
            end_month=upper.end_month,
            end_day=upper.end_day,
            end_is_leap_month=int(bool(upper.end_is_leap_month)),
            sort_order=lower.sort_order,
            parse_note=f"{left}{left_note}，{note}，止于{right}{right_note}",
        )
    return None


def normalize_fact_time(
    raw_time: str,
    *,
    anchor_time: str | None = None,
    anchor_id: str | int | None = None,
    start: int | None = None,
    end: int | None = None,
) -> NormalizedDate:
    """Deterministically normalize a claim's temporal expression into NormalizedDate."""
    raw = (raw_time or "").strip() or "原文未载"
    if anchor_time:
        anchored = resolve_anchored_time(raw, anchor_time, anchor_id=anchor_id)
        if anchored is not None:
            return anchored
    if GUOCHAO_CHU_RE.match(raw):
        base = normalize_time("宋初")
        return NormalizedDate(
            time_type=base.time_type,
            year_start=base.year_start,
            year_end=base.year_end,
            month=base.month,
            day=base.day,
            is_leap_month=int(bool(base.is_leap_month)),
            end_month=base.end_month,
            end_day=base.end_day,
            end_is_leap_month=int(bool(base.end_is_leap_month)),
            sort_order=base.sort_order,
            parse_note="「国朝初」指北宋初年，按宋初计算边界保存，非确切发生年",
        )
    mixed = _try_mixed_range(raw)
    if mixed is not None:
        return mixed
    parsed = normalize_time(raw)
    if parsed.time_type == "unresolved":
        stripped = LEADING_PREP_RE.sub("", raw).strip()
        if stripped and stripped != raw:
            alt = normalize_time(stripped)
            if alt.time_type != "unresolved":
                parsed = alt
    if (
        start is None
        or end is None
        or parsed.time_type in ("undated", "bounded")
        or (start, end) == (parsed.year_start, parsed.year_end)
    ):
        return NormalizedDate(
            time_type=parsed.time_type,
            year_start=parsed.year_start,
            year_end=parsed.year_end,
            month=parsed.month,
            day=parsed.day,
            is_leap_month=int(bool(parsed.is_leap_month)),
            end_month=parsed.end_month,
            end_day=parsed.end_day,
            end_is_leap_month=int(bool(parsed.end_is_leap_month)),
            sort_order=parsed.sort_order,
            parse_note=parsed.parse_note,
        )
    # Only use explicit integer bounds when independent parsing failed to match both endpoints.
    if start == end:
        left = right = raw
    else:
        left, right = NT.range_split(raw) or ("", "")
        if not left and raw.count("至") == 1 and not raw.startswith("至"):
            left, right = raw.split("至")
    month, leap, day, *_ = NT.parse_month_day(left)
    emonth, eleap, eday, *_ = NT.parse_month_day(right)
    kind = "pre_song" if end < 960 else ("range" if start != end else "exact")
    return NormalizedDate(
        time_type=kind,
        year_start=start,
        year_end=end,
        month=month,
        day=day,
        is_leap_month=int(bool(leap)),
        end_month=emonth,
        end_day=eday,
        end_is_leap_month=int(bool(eleap)),
        sort_order=NT.make_sort_order(start, month, leap, day),
        parse_note=f"据原文上下文起止年换算，独立解析为 {parsed.time_type} {parsed.year_start}–{parsed.year_end}",
    )


_TYPE_RANK = {
    "exact": 5,
    "range": 4,
    "bounded": 3,
    "pre_song": 2,
    "unresolved": 1,
    "undated": 0,
}


def date_precision_key(nd: NormalizedDate) -> tuple[int, int, int, int]:
    """Return comparable precision rank (higher is more precise)."""
    span_penalty = 0
    if nd.year_start is not None and nd.year_end is not None:
        span_penalty = -(nd.year_end - nd.year_start)
    return (
        _TYPE_RANK.get(nd.time_type, 0),
        int(nd.day is not None),
        int(nd.month is not None),
        span_penalty,
    )


def _years_overlap(a: NormalizedDate, b: NormalizedDate) -> bool:
    if a.year_start is None or a.year_end is None or b.year_start is None or b.year_end is None:
        return False
    return max(a.year_start, b.year_start) <= min(a.year_end, b.year_end)


def dates_compatible_for_event(a: NormalizedDate, b: NormalizedDate) -> bool:
    """Return True if two dates can describe the exact same historical event.

    Strictly rejects conflicting years, conflicting months, leap-vs-non-leap months,
    and conflicting days.
    """
    dated_a = a.year_start is not None and a.year_end is not None
    dated_b = b.year_start is not None and b.year_end is not None
    if not dated_a and not dated_b:
        return True
    if dated_a != dated_b:
        return False
    if not _years_overlap(a, b):
        return False
    if a.time_type == "exact" and b.time_type == "exact":
        if a.year_start != b.year_start:
            return False
        if a.month is not None and b.month is not None:
            if a.month != b.month or int(a.is_leap_month) != int(b.is_leap_month):
                return False
            if a.day is not None and b.day is not None and a.day != b.day:
                return False
    return True


def dates_compatible_for_dedup(a: NormalizedDate, b: NormalizedDate) -> bool:
    """Return True if two claims can be deduplicated as the same historical statement.

    Allows an undated statement to merge into a dated statement of the exact same fact,
    while rejecting any incompatible dates (year, month, leap month, day).
    """
    dated_a = a.year_start is not None and a.year_end is not None
    dated_b = b.year_start is not None and b.year_end is not None
    if not dated_a or not dated_b:
        return True
    return dates_compatible_for_event(a, b)
