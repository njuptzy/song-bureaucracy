#!/usr/bin/env python3
"""形式化建模新表只读查询服务（P5 后端接口层）。

严格只读 `Duties`、`DutyAssignments`、`DutyEvolutions`、`AtomicOperations`、
`DataConflicts` 以及 `Entities.canonical_entity_id`；若连接的是尚未执行 P1 升级的历史库，
所有查询均自动优雅降级为空结果，保证既有测试与旧库 100% 向后兼容。
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from typing import Any, Callable


def has_table(conn: sqlite3.Connection, table: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone() is not None


def has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    if not has_table(conn, table):
        return False
    return any(r[1] == column for r in conn.execute(f"PRAGMA table_info({table})"))


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        val = json.loads(raw)
        return val if isinstance(val, list) else []
    except Exception:
        return []


def entity_canonical_siblings_from_conn(conn: sqlite3.Connection, entity_id: int) -> list[dict[str, Any]]:
    """返回与指定实体共享同一 `canonical_entity_id`（纯改名同体归并）的其余实体列表。"""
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


def entity_conflicts_from_conn(conn: sqlite3.Connection, entity_id: int) -> list[dict[str, Any]]:
    """返回涉及指定实体或其直接关系的 `DataConflicts` 冲突提示列表。"""
    if not has_table(conn, "DataConflicts"):
        return []
    rows = conn.execute(
        """
        SELECT DISTINCT dc.id, dc.entity_id, dc.timepoint_id, dc.relation_id,
               dc.conflict_type, dc.summary, dc.resolution_status
        FROM DataConflicts dc
        LEFT JOIN Relationships r ON r.id = dc.relation_id
        LEFT JOIN Timepoints ts ON ts.id = r.subject_id
        LEFT JOIN Timepoints to_ ON to_.id = r.object_id
        WHERE dc.entity_id = ? OR ts.entity_id = ? OR to_.entity_id = ?
        ORDER BY dc.id
        """,
        (entity_id, entity_id, entity_id),
    ).fetchall()
    return [
        {
            "id": int(r[0]),
            "entityId": int(r[1]) if r[1] is not None else None,
            "timepointId": int(r[2]) if r[2] is not None else None,
            "relationId": int(r[3]) if r[3] is not None else None,
            "conflictType": r[4] or "",
            "summary": r[5] or "",
            "resolutionStatus": r[6] or "open",
        }
        for r in rows
    ]


def _duty_flow_rows(conn: sqlite3.Connection, duty_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    if not duty_ids:
        return {}
    has_nt = has_table(conn, "NormalizedTimes")
    placeholders = ",".join("?" for _ in duty_ids)
    if has_nt:
        sql = f"""
            SELECT da.id, da.duty_id, da.holder_timepoint_id, da.holder_entity_id,
                   e.title AS holder_title, da.holder_type, da.edge_action,
                   da.is_shared, da.scope_note, da.evidence_precision,
                   da.citation_id, t.time AS raw_time, nt.year_start,
                   c.citation, c.quotation
            FROM DutyAssignments da
            JOIN Entities e ON e.id = da.holder_entity_id
            LEFT JOIN Timepoints t ON t.id = da.holder_timepoint_id
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = da.holder_timepoint_id
            LEFT JOIN Citations c ON c.id = da.citation_id
            WHERE da.duty_id IN ({placeholders})
            ORDER BY da.duty_id, COALESCE(nt.year_start, 9999), COALESCE(da.holder_timepoint_id, 0), da.id
        """
    else:
        sql = f"""
            SELECT da.id, da.duty_id, da.holder_timepoint_id, da.holder_entity_id,
                   e.title AS holder_title, da.holder_type, da.edge_action,
                   da.is_shared, da.scope_note, da.evidence_precision,
                   da.citation_id, t.time AS raw_time, NULL AS year_start,
                   c.citation, c.quotation
            FROM DutyAssignments da
            JOIN Entities e ON e.id = da.holder_entity_id
            LEFT JOIN Timepoints t ON t.id = da.holder_timepoint_id
            LEFT JOIN Citations c ON c.id = da.citation_id
            WHERE da.duty_id IN ({placeholders})
            ORDER BY da.duty_id, COALESCE(da.holder_timepoint_id, 0), da.id
        """
    out: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for r in conn.execute(sql, duty_ids):
        out[int(r[1])].append({
            "id": int(r[0]),
            "dutyId": int(r[1]),
            "timepointId": int(r[2]) if r[2] is not None else None,
            "holderEntityId": int(r[3]),
            "holderTitle": r[4] or "",
            "holderType": r[5] or "institution",
            "edgeAction": r[6] or "attest",
            "isShared": bool(r[7]),
            "scopeNote": r[8] or "",
            "evidencePrecision": r[9] or "unknown",
            "citationId": int(r[10]) if r[10] is not None else None,
            "time": r[11] or "",
            "yearStart": int(r[12]) if r[12] is not None else None,
            "citation": r[13] or "",
            "quotation": r[14] or "",
        })
    return out


def _duty_evolution_rows(conn: sqlite3.Connection, duty_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    if not duty_ids or not has_table(conn, "DutyEvolutions"):
        return {}
    has_nt = has_table(conn, "NormalizedTimes")
    placeholders = ",".join("?" for _ in duty_ids)
    if has_nt:
        sql = f"""
            SELECT de.id, de.source_duty_id, ds.canonical_name,
                   de.target_duty_id, dt.canonical_name,
                   de.timepoint_id, de.op_type, t.time, nt.year_start
            FROM DutyEvolutions de
            JOIN Duties ds ON ds.id = de.source_duty_id
            JOIN Duties dt ON dt.id = de.target_duty_id
            LEFT JOIN Timepoints t ON t.id = de.timepoint_id
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = de.timepoint_id
            WHERE de.source_duty_id IN ({placeholders}) OR de.target_duty_id IN ({placeholders})
            ORDER BY COALESCE(nt.year_start, 9999), de.id
        """
    else:
        sql = f"""
            SELECT de.id, de.source_duty_id, ds.canonical_name,
                   de.target_duty_id, dt.canonical_name,
                   de.timepoint_id, de.op_type, t.time, NULL
            FROM DutyEvolutions de
            JOIN Duties ds ON ds.id = de.source_duty_id
            JOIN Duties dt ON dt.id = de.target_duty_id
            LEFT JOIN Timepoints t ON t.id = de.timepoint_id
            WHERE de.source_duty_id IN ({placeholders}) OR de.target_duty_id IN ({placeholders})
            ORDER BY de.id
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
        WHERE da.holder_entity_id = ?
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
    """按时间点 ID 与关系 ID 批量读取 `AtomicOperations` 4 轴结构化算子。"""
    if not has_table(conn, "AtomicOperations"):
        return {}, {}

    def _row_dict(r: tuple[Any, ...]) -> dict[str, Any]:
        return {
            "id": int(r[0]),
            "axis": r[3] or "",
            "op": r[4] or "",
            "edgeKind": r[5] or "",
            "subtypeCode": int(r[6]) if r[6] is not None else None,
            "subtypeLabel": r[7] or "",
            "sources": _parse_json_list(r[8]),
            "targets": _parse_json_list(r[9]),
            "evidencePrecision": r[10] or "",
            "reviewStatus": r[11] or "",
            "sourceRun": r[12] or "",
        }

    tp_ops: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if timepoint_ids:
        ph = ",".join("?" for _ in timepoint_ids)
        for r in conn.execute(
            f"""
            SELECT id, timepoint_id, relation_id, axis, op, edge_kind,
                   subtype_code, subtype_label, source_ids_json, target_ids_json,
                   evidence_precision, review_status, source_run
            FROM AtomicOperations
            WHERE timepoint_id IN ({ph})
            ORDER BY timepoint_id, axis, id
            """,
            timepoint_ids,
        ):
            tp_ops[str(r[1])].append(_row_dict(r))

    rel_ops: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if relation_ids:
        ph = ",".join("?" for _ in relation_ids)
        for r in conn.execute(
            f"""
            SELECT id, timepoint_id, relation_id, axis, op, edge_kind,
                   subtype_code, subtype_label, source_ids_json, target_ids_json,
                   evidence_precision, review_status, source_run
            FROM AtomicOperations
            WHERE relation_id IN ({ph})
            ORDER BY relation_id, axis, id
            """,
            relation_ids,
        ):
            rel_ops[str(r[2])].append(_row_dict(r))

    return dict(tp_ops), dict(rel_ops)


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
                   d.parent_duty_id, dp.canonical_name, d.notes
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
                "notes": row[6] or "",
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
            where.append("(d.canonical_name LIKE ? OR d.description LIKE ? OR EXISTS (SELECT 1 FROM DutyAssignments da2 JOIN Entities e2 ON e2.id = da2.holder_entity_id WHERE da2.duty_id = d.id AND e2.title LIKE ?))")
            params.extend([like, like, like])
        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        total = int(conn.execute(f"SELECT COUNT(*) FROM Duties d {where_sql}", params).fetchone()[0])

        rows = conn.execute(
            f"""
            SELECT d.id, d.canonical_name, d.category, d.description,
                   COUNT(DISTINCT da.holder_entity_id) AS holder_cnt,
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
                JOIN Entities e ON e.id = da.holder_entity_id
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
        if not has_table(conn, "DataConflicts"):
            return {"total": 0, "items": []}
        where = []
        params: list[Any] = []
        if entity_id is not None:
            where.append("(dc.entity_id = ? OR ts.entity_id = ? OR to_.entity_id = ?)")
            params.extend([entity_id, entity_id, entity_id])
        if clean_status:
            where.append("dc.resolution_status = ?")
            params.append(clean_status)
        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        rows = conn.execute(
            f"""
            SELECT DISTINCT dc.id, dc.entity_id, e.title, dc.timepoint_id, dc.relation_id,
                   dc.conflict_type, dc.summary, dc.resolution_status, dc.created_at
            FROM DataConflicts dc
            LEFT JOIN Entities e ON e.id = dc.entity_id
            LEFT JOIN Relationships r ON r.id = dc.relation_id
            LEFT JOIN Timepoints ts ON ts.id = r.subject_id
            LEFT JOIN Timepoints to_ ON to_.id = r.object_id
            {where_sql}
            ORDER BY dc.id
            """,
            params,
        ).fetchall()
        items = [
            {
                "id": int(r[0]),
                "entityId": int(r[1]) if r[1] is not None else None,
                "entityTitle": r[2] or "",
                "timepointId": int(r[3]) if r[3] is not None else None,
                "relationId": int(r[4]) if r[4] is not None else None,
                "conflictType": r[5] or "",
                "summary": r[6] or "",
                "resolutionStatus": r[7] or "open",
                "createdAt": r[8] or "",
            }
            for r in rows
        ]
        return {"total": len(items), "items": items}
