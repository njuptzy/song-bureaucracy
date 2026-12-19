#!/usr/bin/env python3
"""《中国历代职官辞典》宋代词条分栏解析、原文构建与扫描页码图像渲染模块。"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
from pathlib import Path


MANIFEST=json.loads(Path(__file__).with_name('dictionary_pages.json').read_text())
_lock=threading.Lock()

def entry_pages(title, page):
    """查询指定辞典词条与起始页码所覆盖的完整原书页码列表。

    Args:
        title: 辞典词条标题。
        page: 词条起始页码。

    Returns:
        对应的整数页码列表；未收录时返回空列表。
    """
    return MANIFEST['entries'].get(f'{title}|{page}', [])

def pdftoppm_path():
    """定位系统中的 `pdftoppm` 可执行文件路径（兼容桌面或后台服务精简 `PATH` 未包含 Homebrew 目录的场景）。

    Returns:
        可执行的 `pdftoppm` 绝对路径字符串。
    """
    found=shutil.which('pdftoppm')
    if found: return found
    for candidate in ('/opt/homebrew/bin/pdftoppm','/usr/local/bin/pdftoppm'):
        if os.access(candidate, os.X_OK): return candidate
    raise FileNotFoundError('未找到 pdftoppm（poppler），无法渲染原书页图')

def page_image_path(page, repo):
    """确保《宋代官制辞典》指定原书页已通过 `pdftoppm` 渲染到临时缓存并返回 PNG 文件路径。

    Args:
        page: 辞典原书页码。
        repo: 当前仓库或工作区根目录路径。

    Returns:
        渲染后的 PNG 文件路径。
    """
    locator=MANIFEST['pages'].get(str(page))
    if not locator: raise FileNotFoundError('没有对应页图')
    common=subprocess.check_output(['git','rev-parse','--git-common-dir'],cwd=repo,text=True).strip()
    shared=(repo/common).resolve().parent
    roots=[Path(os.environ['SONG_DICTIONARY_PDF_DIR'])] if os.environ.get('SONG_DICTIONARY_PDF_DIR') else []
    roots += [repo/'data/original',shared/'data/original']
    pdf=next((root/locator['file'] for root in roots if (root/locator['file']).is_file()),None)
    if pdf is None: raise FileNotFoundError('辞典 PDF 未配置')
    cache=Path(tempfile.gettempdir())/'song-dictionary-page-images'
    cache.mkdir(exist_ok=True)
    output=cache/f'{page}-{pdf.stat().st_mtime_ns}'
    image=output.with_suffix('.png')
    with _lock:
        if not image.exists():
            subprocess.run([pdftoppm_path(),'-f',str(locator['index']),'-l',str(locator['index']),'-scale-to','2000','-singlefile','-png',str(pdf),str(output)],check=True,timeout=40,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    return image

def page_image(page, repo):
    """将《宋代官制辞典》指定原书页按需通过 `pdftoppm` 渲染为 PNG 字节流并在临时目录缓存。

    Args:
        page: 辞典原书页码。
        repo: 当前仓库或工作区根目录路径。

    Returns:
        渲染后的 PNG 图像字节数据。
    """
    return page_image_path(page, repo).read_bytes()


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
    page: str | None = None,
) -> dict:
    """按精确词条标题（可再按页码区分同名词条）从指定辞典库与表中查询单条完整原文及扫描页信息。

    Args:
        title: 待查询的辞典词条标题。
        page: 可选页码；辞典有同名词条时用它取出处所指的那一条，查不到时退回首条同名词条。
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
    wanted_page = str(page or "").strip()
    try:
        row = None
        if wanted_page:
            row = dictionary.execute(
                f'SELECT title, catalog, page, text, fields FROM "{dict_table}" '
                "WHERE trim(title) = ? AND trim(CAST(page AS TEXT)) = ? ORDER BY rowid LIMIT 1",
                (wanted, wanted_page),
            ).fetchone()
        if row is None:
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


_NON_EVIDENCE_BUILD_PREFIXES = (
    "链指针修改",
    "修复时间链",
    "人工复核重排",
)


def is_non_evidence_build_decision(decision: str | None) -> bool:
    """判定 `BuildRecords.decision` 是否为纯链表指针/排序维护日志，而非该记录的史料出处。"""
    text = (decision or "").strip()
    return bool(text and any(text.startswith(prefix) for prefix in _NON_EVIDENCE_BUILD_PREFIXES))


def _resolve_target_dict_entry_ids(
    entries: sqlite3.Connection,
    target_table: str,
    target_id: int,
) -> list[int]:
    """按 V2 溯源优先级解析任意业务记录对应的《宋代官制辞典》词条整数 ID 列表（去重保序）。

    - `Entities`: 优先级 1 `Entities.source_entry_id`（有值时绝不混入时间点引文）
      → 优先级 2 `Citations(target_table='Entities')`
      → 优先级 3 `Citations(target_table='Timepoints')`（及关联 `Events` 引文兜底）。
    - `Timepoints`: `Citations(target_table='Timepoints')` → 关联 `Events` 引文兜底。
    - `Relationships`: `Citations(target_table='Relationships')` → 关联 `Events` 引文兜底。
    - 其余表: `Citations(target_table=?, target_id=?)`。
    """
    def _dedupe(rows) -> list[int]:
        out: list[int] = []
        seen: set[int] = set()
        for row in rows:
            val = row[0]
            if val is None:
                continue
            did = int(val)
            if did not in seen:
                seen.add(did)
                out.append(did)
        return out

    existing_tables = {
        r[0] for r in entries.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    is_v3 = "EntityStates" in existing_tables and "Timepoints" not in existing_tables

    if target_table == "Entities":
        ent = entries.execute(
            "SELECT source_entry_id FROM Entities WHERE id = ?",
            (target_id,),
        ).fetchone()
        if ent is not None and ent[0] is not None:
            return [int(ent[0])]
        ent_cites = _dedupe(entries.execute(
            """
            SELECT dict_entry_id FROM Citations
            WHERE target_table = 'Entities' AND target_id = ? AND dict_entry_id IS NOT NULL
            ORDER BY id
            """,
            (target_id,),
        ))
        if ent_cites:
            return ent_cites
        state_tbl = "EntityStates" if is_v3 else "Timepoints"
        tp_cites = _dedupe(entries.execute(
            f"""
            SELECT c.dict_entry_id
            FROM Citations c
            JOIN {state_tbl} t ON t.id = c.target_id
            WHERE c.target_table = ? AND t.entity_id = ? AND c.dict_entry_id IS NOT NULL
            ORDER BY t.id, c.id
            """,
            (state_tbl, target_id),
        ))
        if tp_cites:
            return tp_cites
        return _dedupe(entries.execute(
            f"""
            SELECT c.dict_entry_id
            FROM Citations c
            JOIN {state_tbl} t ON t.event_id = c.target_id
            WHERE c.target_table = 'Events' AND t.entity_id = ? AND c.dict_entry_id IS NOT NULL
            ORDER BY t.id, c.id
            """,
            (target_id,),
        ))

    if target_table in ("Timepoints", "EntityStates"):
        state_tbl = "EntityStates" if (is_v3 or target_table == "EntityStates") else "Timepoints"
        direct = _dedupe(entries.execute(
            """
            SELECT dict_entry_id FROM Citations
            WHERE target_table = ? AND target_id = ? AND dict_entry_id IS NOT NULL
            ORDER BY id
            """,
            (state_tbl, target_id),
        ))
        if direct:
            return direct
        return _dedupe(entries.execute(
            f"""
            SELECT c.dict_entry_id
            FROM Citations c
            JOIN {state_tbl} t ON t.event_id = c.target_id
            WHERE c.target_table = 'Events' AND t.id = ? AND c.dict_entry_id IS NOT NULL
            ORDER BY c.id
            """,
            (target_id,),
        ))

    if target_table in ("Relationships", "Relations"):
        rel_tbl = "Relations" if (is_v3 or target_table == "Relations") else "Relationships"
        direct = _dedupe(entries.execute(
            """
            SELECT dict_entry_id FROM Citations
            WHERE target_table = ? AND target_id = ? AND dict_entry_id IS NOT NULL
            ORDER BY id
            """,
            (rel_tbl, target_id),
        ))
        if direct:
            return direct
        return _dedupe(entries.execute(
            f"""
            SELECT c.dict_entry_id
            FROM Citations c
            JOIN {rel_tbl} r ON r.event_id = c.target_id
            WHERE c.target_table = 'Events' AND r.id = ? AND c.dict_entry_id IS NOT NULL
            ORDER BY c.id
            """,
            (target_id,),
        ))

    return _dedupe(entries.execute(
        """
        SELECT dict_entry_id FROM Citations
        WHERE target_table = ? AND target_id = ? AND dict_entry_id IS NOT NULL
        ORDER BY id
        """,
        (target_table, target_id),
    ))


def _relationship_source_records(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    relation_id: int,
    *,
    dict_table: str = "chapter1t12",
) -> list[dict]:
    """沿 V2 `Citations.dict_entry_id`（及所属 `Events` 引文兜底）还原单条关系对应的《宋代官制辞典》来源词条列表。"""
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
    """沿 V2 `Entities.source_entry_id` 与 `Citations.dict_entry_id` 直连整数主键还原辞典来源词条列表。"""
    dict_entry_ids = _resolve_target_dict_entry_ids(entries, target_table, target_id)
    return _dictionary_source_records(
        dictionary, dict_entry_ids, dict_table=dict_table, full_sections=full_sections
    )


def _dictionary_source_records(
    dictionary: sqlite3.Connection,
    dict_entry_ids: list[int],
    *,
    dict_table: str = "chapter1t12",
    full_sections: bool = False,
) -> list[dict]:
    """按指定词条号依次取回正式详情与草稿预览共用的来源记录。"""
    if not dict_entry_ids:
        return []
    dict_cols = {r[1] for r in dictionary.execute(f'PRAGMA table_info("{dict_table}")')}
    id_col = "id" if "id" in dict_cols else "rowid"
    records = []
    for did in dict_entry_ids:
        row = dictionary.execute(
            f'''SELECT {id_col} AS id, title, catalog, page, text, fields
                FROM "{dict_table}"
                WHERE {id_col} = ?''',
            (did,),
        ).fetchone()
        if row is not None:
            payload = _dictionary_row_payload(row, full_sections=full_sections)
            payload["id"] = int(row["id"])
            payload["title"] = row["title"]
            payload["originalText"] = _dictionary_full_original(row)
            records.append({
                "sourceEntry": (row["title"] or "").strip(),
                "sourcePage": str(row["page"] or "").strip(),
                "decision": f"dict_entry_id={did}",
                "dictEntryId": did,
                "matchStatus": "exact",
                "entries": [payload],
            })
        else:
            records.append({
                "sourceEntry": "",
                "sourcePage": "",
                "decision": f"dict_entry_id={did}",
                "dictEntryId": did,
                "matchStatus": "unmatched",
                "entries": [],
            })
    return records


__all__ = [
    "DICTIONARY_SECTION_RULES",
    "SECTION_LEN",
    "SUMMARY_LEN",
    "_build_record_sources",
    "_dictionary_source_records",
    "_dictionary_full_original",
    "_dictionary_row_payload",
    "_ordered_dictionary_sections",
    "_parse_dictionary_fields",
    "_relationship_source_records",
    "_resolve_target_dict_entry_ids",
    "build_dictionary_entry_from_db",
    "dictionary_sections",
    "is_non_evidence_build_decision",
]
