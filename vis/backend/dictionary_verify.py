#!/usr/bin/env python3
"""SVS 多词条空间对读核验后端服务：按实体聚合原子沿革核验单与 4 级辞典原文/PDF 页图召回。"""

from __future__ import annotations

from collections import OrderedDict
import json
from pathlib import Path
import re
import sqlite3
import threading
from typing import Callable

from dictionary_entries import (
    MANIFEST,
    _dictionary_full_original,
    _ordered_dictionary_sections,
    _parse_dictionary_fields,
    entry_pages,
    is_non_evidence_build_decision,
)
from formal_model_api import entity_atomic_operations_from_conn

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


def _matched_timepoint(model: dict | None, point: sqlite3.Row) -> dict | None:
    if model and (
        model.get("time"), model.get("summary"), model.get("kind")
    ) == (point["time"] or "", point["event"] or "", point["event_type"] or ""):
        return model
    return None


def _matched_relation(model: dict | None, relation: sqlite3.Row) -> dict | None:
    if model and (
        model.get("relationType", "前后演变"), model.get("source"), model.get("target"),
        model.get("sourcePoint"), model.get("targetPoint"), model.get("sourceTime"), model.get("targetTime"),
    ) == (
        relation["relation_type"], relation["s_eid"], relation["o_eid"],
        relation["s_tp"], relation["o_tp"], relation["s_time"] or "", relation["o_time"] or "",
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


_is_non_evidence_build_decision = is_non_evidence_build_decision


def _lookup_dict_rows(
    dictionary: sqlite3.Connection,
    dict_table: str,
    title: str,
    page: str = "",
) -> list[sqlite3.Row]:
    """按 `(title, page)` 精确查辞典词条，无页码或未命中页码时按标题回退（保留全部同名异司）。"""
    wanted = (title or "").strip()
    if not wanted:
        return []
    wanted_page = str(page or "").strip()
    if wanted_page:
        rows = list(dictionary.execute(
            f'SELECT id, title, catalog, page, text, fields FROM "{dict_table}" '
            "WHERE trim(title) = ? AND trim(CAST(page AS TEXT)) = ? ORDER BY id",
            (wanted, wanted_page),
        ))
        if rows:
            return rows
    return list(dictionary.execute(
        f'SELECT id, title, catalog, page, text, fields FROM "{dict_table}" '
        "WHERE trim(title) = ? ORDER BY id",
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
        type_clause = "AND e.type = ?" if entity_type in ("机构", "官职") else ""
        params: list = []
        if q:
            sql = f"""
                SELECT e.id, e.title, e.type,
                       (SELECT COUNT(*) FROM Timepoints t WHERE t.entity_id = e.id) AS tp_count,
                       (SELECT COUNT(*) FROM Timepoints t WHERE t.entity_id = e.id AND t.change_review_status = '待核') AS pending_count
                FROM Entities e
                WHERE (e.title LIKE ? OR EXISTS (
                    SELECT 1 FROM EntityAliases a WHERE a.entity_id = e.id AND a.alias LIKE ?
                )) {type_clause}
                ORDER BY
                    CASE WHEN e.title = ? THEN 0 WHEN e.title LIKE ? THEN 1 ELSE 2 END,
                    CASE WHEN e.type = '机构' THEN 0 ELSE 1 END,
                    tp_count DESC,
                    e.id ASC
                LIMIT ?
            """
            params = [f"%{q}%", f"%{q}%"]
            if type_clause:
                params.append(entity_type)
            params.extend([q, f"{q}%", limit])
        else:
            sql = f"""
                SELECT e.id, e.title, e.type,
                       (SELECT COUNT(*) FROM Timepoints t WHERE t.entity_id = e.id) AS tp_count,
                       (SELECT COUNT(*) FROM Timepoints t WHERE t.entity_id = e.id AND t.change_review_status = '待核') AS pending_count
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

        ent_row = entries.execute(
            "SELECT id, title, type, quotation FROM Entities WHERE id = ?",
            (entity_id,),
        ).fetchone()
        if ent_row is None:
            raise ValueError(f"未找到实体 ID: {entity_id}")

        entity_title = (ent_row["title"] or "").strip()

        # Check optional tables/columns safely
        existing_tables = {
            r[0] for r in entries.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        tp_cols = {r[1] for r in entries.execute("PRAGMA table_info(Timepoints)")}
        rel_cols = {r[1] for r in entries.execute("PRAGMA table_info(Relationships)")}

        aliases: list[dict] = []
        if "EntityAliases" in existing_tables:
            alias_cols = {r[1] for r in entries.execute("PRAGMA table_info(EntityAliases)")}
            a_col = "alias" if "alias" in alias_cols else ("name" if "name" in alias_cols else None)
            if a_col:
                for ar in entries.execute(
                    f"SELECT * FROM EntityAliases WHERE entity_id = ? ORDER BY id",
                    (entity_id,),
                ):
                    ad = dict(ar)
                    val = str(ad.get(a_col) or "").strip()
                    if val:
                        aliases.append({
                            "alias": val,
                            "kind": str(ad.get("kind") or ad.get("alias_type") or ad.get("scope") or "").strip(),
                        })

        # 1. Fetch all Timepoints of this entity in chronological order
        nt_join = (
            "LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id"
            if "NormalizedTimes" in existing_tables else ""
        )
        nt_cols = (
            "nt.year_start, nt.year_end, nt.time_type, nt.sort_order, nt.parse_note"
            if "NormalizedTimes" in existing_tables
            else "NULL AS year_start, NULL AS year_end, NULL AS time_type, NULL AS sort_order, NULL AS parse_note"
        )
        opt_tp_cols = ", ".join(
            f"t.{c}" if c in tp_cols else f"NULL AS {c}"
            for c in ("duty_state", "change_group", "change_type", "change_review_status")
        )
        tp_rows = list(entries.execute(f"""
            SELECT t.id, t.time, t.event, t.event_type, t.lifecycle_effect,
                   {opt_tp_cols}, {nt_cols}
            FROM Timepoints t
            {nt_join}
            WHERE t.entity_id = ?
            ORDER BY COALESCE(nt.sort_order, 999999999), t.id
        """, (entity_id,)))
        tp_ids = [int(r["id"]) for r in tp_rows]

        # Batch-load TimepointFacts & Citations & BuildRecords for Timepoints
        facts_by_tp: dict[int, list[dict]] = {}
        if tp_ids and "TimepointFacts" in existing_tables:
            ph = ",".join("?" for _ in tp_ids)
            tf_cols = {r[1] for r in entries.execute("PRAGMA table_info(TimepointFacts)")}
            ref_sel = "f.ref_entity_id, re.title AS ref_title" if "ref_entity_id" in tf_cols else "NULL AS ref_entity_id, NULL AS ref_title"
            ref_join = "LEFT JOIN Entities re ON re.id = f.ref_entity_id" if "ref_entity_id" in tf_cols else ""
            for fr in entries.execute(
                f"SELECT f.timepoint_id, f.fact_type, f.content, {ref_sel} "
                f"FROM TimepointFacts f {ref_join} WHERE f.timepoint_id IN ({ph}) ORDER BY f.id",
                tp_ids,
            ):
                facts_by_tp.setdefault(int(fr["timepoint_id"]), []).append({
                    "factType": fr["fact_type"],
                    "content": fr["content"] or "",
                    "refEntityId": fr["ref_entity_id"],
                    "refTitle": fr["ref_title"] or "",
                })

        cits_by_tp: dict[int, list[dict]] = {}
        if tp_ids and "Citations" in existing_tables:
            ph = ",".join("?" for _ in tp_ids)
            for cr in entries.execute(
                f"SELECT id, target_id, citation, quotation, note, conflict_flag "
                f"FROM Citations WHERE target_table = 'Timepoints' AND target_id IN ({ph}) ORDER BY id",
                tp_ids,
            ):
                cits_by_tp.setdefault(int(cr["target_id"]), []).append({
                    "id": int(cr["id"]),
                    "citation": cr["citation"] or "",
                    "quotation": cr["quotation"] or "",
                    "note": cr["note"] or "",
                    "conflictFlag": bool(cr["conflict_flag"]),
                })

        # 2. Fetch institutional / structural Relationships touching this entity
        opt_rel_cols = ", ".join(
            f"r.{c}" if c in rel_cols else f"NULL AS {c}"
            for c in ("relation_subtype", "change_group", "change_type", "change_review_status", "staff_quota", "staff_type")
        )
        rel_rows = list(entries.execute(f"""
            SELECT r.id, r.relation_type, {opt_rel_cols},
                   t1.id AS s_tp, t1.entity_id AS s_eid, e1.title AS s_name, e1.type AS s_type,
                   t1.time AS s_time, t1.event AS s_ev,
                   t2.id AS o_tp, t2.entity_id AS o_eid, e2.title AS o_name, e2.type AS o_type,
                   t2.time AS o_time, t2.event AS o_ev,
                   {"nt1.sort_order AS s_sort, nt2.sort_order AS o_sort" if "NormalizedTimes" in existing_tables else "NULL AS s_sort, NULL AS o_sort"}
            FROM Relationships r
            JOIN Timepoints t1 ON t1.id = r.subject_id
            JOIN Entities e1 ON e1.id = t1.entity_id
            JOIN Timepoints t2 ON t2.id = r.object_id
            JOIN Entities e2 ON e2.id = t2.entity_id
            {"LEFT JOIN NormalizedTimes nt1 ON nt1.timepoint_id = t1.id LEFT JOIN NormalizedTimes nt2 ON nt2.timepoint_id = t2.id" if "NormalizedTimes" in existing_tables else ""}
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
                f"SELECT id, target_id, citation, quotation, note, conflict_flag "
                f"FROM Citations WHERE target_table = 'Relationships' AND target_id IN ({ph}) ORDER BY id",
                rel_ids,
            ):
                cits_by_rel.setdefault(int(cr["target_id"]), []).append({
                    "id": int(cr["id"]),
                    "citation": cr["citation"] or "",
                    "quotation": cr["quotation"] or "",
                    "note": cr["note"] or "",
                    "conflictFlag": bool(cr["conflict_flag"]),
                })

        # Load BuildRecords for entity + its TPs + its Relationships (excluding pointer-maintenance logs)
        build_refs_by_claim: dict[str, list[tuple[str, str]]] = {}
        entity_build_refs: list[tuple[str, str]] = []
        if "BuildRecords" in existing_tables:
            br_cols = {r[1] for r in entries.execute("PRAGMA table_info(BuildRecords)")}
            dec_sel = ", decision" if "decision" in br_cols else ", '' AS decision"
            for br in entries.execute(
                f"SELECT source_entry, source_page{dec_sel} FROM BuildRecords WHERE target_table = 'Entities' AND target_id = ? ORDER BY id",
                (entity_id,),
            ):
                if _is_non_evidence_build_decision(br["decision"]):
                    continue
                se = (br["source_entry"] or "").strip()
                sp = str(br["source_page"] or "").strip()
                if se:
                    entity_build_refs.append((se, sp))
            if tp_ids:
                ph = ",".join("?" for _ in tp_ids)
                for br in entries.execute(
                    f"SELECT target_id, source_entry, source_page{dec_sel} FROM BuildRecords WHERE target_table = 'Timepoints' AND target_id IN ({ph}) ORDER BY id",
                    tp_ids,
                ):
                    if _is_non_evidence_build_decision(br["decision"]):
                        continue
                    se = (br["source_entry"] or "").strip()
                    sp = str(br["source_page"] or "").strip()
                    if se:
                        build_refs_by_claim.setdefault(f"T{br['target_id']}", []).append((se, sp))
            if rel_ids:
                ph = ",".join("?" for _ in rel_ids)
                for br in entries.execute(
                    f"SELECT target_id, source_entry, source_page{dec_sel} FROM BuildRecords WHERE target_table = 'Relationships' AND target_id IN ({ph}) ORDER BY id",
                    rel_ids,
                ):
                    if _is_non_evidence_build_decision(br["decision"]):
                        continue
                    se = (br["source_entry"] or "").strip()
                    sp = str(br["source_page"] or "").strip()
                    if se:
                        build_refs_by_claim.setdefault(f"R{br['target_id']}", []).append((se, sp))

        # 3. Assemble atomic claims list (Timepoints + institutional Relationships)
        claims: list[dict] = []
        claim_doc_hints: dict[str, list[tuple[str, str]]] = {}
        claim_norm_quotes: dict[str, list[str]] = {}

        for tp in tp_rows:
            tid = int(tp["id"])
            cid = f"T{tid}"
            cits = cits_by_tp.get(tid, [])
            reasons, uncs = _extract_model_notes(_matched_timepoint(tp_model_map.get(tid), tp))
            has_conflict = any(c["conflictFlag"] for c in cits)
            claims.append({
                "claimId": cid,
                "kind": "timepoint",
                "id": tid,
                "time": tp["time"] or "",
                "yearStart": tp["year_start"],
                "yearEnd": tp["year_end"],
                "timeType": tp["time_type"] or "",
                "sortOrder": tp["sort_order"],
                "event": tp["event"] or "",
                "eventType": tp["event_type"] or "",
                "lifecycleEffect": tp["lifecycle_effect"] or "",
                "dutyState": tp["duty_state"],
                "changeGroup": tp["change_group"] or "",
                "changeType": tp["change_type"] or "",
                "changeReviewStatus": tp["change_review_status"] or "",
                "hasConflict": has_conflict,
                "facts": facts_by_tp.get(tid, []),
                "citations": cits,
                "modelReasons": reasons,
                "modelUncertains": uncs,
                "linkedDocIds": [],
            })
            cit_refs = _parse_citation_refs(cits)
            hints = cit_refs if cit_refs else list(build_refs_by_claim.get(cid, []))
            claim_doc_hints[cid] = hints
            claim_norm_quotes[cid] = [
                nq for nq in (_normalize_match_text(c["quotation"]) for c in cits) if len(nq) >= 6
            ]

        for rel in rel_rows:
            rid = int(rel["id"])
            cid = f"R{rid}"
            cits = cits_by_rel.get(rid, [])
            reasons, uncs = _extract_model_notes(_matched_relation(rel_model_map.get(rid), rel))
            is_out = int(rel["s_eid"]) == entity_id
            peer_id = int(rel["o_eid"]) if is_out else int(rel["s_eid"])
            peer_title = rel["o_name"] if is_out else rel["s_name"]
            peer_type = rel["o_type"] if is_out else rel["s_type"]
            t_disp = rel["o_time"] or rel["s_time"] or ""
            if rel["s_time"] and rel["o_time"] and rel["s_time"] != rel["o_time"]:
                t_disp = f"{rel['s_time']} → {rel['o_time']}"
            summary = f"{rel['s_name']} → {rel['o_name']}"
            if rel["relation_type"] == "编制隶属" and rel["staff_quota"] is not None:
                summary += f"（员额 {rel['staff_quota']}）"
            claims.append({
                "claimId": cid,
                "kind": "relationship",
                "id": rid,
                "relationType": rel["relation_type"],
                "relationSubtype": rel["relation_subtype"] or "",
                "direction": "outgoing" if is_out else "incoming",
                "peerId": peer_id,
                "peerTitle": peer_title,
                "peerType": peer_type,
                "time": t_disp,
                "sortOrder": rel["o_sort"] if rel["o_sort"] is not None else rel["s_sort"],
                "event": summary,
                "sourceEvent": rel["s_ev"] or "",
                "targetEvent": rel["o_ev"] or "",
                "changeGroup": rel["change_group"] or "",
                "changeType": rel["change_type"] or "",
                "changeReviewStatus": rel["change_review_status"] or "",
                "hasConflict": any(c["conflictFlag"] for c in cits),
                "citations": cits,
                "modelReasons": reasons,
                "modelUncertains": uncs,
                "linkedDocIds": [],
            })
            cit_refs = _parse_citation_refs(cits)
            hints = cit_refs if cit_refs else list(build_refs_by_claim.get(cid, []))
            claim_doc_hints[cid] = hints
            claim_norm_quotes[cid] = [
                nq for nq in (_normalize_match_text(c["quotation"]) for c in cits) if len(nq) >= 6
            ]

        # 4. Recall Dictionary Documents across 4 tiers (deduped by dict row id, keeping strongest tier)
        recalled: OrderedDict[int, dict] = OrderedDict()

        def register_row(row: sqlite3.Row, tier: str, reason: str = "") -> str | None:
            if _is_placeholder_row(row):
                return None
            did = int(row["id"])
            doc_id = f"{row['title']}|{row['page']}"
            if did in recalled:
                # Upgrade tier if stronger, append recall reason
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
        for row in _lookup_dict_rows(dictionary, dict_table, entity_title):
            register_row(row, "primary", "主词条精确匹配")

        # Tier 2: Evidence / BuildRecords + Citations source entries
        claim_direct_docs: dict[str, set[str]] = {}
        for se, sp in entity_build_refs:
            for row in _lookup_dict_rows(dictionary, dict_table, se, sp):
                register_row(row, "evidence", "实体构建来源")

        for claim in claims:
            cid = claim["claimId"]
            c_docs: set[str] = set()
            for se, sp in claim_doc_hints.get(cid, []):
                # Support slash-joined composite source_entry like "甲/乙"
                parts = [p.strip() for p in se.split("/") if p.strip()] if "/" in se else [se]
                for part in parts:
                    for row in _lookup_dict_rows(dictionary, dict_table, part, sp if len(parts) == 1 else ""):
                        did_str = register_row(row, "evidence", f"被 {cid} 引用")
                        if did_str:
                            c_docs.add(did_str)
            claim_direct_docs[cid] = c_docs

        # Tier 3: 1-hop cross-references inside Tier 1 & Tier 2 texts (参“XXX”条 / 见“XXX”条)
        seed_docs = list(recalled.values())
        for doc in seed_docs:
            full_text = doc["fullText"]
            for m in _CROSS_REF_RE.finditer(full_text):
                ref_title = m.group(1).strip()
                if not ref_title or ref_title == doc["title"]:
                    continue
                for row in _lookup_dict_rows(dictionary, dict_table, ref_title):
                    register_row(row, "cross_ref", f"《{doc['title']}》参见")

        # Tier 4: Full-text mentions across dictionary (catches missed extractions!)
        search_terms: list[str] = []
        if len(entity_title) >= 2 and entity_title not in _GENERIC_STOP_TERMS:
            search_terms.append(entity_title)
        for al in aliases:
            a = al["alias"]
            if len(a) >= 3 and a not in _GENERIC_STOP_TERMS and a not in search_terms:
                search_terms.append(a)
        # Inside already-recalled Tier 1-3 entries, 2-char non-generic aliases (e.g. 礼院) also count as mentions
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
                f'SELECT id, title, catalog, page, text, fields FROM "{dict_table}" WHERE {where_clauses} ORDER BY id',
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

            # Candidate claims: those that explicitly cite this doc, OR verbatim quote match inside it
            doc_norm_full = _normalize_match_text(doc["fullText"])
            matching_claims_for_doc: list[str] = []
            for claim in claims:
                cid = claim["claimId"]
                if doc_id in claim_direct_docs.get(cid, set()):
                    matching_claims_for_doc.append(cid)
                    continue
                # Verbatim fallback match (>= 10 normalized chars so short phrases don't false-link)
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
                        # Either quote contains segment (short sentence) or segment contains quote / substantial overlap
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

            # Ensure direct BuildRecord/Citation links always connect claim <-> doc even if OCR punctuation shifted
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

        # Sort documents cleanly: tier priority, then pageNum, then dictId
        documents_payload.sort(
            key=lambda d: (
                TIER_META[d["tier"]][1],
                d["pageNum"] if d["pageNum"] is not None else 999999,
                d["dictId"],
            )
        )

        # Page bounds from manifest for neighbor page flipping
        manifest_pages = [int(p) for p in MANIFEST.get("pages", {}).keys() if str(p).isdigit()]
        min_page = min(manifest_pages) if manifest_pages else 1
        max_page = max(manifest_pages) if manifest_pages else 1

        unique_pages = sorted({pg for d in documents_payload for pg in d["imagePages"]})

        return {
            "entity": {
                "id": int(ent_row["id"]),
                "title": entity_title,
                "type": ent_row["type"],
                "quotation": ent_row["quotation"] or "",
                "aliases": aliases,
            },
            "summary": {
                "claimCount": len(claims),
                "timepointCount": len(tp_rows),
                "relationshipCount": len(rel_rows),
                "pendingCount": sum(1 for c in claims if c["changeReviewStatus"] == "待核"),
                "documentCount": len(documents_payload),
                "uniquePageCount": len(unique_pages),
                "totalMentionCount": total_mention_count,
                "unlinkedMentionSegments": sum(d["unlinkedMentionCount"] for d in documents_payload),
            },
            "pageBounds": {"min": min_page, "max": max_page},
            "claims": claims,
            "documents": documents_payload,
        }
    finally:
        entries.close()
        dictionary.close()


def build_entity_change_judgments(
    entity_id: int,
    *,
    connect_fn: Callable[[Path], sqlite3.Connection],
    entries_db: Path,
    batch_judgments_path: Path | None = None,
) -> dict:
    """按需返回单个实体下全部时间点及关联关系的离线模型变化判定理由、疑点与双模型分歧。"""
    entries = connect_fn(entries_db)
    try:
        entries.row_factory = sqlite3.Row
        tp_rows = list(entries.execute(
            "SELECT id, time, event, event_type FROM Timepoints WHERE entity_id = ? ORDER BY id",
            (entity_id,),
        ))
        rel_rows = list(entries.execute(
            """
            SELECT r.id, r.relation_type,
                   s.id AS s_tp, s.entity_id AS s_eid, s.time AS s_time,
                   o.id AS o_tp, o.entity_id AS o_eid, o.time AS o_time
            FROM Relationships r
            JOIN Timepoints s ON s.id = r.subject_id
            JOIN Timepoints o ON o.id = r.object_id
            WHERE s.entity_id = ? OR o.entity_id = ?
            ORDER BY r.id
            """,
            (entity_id, entity_id),
        ))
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
        key = str(row["id"])
        matched = _matched_timepoint(batch_tp.get(row["id"]), row)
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
        key = str(row["id"])
        matched = _matched_relation(batch_rel.get(row["id"]), row)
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
