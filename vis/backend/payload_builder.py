#!/usr/bin/env python3
"""可视化首屏核心负载与单实体/单关系按需详情组装模块（纯 V2 10 表原生读取）。"""

from __future__ import annotations

from collections import defaultdict
import json
import sqlite3
import sys
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from dictionary_entries import (  # noqa: E402
    _build_record_sources,
    _dictionary_full_original,
    _dictionary_row_payload,
    _dictionary_source_records,
    _ordered_dictionary_sections,
    _relationship_source_records,
)
from evolution_atomic import (  # noqa: E402
    ao_participant_entity_ids,
    derive_relation_classification,
    derive_timepoint_classification,
    duty_transfers,
    format_v2_quota,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
    read_atomic_operations,
    synthetic_undated_institution_timepoint,
)
from formal_model_api import (  # noqa: E402
    entity_canonical_siblings_from_conn,
    entity_conflicts_from_conn,
    entity_duty_flows_from_conn,
    resolve_data_conflicts_from_conn,
)
from institution_categories import (  # noqa: E402
    INSTITUTION_GROUP_NAMES,
    classify_institution,
    classify_institution_group,
    resolve_source_catalogs,
    resolve_source_order,
)
from normalize_times import (  # noqa: E402
    ERA_YEARS,
    REFERENCE_SOURCES,
    SONG_EMPEROR_REIGNS,
    normalize_time,
)
from v3_schema import detect_schema_version  # noqa: E402
from v3_payload_builder import (  # noqa: E402
    build_v3_entity_details_from_dbs,
    build_v3_payload_from_connections,
    build_v3_relation_details_from_dbs,
)


CITATION_PREFIX_BY_TABLE = {
    "Entities": "E",
    "Timepoints": "T",
    "Relationships": "R",
    "Events": "V",
    "DutyAssignments": "DA",
    "DutyEvolutions": "DE",
    "AtomicOperations": "AO",
    "EntityAliases": "A",
}

CHANGE_RELATION_OPTIONAL_COLUMNS = (
    "relation_subtype",
    "change_event_id",
    "relation_group_id",
    "relation_scope",
    "change_group",
    "change_type",
    "change_review_status",
)

# 每次改变首屏数据契约或底层 Schema 版本时递增此版本，确保浏览器立即失效旧缓存。
PAYLOAD_SCHEMA_VERSION = "20261215-v2.2-12-duty-and-attributes"

SUPPLEMENT_TIMEPOINT_COLUMNS = (
    "attr_nature",
    "attr_system",
    "duty_state",
    "change_group",
    "change_type",
    "change_review_status",
)
SUPPLEMENT_RELATION_COLUMNS = (
    "staff_role",
    "quota_text",
    "quantity_kind",
    "change_group",
    "change_type",
    "change_review_status",
)
HIERARCHY_RELATION_TYPES = ("上下级机构", "官职上下级")

_AOIndex = dict[Any, list[dict[str, Any]]]
_AOIndexes = tuple[_AOIndex, _AOIndex, _AOIndex]


def _connect(path: Path) -> sqlite3.Connection:
    """以 URI 只读模式打开指定 SQLite 数据库文件（文件不存在时终止进程）。"""
    if not path.exists():
        sys.exit(f"数据库不存在: {path}")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def soft_deleted_relationship_ids(entries: sqlite3.Connection) -> set[int]:
    """V2 纯净 10 表架构已退役 `RelationshipDeletions`，保留空集合契约供上层兼容调用。"""
    del entries
    return set()


def _relationship_columns(entries: sqlite3.Connection) -> set[str]:
    """查询结果库 `Relationships` 表当前实际包含的列名集合。"""
    return {row["name"] for row in entries.execute("PRAGMA table_info(Relationships)")}


def _table_columns(entries: sqlite3.Connection, table: str) -> set[str]:
    """查询结果库中指定数据表实际存在的列名集合。"""
    return {row["name"] for row in entries.execute(f"PRAGMA table_info({table})")}


def _has_table(entries: sqlite3.Connection, table: str) -> bool:
    """判断结果库中是否存在给定名称的数据表。"""
    return entries.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone() is not None


def _citation_dict(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    """将 V2 `Citations` 行转换为前端统一引文载荷字典。"""
    did = row["dict_entry_id"] if "dict_entry_id" in row.keys() else None
    did_int = int(did) if did is not None else None
    return {
        "id": row["id"] if str(row["id"]).startswith("tmp:") else int(row["id"]),
        "citation": row["citation"] or "",
        "quotation": row["quotation"] or "",
        "note": f"dict_entry_id={did_int}" if did_int else "",
        "conflict_flag": 0,
        "dict_entry_id": did_int,
    }


def _event_relationship_refs(event: dict) -> set[int]:
    """从事件记录的 `source_record_ids` 字段中提取其引用的 `Relationships` 主键集合。"""
    refs = event.get("source_record_ids") or []
    if isinstance(refs, str):
        try:
            refs = json.loads(refs)
        except (TypeError, ValueError):
            return set()
    if not isinstance(refs, list):
        return set()
    result = set()
    for ref in refs:
        if not isinstance(ref, dict) or ref.get("table") != "Relationships":
            continue
        try:
            result.add(int(ref.get("id")))
        except (TypeError, ValueError):
            continue
    return result


def _normalized_time_payload(raw_time: str) -> dict[str, Any]:
    """实时调用 `normalize_time` 生成前端兼容的时间标准化字典。"""
    normalized = normalize_time(raw_time or "")
    dynasty_only = (normalized.parse_note or "").startswith("仅知属于")
    return {
        "raw_time": raw_time or "",
        "year_start": None if dynasty_only else normalized.year_start,
        "year_end": None if dynasty_only else normalized.year_end,
        "period_start": normalized.year_start,
        "period_end": normalized.year_end,
        "month": normalized.month,
        "is_leap_month": int(bool(normalized.is_leap_month)),
        "day": normalized.day,
        "end_month": normalized.end_month,
        "end_is_leap_month": int(bool(normalized.end_is_leap_month)),
        "end_day": normalized.end_day,
        "month_text": normalized.month_text or "",
        "day_text": normalized.day_text or "",
        "end_month_text": normalized.end_month_text or "",
        "end_day_text": normalized.end_day_text or "",
        "sort_order": None if dynasty_only else normalized.sort_order,
        "time_type": normalized.time_type,
        "parse_note": normalized.parse_note or "",
    }


def _normalized_payload_from_v2(raw_time: str, nt_row: sqlite3.Row | None) -> dict[str, Any]:
    """从 V2 `NormalizedTimes` 行构建前端兼容时间字典（缺失时回退实时解析）。"""
    raw = raw_time or ""
    if nt_row is None:
        return _normalized_time_payload(raw)
    parse_note = nt_row["parse_note"] or ""
    dynasty_only = parse_note.startswith("仅知属于")
    ys = nt_row["year_start"]
    ye = nt_row["year_end"]
    month = nt_row["month"]
    day = nt_row["day"]
    is_leap = int(nt_row["is_leap_month"] or 0)
    end_month = nt_row["end_month"]
    end_day = nt_row["end_day"]
    end_is_leap = int(nt_row["end_is_leap_month"] or 0)
    sort_order = nt_row["sort_order"]

    month_text = ""
    day_text = ""
    end_month_text = ""
    end_day_text = ""
    if (
        month is not None
        or day is not None
        or end_month is not None
        or end_day is not None
        or is_leap
        or end_is_leap
        or any(tok in raw for tok in ("闰", "月", "日"))
    ):
        parsed = normalize_time(raw)
        month_text = parsed.month_text or ""
        day_text = parsed.day_text or ""
        end_month_text = parsed.end_month_text or ""
        end_day_text = parsed.end_day_text or ""

    return {
        "raw_time": raw,
        "year_start": None if dynasty_only else ys,
        "year_end": None if dynasty_only else ye,
        "period_start": ys,
        "period_end": ye,
        "month": month,
        "is_leap_month": is_leap,
        "day": day,
        "end_month": end_month,
        "end_is_leap_month": end_is_leap,
        "end_day": end_day,
        "month_text": month_text,
        "day_text": day_text,
        "end_month_text": end_month_text,
        "end_day_text": end_day_text,
        "sort_order": None if dynasty_only else sort_order,
        "time_type": nt_row["time_type"] or "unresolved",
        "parse_note": parse_note,
    }


def _build_canonical_entity_map(
    entries: sqlite3.Connection,
    retracted_rel_ids: set[int] | None = None,
    *,
    all_aos: list[dict[str, Any]] | None = None,
    ao_indexes: _AOIndexes | None = None,
) -> dict[int, int]:
    """读取 V2 `Entities.canonical_entity_id` 构建别名实体 → 规范实体映射。

    禁止把存在显式“机构改名”（`AtomicOperations.subtype_code = 22` 或 `subtype_label = '机构改名'`）
    关系的实体对折叠到同一规范 ID，以保留主机构、下属、外部上级及关联机构的完整改名演进链。
    """
    cols = _table_columns(entries, "Entities")
    if "canonical_entity_id" not in cols:
        return {}
    raw_map: dict[int, int] = {}
    valid_ids: set[int] = set()
    for row in entries.execute("SELECT id, canonical_entity_id FROM Entities"):
        eid = int(row["id"])
        valid_ids.add(eid)
        cid = row["canonical_entity_id"]
        raw_map[eid] = int(cid) if cid is not None else eid

    def _resolve_all(mapping: dict[int, int]) -> dict[int, int]:
        out: dict[int, int] = {}
        for eid in valid_ids:
            cur = eid
            seen = {cur}
            while cur in mapping and mapping[cur] != cur and mapping[cur] in valid_ids and mapping[cur] not in seen:
                cur = mapping[cur]
                seen.add(cur)
            out[eid] = cur
        return out

    initial = _resolve_all(raw_map)
    retracted = retracted_rel_ids or set()
    rename_pairs: list[tuple[int, int]] = []
    if _has_table(entries, "Relationships") and _has_table(entries, "Timepoints"):
        if ao_indexes is None:
            ao_indexes = index_atomic_operations(all_aos if all_aos is not None else read_atomic_operations(entries))
        aos_by_rel, _, aos_by_ev = ao_indexes
        rel_cols = _relationship_columns(entries)
        ev_col = "r.event_id" if "event_id" in rel_cols else "NULL AS event_id"
        rows = entries.execute(
            f"""
            SELECT r.id AS rid, {ev_col}, r.relation_type,
                   ts.entity_id AS s_eid, to_.entity_id AS o_eid
            FROM Relationships r
            JOIN Timepoints ts ON r.subject_tp_id = ts.id
            JOIN Timepoints to_ ON r.object_tp_id = to_.id
            WHERE r.relation_type = '前后演变' AND ts.entity_id != to_.entity_id
            ORDER BY r.id
            """
        )
        for row in rows:
            rid = int(row["rid"])
            if rid in retracted:
                continue
            s_eid = int(row["s_eid"])
            o_eid = int(row["o_eid"])
            matched = match_relation_atomic_ops(
                rid,
                row["event_id"],
                row["relation_type"],
                s_eid,
                o_eid,
                aos_by_rel,
                aos_by_ev,
                canonical_map=None,
            )
            if not matched and initial.get(s_eid, s_eid) != initial.get(o_eid, o_eid):
                matched = match_relation_atomic_ops(
                    rid,
                    row["event_id"],
                    row["relation_type"],
                    s_eid,
                    o_eid,
                    aos_by_rel,
                    aos_by_ev,
                    canonical_map=initial,
                )
            _, sc, _, ct, _ = derive_relation_classification(row["relation_type"], matched)
            is_rename = (
                sc == 22
                or ct == "机构改名"
                or any(o.get("subtypeCode") == 22 or o.get("subtypeLabel") == "机构改名" for o in matched)
            )
            if is_rename:
                rename_pairs.append((s_eid, o_eid))

    if not rename_pairs:
        return initial

    changed = True
    current = initial
    while changed:
        changed = False
        for s_eid, o_eid in rename_pairs:
            cs = current.get(s_eid, s_eid)
            co = current.get(o_eid, o_eid)
            if cs != co:
                continue
            if s_eid == cs and o_eid != cs:
                raw_map[o_eid] = o_eid
            elif o_eid == cs and s_eid != cs:
                raw_map[s_eid] = s_eid
            else:
                raw_map[o_eid] = o_eid
            current = _resolve_all(raw_map)
            changed = True
    return current


def _entity_profile(entries: sqlite3.Connection, entity_id: int) -> tuple[dict, dict]:
    """读取指定实体的 V2 别称（`EntityAliases`）、职事脉线、同体异名与数据冲突。"""
    profile: dict[str, Any] = {"aliases": [], "facts": []}
    citations: dict[str, list] = {}

    if _has_table(entries, "EntityAliases"):
        alias_rows = list(entries.execute(
            "SELECT id, entity_id, alias, kind, period FROM EntityAliases WHERE entity_id = ? ORDER BY id",
            (entity_id,),
        ))
        for r in alias_rows:
            aid = int(r["id"])
            cite_rows = list(entries.execute(
                """
                SELECT id, dict_entry_id, citation, quotation
                FROM Citations
                WHERE target_table = 'EntityAliases' AND target_id = ?
                ORDER BY id
                """,
                (aid,),
            )) if _has_table(entries, "Citations") else []
            cite_values = [_citation_dict(c) for c in cite_rows]
            if cite_values:
                citations[f"A{aid}"] = cite_values
            quotation = next(
                (c["quotation"] for c in cite_values if c.get("quotation")),
                r["alias"] or "",
            )
            profile["aliases"].append({
                "id": aid,
                "entity_id": int(r["entity_id"]),
                "alias": r["alias"] or "",
                "kind": r["kind"] or "",
                "period": r["period"] or "",
                "quotation": quotation,
            })

    profile["dutyFlows"] = entity_duty_flows_from_conn(entries, entity_id)
    profile["canonicalSiblings"] = entity_canonical_siblings_from_conn(entries, entity_id)
    profile["conflicts"] = entity_conflicts_from_conn(entries, entity_id)
    return profile, citations


def _lookup_entity_headword_row(
    dictionary: sqlite3.Connection,
    dict_table: str,
    title: str,
    source_entry_id: int | None,
) -> sqlite3.Row | None:
    """优先按 `source_entry_id` 精确匹配同名本条词头，未命中时回退首个同名词条。"""
    dict_cols = {r[1] for r in dictionary.execute(f'PRAGMA table_info("{dict_table}")')}
    id_col = "id" if "id" in dict_cols else "rowid"
    if source_entry_id is not None:
        row = dictionary.execute(
            f'SELECT {id_col} AS id, title, catalog, page, text, fields FROM "{dict_table}" '
            f"WHERE {id_col} = ? AND title = ? LIMIT 1",
            (int(source_entry_id), title),
        ).fetchone()
        if row is not None:
            return row
    return dictionary.execute(
        f'SELECT {id_col} AS id, title, catalog, page, text, fields FROM "{dict_table}" '
        "WHERE title = ? ORDER BY rowid LIMIT 1",
        (title,),
    ).fetchone()


def _identity_payload(row: sqlite3.Row) -> dict:
    if row["identity_status"] not in ("local", "global"):
        return {}
    return {
        "identityStatus": row["identity_status"],
        "identityNote": row["identity_note"],
        "sourceEntryId": row["source_entry_id"],
    }


def _entity_for_details(entries: sqlite3.Connection, entity_id: int) -> sqlite3.Row:
    columns = _table_columns(entries, "Entities")
    extra = ", ".join(
        col if col in columns else f"NULL AS {col}"
        for col in ("identity_status", "identity_note", "source_entry_id")
    )
    row = entries.execute(f"SELECT id, title, {extra} FROM Entities WHERE id = ?", (entity_id,)).fetchone()
    if row is None:
        raise ValueError(f"机构或官职不存在: {entity_id}")
    return row


def _entity_dictionary_bundle(entries, dictionary, entity, dict_table):
    # 局部实体的出处可能是别的词头，不能把第一个同名词条当成它的来源。
    row = None
    if entity["identity_status"] != "local":
        row = _lookup_entity_headword_row(dictionary, dict_table, entity["title"], entity["source_entry_id"])
    sources = [] if row else _build_record_sources(
        entries, dictionary, "Entities", entity["id"], dict_table=dict_table, full_sections=True
    )
    return {
        "entityDictionarySources": {str(entity["id"]): sources},
        "dictionary": {entity["title"]: _dictionary_row_payload(row, full_sections=True)} if row else {},
    }


def build_entity_details_from_dbs(
    entity_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """从指定结果库与辞典库构建单个机构或官职实体的完整详情负载（自动识别 V3/V2）。"""
    with closing(_connect(entries_db)) as _probe:
        if detect_schema_version(_probe) == 3:
            return build_v3_entity_details_from_dbs(
                entity_id, entries_db=entries_db, dict_db=dict_db, dict_table=dict_table
            )
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
        entity = _entity_for_details(entries, entity_id)

        retracted_rel_ids, retracted_tp_ids = _load_adjudicated_retractions(entries)
        canonical_map = _build_canonical_entity_map(entries, retracted_rel_ids)
        member_eids = sorted({
            entity_id,
            *(eid for eid, cid in canonical_map.items() if cid == entity_id),
        })
        ph_eids = ",".join("?" for _ in member_eids)

        tp_cols = _table_columns(entries, "Timepoints")
        tp_ev_expr = "event_id" if "event_id" in tp_cols else "NULL AS event_id"
        timepoint_rows = [
            row
            for row in entries.execute(
                f"SELECT id, {tp_ev_expr} FROM Timepoints WHERE entity_id IN ({ph_eids}) ORDER BY id",
                member_eids,
            )
            if int(row["id"]) not in retracted_tp_ids
        ]
        timepoint_ids = [int(row["id"]) for row in timepoint_rows]
        tp_event_by_id = {int(row["id"]): row["event_id"] for row in timepoint_rows}

        rel_cols = _relationship_columns(entries)
        rel_ev_expr = "r.event_id" if "event_id" in rel_cols else "NULL AS event_id"
        relation_rows = [
            row
            for row in entries.execute(
                f"""
                SELECT DISTINCT r.id, {rel_ev_expr}, r.subject_tp_id, r.object_tp_id
                FROM Relationships r
                JOIN Timepoints s ON s.id = r.subject_tp_id
                JOIN Timepoints o ON o.id = r.object_tp_id
                WHERE s.entity_id IN ({ph_eids}) OR o.entity_id IN ({ph_eids})
                ORDER BY r.id
                """,
                [*member_eids, *member_eids],
            )
            if int(row["id"]) not in retracted_rel_ids
            and int(row["subject_tp_id"]) not in retracted_tp_ids
            and int(row["object_tp_id"]) not in retracted_tp_ids
        ]
        relation_ids = [int(row["id"]) for row in relation_rows]
        rel_event_by_id = {int(row["id"]): row["event_id"] for row in relation_rows}

        citations: dict[str, list[dict[str, Any]]] = {}
        if _has_table(entries, "Citations"):
            ent_cites = [
                _citation_dict(r)
                for r in entries.execute(
                    "SELECT id, dict_entry_id, citation, quotation FROM Citations "
                    "WHERE target_table = 'Entities' AND target_id = ? ORDER BY id",
                    (entity_id,),
                )
            ]
            if ent_cites:
                citations[f"E{entity_id}"] = ent_cites

            if timepoint_ids:
                ph_tps = ",".join("?" for _ in timepoint_ids)
                for r in entries.execute(
                    f"SELECT id, target_id, dict_entry_id, citation, quotation FROM Citations "
                    f"WHERE target_table = 'Timepoints' AND target_id IN ({ph_tps}) ORDER BY target_id, id",
                    timepoint_ids,
                ):
                    citations.setdefault(f"T{r['target_id']}", []).append(_citation_dict(r))

            if relation_ids:
                ph_rels = ",".join("?" for _ in relation_ids)
                for r in entries.execute(
                    f"SELECT id, target_id, dict_entry_id, citation, quotation FROM Citations "
                    f"WHERE target_table = 'Relationships' AND target_id IN ({ph_rels}) ORDER BY target_id, id",
                    relation_ids,
                ):
                    citations.setdefault(f"R{r['target_id']}", []).append(_citation_dict(r))

            # Fallback via Events citations when a TP/Relationship has no direct row in Citations
            missing_tp_evs = {
                int(tp_event_by_id[tid])
                for tid in timepoint_ids
                if f"T{tid}" not in citations and tp_event_by_id.get(tid) is not None
            }
            missing_rel_evs = {
                int(rel_event_by_id[rid])
                for rid in relation_ids
                if f"R{rid}" not in citations and rel_event_by_id.get(rid) is not None
            }
            fallback_ev_ids = sorted(missing_tp_evs | missing_rel_evs)
            if fallback_ev_ids:
                ph_evs = ",".join("?" for _ in fallback_ev_ids)
                ev_cites: dict[int, list[dict[str, Any]]] = defaultdict(list)
                for r in entries.execute(
                    f"SELECT id, target_id, dict_entry_id, citation, quotation FROM Citations "
                    f"WHERE target_table = 'Events' AND target_id IN ({ph_evs}) ORDER BY target_id, id",
                    fallback_ev_ids,
                ):
                    ev_cites[int(r["target_id"])].append(_citation_dict(r))
                for tid in timepoint_ids:
                    ev_id = tp_event_by_id.get(tid)
                    if f"T{tid}" not in citations and ev_id is not None and ev_cites.get(int(ev_id)):
                        citations[f"T{tid}"] = list(ev_cites[int(ev_id)])
                for rid in relation_ids:
                    ev_id = rel_event_by_id.get(rid)
                    if f"R{rid}" not in citations and ev_id is not None and ev_cites.get(int(ev_id)):
                        citations[f"R{rid}"] = list(ev_cites[int(ev_id)])

        profile, profile_citations = _entity_profile(entries, entity_id)
        profile.update(_identity_payload(entity))
        citations.update(profile_citations)
        return {
            "entityId": entity_id,
            "entityProfiles": {str(entity_id): profile},
            **_entity_dictionary_bundle(entries, dictionary, entity, dict_table),
            "citations": citations,
        }


def build_relation_details_from_dbs(
    relation_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """从指定结果库与辞典库构建单条关系的辞典来源词条详情（自动识别 V3/V2）。"""
    with closing(_connect(entries_db)) as _probe:
        if detect_schema_version(_probe) == 3:
            return build_v3_relation_details_from_dbs(
                relation_id, entries_db=entries_db, dict_db=dict_db, dict_table=dict_table
            )
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
        exists = entries.execute(
            "SELECT 1 FROM Relationships WHERE id = ?", (relation_id,)
        ).fetchone()
        if exists is None:
            raise ValueError(f"关系不存在: {relation_id}")
        return {
            "relationId": relation_id,
            "relationshipSources": {
                str(relation_id): _relationship_source_records(
                    entries, dictionary, relation_id, dict_table=dict_table
                )
            },
        }


def build_preview_relationship_evidence(
    state: dict, operations: list[dict], *, dict_db: Path | None, dict_table: str
) -> dict:
    """从与 patch 相同的草稿快照取全量关系引文和来源；空数组显式清除旧版详情。"""
    affected = set()
    changed_events = set()
    for op in operations:
        if op["target_table"] == "Relationships":
            affected.add(str(op["target_id"]))
        elif op["target_table"] == "Citations":
            # 迁移引文时原关系和新关系均需更新。
            for row in (op["before"], op["after"]):
                if row and row["target_table"] == "Relationships":
                    affected.add(str(row["target_id"]))
                elif row and row["target_table"] == "Events":
                    changed_events.add(str(row["target_id"]))

    relations = state["Relationships"]
    if changed_events:
        affected.update(rid for rid, rel in relations.items() if str(rel.get("event_id")) in changed_events)
    if not affected:
        return {"relationshipCitations": {}, "relationshipSources": {}}

    events = {
        rid: str(rel["event_id"])
        for rid in affected
        if (rel := relations.get(rid)) and rel.get("event_id") is not None
    }
    needed = {"Relationships": affected, "Events": set(events.values())}
    buckets = defaultdict(list)
    for row in state["Citations"].values():
        table = row["target_table"]
        if table in needed and str(row["target_id"]) in needed[table]:
            buckets[table, str(row["target_id"])].append(_citation_dict(row))

    citations = {}
    entry_ids = {}
    for rid in sorted(affected):
        direct = buckets["Relationships", rid] if rid in relations else []
        fallback = buckets["Events", events.get(rid)]
        rows = direct or fallback
        citations[rid] = rows
        entry_ids[rid] = list(dict.fromkeys(r["dict_entry_id"] for r in rows if r["dict_entry_id"] is not None))

    result = {"relationshipCitations": citations, "relationshipSources": {rid: [] for rid in citations}}
    if dict_db is not None and any(entry_ids.values()):
        try:
            with closing(_connect(dict_db)) as dictionary:
                result["relationshipSources"] = {
                    rid: _dictionary_source_records(dictionary, ids, dict_table=dict_table)
                    for rid, ids in entry_ids.items()
                }
        except (sqlite3.Error, SystemExit):
            # add_group 已写入旁路草稿；辞典不可读时仍返回草稿引文，禁止回填旧来源。
            result["relationshipSourcesUnavailable"] = True
    return result


def build_entity_dictionary_bundle_from_dbs(
    entity_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """轻量查询沿革图侧栏所需的单个实体本条辞典内容及其 V2 溯源词条。"""
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
        entity = _entity_for_details(entries, entity_id)
        return _entity_dictionary_bundle(entries, dictionary, entity, dict_table)


def _load_adjudicated_retractions(entries: sqlite3.Connection) -> tuple[set[int], set[int]]:
    """读取 Stage 5 `ConflictAdjudications` 中高置信度 `retract_erroneous` 标记的关系与时间点 ID（无损软修正）。"""
    if not _has_table(entries, "ConflictAdjudications"):
        return set(), set()
    retract_rids: set[int] = set()
    retract_tids: set[int] = set()
    for row in entries.execute(
        "SELECT retract_relation_ids_json, retract_timepoint_ids_json"
        " FROM ConflictAdjudications"
        " WHERE verdict = 'retract_erroneous' AND confidence = 'high'"
    ):
        try:
            for rid in json.loads(row["retract_relation_ids_json"] or "[]"):
                retract_rids.add(int(rid))
        except (TypeError, ValueError):
            pass
        try:
            for tid in json.loads(row["retract_timepoint_ids_json"] or "[]"):
                retract_tids.add(int(tid))
        except (TypeError, ValueError):
            pass
    return retract_rids, retract_tids


def _load_data_conflicts(entries: sqlite3.Connection, canonical_map: dict[int, int]) -> list[dict]:
    """读取 V2 `DataConflicts` 冲突标记列表并补齐缺失的 `entity_id`。"""
    resolved = resolve_data_conflicts_from_conn(entries, canonical_map=canonical_map)
    return [
        {
            "id": item["id"],
            "entity_id": item["entityId"],
            "timepoint_id": item["timepointId"],
            "relation_id": item["relationId"],
            "conflict_type": item["conflictType"],
            "summary": item["summary"],
            "resolution_status": item["resolutionStatus"],
        }
        for item in resolved
    ]


def _build_change_relations(
    entries: sqlite3.Connection,
    normalized_by_id: dict[int, dict],
    canonical_map: dict[int, int] | None = None,
    *,
    all_aos: list[dict[str, Any]] | None = None,
    ao_indexes: _AOIndexes | None = None,
    retracted_rel_ids: set[int] | None = None,
    retracted_tp_ids: set[int] | None = None,
) -> list[dict]:
    """从 V2 结果库查询全部前后演变关系边，按边精确匹配 `AtomicOperations` 算子分类。"""
    canon = canonical_map or {}
    retracted_rels = retracted_rel_ids or set()
    retracted_tps = retracted_tp_ids or set()
    if ao_indexes is None:
        ao_indexes = index_atomic_operations(all_aos if all_aos is not None else read_atomic_operations(entries))
    aos_by_rel, _, aos_by_ev = ao_indexes
    rel_cols = _relationship_columns(entries)
    ev_col = "r.event_id" if "event_id" in rel_cols else "NULL AS event_id"

    rows = entries.execute(
        f"""
        SELECT r.id AS rid, {ev_col}, r.subject_tp_id, r.object_tp_id, r.relation_type,
               s.entity_id AS subj, o.entity_id AS obj
        FROM Relationships r
        JOIN Timepoints s ON r.subject_tp_id = s.id
        JOIN Timepoints o ON r.object_tp_id = o.id
        WHERE r.relation_type = '前后演变'
        ORDER BY r.id
        """
    )

    relations = []
    for row in rows:
        rid = int(row["rid"])
        if rid in retracted_rels:
            continue
        sub_tp = int(row["subject_tp_id"])
        obj_tp = int(row["object_tp_id"])
        if sub_tp in retracted_tps or obj_tp in retracted_tps:
            continue
        raw_subj = int(row["subj"])
        raw_obj = int(row["obj"])
        subj_id = canon.get(raw_subj, raw_subj)
        obj_id = canon.get(raw_obj, raw_obj)
        if raw_subj != raw_obj and subj_id == obj_id:
            continue
        matched_ops = match_relation_atomic_ops(
            rid,
            row["event_id"],
            row["relation_type"],
            raw_subj,
            raw_obj,
            aos_by_rel,
            aos_by_ev,
            canonical_map=canon,
        )
        subtype, subtype_code, change_group, change_type, review_status = derive_relation_classification(
            row["relation_type"], matched_ops
        )
        is_unclassified = row["relation_type"] == "前后演变" and subtype is None
        relation = {
            "id": rid,
            "relation_type": row["relation_type"],
            "relation_subtype": subtype,
            "classification_status": "unclassified" if is_unclassified else "classified",
            "display_relation_type": (
                "前后演变（未分类）" if is_unclassified else subtype or row["relation_type"]
            ),
            "source": subj_id,
            "target": obj_id,
            "source_timepoint_id": sub_tp,
            "target_timepoint_id": obj_tp,
            "source_time": dict(normalized_by_id.get(sub_tp) or {}),
            "target_time": dict(normalized_by_id.get(obj_tp) or {}),
            "evidence_key": f"R{rid}",
            "change_event_id": row["event_id"],
            "relation_group_id": None,
            "relation_scope": None,
            "change_group": change_group,
            "change_type": change_type,
            "change_review_status": review_status,
            **({"subtype_code": subtype_code} if subtype_code is not None else {}),
            **({"atomic_operation_ids": [op["id"] for op in matched_ops]} if matched_ops else {}),
        }
        relations.append(relation)
    return relations


def _build_atomic_duty_transfer_edges(
    all_aos: list[dict[str, Any]],
    normalized_by_id: dict[int, dict],
    periods_for,
    canonical_map: dict[int, int] | None = None,
) -> tuple[list[dict], list[dict], list[dict]]:
    """从 V2 `AtomicOperations` 的 `E_D` 职事移交（Revoke + Assign 配对）合成职事移交边。"""
    evo_edges, change_rels, tl_rels = [], [], []
    for transfer in duty_transfers(all_aos, canonical_map):
        rid, src, dst = transfer["id"], transfer["source"], transfer["target"]
        rev_tp, asg_tp = transfer["subject_id"], transfer["object_id"]
        label = transfer["subtypeLabel"]
        fields = dict(
            event_id=transfer["eventId"],
            duty_id=transfer["dutyId"],
            duty_name=transfer["dutyName"],
            subtype_code=transfer["subtypeCode"],
            subtype_label=label,
            atomic_operation_ids=[op["id"] for op in transfer["atomicOperations"]],
        )
        evo_edges.append({
            "id": rid,
            "source": src,
            "target": dst,
            "periods": periods_for(transfer),
            "states": [dict(id=rid, subject_timepoint_id=rev_tp, object_timepoint_id=asg_tp, change_type=label, **fields)],
        })
        change_rels.append({
            "id": rid,
            "relation_type": "职掌·移交",
            "relation_subtype": "职掌·移交",
            "classification_status": "classified",
            "display_relation_type": "职掌·移交",
            "source": src,
            "target": dst,
            "source_timepoint_id": rev_tp,
            "target_timepoint_id": asg_tp,
            "source_time": dict(normalized_by_id.get(rev_tp) or {}),
            "target_time": dict(normalized_by_id.get(asg_tp) or {}),
            "evidence_key": f"R{rid}",
            "change_event_id": transfer["eventId"],
            "relation_group_id": None,
            "relation_scope": None,
            "change_group": "职责与职掌变化",
            "change_type": label,
            "change_review_status": "auto_v2",
            **fields,
        })
        tl_rels.append({
            **dict.fromkeys(SUPPLEMENT_RELATION_COLUMNS),
            "id": rid,
            "subject_id": rev_tp,
            "object_id": asg_tp,
            "relation_type": "职掌·移交",
            "relation_subtype": "职掌·移交",
            "staff_quota": None,
            "staff_type": "",
            "change_group": "职责与职掌变化",
            "change_type": label,
            "change_review_status": "auto_v2",
            **fields,
        })
    return evo_edges, change_rels, tl_rels


def build_payload_from_dbs(
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    include_details: bool = True,
    source_name: str | None = None,
) -> dict:
    """从指定 V2 结果库与辞典库组装可视化前端所需的全量（`/api/data`）或首屏核心（`/api/core`）数据负载。"""
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
        return _build_payload_from_connections(
            entries,
            dictionary,
            entries_db_name=source_name or entries_db.name,
            dict_table=dict_table,
            include_details=include_details,
        )


def _build_payload_from_connections(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    *,
    entries_db_name: str,
    dict_table: str = "chapter1t12",
    include_details: bool = True,
) -> dict:
    """在已打开的结果库与辞典库只读连接上组装前端全量或首屏核心数据负载（V3/V2 自动分流）。"""
    if detect_schema_version(entries) == 3:
        return build_v3_payload_from_connections(
            entries,
            dictionary,
            entries_db_name=entries_db_name,
            dict_table=dict_table,
            include_details=include_details,
        )
    retracted_rel_ids, retracted_tp_ids = _load_adjudicated_retractions(entries)
    deleted_rel_ids = set(soft_deleted_relationship_ids(entries)) | retracted_rel_ids
    all_aos = [
        ao
        for ao in read_atomic_operations(entries)
        if ao.get("relationId") not in deleted_rel_ids and ao.get("timepointId") not in retracted_tp_ids
    ]
    ao_indexes = index_atomic_operations(all_aos)
    aos_by_rel, aos_by_tp, aos_by_ev = ao_indexes
    canonical_map = _build_canonical_entity_map(entries, deleted_rel_ids, ao_indexes=ao_indexes)

    ent_cols = _table_columns(entries, "Entities")
    ent_select = ", ".join(
        col if col in ent_cols else f"NULL AS {col}"
        for col in ("id", "title", "type", "canonical_entity_id", "inst_category", "identity_note",
                    "source_entry_id", "identity_status")
    )
    raw_entities = list(entries.execute(f"SELECT {ent_select} FROM Entities ORDER BY id"))
    entity_row_by_id = {int(r["id"]): r for r in raw_entities}
    aliases_by_canon: dict[int, list[int]] = defaultdict(list)
    for r in raw_entities:
        eid = int(r["id"])
        aliases_by_canon[canonical_map.get(eid, eid)].append(eid)

    entities = [
        {"id": int(r["id"]), "title": r["title"], "type": r["type"], **_identity_payload(r)}
        for r in raw_entities
        if canonical_map.get(int(r["id"]), int(r["id"])) == int(r["id"])
    ]

    events_by_id: dict[int, sqlite3.Row] = {}
    if _has_table(entries, "Events"):
        events_by_id = {
            int(r["id"]): r
            for r in entries.execute("SELECT id, raw_time, summary FROM Events")
        }

    nt_by_tp: dict[int, sqlite3.Row] = {}
    if _has_table(entries, "NormalizedTimes"):
        nt_by_tp = {
            int(r["timepoint_id"]): r
            for r in entries.execute(
                """
                SELECT timepoint_id, time_type, year_start, year_end,
                       month, day, is_leap_month,
                       end_month, end_day, end_is_leap_month,
                       sort_order, parse_note
                FROM NormalizedTimes
                """
            )
        }

    tp_cols = _table_columns(entries, "Timepoints")
    tp_select = ", ".join(
        col if col in tp_cols else f"NULL AS {col}"
        for col in (
            "id", "entity_id", "event_id", "raw_time", "summary", "lifecycle_effect",
            "duty_state", "office_role", "personnel_track", "grade", "appointment_note",
        )
    )
    timepoints: dict[int, list[dict[str, Any]]] = {}
    normalized_by_id: dict[int, dict[str, Any]] = {}

    for r in entries.execute(f"SELECT {tp_select} FROM Timepoints ORDER BY entity_id, id"):
        tp_id = int(r["id"])
        if tp_id in retracted_tp_ids:
            continue
        raw_eid = int(r["entity_id"])
        canon_eid = canonical_map.get(raw_eid, raw_eid)
        ent_row = entity_row_by_id.get(raw_eid)
        canon_row = entity_row_by_id.get(canon_eid) or ent_row
        title = (ent_row["title"] if ent_row is not None else "") or ""
        inst_category = (
            (canon_row["inst_category"] if canon_row is not None and canon_row["inst_category"] else None)
            or (ent_row["inst_category"] if ent_row is not None else None)
            or ""
        )
        ev_id = int(r["event_id"]) if r["event_id"] is not None else None
        ev_row = events_by_id.get(ev_id) if ev_id is not None else None
        raw_time = (r["raw_time"] or (ev_row["raw_time"] if ev_row is not None else "") or "")
        event_text = (r["summary"] or (ev_row["summary"] if ev_row is not None else "") or f"{title}记录")

        tp_ops = match_timepoint_atomic_ops(tp_id, raw_eid, ev_id, aos_by_tp, aos_by_ev, canonical_map)
        ev_type, cg, ct, rev_status = derive_timepoint_classification(tp_ops, r["lifecycle_effect"])
        normalized_payload = _normalized_payload_from_v2(raw_time, nt_by_tp.get(tp_id))
        normalized_by_id[tp_id] = normalized_payload

        office_role = r["office_role"] or ""
        timepoint = {
            "id": tp_id,
            "event_id": ev_id,
            "prev_id": None,
            "succ_id": None,
            "time": raw_time,
            "event": event_text,
            "event_type": ev_type,
            "lifecycle_effect": r["lifecycle_effect"] or "attest",
            "attr_category": inst_category,
            "attr_officer_type": office_role,
            "attr_grade": r["grade"] or "",
            "attr_nature": office_role,
            "attr_system": r["personnel_track"] or "",
            "duty_state": r["duty_state"] or "",
            "change_group": cg,
            "change_type": ct,
            "change_review_status": rev_status,
            **normalized_payload,
        }
        timepoints.setdefault(canon_eid, []).append(timepoint)

    # 为 0 时间点的规范机构合成确定性未定年见存点 (8_000_000 + eid)
    for entity in entities:
        eid = entity["id"]
        if entity["type"] == "机构" and not timepoints.get(eid):
            ent_row = entity_row_by_id.get(eid)
            inst_cat = ent_row["inst_category"] if ent_row is not None else None
            syn_tp = dict(synthetic_undated_institution_timepoint(eid, entity["title"], inst_cat))
            syn_tp.pop("entity_id", None)
            normalized_by_id[syn_tp["id"]] = {
                k: syn_tp[k]
                for k in (
                    "raw_time", "year_start", "year_end", "period_start", "period_end",
                    "month", "is_leap_month", "day", "end_month", "end_is_leap_month", "end_day",
                    "month_text", "day_text", "end_month_text", "end_day_text",
                    "sort_order", "time_type", "parse_note",
                )
            }
            timepoints[eid] = [syn_tp]

    # 按时间先后顺序重算每个规范实体的 prev_id / succ_id
    for canon_eid, tp_list in timepoints.items():
        tp_list.sort(
            key=lambda tp: (
                tp["sort_order"] is None,
                tp["sort_order"] if tp["sort_order"] is not None else 999999999,
                tp["id"],
            )
        )
        for idx, tp in enumerate(tp_list):
            # 该链仅供展示导航；同排序值时的 ID 顺序不构成史料证据。
            tp["chain_source"] = "derived"
            tp["prev_id"] = tp_list[idx - 1]["id"] if idx > 0 else None
            tp["succ_id"] = tp_list[idx + 1]["id"] if idx + 1 < len(tp_list) else None

    def periods_for(row):
        """提取关系双端时间点的非空起止年份区间并去重。"""
        periods = []
        seen_periods = set()
        sub_tp = row.get("subject_tp_id") if "subject_tp_id" in row else row.get("subject_id")
        obj_tp = row.get("object_tp_id") if "object_tp_id" in row else row.get("object_id")
        for timepoint_id in (sub_tp, obj_tp):
            item = normalized_by_id.get(timepoint_id) or {}
            start = item.get("year_start")
            end = item.get("year_end")
            if start is None or end is None:
                continue
            key = (start, end, item.get("time_type"))
            if key in seen_periods:
                continue
            seen_periods.add(key)
            periods.append({"start": start, "end": end, "time_type": item.get("time_type", "")})
        return periods

    rel_cols = _relationship_columns(entries)
    rel_select = ", ".join(
        f"r.{col} AS {col}" if col in rel_cols else f"NULL AS {col}"
        for col in (
            "id", "event_id", "subject_tp_id", "object_tp_id", "relation_type",
            "edge_action", "control_mode", "staff_role",
            "quota_min", "quota_max", "quota_text", "quota_scope",
        )
    )
    rel_rows = entries.execute(
        f"""
        SELECT {rel_select},
               s.entity_id AS raw_subj, o.entity_id AS raw_obj
        FROM Relationships r
        JOIN Timepoints s ON r.subject_tp_id = s.id
        JOIN Timepoints o ON r.object_tp_id = o.id
        ORDER BY r.id
        """
    )

    edges_by_type: dict[str, list[dict[str, Any]]] = defaultdict(list)
    timeline_relations: list[dict[str, Any]] = []

    for r in rel_rows:
        rid = int(r["id"])
        if rid in deleted_rel_ids:
            continue
        ev_id = int(r["event_id"]) if r["event_id"] is not None else None
        sub_tp = int(r["subject_tp_id"])
        obj_tp = int(r["object_tp_id"])
        if sub_tp in retracted_tp_ids or obj_tp in retracted_tp_ids:
            continue
        raw_subj = int(r["raw_subj"])
        raw_obj = int(r["raw_obj"])
        subj = canonical_map.get(raw_subj, raw_subj)
        obj = canonical_map.get(raw_obj, raw_obj)
        rel_type = r["relation_type"]

        matched_ops = match_relation_atomic_ops(
            rid, ev_id, rel_type, raw_subj, raw_obj, aos_by_rel, aos_by_ev, canonical_map=canonical_map
        )
        r_subtype, subtype_code, cg, ct, rev_status = derive_relation_classification(rel_type, matched_ops)
        staff_quota, quantity_kind = format_v2_quota(r["quota_min"], r["quota_max"], r["quota_text"])
        staff_type = r["staff_role"] or ""

        first_op = matched_ops[0] if matched_ops else None
        timeline_relations.append({
            "id": rid,
            "event_id": ev_id,
            "subject_id": sub_tp,
            "object_id": obj_tp,
            "relation_type": rel_type,
            "relation_subtype": r_subtype,
            "edge_action": r["edge_action"],
            "control_mode": r["control_mode"],
            "axis": first_op.get("axis") if first_op else None,
            "op": first_op.get("op") if first_op else None,
            "edge_kind": first_op.get("edgeKind") if first_op else None,
            "staff_quota": staff_quota,
            "staff_type": staff_type,
            "staff_role": r["staff_role"],
            "quota_min": r["quota_min"],
            "quota_max": r["quota_max"],
            "quota_text": r["quota_text"],
            "quota_scope": r["quota_scope"],
            "quantity_kind": quantity_kind,
            "subtype_code": subtype_code,
            "change_group": cg,
            "change_type": ct,
            "change_review_status": rev_status,
        })

        if subj == obj:
            continue

        edges_by_type[rel_type].append({
            "rid": rid,
            "event_id": ev_id,
            "subject_id": sub_tp,
            "object_id": obj_tp,
            "subj": subj,
            "obj": obj,
            "staff_quota": staff_quota,
            "staff_type": staff_type,
            "relation_subtype": r_subtype,
            "subtype_code": subtype_code,
            "change_type": ct if ct and ct != "非变化" else None,
        })

    collective_rows = edges_by_type.get("统称与实例", [])
    collective_entity_ids = {row["subj"] for row in collective_rows}
    collective_instance_edges = [
        {
            "id": row["rid"],
            "collective": row["subj"],
            "instance": row["obj"],
            "periods": periods_for(row),
            "states": [{
                "id": row["rid"],
                "subject_timepoint_id": row["subject_id"],
                "object_timepoint_id": row["object_id"],
            }],
        }
        for row in collective_rows
    ]

    hierarchy_by_key = {}
    for r in [row for relation_type in HIERARCHY_RELATION_TYPES for row in edges_by_type.get(relation_type, [])]:
        key = (r["subj"], r["obj"])
        if key not in hierarchy_by_key:
            hierarchy_by_key[key] = {
                "id": r["rid"],
                "parent": r["subj"],
                "child": r["obj"],
                "periods": [],
                "states": [],
            }
        hierarchy_by_key[key]["states"].append({
            "id": r["rid"],
            "subject_timepoint_id": r["subject_id"],
            "object_timepoint_id": r["object_id"],
        })
        existing = hierarchy_by_key[key]["periods"]
        for period in periods_for(r):
            if period not in existing:
                existing.append(period)
    hierarchy_edges = list(hierarchy_by_key.values())

    staff_by_key = {}
    for r in edges_by_type.get("编制隶属", []):
        sq = r["staff_quota"] if r["staff_quota"] is not None else ""
        st = r["staff_type"] or ""
        key = (r["subj"], r["obj"], sq, st)
        if key not in staff_by_key:
            staff_by_key[key] = {
                "id": r["rid"],
                "org": r["subj"],
                "official": r["obj"],
                "staff_quota": sq,
                "staff_type": st,
                "periods": [],
                "states": [],
            }
        staff_by_key[key]["states"].append({
            "id": r["rid"],
            "subject_timepoint_id": r["subject_id"],
            "object_timepoint_id": r["object_id"],
        })
        existing = staff_by_key[key]["periods"]
        for period in periods_for(r):
            if period not in existing:
                existing.append(period)
    staff_edges = list(staff_by_key.values())

    evolution_edges = [
        {
            "id": r["rid"],
            "source": r["subj"],
            "target": r["obj"],
            "periods": periods_for(r),
            "states": [{
                "id": r["rid"],
                "subject_timepoint_id": r["subject_id"],
                "object_timepoint_id": r["object_id"],
                **({"change_type": r["change_type"]} if r.get("change_type") else {}),
                **({"subtype_code": int(r["subtype_code"])} if r.get("subtype_code") is not None else {}),
                **({"relation_subtype": r["relation_subtype"]} if r.get("relation_subtype") else {}),
                **({"event_id": int(r["event_id"])} if r.get("event_id") is not None else {}),
            }],
        }
        for r in edges_by_type.get("前后演变", [])
    ]

    change_relations = _build_change_relations(
        entries,
        normalized_by_id,
        canonical_map,
        ao_indexes=ao_indexes,
        retracted_rel_ids=deleted_rel_ids,
        retracted_tp_ids=retracted_tp_ids,
    )

    atomic_duty_evo, atomic_duty_change, atomic_duty_tl = _build_atomic_duty_transfer_edges(
        all_aos, normalized_by_id, periods_for, canonical_map
    )
    if atomic_duty_evo:
        evolution_edges.extend(atomic_duty_evo)
        change_relations.extend(atomic_duty_change)
        timeline_relations.extend(atomic_duty_tl)

    data_conflicts = _load_data_conflicts(entries, canonical_map)

    citations: dict[str, list[dict[str, Any]]] = {}
    if include_details and _has_table(entries, "Citations"):
        for r in entries.execute(
            "SELECT id, target_table, target_id, dict_entry_id, citation, quotation"
            " FROM Citations ORDER BY target_table, target_id, id"
        ):
            key = CITATION_PREFIX_BY_TABLE.get(r["target_table"], "E") + str(r["target_id"])
            citations.setdefault(key, []).append(_citation_dict(r))

    dict_rows = {}
    dictionary_definitions = {}
    dict_ref_by_id: dict[int, tuple[str, str]] = {}
    catalogs_by_title: dict[str, set[str]] = {}
    catalogs_by_page: dict[str, set[str]] = {}
    catalogs_by_reference: dict[tuple[str, str], set[str]] = {}
    orders_by_title: dict[str, set[int]] = {}
    orders_by_page: dict[str, set[int]] = {}
    orders_by_reference: dict[tuple[str, str], set[int]] = {}

    dict_cols = {r[1] for r in dictionary.execute(f'PRAGMA table_info("{dict_table}")')}
    dict_id_col = "id" if "id" in dict_cols else "rowid"
    query = f'SELECT {dict_id_col} AS id, title, catalog, page, text, fields FROM "{dict_table}"'
    for r in dictionary.execute(query):
        title = r["title"]
        dictionary_definitions.setdefault(title, {
            "page": r["page"], "summary": (r["text"] or "").strip()[:120],
        })
        page = str(r["page"] or "").strip()
        source_order = int(r["id"])
        dict_ref_by_id[source_order] = ((title or "").strip(), page)
        full_catalog = r["catalog"] or ""
        catalogs_by_title.setdefault(title, set()).add(full_catalog)
        orders_by_title.setdefault(title, set()).add(source_order)
        if page:
            catalogs_by_page.setdefault(page, set()).add(full_catalog)
            catalogs_by_reference.setdefault((title, page), set()).add(full_catalog)
            orders_by_page.setdefault(page, set()).add(source_order)
            orders_by_reference.setdefault((title, page), set()).add(source_order)
        if title in dict_rows or not include_details:
            continue
        dict_rows[title] = _dictionary_row_payload(r)

    # 批量构建实体溯源字典（严格遵循 Entities.source_entry_id > Citations(Entities) > Citations(Timepoints)）
    ent_cite_dids: dict[int, list[int]] = defaultdict(list)
    tp_cite_dids: dict[int, list[int]] = defaultdict(list)
    ev_cite_dids: dict[int, list[int]] = defaultdict(list)
    if _has_table(entries, "Citations"):
        for r in entries.execute(
            "SELECT target_id, dict_entry_id FROM Citations "
            "WHERE target_table = 'Entities' AND dict_entry_id IS NOT NULL ORDER BY id"
        ):
            ent_cite_dids[int(r[0])].append(int(r[1]))
        for r in entries.execute(
            "SELECT t.entity_id, c.dict_entry_id FROM Citations c "
            "JOIN Timepoints t ON t.id = c.target_id "
            "WHERE c.target_table = 'Timepoints' AND c.dict_entry_id IS NOT NULL ORDER BY t.id, c.id"
        ):
            tp_cite_dids[int(r[0])].append(int(r[1]))
        if "event_id" in tp_cols:
            for r in entries.execute(
                "SELECT t.entity_id, c.dict_entry_id FROM Citations c "
                "JOIN Timepoints t ON t.event_id = c.target_id "
                "WHERE c.target_table = 'Events' AND c.dict_entry_id IS NOT NULL ORDER BY t.id, c.id"
            ):
                ev_cite_dids[int(r[0])].append(int(r[1]))

    def _entity_dict_ids(eid: int) -> list[int]:
        erow = entity_row_by_id.get(eid)
        if erow is not None and erow["source_entry_id"] is not None:
            return [int(erow["source_entry_id"])]
        if ent_cite_dids.get(eid):
            return list(dict.fromkeys(ent_cite_dids[eid]))
        if tp_cite_dids.get(eid):
            return list(dict.fromkeys(tp_cite_dids[eid]))
        if ev_cite_dids.get(eid):
            return list(dict.fromkeys(ev_cite_dids[eid]))
        return []

    sources_by_entity: dict[int, set[tuple[str, str]]] = {}
    for entity in entities:
        eid = entity["id"]
        dids = _entity_dict_ids(eid)
        if not dids:
            for alias_id in aliases_by_canon.get(eid, ()):
                if alias_id == eid:
                    continue
                dids.extend(_entity_dict_ids(alias_id))
        refs = {
            dict_ref_by_id[did]
            for did in dids
            if did in dict_ref_by_id and dict_ref_by_id[did][0]
        }
        if refs:
            sources_by_entity[eid] = refs

    category_by_entity = {}
    source_order_by_entity = {}
    source_catalogs_by_entity = {}
    attr_categories_by_entity = {}
    for entity in entities:
        if entity["type"] != "机构":
            continue
        source_catalogs = resolve_source_catalogs(
            entity["title"],
            sources_by_entity.get(entity["id"], ()),
            catalogs_by_reference,
            catalogs_by_page,
            catalogs_by_title,
        )
        attr_categories = sorted({
            item["attr_category"]
            for item in timepoints.get(entity["id"], ())
            if item["attr_category"]
        })
        source_catalogs_by_entity[entity["id"]] = sorted(source_catalogs)
        source_order_by_entity[entity["id"]] = resolve_source_order(
            entity["title"],
            sources_by_entity.get(entity["id"], ()),
            orders_by_reference,
            orders_by_page,
            orders_by_title,
        )
        attr_categories_by_entity[entity["id"]] = attr_categories
        category_by_entity[entity["id"]] = classify_institution(
            attr_categories, sorted(source_catalogs), entity["title"]
        )

    identity_edges = [
        (edge["collective"], edge["instance"], "统称与实例")
        for edge in collective_instance_edges
    ] + [
        (edge["source"], edge["target"], "前后演变")
        for edge in evolution_edges
    ]
    changed = True
    while changed:
        changed = False
        for source_id, target_id, relation_type in identity_edges:
            source_category = category_by_entity.get(source_id, (None, ""))[0]
            target_category = category_by_entity.get(target_id, (None, ""))[0]
            if source_category and target_id in category_by_entity and not target_category:
                category_by_entity[target_id] = (
                    source_category,
                    f"沿{relation_type}继承自实体 #{source_id}",
                )
                changed = True
            elif target_category and source_id in category_by_entity and not source_category:
                category_by_entity[source_id] = (
                    target_category,
                    f"沿{relation_type}继承自实体 #{target_id}",
                )
                changed = True
            source_order = source_order_by_entity.get(source_id, (None, ""))[0]
            target_order = source_order_by_entity.get(target_id, (None, ""))[0]
            if source_order is not None and target_id in source_order_by_entity and target_order is None:
                source_order_by_entity[target_id] = (
                    source_order,
                    f"沿{relation_type}继承辞典顺序自实体 #{source_id}",
                )
                changed = True
            elif target_order is not None and source_id in source_order_by_entity and source_order is None:
                source_order_by_entity[source_id] = (
                    target_order,
                    f"沿{relation_type}继承辞典顺序自实体 #{target_id}",
                )
                changed = True

    changed = True
    while changed:
        changed = False
        for edge in hierarchy_edges:
            parent_category = category_by_entity.get(edge["parent"], (None, ""))[0]
            if parent_category and edge["child"] in category_by_entity and not category_by_entity[edge["child"]][0]:
                category_by_entity[edge["child"]] = (parent_category, f"沿上下级机构继承自上级 #{edge['parent']}")
                changed = True

    unresolved_category_ids = [
        entity_id
        for entity_id, (category, _) in category_by_entity.items()
        if category is None
    ]
    if unresolved_category_ids and "identity_status" not in ent_cols:
        sample = ", ".join(str(entity_id) for entity_id in unresolved_category_ids[:20])
        raise ValueError(
            f"有 {len(unresolved_category_ids)} 个机构缺少分类证据，示例实体 ID: {sample}"
        )
    # V3 permits a sourced mention without a known category. This navigation
    # label is applied after inheritance and is never a historical assertion.
    for eid in unresolved_category_ids:
        category_by_entity[eid] = ("门类待核", category_by_entity[eid][1])

    institution_group_by_entity = {}
    for entity in entities:
        if entity["type"] != "机构":
            continue
        category = category_by_entity[entity["id"]][0]
        if category == "门类待核":
            institution_group_by_entity[entity["id"]] = (None, "门类待核")
            continue
        institution_group_by_entity[entity["id"]] = classify_institution_group(
            category,
            entity["title"],
            attr_categories_by_entity.get(entity["id"], ()),
            source_catalogs_by_entity.get(entity["id"], ()),
        )

    changed = True
    while changed:
        changed = False
        for source_id, target_id, relation_type in identity_edges:
            source_group = institution_group_by_entity.get(source_id, (None, ""))[0]
            target_group = institution_group_by_entity.get(target_id, (None, ""))[0]
            source_category = category_by_entity.get(source_id, (None, ""))[0]
            target_category = category_by_entity.get(target_id, (None, ""))[0]
            if source_category != target_category:
                continue
            if source_group and target_id in institution_group_by_entity and not target_group:
                institution_group_by_entity[target_id] = (
                    source_group,
                    f"沿{relation_type}继承分组自实体 #{source_id}",
                )
                changed = True
            elif target_group and source_id in institution_group_by_entity and not source_group:
                institution_group_by_entity[source_id] = (
                    target_group,
                    f"沿{relation_type}继承分组自实体 #{target_id}",
                )
                changed = True

    category_counts: dict[str, int] = {}
    institution_group_counts: dict[str, dict[str, int]] = {}
    institution_group_unresolved_ids: dict[str, list[int]] = {}
    central_group_counts: dict[str, int] = {}
    central_group_unresolved_ids: list[int] = []
    for entity in entities:
        if entity["type"] != "机构":
            continue
        category, category_basis = category_by_entity[entity["id"]]
        entity["category"] = category
        entity["category_basis"] = category_basis
        source_order, source_order_basis = source_order_by_entity[entity["id"]]
        entity["source_order"] = source_order
        entity["source_order_basis"] = source_order_basis
        category_counts[category] = category_counts.get(category, 0) + 1
        institution_group, institution_group_basis = institution_group_by_entity[entity["id"]]
        resolved_group = institution_group or (category if category == "门类待核" else f"其他{category}")
        entity["institution_group"] = resolved_group
        entity["institution_group_basis"] = institution_group_basis
        category_groups = institution_group_counts.setdefault(category, {})
        category_groups[resolved_group] = category_groups.get(resolved_group, 0) + 1
        if not institution_group:
            institution_group_unresolved_ids.setdefault(category, []).append(entity["id"])
        if category == "中央机构":
            entity["central_group"] = institution_group or ""
            entity["central_group_basis"] = institution_group_basis
            if institution_group:
                central_group_counts[institution_group] = central_group_counts.get(institution_group, 0) + 1
            else:
                central_group_unresolved_ids.append(entity["id"])

    entity_titles = {e["title"] for e in entities}
    dictionary_payload = {t: v for t, v in dict_rows.items() if t in entity_titles}

    return {
        "entities": entities,
        "timepoints": timepoints,
        "timelineRelations": timeline_relations,
        **({"dataConflicts": data_conflicts} if data_conflicts else {}),
        "hierarchyEdges": hierarchy_edges,
        "staffEdges": staff_edges,
        "evolutionEdges": evolution_edges,
        "changeRelations": change_relations,
        "collectiveEntityIds": sorted(collective_entity_ids),
        "collectiveInstanceEdges": collective_instance_edges,
        "citations": citations,
        "dictionary": dictionary_payload,
        "dictionaryDefinitions": {t: v for t, v in dictionary_definitions.items() if t in entity_titles},
        "meta": {
            "entities": len(entities),
            "hierarchyEdges": len(hierarchy_edges),
            "staffEdges": len(staff_edges),
            "evolutionEdges": len(evolution_edges),
            "changeRelations": len(change_relations),
            "collectiveEntities": len(collective_entity_ids),
            "collectiveInstanceEdges": len(collective_instance_edges),
            "dictionaryMatched": len(dictionary_payload),
            "categoryCounts": category_counts,
            "categoryUnresolved": len(unresolved_category_ids),
            "categoryUnresolvedIds": unresolved_category_ids,
            "sourceOrderMatched": sum(
                1 for order, _ in source_order_by_entity.values() if order is not None
            ),
            "institutionGroupNames": {
                category: list(groups)
                for category, groups in INSTITUTION_GROUP_NAMES.items()
            },
            "institutionGroupCounts": institution_group_counts,
            "institutionGroupUnresolved": {
                category: len(ids)
                for category, ids in institution_group_unresolved_ids.items()
            },
            "institutionGroupUnresolvedIds": institution_group_unresolved_ids,
            "centralGroupCounts": central_group_counts,
            "centralGroupUnresolved": len(central_group_unresolved_ids),
            "centralGroupUnresolvedIds": central_group_unresolved_ids,
            "source": entries_db_name,
            "yearMin": 960,
            "yearMax": 1279,
            "eras": [
                {"name": name, "start": start, "end": end}
                for name, (start, end) in ERA_YEARS.items()
                if 960 <= start <= 1279
            ],
            "emperorReigns": [dict(reign) for reign in SONG_EMPEROR_REIGNS],
            "emperorReignsSource": {
                "title": REFERENCE_SOURCES["emperor_reign_table"][0],
                "url": REFERENCE_SOURCES["emperor_reign_table"][1],
            },
        },
    }


__all__ = [
    "CHANGE_RELATION_OPTIONAL_COLUMNS",
    "CITATION_PREFIX_BY_TABLE",
    "HIERARCHY_RELATION_TYPES",
    "PAYLOAD_SCHEMA_VERSION",
    "SUPPLEMENT_RELATION_COLUMNS",
    "SUPPLEMENT_TIMEPOINT_COLUMNS",
    "_build_canonical_entity_map",
    "_build_change_relations",
    "_build_payload_from_connections",
    "_citation_dict",
    "_connect",
    "_entity_profile",
    "_event_relationship_refs",
    "_has_table",
    "_normalized_payload_from_v2",
    "_normalized_time_payload",
    "_relationship_columns",
    "_table_columns",
    "build_entity_details_from_dbs",
    "build_entity_dictionary_bundle_from_dbs",
    "build_payload_from_dbs",
    "build_relation_details_from_dbs",
    "build_preview_relationship_evidence",
    "soft_deleted_relationship_ids",
]


INDEXES = (
    ('idx_song_timepoints_entity', 'Timepoints', ('entity_id',)),
    ('idx_song_timepoints_event', 'Timepoints', ('event_id',)),
    ('idx_song_relationships_subject', 'Relationships', ('subject_tp_id',)),
    ('idx_song_relationships_object', 'Relationships', ('object_tp_id',)),
    ('idx_song_relationships_event', 'Relationships', ('event_id',)),
    ('idx_song_citations_target', 'Citations', ('target_table', 'target_id')),
    ('idx_song_citations_entry', 'Citations', ('dict_entry_id',)),
)


def missing_indexes(connection):
    """检查 V2 结果库中尚未被现有非部分索引前缀覆盖的读查询加速索引列表。"""
    missing = []
    for name, table, columns in INDEXES:
        available = {row[1] for row in connection.execute(f'PRAGMA table_info("{table}")')}
        if not set(columns) <= available:
            continue
        covered = False
        for row in connection.execute(f'PRAGMA index_list("{table}")'):
            existing = tuple(item[2] for item in connection.execute(f'PRAGMA index_info("{row[1]}")'))
            if row[1] == name and existing != columns:
                raise ValueError(f'同名索引定义不一致：{name}')
            if not row[4] and existing[:len(columns)] == columns:
                covered = True
        if not covered:
            missing.append((name, table, columns))
    return missing


def ensure_indexes(path, *, apply=False, backup=None):
    """检查或在实际补建前先通过 SQLite 在线备份创建独占恢复点，再在事务内补齐结果库缺失的查询索引。"""
    path = Path(path).resolve(strict=True)
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as source:
        missing = missing_indexes(source)
        if not apply or not missing:
            return {'indexes': [item[0] for item in missing], 'applied': False, 'backup': None}
        backup = Path(backup) if backup else path.with_name(
            path.stem + '.before-query-indexes-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.db')
        with backup.open('xb'):
            pass
        with closing(sqlite3.connect(backup)) as target:
            source.backup(target)
    with closing(sqlite3.connect(path, timeout=30)) as connection:
        connection.execute('BEGIN IMMEDIATE')
        for name, table, columns in missing_indexes(connection):
            names = ','.join('"' + col + '"' for col in columns)
            connection.execute(f'CREATE INDEX "{name}" ON "{table}" ({names})')
        connection.commit()
    return {'indexes': [item[0] for item in missing], 'applied': True, 'backup': str(backup)}
