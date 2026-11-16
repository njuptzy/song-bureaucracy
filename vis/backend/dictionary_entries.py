#!/usr/bin/env python3
"""《宋代官制辞典》词条解析、分栏抽取、构建记录溯源与单条查询构建器。"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from dictionary_pages import entry_pages  # noqa: E402

SUMMARY_LEN = 400
SECTION_LEN = 300

DICTIONARY_SECTION_RULES = (
    ("origin", "职源与沿革", ("职源", "沿革", "改革")),
    ("duty", "职掌", ("职掌", "职能", "职责")),
    ("rank", "品位", ("品位", "官品", "品阶", "品秩", "位遇", "序位")),
    ("composition", "编制", ("编制", "官额", "吏额")),
    ("aliases", "简称与别名", ("简称", "别名", "别称", "省称", "旧称", "旧名", "通称", "合称", "追称")),
    ("children", "下级机构", ("下级机构", "所辖机构", "所属机构")),
    ("office", "衙署", ("衙署", "办公地点")),
)


def _parse_dictionary_fields(raw) -> dict:
    """安全解析辞典表中 JSON 编码的 `fields` 分栏字符串。

    Args:
        raw: 辞典表的 `fields` 原始字符串或空值。

    Returns:
        解析得到的分栏键值字典；为空或非法 JSON 时返回空字典。
    """
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def dictionary_sections(fields: dict) -> dict:
    """按《宋代官制辞典》固定栏目规则归并单栏字段与合写字段，并收集规则外的附加字段。

    Args:
        fields: 由 `_parse_dictionary_fields` 解析出的辞典分栏字典。

    Returns:
        含 `sections`（各栏正文）、`merged`（合写映射信息）与 `extra`（额外字段列表）的结构字典。
    """
    single = {section: [] for section, _, _ in DICTIONARY_SECTION_RULES}
    combined = []
    extra = []
    for key, value in fields.items():
        if not isinstance(value, str) or not value.strip() or str(key).startswith("_"):
            continue
        covered = [section for section, _, words in DICTIONARY_SECTION_RULES if any(word in key for word in words)]
        if not covered:
            extra.append((key, value.strip()))
        elif len(covered) == 1:
            single[covered[0]].append((key, value.strip()))
        else:
            combined.append((key, value.strip(), covered))
    sections = {}
    merged = {}
    for section, items in single.items():
        if len(items) == 1:
            sections[section] = items[0][1]
        elif items:
            sections[section] = "\n".join(f"{key}：{value}" for key, value in items)
    for key, value, covered in combined:
        missing = [section for section in covered if section not in sections]
        if not missing:
            continue
        primary = missing[0]
        sections[primary] = value
        for section in missing[1:]:
            sections[section] = value
            merged[section] = {"key": key, "with": primary}
    return {"sections": sections, "merged": merged, "extra": extra}


def _dictionary_row_payload(row: sqlite3.Row, *, full_sections: bool = False) -> dict:
    """将单行《宋代官制辞典》数据库记录转换为前端详情面板所需的词条载荷（含扫描页码列表与有序分栏）。

    Args:
        row: 辞典表查询返回的 `sqlite3.Row`。
        full_sections: 是否输出完整不截断的分栏原文（默认 False 按 `SECTION_LEN` 截断）。

    Returns:
        序列化就绪的辞典词条字典。
    """
    fields = _parse_dictionary_fields(row["fields"])
    parsed = dictionary_sections(fields)
    text = (row["text"] or "").strip()
    full_catalog = row["catalog"] or ""
    limit = None if full_sections else SECTION_LEN
    clip = (lambda value: value) if limit is None else (lambda value: value[:limit])
    payload = {
        "page": row["page"],
        "imagePages": entry_pages(row["title"], row["page"]),
        "catalog": full_catalog.split("/")[-1],
        "summary": text[:SUMMARY_LEN],
        "text": text,
        "orderedSections": [
            {"label": label, "text": clip(value)}
            for label, value in _ordered_dictionary_sections(fields)
        ],
    }
    for section, _, _ in DICTIONARY_SECTION_RULES:
        payload[section] = clip(parsed["sections"].get(section, ""))
    if parsed["merged"]:
        payload["mergedSections"] = parsed["merged"]
    if parsed["extra"]:
        payload["extraSections"] = [[key, clip(value)] for key, value in parsed["extra"]]
    return payload


def _ordered_dictionary_sections(fields: dict) -> list[tuple[str, str]]:
    """按已存 `fields` 键顺序提取非下划线开头的非空辞典分栏标题与正文，不臆测原书未保存的次序。

    Args:
        fields: 辞典分栏键值字典。

    Returns:
        `(栏目标题, 去除首尾空白的正文)` 二元组列表。
    """
    return [
        (label, value.strip())
        for label, value in fields.items()
        if not label.startswith("_") and isinstance(value, str) and value.strip()
    ]


def _dictionary_full_original(row: sqlite3.Row) -> str:
    """拼接辞典记录的词条导言与全部有序分栏的完整原文（合写字段仅出现一次，不做摘要截断）。

    Args:
        row: 辞典表查询返回的 `sqlite3.Row`。

    Returns:
        换行拼接的完整辞典词条原文字符串。
    """
    parts = []
    head = (row["text"] or "").strip()
    if head:
        parts.append(head)
    for label, value in _ordered_dictionary_sections(_parse_dictionary_fields(row["fields"])):
        parts.append(f"{label}：{value}")
    return "\n".join(parts)


def build_dictionary_entry_from_db(
    title: str,
    *,
    connect_fn,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """按精确词条标题从指定辞典库与表中查询单条完整原文及扫描页信息。

    Args:
        title: 待查询的辞典词条标题。
        connect_fn: 打开只读 SQLite 连接的工厂函数。
        dict_db: 《宋代官制辞典》SQLite 数据库路径。
        dict_table: 辞典表名（默认 `'chapter1t12'`）。

    Returns:
        含词条标题、页码、扫描页码数组、完整分栏与完整原文的字典。
    """
    wanted = (title or "").strip()
    if not wanted:
        raise ValueError("缺少词条标题")
    if not dict_table.replace("_", "a").isalnum() or dict_table[0].isdigit():
        raise ValueError("辞典表配置不合法")
    dictionary = connect_fn(dict_db)
    try:
        row = dictionary.execute(
            f'SELECT title, catalog, page, text, fields FROM "{dict_table}" '
            "WHERE trim(title) = ? ORDER BY rowid LIMIT 1",
            (wanted,),
        ).fetchone()
    finally:
        dictionary.close()
    if row is None:
        raise ValueError(f"辞典中没有词条: {wanted}")
    payload = _dictionary_row_payload(row, full_sections=True)
    payload["title"] = row["title"]
    return payload


def _relationship_source_records(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    relation_id: int,
    *,
    dict_table: str = "chapter1t12",
) -> list[dict]:
    """沿 `BuildRecords` 构建记录还原单条关系对应的《宋代官制辞典》来源词条列表。

    Args:
        entries: 结果库只读连接。
        dictionary: 辞典库只读连接。
        relation_id: 目标关系整数主键。
        dict_table: 《宋代官制辞典》表名（默认 `'chapter1t12'`）。

    Returns:
        关联的辞典来源词条载荷列表。
    """
    return _build_record_sources(entries, dictionary, "Relationships", relation_id, dict_table=dict_table)


def _build_record_sources(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    target_table: str,
    target_id: int,
    *,
    dict_table: str = "chapter1t12",
    full_sections: bool = False,
) -> list[dict]:
    """沿 `BuildRecords` 还原任意目标记录的辞典来源词条（优先“词条名+页码”精确匹配，仅在无同名歧义时按标题回退）。

    Args:
        entries: 结果库只读连接。
        dictionary: 辞典库只读连接。
        target_table: `BuildRecords.target_table` 表名。
        target_id: 目标记录整数主键。
        dict_table: 《宋代官制辞典》表名（默认 `'chapter1t12'`）。
        full_sections: 是否在匹配的辞典记录中保留完整不截断分栏正文。

    Returns:
        按构建记录顺序排列的来源词条字典列表。
    """
    build_rows = list(entries.execute(
        """
        SELECT source_entry, source_page, decision
        FROM BuildRecords
        WHERE target_table = ? AND target_id = ?
        ORDER BY id
        """,
        (target_table, target_id),
    ))
    records = []
    seen_records = set()
    for build_row in build_rows:
        source_entry = (build_row["source_entry"] or "").strip()
        source_page = str(build_row["source_page"] or "").strip()
        decision = (build_row["decision"] or "").strip()
        record_key = (source_entry, source_page, decision)
        if record_key in seen_records:
            continue
        seen_records.add(record_key)

        exact_rows = []
        if source_entry and source_page:
            exact_rows = list(dictionary.execute(
                f'''SELECT id, title, catalog, page, text, fields
                    FROM "{dict_table}"
                    WHERE trim(title) = ? AND trim(CAST(page AS TEXT)) = ?
                    ORDER BY id''',
                (source_entry, source_page),
            ))

        matched_rows = exact_rows
        match_status = "exact" if exact_rows else "unmatched"
        if not matched_rows and source_entry:
            title_rows = list(dictionary.execute(
                f'''SELECT id, title, catalog, page, text, fields
                    FROM "{dict_table}"
                    WHERE trim(title) = ?
                    ORDER BY id''',
                (source_entry,),
            ))
            if len(title_rows) == 1:
                matched_rows = title_rows
                match_status = "title_unique"
        if not matched_rows and "/" in source_entry:
            composite_rows = []
            composite_complete = True
            page_range_match = re.fullmatch(r"(\d+)\s*[-–—]\s*(\d+)", source_page)
            page_range = (
                range(int(page_range_match.group(1)), int(page_range_match.group(2)) + 1)
                if page_range_match else ()
            )
            for title in (part.strip() for part in source_entry.split("/")):
                if not title:
                    continue
                title_rows = list(dictionary.execute(
                    f'''SELECT id, title, catalog, page, text, fields
                        FROM "{dict_table}"
                        WHERE trim(title) = ?
                        ORDER BY id''',
                    (title,),
                ))
                if page_range:
                    title_rows = [
                        row for row in title_rows
                        if str(row["page"] or "").strip().isdigit()
                        and int(str(row["page"]).strip()) in page_range
                    ]
                if len(title_rows) != 1:
                    composite_complete = False
                    break
                composite_rows.extend(title_rows)
            if composite_complete and composite_rows:
                matched_rows = composite_rows
                match_status = "composite_titles"

        entries_payload = []
        for row in matched_rows:
            payload = _dictionary_row_payload(row, full_sections=full_sections)
            payload["id"] = row["id"]
            payload["title"] = row["title"]
            payload["originalText"] = _dictionary_full_original(row)
            entries_payload.append(payload)
        records.append({
            "sourceEntry": source_entry,
            "sourcePage": source_page,
            "decision": decision,
            "matchStatus": match_status,
            "entries": entries_payload,
        })
    return records


__all__ = [
    "DICTIONARY_SECTION_RULES",
    "SECTION_LEN",
    "SUMMARY_LEN",
    "_build_record_sources",
    "_dictionary_full_original",
    "_dictionary_row_payload",
    "_ordered_dictionary_sections",
    "_parse_dictionary_fields",
    "_relationship_source_records",
    "build_dictionary_entry_from_db",
    "dictionary_sections",
]
