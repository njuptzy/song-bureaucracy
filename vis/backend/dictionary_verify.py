#!/usr/bin/env python3
"""SVS 多词条空间对读核验后端服务：按 V2 10 表原生结构聚合原子沿革核验单与 4 级辞典原文/PDF 页图召回。"""

from __future__ import annotations

from collections import OrderedDict, defaultdict
import json
from pathlib import Path
import re
import sqlite3
import threading
from typing import Any, Callable

from dictionary_entries import (
    MANIFEST,
    _dictionary_full_original,
    _ordered_dictionary_sections,
    _parse_dictionary_fields,
    _resolve_target_dict_entry_ids,
    entry_pages,
)
from evolution_atomic import (
    derive_relation_classification,
    derive_timepoint_classification,
    format_v2_quota,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
    read_atomic_operations,
)
from formal_model_api import entity_atomic_operations_from_conn
from v3_dictionary_verify import (
    build_v3_entity_change_judgments,
    collect_v3_verify_claims,
)
from v3_queries import get_schema_version

# 引文出处字符串解析，如：《宋代官制辞典》第135页"勾院"条（职源与沿革字段）
_CITATION_ENTRY_RE = re.compile(
    r'(?:第\s*(\d+)\s*页\s*)?[“"「]([^”"」]{1,60})[”"」]\s*条'
)

# 辞典正文内交叉参见解析，如：参“勾院”条、参见“三司都勾院”、详“转运使司”条
_CROSS_REF_RE = re.compile(
    r'(?:参[见照考阅]?|详[见]?|见)\s*[“"「]([^”"」]{1,40})[”"」]\s*条?'
)

# 句段切分（保留原句标点，用于 SVS 压缩无关段与定位证据句）
_SENTENCE_SPLIT_RE = re.compile(r'(?<=[。！？；])\s*')

# 过短或高噪声泛称不作为全文反查关键词
_GENERIC_STOP_TERMS = frozenset({
    "司", "院", "局", "库", "务", "监", "寺", "省", "部", "府", "州", "县", "军", "卫",
    "官", "使", "署", "所", "案", "房", "堂", "馆", "阁", "场", "仓", "营", "坊", "门",
    "诸司", "本司", "本院", "本局", "本监", "本寺", "本府", "本部", "三省", "六部", "诸路",
})

_BATCH_CACHE_LOCK = threading.Lock()
_BATCH_CACHE: tuple[str, int, dict, dict] | None = None

TIER_META = {
    "primary": ("主词条", 0),
    "evidence": ("证据来源", 1),
    "cross_ref": ("交叉参见", 2),
    "mention": ("全文提及", 3),
}


def _normalize_match_text(text: str) -> str:
    """去除空白与中英文标点，用于逐字引文与原书句段的稳健子串对齐（不改动展示原文）。"""
    if not text:
        return ""
    return re.sub(r"[\s，。、；：！？“”‘’\"'（）()《》〈〉\[\]【】—…·\-]+", "", text)


def _load_batch_judgments(batch_json_path: Path | None) -> tuple[dict[int, dict], dict[int, dict]]:
    """按 mtime 缓存读取 `batch_change_judgments.json` 中的模型判定理由与疑点（只读可选）。"""
    global _BATCH_CACHE
    if batch_json_path is None or not batch_json_path.is_file():
        return {}, {}
    key = str(batch_json_path.resolve())
    mtime = batch_json_path.stat().st_mtime_ns
    with _BATCH_CACHE_LOCK:
        if _BATCH_CACHE and _BATCH_CACHE[0] == key and _BATCH_CACHE[1] == mtime:
            return _BATCH_CACHE[2], _BATCH_CACHE[3]
        try:
            raw = json.loads(batch_json_path.read_text(encoding="utf-8"))
        except Exception:
            return {}, {}
        tp_map = {int(k): v for k, v in (raw.get("timepoints") or {}).items() if str(k).isdigit()}
        rel_raw = raw.get("relations") or []
        if isinstance(rel_raw, list):
            rel_map = {int(r["id"]): r for r in rel_raw if isinstance(r, dict) and str(r.get("id", "")).isdigit()}
        elif isinstance(rel_raw, dict):
            rel_map = {int(k): v for k, v in rel_raw.items() if str(k).isdigit()}
        else:
            rel_map = {}
        _BATCH_CACHE = (key, mtime, tp_map, rel_map)
        return tp_map, rel_map


def _matched_timepoint(model: dict | None, *, time_str: str, event_str: str, event_type: str) -> dict | None:
    if model and (
        model.get("time"), model.get("summary"), model.get("kind")
    ) == (time_str or "", event_str or "", event_type or ""):
        return model
    return None


def _matched_relation(
    model: dict | None,
    *,
    relation_type: str,
    s_eid: int,
    o_eid: int,
    s_tp: int,
    o_tp: int,
    s_time: str,
    o_time: str,
) -> dict | None:
    if model and (
        model.get("relationType", "前后演变"), model.get("source"), model.get("target"),
        model.get("sourcePoint"), model.get("targetPoint"), model.get("sourceTime"), model.get("targetTime"),
    ) == (
        relation_type, s_eid, o_eid, s_tp, o_tp, s_time or "", o_time or "",
    ):
        return model
    return None


def _extract_model_notes(model_row: dict | None) -> tuple[list[str], list[str]]:
    """从单条模型判定对象提取去重后的理由列表与不确定点列表。"""
    if not model_row:
        return [], []
    reasons: list[str] = []
    uncertains: list[str] = []
    for action in model_row.get("actions") or []:
        if not isinstance(action, dict):
            continue
        reason = str(action.get("reason") or "").strip()
        if reason and reason not in reasons:
            reasons.append(reason)
        unc = action.get("uncertain")
        if isinstance(unc, list):
            for item in unc:
                text = str(item or "").strip()
                if text and text not in uncertains:
                    uncertains.append(text)
        elif isinstance(unc, str) and unc.strip():
            text = unc.strip()
            if text not in uncertains:
                uncertains.append(text)
    return reasons, uncertains


def _page_int(raw_page) -> int | None:
    text = str(raw_page or "").strip()
    m = re.match(r"(\d+)", text)
    return int(m.group(1)) if m else None


def _resolve_image_pages(title: str, raw_page) -> list[int]:
    """返回该词条对应的完整扫描页码列表，优先查 `dictionary_pages.json` 跨页清单。"""
    pages = entry_pages(title, raw_page)
    if pages:
        return [int(p) for p in pages]
    p_int = _page_int(raw_page)
    if p_int is not None and str(p_int) in MANIFEST.get("pages", {}):
        return [p_int]
    return [p_int] if p_int is not None else []


def _pdf_file_for_page(page: int | None) -> str:
    if page is None:
        return ""
    loc = MANIFEST.get("pages", {}).get(str(page))
    return str(loc.get("file", "")) if isinstance(loc, dict) else ""


def _parse_citation_refs(citations: list[dict]) -> list[tuple[str, str]]:
    """从引文出处文本中提取 `(词条标题, 页码)` 列表。"""
    found: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for cit in citations:
        text = str(cit.get("citation") or "")
        for m in _CITATION_ENTRY_RE.finditer(text):
            pg = (m.group(1) or "").strip()
            title = (m.group(2) or "").strip()
            if title and (title, pg) not in seen:
                seen.add((title, pg))
                found.append((title, pg))
    return found


def _dict_id_col(dictionary: sqlite3.Connection, dict_table: str) -> str:
    cols = {r[1] for r in dictionary.execute(f'PRAGMA table_info("{dict_table}")')}
    return "id" if "id" in cols else "rowid"


def _lookup_dict_row_by_id(
    dictionary: sqlite3.Connection,
    dict_table: str,
    dict_entry_id: int,
    *,
    id_col: str = "id",
) -> sqlite3.Row | None:
    """按整数 `id = dict_entry_id` 精确查询 `chapter1t12` 单条记录。"""
    return dictionary.execute(
        f'SELECT {id_col} AS id, title, catalog, page, text, fields FROM "{dict_table}" WHERE {id_col} = ?',
        (int(dict_entry_id),),
    ).fetchone()


def _lookup_dict_rows(
    dictionary: sqlite3.Connection,
    dict_table: str,
    title: str,
    page: str = "",
    *,
    id_col: str = "id",
) -> list[sqlite3.Row]:
    """按 `(title, page)` 精确查辞典词条，无页码或未命中页码时按标题回退（保留全部同名异司）。"""
    wanted = (title or "").strip()
    if not wanted:
        return []
    wanted_page = str(page or "").strip()
    if wanted_page:
        rows = list(dictionary.execute(
            f'SELECT {id_col} AS id, title, catalog, page, text, fields FROM "{dict_table}" '
            f"WHERE trim(title) = ? AND trim(CAST(page AS TEXT)) = ? ORDER BY {id_col}",
            (wanted, wanted_page),
        ))
        if rows:
            return rows
    return list(dictionary.execute(
        f'SELECT {id_col} AS id, title, catalog, page, text, fields FROM "{dict_table}" '
        f"WHERE trim(title) = ? ORDER BY {id_col}",
        (wanted,),
    ))


def _is_placeholder_row(row: sqlite3.Row) -> bool:
    fields = _parse_dictionary_fields(row["fields"])
    if fields.get("_placeholder") or fields.get("__status") == "placeholder":
        return True
    return not (row["text"] or "").strip() and not _ordered_dictionary_sections(fields)


def _split_document_segments(row: sqlite3.Row) -> list[dict]:
    """将单条辞典词条切分为保留栏目归属的逐字句段列表，供 SVS 压缩与证据句高亮使用。"""
    segments: list[dict] = []
    seq = 0
    head = (row["text"] or "").strip()
    if head:
        for piece in _SENTENCE_SPLIT_RE.split(head):
            piece = piece.strip()
            if not piece:
                continue
            seq += 1
            segments.append({
                "segId": f"s{seq}",
                "section": "释义",
                "text": piece,
                "norm": _normalize_match_text(piece),
            })
    fields = _parse_dictionary_fields(row["fields"])
    for label, value in _ordered_dictionary_sections(fields):
        for para in value.splitlines():
            para = para.strip()
            if not para:
                continue
            for piece in _SENTENCE_SPLIT_RE.split(para):
                piece = piece.strip()
                if not piece:
                    continue
                seq += 1
                segments.append({
                    "segId": f"s{seq}",
                    "section": label,
                    "text": piece,
                    "norm": _normalize_match_text(piece),
                })
    return segments


def _validate_dict_table(dict_table: str) -> None:
    if not dict_table or not dict_table.replace("_", "a").isalnum() or dict_table[0].isdigit():
        raise ValueError("辞典表配置不合法")


def search_verify_entities(
    entries_db: Path,
    *,
    connect_fn: Callable[[Path], sqlite3.Connection],
    query: str = "",
    entity_type: str = "",
    limit: int = 30,
) -> dict:
    """按关键词搜索可进入空间对读核验的实体列表（优先机构与精确前缀匹配）。"""
    q = (query or "").strip()
    limit = max(1, min(int(limit or 30), 100))
    entries = connect_fn(entries_db)
    try:
        entries.row_factory = sqlite3.Row
        existing_tables = {
            r[0] for r in entries.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        has_aliases = "EntityAliases" in existing_tables
        has_dc = "DataConflicts" in existing_tables
        state_table = "EntityStates" if ("EntityStates" in existing_tables and "Timepoints" not in existing_tables) else "Timepoints"
        pending_expr = (
            "(SELECT COUNT(*) FROM DataConflicts dc WHERE dc.entity_id = e.id AND dc.resolution_status = 'open')"
            if has_dc else "0"
        )
        type_clause = "AND e.type = ?" if entity_type in ("机构", "官职") else ""
        params: list = []
        if q:
            alias_clause = (
                "OR EXISTS (SELECT 1 FROM EntityAliases a WHERE a.entity_id = e.id AND a.alias LIKE ?)"
                if has_aliases else ""
            )
            sql = f"""
                SELECT e.id, e.title, e.type,
                       (SELECT COUNT(*) FROM {state_table} t WHERE t.entity_id = e.id) AS tp_count,
                       {pending_expr} AS pending_count
                FROM Entities e
                WHERE (e.title LIKE ? {alias_clause}) {type_clause}
                ORDER BY
                    CASE WHEN e.title = ? THEN 0 WHEN e.title LIKE ? THEN 1 ELSE 2 END,
                    CASE WHEN e.type = '机构' THEN 0 ELSE 1 END,
                    tp_count DESC,
                    e.id ASC
                LIMIT ?
            """
            params = [f"%{q}%", f"%{q}%"] if has_aliases else [f"%{q}%"]
            if type_clause:
                params.append(entity_type)
            params.extend([q, f"{q}%", limit])
        else:
            sql = f"""
                SELECT e.id, e.title, e.type,
                       (SELECT COUNT(*) FROM {state_table} t WHERE t.entity_id = e.id) AS tp_count,
                       {pending_expr} AS pending_count
                FROM Entities e
                WHERE 1=1 {type_clause}
                ORDER BY
                    CASE WHEN e.type = '机构' THEN 0 ELSE 1 END,
                    pending_count DESC,
                    tp_count DESC,
                    e.id ASC
                LIMIT ?
            """
            if type_clause:
                params.append(entity_type)
            params.append(limit)
        rows = [
            {
                "id": int(r["id"]),
                "title": r["title"],
                "type": r["type"],
                "timepointCount": int(r["tp_count"] or 0),
                "pendingCount": int(r["pending_count"] or 0),
            }
            for r in entries.execute(sql, params)
        ]
    finally:
        entries.close()
    return {"query": q, "items": rows}


def build_dictionary_verify_payload(
    entity_id: int,
    *,
    connect_fn: Callable[[Path], sqlite3.Connection],
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    batch_json_path: Path | None = None,
    include_mentions: bool = True,
    max_mentions: int = 16,
) -> dict:
    """构建单个实体的 SVS 多词条空间对读核验载荷（左栏原子沿革单 + 右侧 4 级召回辞典词条/PDF 页图 + 跨栏证据溯源）。"""
    _validate_dict_table(dict_table)
    tp_model_map, rel_model_map = _load_batch_judgments(batch_json_path)

    entries = connect_fn(entries_db)
    dictionary = connect_fn(dict_db)
    try:
        entries.row_factory = sqlite3.Row
        dictionary.row_factory = sqlite3.Row
        dict_id_col = _dict_id_col(dictionary, dict_table)

        existing_tables = {
            r[0] for r in entries.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        ent_cols = {r[1] for r in entries.execute("PRAGMA table_info(Entities)")}
        se_expr = "source_entry_id" if "source_entry_id" in ent_cols else "NULL AS source_entry_id"

        ent_row = entries.execute(
            f"SELECT id, title, type, {se_expr} FROM Entities WHERE id = ?",
            (entity_id,),
        ).fetchone()
        if ent_row is None:
            raise ValueError(f"未找到实体 ID: {entity_id}")

        entity_title = (ent_row["title"] or "").strip()
        entity_quotation = ""
        if "Citations" in existing_tables:
            ec_row = entries.execute(
                "SELECT quotation FROM Citations WHERE target_table = 'Entities' AND target_id = ? ORDER BY id LIMIT 1",
                (entity_id,),
            ).fetchone()
            if ec_row and ec_row[0]:
                entity_quotation = ec_row[0]

        aliases: list[dict] = []
        if "EntityAliases" in existing_tables:
            for ar in entries.execute(
                "SELECT id, alias, kind, period FROM EntityAliases WHERE entity_id = ? ORDER BY id",
                (entity_id,),
            ):
                val = str(ar["alias"] or "").strip()
                if val:
                    aliases.append({
                        "alias": val,
                        "kind": str(ar["kind"] or "").strip(),
                    })

        is_v3 = get_schema_version(entries) == 3
        if is_v3:
            (
                tp_rows,
                rel_rows,
                claims,
                entity_source_dids,
                claim_dict_ids,
                claim_doc_hints,
                claim_norm_quotes,
            ) = collect_v3_verify_claims(
                entries,
                entity_id,
                entity_title=entity_title,
                existing_tables=existing_tables,
                normalize_match_text=_normalize_match_text,
                parse_citation_refs=_parse_citation_refs,
            )
            return _finalize_dictionary_verify_payload(
                dictionary=dictionary,
                dict_table=dict_table,
                dict_id_col=dict_id_col,
                ent_row=ent_row,
                entity_title=entity_title,
                entity_quotation=entity_quotation,
                aliases=aliases,
                tp_rows=tp_rows,
                rel_rows=rel_rows,
                claims=claims,
                entity_source_dids=entity_source_dids,
                claim_dict_ids=claim_dict_ids,
                claim_doc_hints=claim_doc_hints,
                claim_norm_quotes=claim_norm_quotes,
                include_mentions=include_mentions,
                max_mentions=max_mentions,
            )

        all_aos = read_atomic_operations(entries) if "AtomicOperations" in existing_tables else []
        aos_by_rel, aos_by_tp, aos_by_ev = index_atomic_operations(all_aos)

        has_nt = "NormalizedTimes" in existing_tables
        has_ev = "Events" in existing_tables
        nt_join = "LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id" if has_nt else ""
        nt_cols = (
            "nt.year_start, nt.year_end, nt.time_type, nt.sort_order, nt.parse_note"
            if has_nt
            else "NULL AS year_start, NULL AS year_end, NULL AS time_type, NULL AS sort_order, NULL AS parse_note"
        )
        ev_join = "LEFT JOIN Events ev ON ev.id = t.event_id" if has_ev else ""
        ev_cols = "ev.raw_time AS ev_raw_time, ev.summary AS ev_summary" if has_ev else "NULL AS ev_raw_time, NULL AS ev_summary"
        tp_cols = {r[1] for r in entries.execute("PRAGMA table_info(Timepoints)")}
        ev_id_col = "t.event_id" if "event_id" in tp_cols else "NULL AS event_id"
        ds_col = "t.duty_state" if "duty_state" in tp_cols else "NULL AS duty_state"
        order_expr = "COALESCE(nt.sort_order, 999999999), t.id" if has_nt else "t.id"

        tp_rows = list(entries.execute(f"""
            SELECT t.id, t.entity_id, {ev_id_col}, t.raw_time, t.summary, t.lifecycle_effect,
                   {ds_col}, {ev_cols}, {nt_cols}
            FROM Timepoints t
            {ev_join}
            {nt_join}
            WHERE t.entity_id = ?
            ORDER BY {order_expr}
        """, (entity_id,)))
        tp_ids = [int(r["id"]) for r in tp_rows]

        conflict_tp_ids: set[int] = set()
        conflict_rel_ids: set[int] = set()
        if "DataConflicts" in existing_tables:
            for dc_tp, dc_rel in entries.execute("SELECT timepoint_id, relation_id FROM DataConflicts"):
                if dc_tp is not None:
                    conflict_tp_ids.add(int(dc_tp))
                if dc_rel is not None:
                    conflict_rel_ids.add(int(dc_rel))

        def _format_cit(cr: sqlite3.Row, has_conflict: bool = False) -> dict[str, Any]:
            did = int(cr["dict_entry_id"]) if cr["dict_entry_id"] is not None else None
            return {
                "id": int(cr["id"]),
                "dictEntryId": did,
                "citation": cr["citation"] or "",
                "quotation": cr["quotation"] or "",
                "note": f"dict_entry_id={did}" if did else "",
                "conflictFlag": has_conflict,
            }

        cits_by_tp: dict[int, list[dict]] = {}
        if tp_ids and "Citations" in existing_tables:
            ph = ",".join("?" for _ in tp_ids)
            for cr in entries.execute(
                f"SELECT id, target_id, dict_entry_id, citation, quotation "
                f"FROM Citations WHERE target_table = 'Timepoints' AND target_id IN ({ph}) ORDER BY id",
                tp_ids,
            ):
                tid_val = int(cr["target_id"])
                cits_by_tp.setdefault(tid_val, []).append(_format_cit(cr, tid_val in conflict_tp_ids))

            # Fallback to Events citations for any TP missing direct Citations
            missing_tp_evs = {
                int(r["event_id"])
                for r in tp_rows
                if int(r["id"]) not in cits_by_tp and r["event_id"] is not None
            }
            if missing_tp_evs:
                ph_ev = ",".join("?" for _ in missing_tp_evs)
                ev_cits: dict[int, list[sqlite3.Row]] = defaultdict(list)
                for cr in entries.execute(
                    f"SELECT id, target_id, dict_entry_id, citation, quotation "
                    f"FROM Citations WHERE target_table = 'Events' AND target_id IN ({ph_ev}) ORDER BY id",
                    sorted(missing_tp_evs),
                ):
                    ev_cits[int(cr["target_id"])].append(cr)
                for r in tp_rows:
                    tid_val = int(r["id"])
                    if tid_val not in cits_by_tp and r["event_id"] is not None:
                        rows_ev = ev_cits.get(int(r["event_id"]), [])
                        if rows_ev:
                            cits_by_tp[tid_val] = [_format_cit(cr, tid_val in conflict_tp_ids) for cr in rows_ev]

        # 2. Fetch institutional / structural V2 Relationships touching this entity
        rel_cols = {r[1] for r in entries.execute("PRAGMA table_info(Relationships)")}
        rel_opt_cols = ", ".join(
            f"r.{c}" if c in rel_cols else f"NULL AS {c}"
            for c in ("event_id", "staff_role", "quota_min", "quota_max", "quota_text")
        )
        rel_rows = list(entries.execute(f"""
            SELECT r.id, r.relation_type, {rel_opt_cols},
                   t1.id AS s_tp, t1.entity_id AS s_eid, e1.title AS s_name, e1.type AS s_type,
                   t1.raw_time AS s_time, t1.summary AS s_ev,
                   t2.id AS o_tp, t2.entity_id AS o_eid, e2.title AS o_name, e2.type AS o_type,
                   t2.raw_time AS o_time, t2.summary AS o_ev,
                   {"nt1.sort_order AS s_sort, nt2.sort_order AS o_sort" if has_nt else "NULL AS s_sort, NULL AS o_sort"}
            FROM Relationships r
            JOIN Timepoints t1 ON t1.id = r.subject_tp_id
            JOIN Entities e1 ON e1.id = t1.entity_id
            JOIN Timepoints t2 ON t2.id = r.object_tp_id
            JOIN Entities e2 ON e2.id = t2.entity_id
            {"LEFT JOIN NormalizedTimes nt1 ON nt1.timepoint_id = t1.id LEFT JOIN NormalizedTimes nt2 ON nt2.timepoint_id = t2.id" if has_nt else ""}
            WHERE (t1.entity_id = ? OR t2.entity_id = ?)
              AND r.relation_type IN ('前后演变', '兼管', '上下级机构', '编制隶属')
            ORDER BY
                CASE r.relation_type
                    WHEN '前后演变' THEN 0
                    WHEN '兼管' THEN 1
                    WHEN '上下级机构' THEN 2
                    ELSE 3
                END,
                COALESCE(o_sort, s_sort, 999999999),
                r.id
        """, (entity_id, entity_id)))
        rel_ids = [int(r["id"]) for r in rel_rows]

        cits_by_rel: dict[int, list[dict]] = {}
        if rel_ids and "Citations" in existing_tables:
            ph = ",".join("?" for _ in rel_ids)
            for cr in entries.execute(
                f"SELECT id, target_id, dict_entry_id, citation, quotation "
                f"FROM Citations WHERE target_table = 'Relationships' AND target_id IN ({ph}) ORDER BY id",
                rel_ids,
            ):
                rid_val = int(cr["target_id"])
                cits_by_rel.setdefault(rid_val, []).append(_format_cit(cr, rid_val in conflict_rel_ids))

            missing_rel_evs = {
                int(r["event_id"])
                for r in rel_rows
                if int(r["id"]) not in cits_by_rel and r["event_id"] is not None
            }
            if missing_rel_evs:
                ph_ev = ",".join("?" for _ in missing_rel_evs)
                ev_cits_rel: dict[int, list[sqlite3.Row]] = defaultdict(list)
                for cr in entries.execute(
                    f"SELECT id, target_id, dict_entry_id, citation, quotation "
                    f"FROM Citations WHERE target_table = 'Events' AND target_id IN ({ph_ev}) ORDER BY id",
                    sorted(missing_rel_evs),
                ):
                    ev_cits_rel[int(cr["target_id"])].append(cr)
                for r in rel_rows:
                    rid_val = int(r["id"])
                    if rid_val not in cits_by_rel and r["event_id"] is not None:
                        rows_ev = ev_cits_rel.get(int(r["event_id"]), [])
                        if rows_ev:
                            cits_by_rel[rid_val] = [_format_cit(cr, rid_val in conflict_rel_ids) for cr in rows_ev]

        # Resolve entity source dict_entry_ids (Priority 1: source_entry_id -> Citations(Entities) -> Citations(Timepoints))
        entity_source_dids = _resolve_target_dict_entry_ids(entries, "Entities", entity_id)

        # 3. Assemble atomic claims list (Timepoints + institutional Relationships)
        claims: list[dict] = []
        claim_dict_ids: dict[str, list[int]] = {}
        claim_doc_hints: dict[str, list[tuple[str, str]]] = {}
        claim_norm_quotes: dict[str, list[str]] = {}

        for tp in tp_rows:
            tid = int(tp["id"])
            cid = f"T{tid}"
            cits = cits_by_tp.get(tid, [])
            raw_time = (tp["raw_time"] or tp["ev_raw_time"] or "")
            event_text = (tp["summary"] or tp["ev_summary"] or f"{entity_title}记录")
            tp_ops = match_timepoint_atomic_ops(tid, entity_id, tp["event_id"], aos_by_tp, aos_by_ev)
            ev_type, cg, ct, rev_status = derive_timepoint_classification(tp_ops, tp["lifecycle_effect"])

            dynasty_only = (tp["parse_note"] or "").startswith("仅知属于")
            year_start = None if dynasty_only else tp["year_start"]
            year_end = None if dynasty_only else tp["year_end"]
            sort_order = None if dynasty_only else tp["sort_order"]

            reasons, uncs = _extract_model_notes(
                _matched_timepoint(tp_model_map.get(tid), time_str=raw_time, event_str=event_text, event_type=ev_type)
            )
            has_conflict = (tid in conflict_tp_ids) or any(c["conflictFlag"] for c in cits)
            claims.append({
                "claimId": cid,
                "kind": "timepoint",
                "id": tid,
                "time": raw_time,
                "yearStart": year_start,
                "yearEnd": year_end,
                "timeType": tp["time_type"] or "",
                "sortOrder": sort_order,
                "event": event_text,
                "eventType": ev_type,
                "lifecycleEffect": tp["lifecycle_effect"] or "",
                "dutyState": tp["duty_state"],
                "changeGroup": cg,
                "changeType": ct,
                "changeReviewStatus": rev_status,
                "hasConflict": has_conflict,
                "facts": [],
                "citations": cits,
                "modelReasons": reasons,
                "modelUncertains": uncs,
                "linkedDocIds": [],
            })
            dids = list(dict.fromkeys(c["dictEntryId"] for c in cits if c.get("dictEntryId") is not None))
            claim_dict_ids[cid] = dids
            claim_doc_hints[cid] = _parse_citation_refs(cits) if not dids else []
            claim_norm_quotes[cid] = [
                nq for nq in (_normalize_match_text(c["quotation"]) for c in cits) if len(nq) >= 6
            ]

        for rel in rel_rows:
            rid = int(rel["id"])
            cid = f"R{rid}"
            cits = cits_by_rel.get(rid, [])
            s_eid = int(rel["s_eid"])
            o_eid = int(rel["o_eid"])
            s_tp = int(rel["s_tp"])
            o_tp = int(rel["o_tp"])
            s_time = rel["s_time"] or ""
            o_time = rel["o_time"] or ""

            rel_ops = match_relation_atomic_ops(
                rid, rel["event_id"], rel["relation_type"], s_eid, o_eid, aos_by_rel, aos_by_ev
            )
            r_sub, _, cg, ct, rev_status = derive_relation_classification(rel["relation_type"], rel_ops)
            staff_quota, _ = format_v2_quota(rel["quota_min"], rel["quota_max"], rel["quota_text"])

            reasons, uncs = _extract_model_notes(
                _matched_relation(
                    rel_model_map.get(rid),
                    relation_type=rel["relation_type"],
                    s_eid=s_eid,
                    o_eid=o_eid,
                    s_tp=s_tp,
                    o_tp=o_tp,
                    s_time=s_time,
                    o_time=o_time,
                )
            )
            is_out = s_eid == entity_id
            peer_id = o_eid if is_out else s_eid
            peer_title = rel["o_name"] if is_out else rel["s_name"]
            peer_type = rel["o_type"] if is_out else rel["s_type"]
            t_disp = o_time or s_time or ""
            if s_time and o_time and s_time != o_time:
                t_disp = f"{s_time} → {o_time}"
            summary = f"{rel['s_name']} → {rel['o_name']}"
            if rel["relation_type"] == "编制隶属" and staff_quota is not None:
                summary += f"（员额 {staff_quota}）"
            has_conflict = (rid in conflict_rel_ids) or any(c["conflictFlag"] for c in cits)
            claims.append({
                "claimId": cid,
                "kind": "relationship",
                "id": rid,
                "relationType": rel["relation_type"],
                "relationSubtype": r_sub or "",
                "direction": "outgoing" if is_out else "incoming",
                "peerId": peer_id,
                "peerTitle": peer_title,
                "peerType": peer_type,
                "time": t_disp,
                "sortOrder": rel["o_sort"] if rel["o_sort"] is not None else rel["s_sort"],
                "event": summary,
                "sourceEvent": rel["s_ev"] or "",
                "targetEvent": rel["o_ev"] or "",
                "changeGroup": cg,
                "changeType": ct,
                "changeReviewStatus": rev_status,
                "hasConflict": has_conflict,
                "citations": cits,
                "modelReasons": reasons,
                "modelUncertains": uncs,
                "linkedDocIds": [],
            })
            dids = list(dict.fromkeys(c["dictEntryId"] for c in cits if c.get("dictEntryId") is not None))
            claim_dict_ids[cid] = dids
            claim_doc_hints[cid] = _parse_citation_refs(cits) if not dids else []
            claim_norm_quotes[cid] = [
                nq for nq in (_normalize_match_text(c["quotation"]) for c in cits) if len(nq) >= 6
            ]

        return _finalize_dictionary_verify_payload(
            dictionary=dictionary,
            dict_table=dict_table,
            dict_id_col=dict_id_col,
            ent_row=ent_row,
            entity_title=entity_title,
            entity_quotation=entity_quotation,
            aliases=aliases,
            tp_rows=tp_rows,
            rel_rows=rel_rows,
            claims=claims,
            entity_source_dids=entity_source_dids,
            claim_dict_ids=claim_dict_ids,
            claim_doc_hints=claim_doc_hints,
            claim_norm_quotes=claim_norm_quotes,
            include_mentions=include_mentions,
            max_mentions=max_mentions,
        )
    finally:
        entries.close()
        dictionary.close()


def _finalize_dictionary_verify_payload(
    *,
    dictionary: sqlite3.Connection,
    dict_table: str,
    dict_id_col: str,
    ent_row: sqlite3.Row,
    entity_title: str,
    entity_quotation: str,
    aliases: list[dict],
    tp_rows: list[sqlite3.Row],
    rel_rows: list[sqlite3.Row],
    claims: list[dict],
    entity_source_dids: list[int],
    claim_dict_ids: dict[str, list[int]],
    claim_doc_hints: dict[str, list[tuple[str, str]]],
    claim_norm_quotes: dict[str, list[str]],
    include_mentions: bool,
    max_mentions: int,
) -> dict:
    if True:
        # 4. Recall Dictionary Documents across 4 tiers (deduped by dict row id, keeping strongest tier)
        recalled: OrderedDict[int, dict] = OrderedDict()

        def register_row(row: sqlite3.Row, tier: str, reason: str = "") -> str | None:
            if _is_placeholder_row(row):
                return None
            did = int(row["id"])
            doc_id = f"{row['title']}|{row['page']}"
            if did in recalled:
                old_rank = TIER_META[recalled[did]["tier"]][1]
                new_rank = TIER_META[tier][1]
                if new_rank < old_rank:
                    recalled[did]["tier"] = tier
                    recalled[did]["tierLabel"] = TIER_META[tier][0]
                if reason and reason not in recalled[did]["recallReasons"]:
                    recalled[did]["recallReasons"].append(reason)
                return recalled[did]["docId"]
            img_pages = _resolve_image_pages(row["title"], row["page"])
            first_pg = img_pages[0] if img_pages else _page_int(row["page"])
            recalled[did] = {
                "docId": doc_id,
                "dictId": did,
                "tier": tier,
                "tierLabel": TIER_META[tier][0],
                "title": row["title"],
                "page": row["page"],
                "pageNum": first_pg,
                "imagePages": img_pages,
                "pdfFile": _pdf_file_for_page(first_pg),
                "catalog": (row["catalog"] or "").split("/")[-1],
                "fullText": _dictionary_full_original(row),
                "row": row,
                "recallReasons": [reason] if reason else [],
            }
            return doc_id

        # Tier 1: Primary dictionary entry (exact title match, preserves homonyms)
        for row in _lookup_dict_rows(dictionary, dict_table, entity_title, id_col=dict_id_col):
            register_row(row, "primary", "主词条精确匹配")

        # Tier 2: V2 Entities.source_entry_id & Citations.dict_entry_id direct lookup
        claim_direct_docs: dict[str, set[str]] = {}
        for did in entity_source_dids:
            row = _lookup_dict_row_by_id(dictionary, dict_table, did, id_col=dict_id_col)
            if row is not None:
                register_row(row, "evidence", "实体来源词条")

        for claim in claims:
            cid = claim["claimId"]
            c_docs: set[str] = set()
            for did in claim_dict_ids.get(cid, []):
                row = _lookup_dict_row_by_id(dictionary, dict_table, did, id_col=dict_id_col)
                if row is not None:
                    did_str = register_row(row, "evidence", f"被 {cid} 引用")
                    if did_str:
                        c_docs.add(did_str)
            for se, sp in claim_doc_hints.get(cid, []):
                parts = [p.strip() for p in se.split("/") if p.strip()] if "/" in se else [se]
                for part in parts:
                    for row in _lookup_dict_rows(
                        dictionary, dict_table, part, sp if len(parts) == 1 else "", id_col=dict_id_col
                    ):
                        did_str = register_row(row, "evidence", f"被 {cid} 引用")
                        if did_str:
                            c_docs.add(did_str)
            claim_direct_docs[cid] = c_docs

        # Tier 3: 1-hop cross-references inside Tier 1 & Tier 2 texts
        seed_docs = list(recalled.values())
        for doc in seed_docs:
            full_text = doc["fullText"]
            for m in _CROSS_REF_RE.finditer(full_text):
                ref_title = m.group(1).strip()
                if not ref_title or ref_title == doc["title"]:
                    continue
                for row in _lookup_dict_rows(dictionary, dict_table, ref_title, id_col=dict_id_col):
                    register_row(row, "cross_ref", f"《{doc['title']}》参见")

        # Tier 4: Full-text mentions across dictionary (catches missed extractions!)
        search_terms: list[str] = []
        if len(entity_title) >= 2 and entity_title not in _GENERIC_STOP_TERMS:
            search_terms.append(entity_title)
        for al in aliases:
            a = al["alias"]
            if len(a) >= 3 and a not in _GENERIC_STOP_TERMS and a not in search_terms:
                search_terms.append(a)
        local_mention_terms = list(search_terms)
        for al in aliases:
            a = al["alias"]
            if len(a) >= 2 and a not in _GENERIC_STOP_TERMS and a not in local_mention_terms:
                local_mention_terms.append(a)

        total_mention_count = 0
        if include_mentions and search_terms:
            primary_catalogs = {d["catalog"] for d in recalled.values() if d["tier"] == "primary" and d["catalog"]}
            where_clauses = " OR ".join("(text LIKE ? OR fields LIKE ?)" for _ in search_terms)
            like_params: list[str] = []
            for term in search_terms:
                like_params.extend([f"%{term}%", f"%{term}%"])
            candidates = []
            for row in dictionary.execute(
                f'SELECT {dict_id_col} AS id, title, catalog, page, text, fields '
                f'FROM "{dict_table}" WHERE {where_clauses} ORDER BY {dict_id_col}',
                like_params,
            ):
                if int(row["id"]) in recalled or _is_placeholder_row(row):
                    continue
                full = _dictionary_full_original(row)
                hit_count = sum(full.count(t) for t in search_terms)
                if hit_count <= 0:
                    continue
                same_cat = 1 if (row["catalog"] or "").split("/")[-1] in primary_catalogs else 0
                candidates.append((same_cat, hit_count, int(row["id"]), row))
            total_mention_count = len(candidates)
            candidates.sort(key=lambda x: (-x[0], -x[1], x[2]))
            for _, cnt, _, row in candidates[:max_mentions]:
                register_row(row, "mention", f"全文提及 {cnt} 次")

        # 5. Segment every recalled document & compute Claim <-> Segment provenance links
        claim_by_id = {c["claimId"]: c for c in claims}
        documents_payload: list[dict] = []

        for doc in recalled.values():
            doc_id = doc["docId"]
            segments = _split_document_segments(doc["row"])
            doc_linked_claims: list[str] = []
            doc_linked_set: set[str] = set()

            doc_norm_full = _normalize_match_text(doc["fullText"])
            matching_claims_for_doc: list[str] = []
            for claim in claims:
                cid = claim["claimId"]
                if doc_id in claim_direct_docs.get(cid, set()):
                    matching_claims_for_doc.append(cid)
                    continue
                for nq in claim_norm_quotes.get(cid, []):
                    if len(nq) >= 10 and nq in doc_norm_full:
                        matching_claims_for_doc.append(cid)
                        break

            out_segments: list[dict] = []
            unlinked_mention_count = 0
            for seg in segments:
                seg_norm = seg["norm"]
                seg_text = seg["text"]
                seg_claims: list[str] = []
                for cid in matching_claims_for_doc:
                    matched_quote = False
                    for nq in claim_norm_quotes.get(cid, []):
                        if not nq:
                            continue
                        probe = nq[:18] if len(nq) >= 18 else nq
                        if probe in seg_norm or (len(seg_norm) >= 8 and seg_norm in nq):
                            matched_quote = True
                            break
                    if matched_quote:
                        seg_claims.append(cid)
                active_terms = local_mention_terms if doc["tier"] != "mention" else search_terms
                mentions_entity = any(term in seg_text for term in active_terms) if active_terms else False
                unlinked = bool(mentions_entity and not seg_claims)
                if unlinked:
                    unlinked_mention_count += 1
                for cid in seg_claims:
                    if cid not in doc_linked_set:
                        doc_linked_set.add(cid)
                        doc_linked_claims.append(cid)
                out_segments.append({
                    "segId": seg["segId"],
                    "section": seg["section"],
                    "text": seg_text,
                    "linkedClaimIds": seg_claims,
                    "mentionsEntity": mentions_entity,
                    "unlinkedMention": unlinked,
                })

            for cid in matching_claims_for_doc:
                if cid not in doc_linked_set:
                    doc_linked_set.add(cid)
                    doc_linked_claims.append(cid)
                if doc_id not in claim_by_id[cid]["linkedDocIds"]:
                    claim_by_id[cid]["linkedDocIds"].append(doc_id)

            documents_payload.append({
                "docId": doc_id,
                "dictId": doc["dictId"],
                "tier": doc["tier"],
                "tierLabel": doc["tierLabel"],
                "title": doc["title"],
                "page": doc["page"],
                "pageNum": doc["pageNum"],
                "imagePages": doc["imagePages"],
                "pdfFile": doc["pdfFile"],
                "catalog": doc["catalog"],
                "recallReasons": doc["recallReasons"],
                "linkedClaimIds": doc_linked_claims,
                "unlinkedMentionCount": unlinked_mention_count,
                "segments": out_segments,
            })

        documents_payload.sort(
            key=lambda d: (
                TIER_META[d["tier"]][1],
                d["pageNum"] if d["pageNum"] is not None else 999999,
                d["dictId"],
            )
        )

        manifest_pages = [int(p) for p in MANIFEST.get("pages", {}).keys() if str(p).isdigit()]
        min_page = min(manifest_pages) if manifest_pages else 1
        max_page = max(manifest_pages) if manifest_pages else 1

        unique_pages = sorted({pg for d in documents_payload for pg in d["imagePages"]})

        return {
            "entity": {
                "id": int(ent_row["id"]),
                "title": entity_title,
                "type": ent_row["type"],
                "quotation": entity_quotation,
                "aliases": aliases,
            },
            "summary": {
                "claimCount": len(claims),
                "timepointCount": len(tp_rows),
                "relationshipCount": len(rel_rows),
                "pendingCount": sum(1 for c in claims if c["changeReviewStatus"] == "待核" or c["hasConflict"]),
                "documentCount": len(documents_payload),
                "uniquePageCount": len(unique_pages),
                "totalMentionCount": total_mention_count,
                "unlinkedMentionSegments": sum(d["unlinkedMentionCount"] for d in documents_payload),
            },
            "pageBounds": {"min": min_page, "max": max_page},
            "claims": claims,
            "documents": documents_payload,
        }


def build_entity_change_judgments(
    entity_id: int,
    *,
    connect_fn: Callable[[Path], sqlite3.Connection],
    entries_db: Path,
    batch_judgments_path: Path | None = None,
) -> dict:
    """按需返回单个实体下全部时间点及关联关系的 V2 原子算子及离线模型变化判定理由。"""
    entries = connect_fn(entries_db)
    try:
        entries.row_factory = sqlite3.Row
        existing_tables = {
            r[0] for r in entries.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        ent_row = entries.execute("SELECT title FROM Entities WHERE id = ?", (entity_id,)).fetchone()
        entity_title = (ent_row[0] or "").strip() if ent_row else ""

        if get_schema_version(entries) == 3:
            return build_v3_entity_change_judgments(entries, entity_id, existing_tables)

        has_ev = "Events" in existing_tables
        tp_cols = {r[1] for r in entries.execute("PRAGMA table_info(Timepoints)")}
        ev_id_col = "t.event_id" if "event_id" in tp_cols else "NULL AS event_id"
        ev_join = "LEFT JOIN Events ev ON ev.id = t.event_id" if has_ev else ""
        ev_cols = "ev.raw_time AS ev_raw_time, ev.summary AS ev_summary" if has_ev else "NULL AS ev_raw_time, NULL AS ev_summary"

        tp_rows = list(entries.execute(
            f"""
            SELECT t.id, {ev_id_col}, t.raw_time, t.summary, t.lifecycle_effect, {ev_cols}
            FROM Timepoints t
            {ev_join}
            WHERE t.entity_id = ?
            ORDER BY t.id
            """,
            (entity_id,),
        ))
        rel_rows = list(entries.execute(
            """
            SELECT r.id, r.relation_type,
                   s.id AS s_tp, s.entity_id AS s_eid, s.raw_time AS s_time,
                   o.id AS o_tp, o.entity_id AS o_eid, o.raw_time AS o_time
            FROM Relationships r
            JOIN Timepoints s ON s.id = r.subject_tp_id
            JOIN Timepoints o ON o.id = r.object_tp_id
            WHERE s.entity_id = ? OR o.entity_id = ?
            ORDER BY r.id
            """,
            (entity_id, entity_id),
        ))

        all_aos = read_atomic_operations(entries) if "AtomicOperations" in existing_tables else []
        _, aos_by_tp, aos_by_ev = index_atomic_operations(all_aos)

        tp_atomic_ops, rel_atomic_ops = entity_atomic_operations_from_conn(
            entries,
            [int(r["id"]) for r in tp_rows],
            [int(r["id"]) for r in rel_rows],
        )
    finally:
        entries.close()

    batch_tp, batch_rel = _load_batch_judgments(batch_judgments_path)

    def _pack(raw: dict) -> dict:
        actions = []
        for act in raw.get("actions") or []:
            if not isinstance(act, dict):
                continue
            actions.append({
                "type": act.get("type") or "",
                "reason": act.get("reason") or "",
                "uncertain": act.get("uncertain"),
                "participants": act.get("participants") or [],
                "quotes": act.get("quotes") or [],
            })
        has_conflict = bool(raw.get("modelCategoryConflict") or raw.get("modelDetailConflict"))
        responses = []
        if has_conflict:
            for resp in raw.get("modelResponses") or []:
                if not isinstance(resp, dict):
                    continue
                responses.append({
                    "attempt": resp.get("attempt"),
                    "actions": [
                        {
                            "type": a.get("type") or "",
                            "time": a.get("time") or "",
                            "reason": a.get("reason") or "",
                            "participants": a.get("participants") or [],
                        }
                        for a in (resp.get("actions") or [])
                        if isinstance(a, dict)
                    ],
                })
        return {
            "actions": actions,
            "modelCategoryConflict": bool(raw.get("modelCategoryConflict")),
            "modelDetailConflict": bool(raw.get("modelDetailConflict")),
            "modelResponses": responses,
            "flags": raw.get("flags") or [],
            "quotes": raw.get("quotes") or [],
        }

    tp_out = {}
    for row in tp_rows:
        tid = int(row["id"])
        key = str(tid)
        raw_time = row["raw_time"] or row["ev_raw_time"] or ""
        ev_text = row["summary"] or row["ev_summary"] or f"{entity_title}记录"
        matched_aos = match_timepoint_atomic_ops(tid, entity_id, row["event_id"], aos_by_tp, aos_by_ev)
        ev_type, _, _, _ = derive_timepoint_classification(matched_aos, row["lifecycle_effect"])
        matched = _matched_timepoint(
            batch_tp.get(tid), time_str=raw_time, event_str=ev_text, event_type=ev_type
        )
        ops = tp_atomic_ops.get(key) or []
        if matched is None and not ops:
            continue
        packed = _pack(matched) if matched is not None else {
            "actions": [],
            "modelCategoryConflict": False,
            "modelDetailConflict": False,
            "modelResponses": [],
            "flags": [],
            "quotes": [],
        }
        if ops:
            packed["atomicOps"] = ops
        tp_out[key] = packed

    rel_out = {}
    for row in rel_rows:
        rid = int(row["id"])
        key = str(rid)
        matched = _matched_relation(
            batch_rel.get(rid),
            relation_type=row["relation_type"],
            s_eid=int(row["s_eid"]),
            o_eid=int(row["o_eid"]),
            s_tp=int(row["s_tp"]),
            o_tp=int(row["o_tp"]),
            s_time=row["s_time"] or "",
            o_time=row["o_time"] or "",
        )
        ops = rel_atomic_ops.get(key) or []
        if matched is None and not ops:
            continue
        packed = _pack(matched) if matched is not None else {
            "actions": [],
            "modelCategoryConflict": False,
            "modelDetailConflict": False,
            "modelResponses": [],
            "flags": [],
            "quotes": [],
        }
        if ops:
            packed["atomicOps"] = ops
        rel_out[key] = packed

    return {
        "entityId": int(entity_id),
        "timepoints": tp_out,
        "relations": rel_out,
    }


__all__ = [
    "build_dictionary_verify_payload",
    "build_entity_change_judgments",
    "search_verify_entities",
]
