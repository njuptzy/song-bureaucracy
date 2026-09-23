"""Read-only lookup through the project's existing reign-year conversion table."""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "vis/backend"))
from normalize_times import normalize_time  # noqa: E402


def convert_time_query(value: str) -> dict:
    raw = str(value or "").strip()
    if not raw or len(raw) > 120:
        raise ValueError("请输入不超过 120 字的年份或年号日期")
    numeric = re.fullmatch(r"(\d{3,4})\s*年?", raw)
    if numeric:
        year = int(numeric[1])
        if not 960 <= year <= 1279:
            return {"query": raw, "type": "outside", "start": year, "end": year,
                    "message": "公元年份不在本页的宋代时间轴范围内"}
        return {"query": raw, "type": "exact", "start": year, "end": year,
                "month_text": None, "day_text": None, "message": "公元年份"}
    result = normalize_time(raw)
    return {
        "query": raw,
        "type": result.time_type,
        "start": result.year_start,
        "end": result.year_end,
        "month_text": result.month_text,
        "day_text": result.day_text,
        "note": result.parse_note,
        "message": ("可换算为公元年，但在本页宋代时间线范围之外；月日按原文保留"
                    if result.time_type == "pre_song" and result.year_start is not None
                    else "可定位到公元年；月日按原文保留，未转换为公历月日"
                    if result.time_type == "exact" and result.year_start is not None
                    else "只能确定时间范围，不能当作精确年份" if result.time_type in {"range", "bounded"}
                    else "无法从该文字确定具体年份"),
    }
