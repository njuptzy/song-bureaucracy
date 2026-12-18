"""Verbatim quote verification, character-offset span localization, and excerpt coverage checks."""

from __future__ import annotations

import json
import re
from typing import Any

from extraction_agent.graph.citation_spans import spans

from .models import entry_sections

NON_TRIVIAL_CHAR_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]")


def locate_quote_matches(entry: dict[str, Any], quote: str) -> list[dict[str, Any]]:
    """Return exact span matches (field, start, end) of quote inside entry."""
    if not isinstance(quote, str) or not quote.strip():
        return []
    matches: list[dict[str, Any]] = []
    offset = 0
    for field, prefix, raw_text in entry_sections(entry):
        text = raw_text.strip()
        if not text:
            continue
        offset += len(prefix)
        for pos in spans(text, quote):
            matches.append({
                "field": field,
                "start": offset + pos["start"],
                "end": offset + pos["end"],
            })
        offset += len(text) + 1
    return matches


def quote_exists_in_entry(entry: dict[str, Any], quote: str) -> bool:
    """Check whether quote appears verbatim as a contiguous substring inside any single field."""
    return bool(locate_quote_matches(entry, quote))


def locate_quote(entry: dict[str, Any], quote: str) -> tuple[str, str]:
    """Return (citation_label, source_spans_json) or raise ValueError if quote is not verbatim."""
    matches = locate_quote_matches(entry, quote)
    if not matches:
        raise ValueError(f"引文未在词条 {entry.get('id')} 中逐字定位：{quote!r}")
    label = (
        f"《宋代官制辞典》{entry.get('page')}页"
        f"“{entry.get('title')}”词条“{matches[0]['field']}”标签"
    )
    return label, json.dumps(matches, ensure_ascii=False)


def quote_precedes(entry: dict[str, Any], earlier_quote: str, later_quote: str) -> bool:
    """Return True if earlier_quote occurs before or at the start of later_quote in the same field."""
    for _, _, raw_text in entry_sections(entry):
        text = raw_text.strip()
        if not text:
            continue
        if earlier_quote in text and later_quote in text:
            first_earlier = text.find(earlier_quote)
            last_later = text.rfind(later_quote)
            if first_earlier <= last_later:
                return True
    return False


def verify_excerpt_coverage(
    entry: dict[str, Any],
    excerpts: list[dict[str, Any]],
    skipped: list[dict[str, Any]],
    *,
    min_coverage: float = 0.85,
) -> dict[str, Any]:
    """Verify every excerpt and skipped snippet is verbatim and check character coverage.

    Raises ValueError if any quote is non-verbatim or if coverage falls below min_coverage.
    """
    sections_text: dict[str, str] = {}
    covered_masks: dict[str, list[bool]] = {}
    for field, _, raw_text in entry_sections(entry):
        text = raw_text.strip()
        if text:
            sections_text[field] = text
            covered_masks[field] = [False] * len(text)

    def mark_quote(quote: str, label: str) -> None:
        if not isinstance(quote, str) or not quote.strip():
            raise ValueError(f"{label} 缺少非空逐字原文")
        found = False
        for field, text in sections_text.items():
            start = text.find(quote)
            while start >= 0:
                found = True
                mask = covered_masks[field]
                for idx in range(start, start + len(quote)):
                    mask[idx] = True
                start = text.find(quote, start + 1)
        if not found:
            raise ValueError(f"{label} 不是词条 {entry.get('id')} 任意单栏内的连续原文：{quote!r}")

    for item in excerpts:
        mark_quote(item.get("quote", ""), f"片段 {item.get('id')}")
    for idx, item in enumerate(skipped):
        mark_quote(item.get("quote", ""), f"跳过片段 #{idx}")

    total_chars = 0
    covered_chars = 0
    for field, text in sections_text.items():
        mask = covered_masks[field]
        for idx, ch in enumerate(text):
            if NON_TRIVIAL_CHAR_RE.match(ch):
                total_chars += 1
                if mask[idx]:
                    covered_chars += 1

    ratio = 1.0 if total_chars == 0 else covered_chars / total_chars
    if total_chars > 0 and ratio < min_coverage:
        raise ValueError(
            f"词条 {entry.get('id')} 切分覆盖率仅 {ratio:.1%}（低于阈值 {min_coverage:.0%}），"
            "请把未归类的正文放入 excerpts 或 skipped"
        )
    return {"total_chars": total_chars, "covered_chars": covered_chars, "coverage": round(ratio, 4)}
