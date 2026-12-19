"""纯 V3 统一只读仓储层（引文、DutyAssignments、AtomicOperations、Schema 版本缓存、稳定 DT 键）。

消除 `v3_payload_builder.py` / `v3_evolution_evidence.py` / `v3_dictionary_verify.py`
之间的重复 SQL、私有函数跨模块导入与全表扫描。
"""

from __future__ import annotations

from collections import defaultdict
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
from typing import Any, Iterable
from urllib.parse import quote as _url_quote

try:
    from vis.backend.v3_schema import (
        RelationType,
        detect_schema_version,
    )
except ImportError:
    from v3_schema import (
        RelationType,
        detect_schema_version,
    )

DUTY_TRANSFER_ID_PREFIX = "DT:"
_SCHEMA_VERSION_CACHE: dict[str, tuple[int, int, int]] = {}
_CITE_ENTRY_RE = re.compile(r"#\d+\s*《([^》\n]{1,40})》(?:\s*\(p\.(\d+)\))?")
_CITE_PAGE_RE = re.compile(r"\(p\.(\d+)\)|第\s*(\d+)\s*页", re.IGNORECASE)


def make_duty_transfer_id(event_id: int, duty_id: int, source_da_id: int, target_da_id: int) -> str:
    """稳定合成职事移交/共掌边 ID：仅由数据库真实主键决定，不受插入顺序影响。"""
    return f"{DUTY_TRANSFER_ID_PREFIX}{int(event_id)}:{int(duty_id)}:{int(source_da_id)}:{int(target_da_id)}"


def is_duty_transfer_id(rid: Any) -> bool:
    return isinstance(rid, str) and rid.startswith(DUTY_TRANSFER_ID_PREFIX)


def is_real_relation_id(rid: Any) -> bool:
    return isinstance(rid, int) and not isinstance(rid, bool) and rid > 0


def format_relation_key(rid: Any) -> str:
    if is_duty_transfer_id(rid):
        return str(rid)
    return f"R{int(rid)}"


def get_schema_version(target: sqlite3.Connection | Path | str) -> int:
    """统一 Schema 版本判定（传入路径时按 `(mtime_ns, size)` 缓存结果）。"""
    if isinstance(target, sqlite3.Connection):
        return detect_schema_version(target)
    path = Path(target).resolve()
    key = str(path)
    try:
        st = path.stat()
        sig = (st.st_mtime_ns, st.st_size)
    except OSError:
        sig = (-1, -1)
    cached = _SCHEMA_VERSION_CACHE.get(key)
    if cached and cached[0] == sig[0] and cached[1] == sig[1]:
        return cached[2]
    uri = f"file:{_url_quote(str(path), safe='/:')}?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as conn:
        ver = detect_schema_version(conn)
    _SCHEMA_VERSION_CACHE[key] = (sig[0], sig[1], ver)
    return ver


def time_dict(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    """统一将 `TimeExpressions` 行序列化为前端时间对象。"""
    return {
        "id": int(row["id"]),
        "raw_time": str(row["raw_time"] or ""),
        "time": str(row["raw_time"] or ""),
        "time_type": str(row["time_type"] or "undated"),
        "year_start": row["year_start"],
        "year_end": row["year_end"],
        "month": row["month"],
        "day": row["day"],
        "is_leap_month": bool(row["is_leap_month"]),
        "end_month": row["end_month"],
        "end_day": row["end_day"],
        "end_is_leap_month": bool(row["end_is_leap_month"]),
        "sort_order": row["sort_order"],
        "parse_note": row["parse_note"],
    }


def _parse_entry_page(citation_text: str) -> tuple[str, int | None]:
    s = str(citation_text or "").strip()
    m = _CITE_ENTRY_RE.search(s)
    if m:
        title = m.group(1).strip()
        pg = int(m.group(2)) if m.group(2) else None
        return title, pg
    pm = _CITE_PAGE_RE.search(s)
    pg = int(pm.group(1) or pm.group(2)) if pm else None
    return "", pg


def format_v3_citation(
    row: sqlite3.Row | dict[str, Any],
    *,
    dict_meta_by_id: dict[int, dict[str, Any]] | None = None,
    conflict_flag: bool = False,
    scope: str = "own",
) -> dict[str, Any]:
    """结构化序列化 V3 引文（附 `entryTitle`、`page` 与 `scope: "own" | "event"`）。"""
    did = int(row["dict_entry_id"]) if row["dict_entry_id"] is not None else None
    citation_text = str(row["citation"] or "")
    entry_title = ""
    page_num: int | None = None
    if dict_meta_by_id and did is not None and did in dict_meta_by_id:
        dm = dict_meta_by_id[did]
        entry_title = str(dm.get("title") or "").strip()
        raw_pg = str(dm.get("page") or "").strip()
        if raw_pg.isdigit():
            page_num = int(raw_pg)
        else:
            m_pg = re.search(r"(\d+)", raw_pg)
            if m_pg:
                page_num = int(m_pg.group(1))
    if not entry_title or page_num is None:
        parsed_title, parsed_page = _parse_entry_page(citation_text)
        if not entry_title:
            entry_title = parsed_title
        if page_num is None:
            page_num = parsed_page
    source_doc_id = row["source_doc_id"] if "source_doc_id" in row.keys() else None
    return {
        "id": int(row["id"]),
        "dict_entry_id": did,
        "dictEntryId": did,
        "entryTitle": entry_title,
        "page": page_num,
        "citation": citation_text,
        "quotation": str(row["quotation"] or ""),
        "source_doc_id": source_doc_id,
        "note": f"dict_entry_id={did}" if did is not None else "",
        "scope": scope,
        "conflictFlag": bool(conflict_flag),
    }


def fetch_v3_citations(
    conn: sqlite3.Connection,
    target_table: str,
    ids: Iterable[int],
    *,
    dict_meta_by_id: dict[int, dict[str, Any]] | None = None,
    conflict_ids: set[int] | None = None,
    scope: str = "own",
) -> dict[int, list[dict[str, Any]]]:
    """按目标表与 ID 集合分批查询 `Citations`。"""
    uniq = sorted({int(x) for x in ids if isinstance(x, int) and not isinstance(x, bool)})
    if not uniq:
        return {}
    cset = conflict_ids or set()
    out: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for i in range(0, len(uniq), 400):
        part = uniq[i : i + 400]
        ph = ",".join("?" for _ in part)
        for row in conn.execute(
            f"SELECT id, target_table, target_id, dict_entry_id, citation, quotation, source_doc_id "
            f"FROM Citations WHERE target_table = ? AND target_id IN ({ph}) ORDER BY id",
            [target_table, *part],
        ):
            tid = int(row["target_id"])
            out[tid].append(
                format_v3_citation(
                    row,
                    dict_meta_by_id=dict_meta_by_id,
                    conflict_flag=tid in cset,
                    scope=scope,
                )
            )
    return out


def fetch_v3_duty_assignments(
    conn: sqlite3.Connection,
    owner_ids: Iterable[int] | None = None,
    *,
    action: str | None = None,
    require_event: bool = False,
    order_by_time: bool = True,
) -> list[sqlite3.Row]:
    """统一查询 `DutyAssignments JOIN Duties JOIN Entities JOIN TimeExpressions`。"""
    clauses: list[str] = []
    params: list[Any] = []
    if owner_ids is not None:
        uniq = sorted({int(x) for x in owner_ids if isinstance(x, int) and not isinstance(x, bool)})
        if not uniq:
            return []
        ph = ",".join("?" for _ in uniq)
        clauses.append(f"da.entity_id IN ({ph})")
        params.extend(uniq)
    if action is not None:
        clauses.append("da.action = ?")
        params.append(action)
    if require_event:
        clauses.append("da.event_id IS NOT NULL")
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    order_sql = (
        "ORDER BY COALESCE(da.is_shared, 0) ASC, COALESCE(te.sort_order, 999999999) ASC, da.id ASC"
        if order_by_time
        else "ORDER BY da.id ASC"
    )
    return list(
        conn.execute(
            f"""SELECT da.id, da.event_id, da.time_id, da.entity_id, da.duty_id, da.action,
                       COALESCE(da.is_shared, 0) AS is_shared,
                       COALESCE(da.scope_note, '') AS scope_note,
                       COALESCE(da.summary, '') AS summary,
                       d.canonical_name AS duty_name,
                       COALESCE(d.category, '') AS duty_category,
                       e.title AS owner_name,
                       e.type AS owner_type,
                       te.raw_time, te.time_type, te.year_start, te.year_end,
                       te.month, te.day, te.is_leap_month, te.sort_order
                FROM DutyAssignments da
                JOIN Duties d ON d.id = da.duty_id
                JOIN Entities e ON e.id = da.entity_id
                JOIN TimeExpressions te ON te.id = da.time_id
                {where_sql}
                {order_sql}""",
            params,
        )
    )


def fetch_v3_atomic_ops(
    conn: sqlite3.Connection,
    *,
    state_ids: Iterable[int] | None = None,
    relation_ids: Iterable[int] | None = None,
    da_ids: Iterable[int] | None = None,
    event_ids: Iterable[int] | None = None,
) -> tuple[
    list[dict[str, Any]],
    dict[int, list[dict[str, Any]]],
    dict[int, list[dict[str, Any]]],
    dict[int, list[dict[str, Any]]],
    dict[int, list[dict[str, Any]]],
]:
    """查询 `AtomicOperations`（传入任一 ID 集合时按索引精确过滤，否则读取全表）。"""
    scoped = any(x is not None for x in (state_ids, relation_ids, da_ids, event_ids))
    rows: dict[int, sqlite3.Row] = {}
    cols = (
        "id, event_id, state_id, relation_id, duty_assignment_id, duty_evolution_id, "
        "axis, op, edge_kind, subtype_code, subtype_label, "
        "source_ids_json, target_ids_json, payload_json"
    )
    if not scoped:
        for r in conn.execute(f"SELECT {cols} FROM AtomicOperations ORDER BY id"):
            rows[int(r["id"])] = r
    else:
        for col, id_iter in (
            ("state_id", state_ids),
            ("relation_id", relation_ids),
            ("duty_assignment_id", da_ids),
            ("event_id", event_ids),
        ):
            if id_iter is None:
                continue
            uniq = sorted({int(x) for x in id_iter if isinstance(x, int) and not isinstance(x, bool)})
            for i in range(0, len(uniq), 400):
                part = uniq[i : i + 400]
                ph = ",".join("?" for _ in part)
                for r in conn.execute(
                    f"SELECT {cols} FROM AtomicOperations WHERE {col} IN ({ph}) ORDER BY id",
                    part,
                ):
                    rows[int(r["id"])] = r

    all_ops: list[dict[str, Any]] = []
    by_rel: dict[int, list[dict[str, Any]]] = defaultdict(list)
    by_state: dict[int, list[dict[str, Any]]] = defaultdict(list)
    by_da: dict[int, list[dict[str, Any]]] = defaultdict(list)
    by_ev: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for aid in sorted(rows):
        r = rows[aid]
        op = {
            "id": aid,
            "eventId": int(r["event_id"]),
            "timepointId": int(r["state_id"]) if r["state_id"] is not None else None,
            "stateId": int(r["state_id"]) if r["state_id"] is not None else None,
            "relationId": int(r["relation_id"]) if r["relation_id"] is not None else None,
            "dutyAssignmentId": int(r["duty_assignment_id"]) if r["duty_assignment_id"] is not None else None,
            "dutyEvolutionId": int(r["duty_evolution_id"]) if r["duty_evolution_id"] is not None else None,
            "axis": r["axis"],
            "op": r["op"],
            "edgeKind": r["edge_kind"],
            "subtypeCode": int(r["subtype_code"]) if r["subtype_code"] is not None else None,
            "subtypeLabel": r["subtype_label"] or "",
            "sourceIds": json.loads(r["source_ids_json"] or "[]"),
            "targetIds": json.loads(r["target_ids_json"] or "[]"),
            "payload": json.loads(r["payload_json"] or "{}"),
        }
        all_ops.append(op)
        if op["relationId"] is not None:
            by_rel[op["relationId"]].append(op)
        if op["stateId"] is not None:
            by_state[op["stateId"]].append(op)
        if op["dutyAssignmentId"] is not None:
            by_da[op["dutyAssignmentId"]].append(op)
        by_ev[op["eventId"]].append(op)
    return all_ops, by_rel, by_state, by_da, by_ev


def fetch_entity_titles(conn: sqlite3.Connection, entity_ids: Iterable[int]) -> dict[int, str]:
    """按实体 ID 集合查询标题（避免整表加载 Entities）。"""
    uniq = sorted({int(x) for x in entity_ids if isinstance(x, int) and not isinstance(x, bool)})
    if not uniq:
        return {}
    out: dict[int, str] = {}
    for i in range(0, len(uniq), 400):
        part = uniq[i : i + 400]
        ph = ",".join("?" for _ in part)
        for eid, title in conn.execute(f"SELECT id, title FROM Entities WHERE id IN ({ph})", part):
            out[int(eid)] = str(title or "")
    return out


def duty_owner_ids_for_entity(
    conn: sqlite3.Connection,
    entity_id: int,
    rel_rows: list[sqlite3.Row] | None = None,
) -> list[int]:
    """共享逻辑：返回机构自身 ID 及与其存在 `编制隶属` 关系的附属官职 ID 列表。"""
    if rel_rows is None:
        rows = conn.execute(
            """SELECT r.subject_entity_id, r.object_entity_id, r.relation_type, e2.type AS o_type
               FROM Relations r
               JOIN Entities e2 ON e2.id = r.object_entity_id
               WHERE r.subject_entity_id = ? AND r.relation_type = ?""",
            (int(entity_id), RelationType.STAFFING),
        ).fetchall()
    else:
        rows = rel_rows
    attached_office_ids = sorted({
        int(r["object_entity_id"])
        for r in rows
        if int(r["subject_entity_id"]) == int(entity_id)
        and str(r["relation_type"]) == RelationType.STAFFING
        and str(r["o_type"]) == "官职"
    })
    return [int(entity_id), *attached_office_ids]


def build_v3_duty_transfers(
    conn: sqlite3.Connection,
    times_by_id: dict[int, dict[str, Any]],
    entities_by_id: dict[int, dict[str, Any]],
    canonical_map: dict[int, int],
    state_by_ev_entity: dict[tuple[int, int], int],
    ops_by_ev: dict[int, list[dict[str, Any]]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """由 V3 `DutyAssignments` + 已编译 `AtomicOperations` 构建动态职事移交/共掌边（稳定 `DT:` 键）。"""
    rows = fetch_v3_duty_assignments(conn, require_event=True, order_by_time=False)
    by_ev_duty: dict[tuple[int, int], list[sqlite3.Row]] = defaultdict(list)
    for r in rows:
        by_ev_duty[(int(r["event_id"]), int(r["duty_id"]))].append(r)

    evo_edges: list[dict[str, Any]] = []
    change_rels: list[dict[str, Any]] = []
    tl_rels: list[dict[str, Any]] = []

    for (ev_id, duty_id), grp in sorted(by_ev_duty.items()):
        by_ent: dict[int, sqlite3.Row] = {}
        for r in grp:
            eid = canonical_map.get(int(r["entity_id"]), int(r["entity_id"]))
            by_ent.setdefault(eid, r)
        if len(by_ent) < 2:
            continue

        is_shared = any(int(r["is_shared"] or 0) == 1 for r in grp)
        duty_name = str(grp[0]["duty_name"] or "")
        duty_cat = str(grp[0]["duty_category"] or "")
        # 优先采用已编译原子操作（#15/#17）分类，避免重复按第一个实体类型猜测
        ev_duty_ops = [
            op for op in (ops_by_ev.get(ev_id, []) if ops_by_ev else [])
            if op.get("edgeKind") == "E_D" and duty_id in (op.get("targetIds") or [])
        ]
        compiled_code = next(
            (int(op["subtypeCode"]) for op in ev_duty_ops if op.get("subtypeCode") in (15, 17)),
            None,
        )
        if compiled_code is not None:
            is_office = compiled_code == 17
            subtype_code = compiled_code
        else:
            is_office = all(entities_by_id.get(eid, {}).get("type") == "官职" for eid in by_ent)
            subtype_code = 17 if is_office else 15

        if is_shared:
            subtype_label = "官职同期共掌" if is_office else "机构同期共掌"
            sub_variant = "17b_shared" if is_office else "15b_shared"
        else:
            subtype_label = "官职职事移交" if is_office else "机构职事移交"
            sub_variant = "17a_transfer" if is_office else "15a_transfer"

        pairs: list[tuple[sqlite3.Row, sqlite3.Row]] = []
        if is_shared:
            ordered = sorted(by_ent.values(), key=lambda r: int(r["id"]))
            for i in range(len(ordered) - 1):
                for j in range(i + 1, len(ordered)):
                    pairs.append((ordered[i], ordered[j]))
        else:
            givers = sorted((r for r in by_ent.values() if r["action"] == "revoke"), key=lambda r: int(r["id"]))
            receivers = sorted((r for r in by_ent.values() if r["action"] == "assign"), key=lambda r: int(r["id"]))
            for g in givers:
                for rc in receivers:
                    if canonical_map.get(int(g["entity_id"]), int(g["entity_id"])) != canonical_map.get(int(rc["entity_id"]), int(rc["entity_id"])):
                        pairs.append((g, rc))

        for src_r, tgt_r in pairs:
            src_da_id = int(src_r["id"])
            tgt_da_id = int(tgt_r["id"])
            dt_id = make_duty_transfer_id(ev_id, duty_id, src_da_id, tgt_da_id)
            s_eid = canonical_map.get(int(src_r["entity_id"]), int(src_r["entity_id"]))
            t_eid = canonical_map.get(int(tgt_r["entity_id"]), int(tgt_r["entity_id"]))
            t_id = src_r["time_id"]
            t_obj = times_by_id.get(int(t_id), {}) if t_id is not None else {}
            ys = t_obj.get("year_start")
            periods = (
                [{
                    "start": int(ys),
                    "end": int(t_obj["year_end"] if t_obj.get("year_end") is not None else ys),
                    "time_type": t_obj["time_type"],
                    "month": t_obj.get("month"),
                    "day": t_obj.get("day"),
                    "is_leap_month": bool(t_obj.get("is_leap_month")),
                }]
                if ys is not None
                else []
            )
            sub_st = state_by_ev_entity.get((ev_id, s_eid))
            obj_st = state_by_ev_entity.get((ev_id, t_eid))
            matched_op_ids = [
                int(op["id"]) for op in ev_duty_ops
                if op.get("dutyAssignmentId") in (src_da_id, tgt_da_id)
            ] or [int(op["id"]) for op in ev_duty_ops]

            evo_edges.append({
                "id": dt_id,
                "source": s_eid,
                "target": t_eid,
                "periods": periods,
                "states": [{
                    "id": dt_id,
                    "event_id": ev_id,
                    "time_id": int(src_r["time_id"]),
                    "time": t_obj,
                    "edge_action": "evolve",
                    "subject_timepoint_id": sub_st,
                    "object_timepoint_id": obj_st,
                    "change_type": subtype_label,
                    "subtype_code": subtype_code,
                    "subtype_label": subtype_label,
                    "relation_subtype": RelationType.DUTY_TRANSFER,
                    "is_shared": is_shared,
                    "sub_variant": sub_variant,
                    "duty_id": duty_id,
                    "duty_name": duty_name,
                    "duty_category": duty_cat,
                    "source_da_id": src_da_id,
                    "target_da_id": tgt_da_id,
                    "atomicOpIds": matched_op_ids,
                }],
            })
            change_rels.append({
                "id": dt_id,
                "event_id": ev_id,
                "source": s_eid,
                "target": t_eid,
                "source_timepoint_id": sub_st,
                "target_timepoint_id": obj_st,
                "time": t_obj,
                "relation_type": RelationType.DUTY_TRANSFER,
                "relation_subtype": RelationType.DUTY_TRANSFER,
                "change_group": "职责与职掌变化",
                "change_type": subtype_label,
                "change_review_status": "auto_v3",
                "subtype_code": subtype_code,
                "subtype_label": subtype_label,
                "is_shared": is_shared,
                "sub_variant": sub_variant,
                "duty_id": duty_id,
                "duty_name": duty_name,
                "source_da_id": src_da_id,
                "target_da_id": tgt_da_id,
                "atomicOpIds": matched_op_ids,
            })
            tl_rels.append({
                "id": dt_id,
                "event_id": ev_id,
                "subject_id": sub_st,
                "object_id": obj_st,
                "subject_entity_id": s_eid,
                "object_entity_id": t_eid,
                "time": t_obj,
                "relation_type": RelationType.DUTY_TRANSFER,
                "relation_subtype": RelationType.DUTY_TRANSFER,
                "edge_action": "evolve",
                "axis": "C",
                "op": "Assign" if is_shared else "Revoke",
                "edge_kind": "E_D",
                "subtype_code": subtype_code,
                "subtype_label": subtype_label,
                "is_shared": is_shared,
                "sub_variant": sub_variant,
                "duty_id": duty_id,
                "duty_name": duty_name,
                "source_da_id": src_da_id,
                "target_da_id": tgt_da_id,
                "atomicOpIds": matched_op_ids,
                "change_group": "职责与职掌变化",
                "change_type": subtype_label,
                "change_review_status": "auto_v3",
            })

    return evo_edges, change_rels, tl_rels
