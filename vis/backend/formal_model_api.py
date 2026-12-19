#!/usr/bin/env python3
"""形式化建模 V2 10 表只读查询服务（`Duties` / `DutyAssignments` / `DutyEvolutions` / `AtomicOperations` / `DataConflicts`）。"""

from __future__ import annotations

from collections import defaultdict
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from typing import Any, Callable

from evolution_atomic import (
    ao_participant_entity_ids,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
    read_atomic_operations,
)
from v3_queries import get_schema_version


def has_table(conn: sqlite3.Connection, table: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone() is not None


def has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    if not has_table(conn, table):
        return False
    return any(r[1] == column for r in conn.execute(f"PRAGMA table_info({table})"))


def _parse_json_any(raw: str | None) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def entity_canonical_siblings_from_conn(conn: sqlite3.Connection, entity_id: int) -> list[dict[str, Any]]:
    """返回与指定实体共享同一 `canonical_entity_id`（同体异名归并）的其余实体列表。"""
    if not has_column(conn, "Entities", "canonical_entity_id"):
        return []
    row = conn.execute(
        "SELECT canonical_entity_id FROM Entities WHERE id = ?", (entity_id,)
    ).fetchone()
    if row is None or row[0] is None:
        return []
    canon_id = int(row[0])
    siblings = conn.execute(
        """
        SELECT id, title, type
        FROM Entities
        WHERE canonical_entity_id = ? AND id != ?
        ORDER BY id
        """,
        (canon_id, entity_id),
    ).fetchall()
    return [
        {
            "id": int(r[0]),
            "title": r[1] or "",
            "type": r[2] or "",
            "canonicalEntityId": canon_id,
            "isCanonicalRoot": int(r[0]) == canon_id,
        }
        for r in siblings
    ]


def resolve_data_conflicts_from_conn(
    conn: sqlite3.Connection,
    *,
    canonical_map: dict[int, int] | None = None,
    include_diagnostics: bool = False,
) -> list[dict[str, Any]]:
    """读取 V2 `DataConflicts` 并为 `entity_id IS NULL` 记录补齐关联实体（默认过滤内部抽取准入诊断项）。"""
    if not has_table(conn, "DataConflicts"):
        return []

    canon = canonical_map or {}
    title_by_eid: dict[int, str] = {}
    eids_by_title: dict[str, list[int]] = defaultdict(list)
    eids_by_source_entry: dict[int, list[int]] = defaultdict(list)

    if has_table(conn, "Entities"):
        has_se = has_column(conn, "Entities", "source_entry_id")
        has_ce = has_column(conn, "Entities", "canonical_entity_id")
        se_expr = "source_entry_id" if has_se else "NULL"
        ce_expr = "canonical_entity_id" if has_ce else "NULL"
        status_expr = "identity_status" if has_column(conn, "Entities", "identity_status") else "NULL"
        for eid, title, se_id, ce_id, status in conn.execute(
            f"SELECT id, title, {se_expr}, {ce_expr}, {status_expr} FROM Entities ORDER BY id"
        ):
            eid_int = int(eid)
            t_str = (title or "").strip()
            title_by_eid[eid_int] = t_str
            # A local mention may share its name or entry with unrelated subjects.
            # Only explicit entity/timepoint/relation references can attach a conflict.
            if status == "local":
                continue
            is_root = ce_id is None or int(ce_id) == eid_int
            if t_str:
                if is_root:
                    eids_by_title[t_str].insert(0, eid_int)
                else:
                    eids_by_title[t_str].append(eid_int)
            if se_id is not None:
                if is_root:
                    eids_by_source_entry[int(se_id)].insert(0, eid_int)
                else:
                    eids_by_source_entry[int(se_id)].append(eid_int)

    tp_eid_map: dict[int, int] = {}
    if get_schema_version(conn) == 3:
        for tid, eid in conn.execute("SELECT id, entity_id FROM EntityStates"):
            if eid is not None:
                tp_eid_map[int(tid)] = int(eid)
    elif has_table(conn, "Timepoints"):
        for tid, eid in conn.execute("SELECT id, entity_id FROM Timepoints"):
            if eid is not None:
                tp_eid_map[int(tid)] = int(eid)

    rel_eids_map: dict[int, list[int]] = {}
    if has_table(conn, "Relationships") and has_table(conn, "Timepoints"):
        for rid, s_tp, o_tp in conn.execute("SELECT id, subject_tp_id, object_tp_id FROM Relationships"):
            pair = []
            if s_tp is not None and int(s_tp) in tp_eid_map:
                pair.append(tp_eid_map[int(s_tp)])
            if o_tp is not None and int(o_tp) in tp_eid_map and tp_eid_map[int(o_tp)] not in pair:
                pair.append(tp_eid_map[int(o_tp)])
            rel_eids_map[int(rid)] = pair
    elif has_table(conn, "Relations"):
        for rid, se, oe in conn.execute("SELECT id, subject_entity_id, object_entity_id FROM Relations"):
            pair = [int(x) for x in (se, oe) if x is not None]
            rel_eids_map[int(rid)] = list(dict.fromkeys(pair))

    ao_by_id: dict[int, dict[str, Any]] = {}
    if has_table(conn, "AtomicOperations"):
        for ao in read_atomic_operations(conn):
            ao_by_id[int(ao["id"])] = ao

    dc_cols = {r[1] for r in conn.execute("PRAGMA table_info(DataConflicts)")}
    src_expr = "sources_json" if "sources_json" in dc_cols else "'[]'"
    tp_col_expr = "timepoint_id" if "timepoint_id" in dc_cols else ("state_id" if "state_id" in dc_cols else "NULL")
    rows = conn.execute(
        f"""
        SELECT id, entity_id, {tp_col_expr}, relation_id,
               conflict_type, summary, {src_expr}, resolution_status
        FROM DataConflicts
        ORDER BY id
        """
    ).fetchall()

    out: list[dict[str, Any]] = []
    for cid, raw_eid, tp_id, rel_id, c_type, summary, sources_raw, res_status in rows:
        parsed_src = _parse_json_any(sources_raw)
        if not include_diagnostics and isinstance(parsed_src, dict):
            if parsed_src.get("review_scope") in ("entity_admission", "extraction_evidence"):
                continue

        participants: list[int] = []

        def _add_eid(val: int | None) -> None:
            if val is None:
                return
            mapped = canon.get(int(val), int(val))
            if mapped not in participants:
                participants.append(mapped)

        if raw_eid is not None:
            _add_eid(int(raw_eid))
        if tp_id is not None and int(tp_id) in tp_eid_map:
            _add_eid(tp_eid_map[int(tp_id)])
        if rel_id is not None and int(rel_id) in rel_eids_map:
            for reid in rel_eids_map[int(rel_id)]:
                _add_eid(reid)

        if not participants:
            src_objs = [parsed_src] if isinstance(parsed_src, dict) else (parsed_src if isinstance(parsed_src, list) else [])
            for obj in src_objs:
                if not isinstance(obj, dict):
                    continue
                for ent_name in obj.get("entities") or []:
                    if isinstance(ent_name, str) and ent_name.strip() in eids_by_title:
                        _add_eid(eids_by_title[ent_name.strip()][0])
                item_id = str(obj.get("item_id") or "")
                if item_id.startswith("AO:") and item_id[3:].isdigit():
                    ao = ao_by_id.get(int(item_id[3:]))
                    if ao:
                        if ao.get("timepointId") is not None and int(ao["timepointId"]) in tp_eid_map:
                            _add_eid(tp_eid_map[int(ao["timepointId"])])
                        for peid in sorted(x for x in ao_participant_entity_ids(ao) if isinstance(x, int)):
                            if peid in title_by_eid:
                                _add_eid(peid)
                if not participants:
                    did_candidates = []
                    if isinstance(obj.get("dict_entry_id"), int):
                        did_candidates.append(int(obj["dict_entry_id"]))
                    for entry_id in obj.get("entry_ids") or []:
                        if isinstance(entry_id, int):
                            did_candidates.append(int(entry_id))
                    for did in did_candidates:
                        for match_eid in eids_by_source_entry.get(did, ()):
                            _add_eid(match_eid)

        primary_eid = canon.get(int(raw_eid), int(raw_eid)) if raw_eid is not None else (participants[0] if participants else None)
        out.append({
            "id": int(cid),
            "entityId": primary_eid,
            "entityTitle": title_by_eid.get(primary_eid, "") if primary_eid is not None else "",
            "participantEntityIds": participants,
            "timepointId": int(tp_id) if tp_id is not None else None,
            "relationId": int(rel_id) if rel_id is not None else None,
            "conflictType": c_type or "",
            "summary": summary or "",
            "resolutionStatus": res_status or "open",
            "createdAt": "",
        })
    return out


def entity_conflicts_from_conn(conn: sqlite3.Connection, entity_id: int) -> list[dict[str, Any]]:
    """返回涉及指定实体（直接归属、关系端点或 `sources_json` 解析命中）的 `DataConflicts` 冲突提示列表。"""
    target = int(entity_id)
    target_set = {target}
    if has_column(conn, "Entities", "canonical_entity_id"):
        for (sid,) in conn.execute("SELECT id FROM Entities WHERE canonical_entity_id = ?", (target,)):
            target_set.add(int(sid))
    items = []
    for item in resolve_data_conflicts_from_conn(conn):
        if item["entityId"] in target_set or bool(set(item["participantEntityIds"]) & target_set):
            items.append({
                "id": item["id"],
                "entityId": item["entityId"],
                "timepointId": item["timepointId"],
                "relationId": item["relationId"],
                "conflictType": item["conflictType"],
                "summary": item["summary"],
                "resolutionStatus": item["resolutionStatus"],
            })
    return items


def _duty_flow_rows(conn: sqlite3.Connection, duty_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    if not duty_ids or not has_table(conn, "DutyAssignments"):
        return {}
    if has_table(conn, "TimeExpressions") and has_column(conn, "DutyAssignments", "time_id"):
        placeholders = ",".join("?" for _ in duty_ids)
        rows = list(
            conn.execute(
                f"""
                SELECT da.id, da.event_id, da.duty_id, NULL AS timepoint_id, da.entity_id,
                       e.title AS holder_title, e.type AS entity_type, da.action,
                       da.is_shared, da.scope_note,
                       te.raw_time, te.year_start, te.time_type, te.sort_order
                FROM DutyAssignments da
                JOIN Entities e ON e.id = da.entity_id
                JOIN TimeExpressions te ON te.id = da.time_id
                WHERE da.duty_id IN ({placeholders})
                ORDER BY da.duty_id, COALESCE(te.sort_order, 999999999), da.id
                """,
                duty_ids,
            )
        )
        if not rows:
            return {}
        da_ids = [int(r[0]) for r in rows]
        ev_ids = sorted({int(r[1]) for r in rows if r[1] is not None})
        da_cit: dict[int, tuple[int, str, str]] = {}
        ev_cit: dict[int, tuple[int, str, str]] = {}
        if has_table(conn, "Citations"):
            if da_ids:
                ph = ",".join("?" for _ in da_ids)
                for cid, tid, cit, quo in conn.execute(
                    f"SELECT id, target_id, citation, quotation FROM Citations WHERE target_table = 'DutyAssignments' AND target_id IN ({ph}) ORDER BY id",
                    da_ids,
                ):
                    da_cit.setdefault(int(tid), (int(cid), cit or "", quo or ""))
            if ev_ids:
                ph = ",".join("?" for _ in ev_ids)
                for cid, tid, cit, quo in conn.execute(
                    f"SELECT id, target_id, citation, quotation FROM Citations WHERE target_table = 'Events' AND target_id IN ({ph}) ORDER BY id",
                    ev_ids,
                ):
                    ev_cit.setdefault(int(tid), (int(cid), cit or "", quo or ""))
        out_v3: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for r in rows:
            da_id = int(r[0])
            ev_id = int(r[1]) if r[1] is not None else None
            did = int(r[2])
            cit_tuple = da_cit.get(da_id) or (ev_cit.get(ev_id) if ev_id is not None else None)
            out_v3[did].append({
                "id": da_id,
                "eventId": ev_id,
                "dutyId": did,
                "timepointId": None,
                "holderEntityId": int(r[4]),
                "holderTitle": r[5] or "",
                "holderType": r[6] or "",
                "action": r[7] or "",
                "isShared": bool(r[8]),
                "scopeNote": r[9] or "",
                "time": r[10] or "",
                "yearStart": int(r[11]) if r[11] is not None else None,
                "timeType": r[12] or "",
                "citation": cit_tuple[1] if cit_tuple else "",
                "quotation": cit_tuple[2] if cit_tuple else "",
            })
        return out_v3
    has_nt = has_table(conn, "NormalizedTimes")
    has_ev = has_table(conn, "Events")
    has_cit = has_table(conn, "Citations")
    placeholders = ",".join("?" for _ in duty_ids)
    nt_join = "LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = da.timepoint_id" if has_nt else ""
    nt_cols = "nt.year_start, nt.time_type, nt.sort_order" if has_nt else "NULL AS year_start, NULL AS time_type, NULL AS sort_order"
    ev_join = "LEFT JOIN Events ev ON ev.id = da.event_id" if has_ev else ""
    ev_col = "ev.raw_time" if has_ev else "NULL"
    order_col = "COALESCE(nt.sort_order, 999999999)" if has_nt else "0"

    sql = f"""
        SELECT da.id, da.event_id, da.duty_id, da.timepoint_id, da.entity_id,
               e.title AS holder_title, e.type AS entity_type, da.action,
               da.is_shared, da.scope_note,
               COALESCE(t.raw_time, {ev_col}, '') AS raw_time,
               {nt_cols}
        FROM DutyAssignments da
        JOIN Entities e ON e.id = da.entity_id
        LEFT JOIN Timepoints t ON t.id = da.timepoint_id
        {ev_join}
        {nt_join}
        WHERE da.duty_id IN ({placeholders})
        ORDER BY da.duty_id, {order_col}, COALESCE(da.timepoint_id, 0), da.id
    """
    rows = list(conn.execute(sql, duty_ids))
    if not rows:
        return {}

    da_ids = [int(r[0]) for r in rows]
    tp_ids = sorted({int(r[3]) for r in rows if r[3] is not None})
    ev_ids = sorted({int(r[1]) for r in rows if r[1] is not None})

    da_cit: dict[int, tuple[int, str, str]] = {}
    tp_cit: dict[int, tuple[int, str, str]] = {}
    ev_cit: dict[int, tuple[int, str, str]] = {}
    if has_cit:
        if da_ids:
            ph = ",".join("?" for _ in da_ids)
            for cid, tid, cit, quo in conn.execute(
                f"SELECT id, target_id, citation, quotation FROM Citations "
                f"WHERE target_table = 'DutyAssignments' AND target_id IN ({ph}) ORDER BY id",
                da_ids,
            ):
                da_cit.setdefault(int(tid), (int(cid), cit or "", quo or ""))
        if tp_ids:
            ph = ",".join("?" for _ in tp_ids)
            for cid, tid, cit, quo in conn.execute(
                f"SELECT id, target_id, citation, quotation FROM Citations "
                f"WHERE target_table = 'Timepoints' AND target_id IN ({ph}) ORDER BY id",
                tp_ids,
            ):
                tp_cit.setdefault(int(tid), (int(cid), cit or "", quo or ""))
        if ev_ids:
            ph = ",".join("?" for _ in ev_ids)
            for cid, tid, cit, quo in conn.execute(
                f"SELECT id, target_id, citation, quotation FROM Citations "
                f"WHERE target_table = 'Events' AND target_id IN ({ph}) ORDER BY id",
                ev_ids,
            ):
                ev_cit.setdefault(int(tid), (int(cid), cit or "", quo or ""))

    out: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        da_id = int(r[0])
        ev_id = int(r[1]) if r[1] is not None else None
        did = int(r[2])
        tp_id = int(r[3]) if r[3] is not None else None
        holder_eid = int(r[4])
        holder_title = r[5] or ""
        ent_type = r[6] or ""
        holder_type = "official" if ent_type == "官职" else "institution"
        c_tuple = (
            da_cit.get(da_id)
            or (tp_cit.get(tp_id) if tp_id is not None else None)
            or (ev_cit.get(ev_id) if ev_id is not None else None)
            or (None, "", "")
        )
        out[did].append({
            "id": da_id,
            "dutyId": did,
            "timepointId": tp_id,
            "holderEntityId": holder_eid,
            "holderTitle": holder_title,
            "holderType": holder_type,
            "edgeAction": r[7] or "attest",
            "isShared": bool(r[8]),
            "scopeNote": r[9] or "",
            "evidencePrecision": r[12] or "unknown",
            "citationId": c_tuple[0],
            "time": r[10] or "",
            "yearStart": int(r[11]) if r[11] is not None else None,
            "citation": c_tuple[1],
            "quotation": c_tuple[2],
        })
    return out


def _duty_evolution_rows(conn: sqlite3.Connection, duty_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    if not duty_ids or not has_table(conn, "DutyEvolutions"):
        return {}
    if has_table(conn, "TimeExpressions") and has_column(conn, "DutyEvolutions", "time_id"):
        placeholders = ",".join("?" for _ in duty_ids)
        target_set = set(duty_ids)
        out_v3: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for r in conn.execute(
            f"""
            SELECT de.id, de.source_duty_id, ds.canonical_name,
                   de.target_duty_id, dt.canonical_name,
                   NULL AS timepoint_id, de.op_type,
                   te.raw_time, te.year_start
            FROM DutyEvolutions de
            JOIN Duties ds ON ds.id = de.source_duty_id
            JOIN Duties dt ON dt.id = de.target_duty_id
            JOIN TimeExpressions te ON te.id = de.time_id
            WHERE de.source_duty_id IN ({placeholders}) OR de.target_duty_id IN ({placeholders})
            ORDER BY COALESCE(te.year_start, 9999), de.id
            """,
            [*duty_ids, *duty_ids],
        ):
            src_id, dst_id = int(r[1]), int(r[3])
            base = {
                "id": int(r[0]),
                "sourceDutyId": src_id,
                "sourceDutyName": r[2] or "",
                "targetDutyId": dst_id,
                "targetDutyName": r[4] or "",
                "timepointId": None,
                "opType": r[6] or "",
                "time": r[7] or "",
                "yearStart": int(r[8]) if r[8] is not None else None,
            }
            if src_id in target_set:
                out_v3[src_id].append({**base, "direction": "outgoing", "otherDutyId": dst_id, "otherDutyName": r[4] or ""})
            if dst_id in target_set:
                out_v3[dst_id].append({**base, "direction": "incoming", "otherDutyId": src_id, "otherDutyName": r[2] or ""})
        return out_v3
    has_nt = has_table(conn, "NormalizedTimes")
    has_ev = has_table(conn, "Events")
    placeholders = ",".join("?" for _ in duty_ids)
    nt_join = "LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = de.timepoint_id" if has_nt else ""
    nt_col = "nt.year_start" if has_nt else "NULL"
    ev_join = "LEFT JOIN Events ev ON ev.id = de.event_id" if has_ev else ""
    ev_col = "ev.raw_time" if has_ev else "NULL"
    order_col = "COALESCE(nt.year_start, 9999), de.id" if has_nt else "de.id"

    sql = f"""
        SELECT de.id, de.source_duty_id, ds.canonical_name,
               de.target_duty_id, dt.canonical_name,
               de.timepoint_id, de.op_type,
               COALESCE(t.raw_time, {ev_col}, ''), {nt_col}
        FROM DutyEvolutions de
        JOIN Duties ds ON ds.id = de.source_duty_id
        JOIN Duties dt ON dt.id = de.target_duty_id
        LEFT JOIN Timepoints t ON t.id = de.timepoint_id
        {ev_join}
        {nt_join}
        WHERE de.source_duty_id IN ({placeholders}) OR de.target_duty_id IN ({placeholders})
        ORDER BY {order_col}
    """
    target_set = set(duty_ids)
    out: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for r in conn.execute(sql, [*duty_ids, *duty_ids]):
        src_id, dst_id = int(r[1]), int(r[3])
        base = {
            "id": int(r[0]),
            "sourceDutyId": src_id,
            "sourceDutyName": r[2] or "",
            "targetDutyId": dst_id,
            "targetDutyName": r[4] or "",
            "timepointId": int(r[5]) if r[5] is not None else None,
            "opType": r[6] or "",
            "time": r[7] or "",
            "yearStart": int(r[8]) if r[8] is not None else None,
        }
        if src_id in target_set:
            out[src_id].append({**base, "direction": "outgoing", "otherDutyId": dst_id, "otherDutyName": r[4] or ""})
        if dst_id in target_set:
            out[dst_id].append({**base, "direction": "incoming", "otherDutyId": src_id, "otherDutyName": r[2] or ""})
    return out


def entity_duty_flows_from_conn(conn: sqlite3.Connection, entity_id: int) -> list[dict[str, Any]]:
    """查询指定实体名下全部规范职事及其完整跨体流转脉线与分合记录。"""
    if not (has_table(conn, "Duties") and has_table(conn, "DutyAssignments")):
        return []
    duty_rows = list(conn.execute(
        """
        SELECT DISTINCT d.id, d.canonical_name, d.category, d.description,
               d.parent_duty_id, dp.canonical_name AS parent_name
        FROM Duties d
        JOIN DutyAssignments da ON da.duty_id = d.id
        LEFT JOIN Duties dp ON dp.id = d.parent_duty_id
        WHERE da.entity_id = ?
        ORDER BY d.id
        """,
        (entity_id,),
    ))
    if not duty_rows:
        return []
    duty_ids = [int(r[0]) for r in duty_rows]
    flows = _duty_flow_rows(conn, duty_ids)
    evols = _duty_evolution_rows(conn, duty_ids)

    items = []
    for r in duty_rows:
        did = int(r[0])
        full_flow = flows.get(did, [])
        holder_ids = {step["holderEntityId"] for step in full_flow}
        items.append({
            "id": did,
            "canonicalName": r[1] or "",
            "category": r[2] or "",
            "description": r[3] or "",
            "parentDutyId": int(r[4]) if r[4] is not None else None,
            "parentDutyName": r[5] or "",
            "holderCount": len(holder_ids),
            "isCrossEntity": len(holder_ids) > 1,
            "entitySteps": [step for step in full_flow if step["holderEntityId"] == entity_id],
            "flow": full_flow,
            "evolutions": evols.get(did, []),
        })
    items.sort(key=lambda item: (-item["holderCount"], -len(item["flow"]), item["id"]))
    return items


def entity_atomic_operations_from_conn(
    conn: sqlite3.Connection,
    timepoint_ids: list[int],
    relation_ids: list[int],
) -> tuple[dict[str, list[dict[str, Any]]], dict[str, list[dict[str, Any]]]]:
    """按时间点 ID 与关系 ID 批量匹配 V2 `AtomicOperations` 4 轴结构化算子（无跨边污染）。"""
    if not has_table(conn, "AtomicOperations"):
        return {}, {}

    all_aos = read_atomic_operations(conn)
    if not all_aos:
        return {}, {}
    aos_by_rel, aos_by_tp, aos_by_ev = index_atomic_operations(all_aos)

    nt_precision: dict[int, str] = {}
    if has_table(conn, "NormalizedTimes") and timepoint_ids:
        ph = ",".join("?" for _ in timepoint_ids)
        for tid, t_type in conn.execute(
            f"SELECT timepoint_id, time_type FROM NormalizedTimes WHERE timepoint_id IN ({ph})",
            timepoint_ids,
        ):
            nt_precision[int(tid)] = t_type or ""

    def _format_ao(ao: dict[str, Any], fallback_tp_id: int | None = None) -> dict[str, Any]:
        pl = ao.get("payload") or {}
        tid = ao.get("timepointId") if ao.get("timepointId") is not None else fallback_tp_id
        prec = pl.get("evidence_precision") or (nt_precision.get(int(tid), "") if tid is not None else "")
        return {
            "id": int(ao["id"]),
            "eventId": ao.get("eventId"),
            "axis": ao.get("axis") or "",
            "op": ao.get("op") or "",
            "edgeKind": ao.get("edgeKind") or "",
            "subtypeCode": int(ao["subtypeCode"]) if ao.get("subtypeCode") is not None else None,
            "subtypeLabel": ao.get("subtypeLabel") or "",
            "sources": list(ao.get("sourceIds") or []),
            "targets": list(ao.get("targetIds") or []),
            "evidencePrecision": prec,
            "reviewStatus": str(pl.get("review_status") or "auto_v2"),
            "sourceRun": str(pl.get("source_run") or "v2"),
        }

    tp_ops: dict[str, list[dict[str, Any]]] = {}
    if timepoint_ids and has_table(conn, "Timepoints"):
        ph = ",".join("?" for _ in timepoint_ids)
        tp_ev_col = "event_id" if has_column(conn, "Timepoints", "event_id") else "NULL"
        for tid, eid, ev_id in conn.execute(
            f"SELECT id, entity_id, {tp_ev_col} FROM Timepoints WHERE id IN ({ph}) ORDER BY id",
            timepoint_ids,
        ):
            matched = match_timepoint_atomic_ops(int(tid), int(eid), ev_id, aos_by_tp, aos_by_ev)
            if matched:
                tp_ops[str(tid)] = [_format_ao(ao, int(tid)) for ao in matched]

    rel_ops: dict[str, list[dict[str, Any]]] = {}
    if relation_ids and has_table(conn, "Relationships") and has_table(conn, "Timepoints"):
        ph = ",".join("?" for _ in relation_ids)
        rel_ev_col = "r.event_id" if has_column(conn, "Relationships", "event_id") else "NULL"
        for rid, ev_id, r_type, s_eid, o_eid, s_tp in conn.execute(
            f"""
            SELECT r.id, {rel_ev_col}, r.relation_type, s.entity_id, o.entity_id, r.subject_tp_id
            FROM Relationships r
            JOIN Timepoints s ON s.id = r.subject_tp_id
            JOIN Timepoints o ON o.id = r.object_tp_id
            WHERE r.id IN ({ph})
            ORDER BY r.id
            """,
            relation_ids,
        ):
            matched = match_relation_atomic_ops(
                int(rid), ev_id, r_type, int(s_eid), int(o_eid), aos_by_rel, aos_by_ev
            )
            if matched:
                rel_ops[str(rid)] = [_format_ao(ao, int(s_tp)) for ao in matched]

    return tp_ops, rel_ops


def build_entity_duty_flows(
    entries_db: Path,
    entity_id: int,
    *,
    connect_fn: Callable[[Path], sqlite3.Connection],
) -> dict[str, Any]:
    """供 `GET /api/formal/entity/<id>/duties` 使用的单实体职事流、同体异名与冲突汇总。"""
    with closing(connect_fn(entries_db)) as conn:
        ent = conn.execute("SELECT id, title, type FROM Entities WHERE id = ?", (entity_id,)).fetchone()
        if ent is None:
            raise ValueError(f"实体不存在: {entity_id}")
        return {
            "entityId": int(ent[0]),
            "title": ent[1] or "",
            "type": ent[2] or "",
            "duties": entity_duty_flows_from_conn(conn, int(ent[0])),
            "canonicalSiblings": entity_canonical_siblings_from_conn(conn, int(ent[0])),
            "conflicts": entity_conflicts_from_conn(conn, int(ent[0])),
        }


def build_duty_detail(
    entries_db: Path,
    duty_id: int,
    *,
    connect_fn: Callable[[Path], sqlite3.Connection],
) -> dict[str, Any]:
    """供 `GET /api/formal/duties/<id>` 使用的单条规范职事全量流转谱系。"""
    with closing(connect_fn(entries_db)) as conn:
        if not has_table(conn, "Duties"):
            raise ValueError("当前结果库尚未升级职事层表")
        row = conn.execute(
            """
            SELECT d.id, d.canonical_name, d.category, d.description,
                   d.parent_duty_id, dp.canonical_name
            FROM Duties d
            LEFT JOIN Duties dp ON dp.id = d.parent_duty_id
            WHERE d.id = ?
            """,
            (duty_id,),
        ).fetchone()
        if row is None:
            raise ValueError(f"职事不存在: {duty_id}")
        children = [
            {"id": int(r[0]), "canonicalName": r[1] or "", "category": r[2] or ""}
            for r in conn.execute(
                "SELECT id, canonical_name, category FROM Duties WHERE parent_duty_id = ? ORDER BY id",
                (duty_id,),
            )
        ]
        flow = _duty_flow_rows(conn, [duty_id]).get(duty_id, [])
        evols = _duty_evolution_rows(conn, [duty_id]).get(duty_id, [])
        return {
            "duty": {
                "id": int(row[0]),
                "canonicalName": row[1] or "",
                "category": row[2] or "",
                "description": row[3] or "",
                "parentDutyId": int(row[4]) if row[4] is not None else None,
                "parentDutyName": row[5] or "",
                "notes": "",
            },
            "childDuties": children,
            "flow": flow,
            "evolutions": evols,
        }


def search_duties(
    entries_db: Path,
    *,
    query: str = "",
    category: str = "",
    limit: int = 40,
    connect_fn: Callable[[Path], sqlite3.Connection],
) -> dict[str, Any]:
    """供 `GET /api/formal/duties` 使用的全库规范职事检索与分类统计。"""
    clean_q = (query or "").strip()
    clean_cat = (category or "").strip()
    capped = max(1, min(int(limit), 200))
    with closing(connect_fn(entries_db)) as conn:
        if not (has_table(conn, "Duties") and has_table(conn, "DutyAssignments")):
            return {"query": clean_q, "category": clean_cat, "total": 0, "categories": [], "items": []}

        cats = [
            {"category": r[0] or "未分类", "count": int(r[1])}
            for r in conn.execute(
                "SELECT COALESCE(category, ''), COUNT(*) FROM Duties GROUP BY COALESCE(category, '') ORDER BY COUNT(*) DESC"
            )
        ]
        where = []
        params: list[Any] = []
        if clean_cat:
            where.append("d.category = ?")
            params.append(clean_cat)
        if clean_q:
            like = f"%{clean_q}%"
            where.append(
                "(d.canonical_name LIKE ? OR d.description LIKE ? OR EXISTS ("
                "SELECT 1 FROM DutyAssignments da2 JOIN Entities e2 ON e2.id = da2.entity_id "
                "WHERE da2.duty_id = d.id AND e2.title LIKE ?))"
            )
            params.extend([like, like, like])
        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        total = int(conn.execute(f"SELECT COUNT(*) FROM Duties d {where_sql}", params).fetchone()[0])

        rows = conn.execute(
            f"""
            SELECT d.id, d.canonical_name, d.category, d.description,
                   COUNT(DISTINCT da.entity_id) AS holder_cnt,
                   COUNT(da.id) AS edge_cnt
            FROM Duties d
            LEFT JOIN DutyAssignments da ON da.duty_id = d.id
            {where_sql}
            GROUP BY d.id
            ORDER BY holder_cnt DESC, edge_cnt DESC, d.id ASC
            LIMIT ?
            """,
            [*params, capped],
        ).fetchall()

        duty_ids = [int(r[0]) for r in rows]
        holders_by_duty: dict[int, list[dict[str, Any]]] = defaultdict(list)
        if duty_ids:
            ph = ",".join("?" for _ in duty_ids)
            for did, eid, title in conn.execute(
                f"""
                SELECT DISTINCT da.duty_id, e.id, e.title
                FROM DutyAssignments da
                JOIN Entities e ON e.id = da.entity_id
                WHERE da.duty_id IN ({ph})
                ORDER BY da.duty_id, da.id
                """,
                duty_ids,
            ):
                if len(holders_by_duty[int(did)]) < 8:
                    holders_by_duty[int(did)].append({"id": int(eid), "title": title or ""})

        items = [
            {
                "id": int(r[0]),
                "canonicalName": r[1] or "",
                "category": r[2] or "",
                "description": r[3] or "",
                "holderCount": int(r[4] or 0),
                "edgeCount": int(r[5] or 0),
                "holders": holders_by_duty.get(int(r[0]), []),
            }
            for r in rows
        ]
        return {
            "query": clean_q,
            "category": clean_cat,
            "total": total,
            "categories": cats,
            "items": items,
        }


def list_data_conflicts(
    entries_db: Path,
    *,
    entity_id: int | None = None,
    status: str = "",
    connect_fn: Callable[[Path], sqlite3.Connection],
) -> dict[str, Any]:
    """供 `GET /api/formal/conflicts` 使用的跨类型/辞典矛盾冲突清单接口。"""
    clean_status = (status or "").strip()
    with closing(connect_fn(entries_db)) as conn:
        resolved = resolve_data_conflicts_from_conn(conn)
        target_set: set[int] = set()
        if entity_id is not None:
            target_set.add(int(entity_id))
            if has_column(conn, "Entities", "canonical_entity_id"):
                for (sid,) in conn.execute("SELECT id FROM Entities WHERE canonical_entity_id = ?", (int(entity_id),)):
                    target_set.add(int(sid))

        items = []
        for item in resolved:
            if entity_id is not None and item["entityId"] not in target_set and not (set(item["participantEntityIds"]) & target_set):
                continue
            if clean_status and item["resolutionStatus"] != clean_status:
                continue
            items.append({
                "id": item["id"],
                "entityId": item["entityId"],
                "entityTitle": item["entityTitle"],
                "timepointId": item["timepointId"],
                "relationId": item["relationId"],
                "conflictType": item["conflictType"],
                "summary": item["summary"],
                "resolutionStatus": item["resolutionStatus"],
                "createdAt": "",
            })
        return {"total": len(items), "items": items}
