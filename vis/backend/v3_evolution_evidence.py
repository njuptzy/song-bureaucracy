"""Pure V3 read-only evolution evidence loader for `build_evolution_semantics.mjs`.

Reads V3 decoupled tables (`TimeExpressions`, `Entities`, `Events`, `EntityStates`,
`Relations`, `Duties`, `DutyAssignments`, `DutyEvolutions`, `AtomicOperations`,
`Citations`, `DataConflicts`) natively with zero V1/V2 coupling.
"""

from __future__ import annotations

from collections import defaultdict
import json
import sqlite3
from typing import Any

from evolution_atomic import (
    derive_relation_classification,
    derive_timepoint_classification,
    format_v2_quota,
)
from v3_queries import (
    build_v3_duty_transfers,
    fetch_v3_atomic_ops,
    fetch_v3_citations,
    fetch_v3_duty_assignments,
    format_relation_key,
    is_duty_transfer_id,
    is_real_relation_id,
    time_dict,
)
from v3_schema import RelationType


def _parse_req_rel_id(x: Any) -> int | str | None:
    if isinstance(x, bool) or x is None:
        return None
    if isinstance(x, int):
        return x
    s = str(x).strip()
    if not s:
        return None
    if is_duty_transfer_id(s):
        return s
    if s.isdigit():
        return int(s)
    return None


def read_v3_evolution_evidence(con: sqlite3.Connection, request: dict[str, Any]) -> dict[str, Any]:
    orgs = [int(x) for x in request.get("orgs") or []]
    officials = [int(x) for x in request.get("officials") or []]
    org_set = set(orgs)
    official_set = set(officials)
    visible = {rid for x in request.get("visibleRelations") or [] if (rid := _parse_req_rel_id(x)) is not None}
    linked_ids = {rid for x in request.get("links") or [] if (rid := _parse_req_rel_id(x)) is not None}

    times_by_id = {
        int(r["id"]): time_dict(r)
        for r in con.execute("SELECT * FROM TimeExpressions ORDER BY id")
    }
    events_by_id = {
        int(r["id"]): {
            "id": int(r["id"]),
            "time_id": int(r["time_id"]),
            "time": times_by_id[int(r["time_id"])],
            "summary": r["summary"] or "",
        }
        for r in con.execute("SELECT id, time_id, summary FROM Events ORDER BY id")
    }

    ent_by_id = {
        int(r["id"]): dict(r)
        for r in con.execute(
            "SELECT id, title, type, canonical_entity_id, inst_category, source_entry_id FROM Entities ORDER BY id"
        )
    }
    canonical_map = {eid: eid for eid in ent_by_id}

    all_ops, ops_by_rel, ops_by_state, ops_by_da, ops_by_ev = fetch_v3_atomic_ops(con)

    # 1. EntityStates for orgs + officials -> point_by_id
    target_eids = sorted(org_set | official_set)
    point_by_id: dict[int, dict[str, Any]] = {}
    states_by_ev_entity: dict[tuple[int, int], list[int]] = defaultdict(list)
    if target_eids:
        ph = ",".join("?" for _ in target_eids)
        for r in con.execute(
            f"""SELECT id, entity_id, time_id, event_id, summary, lifecycle_effect,
                       duty_state, office_role, personnel_track, grade, appointment_note
                FROM EntityStates
                WHERE entity_id IN ({ph})
                ORDER BY id""",
            target_eids,
        ):
            st_id = int(r["id"])
            eid = int(r["entity_id"])
            ev_id = int(r["event_id"]) if r["event_id"] is not None else None
            t_obj = times_by_id[int(r["time_id"])]
            if ev_id is not None:
                states_by_ev_entity[(ev_id, eid)].append(st_id)
            erow = ent_by_id.get(eid) or {}
            st_ops = ops_by_state.get(st_id, [])
            ev_type, cg, ct, rev_status = derive_timepoint_classification(st_ops, r["lifecycle_effect"])
            office_role = r["office_role"] or ""
            point_by_id[st_id] = {
                "id": st_id,
                "entity_id": eid,
                "event_id": ev_id,
                "time": t_obj["raw_time"],
                "raw_time": t_obj["raw_time"],
                "event": r["summary"] or (events_by_id[ev_id]["summary"] if ev_id in events_by_id else ""),
                "event_type": ev_type,
                "lifecycle_effect": r["lifecycle_effect"],
                "attr_category": erow.get("inst_category") or "",
                "attr_officer_type": office_role,
                "attr_grade": r["grade"] or "",
                "attr_nature": office_role,
                "attr_system": r["personnel_track"] or "",
                "duty_state": r["duty_state"] or "",
                "change_group": cg,
                "change_type": ct,
                "change_review_status": rev_status,
            }

    # 仅在 (event_id, entity_id) 唯一对应单个 EntityState 时才绑定，避免同事件多状态误绑
    state_by_ev_entity: dict[tuple[int, int], int] = {
        key: sids[0] for key, sids in states_by_ev_entity.items() if len(sids) == 1
    }

    # 2. Relations relevant to orgs/links/visible (using WHERE filter when scoped)
    relations: dict[int | str, dict[str, Any]] = {}
    linked_int_ids = sorted(x for x in linked_ids if is_real_relation_id(x))
    if target_eids or linked_int_ids:
        rel_clauses: list[str] = []
        rel_params: list[Any] = []
        if target_eids:
            ph = ",".join("?" for _ in target_eids)
            rel_clauses.append(f"subject_entity_id IN ({ph}) OR object_entity_id IN ({ph})")
            rel_params.extend(target_eids)
            rel_params.extend(target_eids)
        if linked_int_ids:
            ph = ",".join("?" for _ in linked_int_ids)
            rel_clauses.append(f"id IN ({ph})")
            rel_params.extend(linked_int_ids)
        rel_rows = list(
            con.execute(
                f"""SELECT id, event_id, time_id, subject_entity_id, object_entity_id,
                           relation_type, edge_action, evolve_kind, control_mode,
                           staff_role, quota_min, quota_max, quota_text, quota_scope, summary
                    FROM Relations
                    WHERE {' OR '.join(rel_clauses)}
                    ORDER BY id""",
                rel_params,
            )
        )
    else:
        rel_rows = []
    for r in rel_rows:
        rid = int(r["id"])
        s_eid = int(r["subject_entity_id"])
        o_eid = int(r["object_entity_id"])
        rtype = str(r["relation_type"])
        want = (
            rid in linked_ids
            or (rtype == RelationType.HIERARCHY and o_eid in org_set)
            or (rtype == RelationType.STAFFING and s_eid in org_set and o_eid in official_set)
            or (rtype in (RelationType.EVOLUTION, RelationType.CONCURRENT_CONTROL, RelationType.OFFICE_CONCURRENT) and (s_eid in org_set or o_eid in org_set))
        )
        if not want:
            continue
        if visible and rid not in visible:
            continue
        ev_id = int(r["event_id"]) if r["event_id"] is not None else None
        t_obj = times_by_id[int(r["time_id"])]
        matched_ops = ops_by_rel.get(rid, [])
        r_sub, sc, cg, ct, rev_status = derive_relation_classification(rtype, matched_ops)
        staff_quota, quantity_kind = format_v2_quota(r["quota_min"], r["quota_max"], r["quota_text"])
        first_lbl = next((o.get("subtypeLabel") for o in matched_ops if o.get("subtypeLabel")), "")
        sub_st = state_by_ev_entity.get((ev_id, s_eid)) if ev_id is not None else None
        obj_st = state_by_ev_entity.get((ev_id, o_eid)) if ev_id is not None else None
        relations[rid] = {
            "id": rid,
            "event_id": ev_id,
            "subject_id": sub_st,
            "object_id": obj_st,
            "subject_entity_id": s_eid,
            "object_entity_id": o_eid,
            "time": t_obj,
            "summary": r["summary"] or "",
            "relation_type": rtype,
            "relation_subtype": r_sub,
            "edge_action": r["edge_action"],
            "evolve_kind": r["evolve_kind"],
            "control_mode": r["control_mode"],
            "staff_quota": staff_quota,
            "staff_type": r["staff_role"] or "",
            "staff_role": r["staff_role"],
            "quota_text": r["quota_text"],
            "quantity_kind": quantity_kind,
            "subtype_code": sc,
            "subtype_label": first_lbl,
            "change_group": cg,
            "change_type": ct,
            "change_review_status": rev_status,
            "atomic_operations": matched_ops,
        }

    # 3. Dynamic duty transfers directly from DutyAssignments + AtomicOperations (stable DT: keys)
    _, duty_change_rels, _ = build_v3_duty_transfers(
        con, times_by_id, ent_by_id, canonical_map, state_by_ev_entity, ops_by_ev
    )
    for tr in duty_change_rels:
        tid = tr["id"]
        if visible and tid not in visible and tid not in linked_ids:
            continue
        if tr["source"] not in org_set and tr["target"] not in org_set:
            continue
        ev_id = tr["event_id"]
        tr_op_ids = set(tr.get("atomicOpIds") or [])
        tr_ops = [
            op for op in ops_by_ev.get(ev_id, [])
            if (tr_op_ids and op["id"] in tr_op_ids)
            or (not tr_op_ids and op.get("edgeKind") == "E_D" and tr["duty_id"] in (op.get("targetIds") or []))
        ]
        relations[tid] = {
            "id": tid,
            "event_id": ev_id,
            "subject_id": tr["source_timepoint_id"],
            "object_id": tr["target_timepoint_id"],
            "subject_entity_id": tr["source"],
            "object_entity_id": tr["target"],
            "time": tr["time"],
            "summary": f"{tr['subtype_label']}：{tr['duty_name']}",
            "relation_type": RelationType.DUTY_TRANSFER,
            "relation_subtype": RelationType.DUTY_TRANSFER,
            "edge_action": "evolve",
            "change_group": "职责与职掌变化",
            "change_type": tr["subtype_label"],
            "change_review_status": "auto_v3",
            "subtype_code": tr["subtype_code"],
            "subtype_label": tr["subtype_label"],
            "is_shared": tr["is_shared"],
            "sub_variant": tr["sub_variant"],
            "duty_id": tr["duty_id"],
            "duty_name": tr["duty_name"],
            "source_da_id": tr["source_da_id"],
            "target_da_id": tr["target_da_id"],
            "atomicOpIds": [int(op["id"]) for op in tr_ops],
            "staff_quota": None,
            "staff_type": "",
            "atomic_operations": tr_ops,
        }

    # 4. Selected AtomicOperations with explicit Event time attached
    rel_ids_set = set(relations.keys())
    selected_ops: list[dict[str, Any]] = []
    for op in all_ops:
        if op["relationId"] is not None and visible and op["relationId"] not in visible:
            continue
        participants = set(op.get("sourceIds") or []) | set(op.get("targetIds") or [])
        touches_scope = (
            (op["stateId"] in point_by_id)
            or (op["relationId"] in rel_ids_set)
            or bool(participants & (org_set | official_set))
        )
        if not touches_scope:
            continue
        ev_info = events_by_id.get(op["eventId"])
        op_copy = dict(op)
        if ev_info:
            op_copy["time"] = ev_info["time"]
        selected_ops.append(op_copy)

    # 5. Citations on EntityStates ('T'), Relations ('R'), DutyAssignments ('DA'), Events ('V', marked scope='event')
    citations: dict[str, list[dict[str, Any]]] = {}

    st_cites = fetch_v3_citations(con, "EntityStates", list(point_by_id.keys()), scope="own")
    for tid, cl in st_cites.items():
        citations[f"T{tid}"] = cl

    real_rids = [rid for rid in relations if is_real_relation_id(rid)]
    rel_cites = fetch_v3_citations(con, "Relations", real_rids, scope="own")
    for rid, cl in rel_cites.items():
        citations[f"R{rid}"] = cl

    da_ids = sorted({
        int(x)
        for r in relations.values()
        for x in (r.get("source_da_id"), r.get("target_da_id"))
        if x is not None
    } | {
        int(op["dutyAssignmentId"])
        for op in selected_ops
        if op.get("dutyAssignmentId") is not None
    })
    da_cites = fetch_v3_citations(con, "DutyAssignments", da_ids, scope="own")

    ev_ids_needed = sorted({
        int(x)
        for x in [
            *(p.get("event_id") for p in point_by_id.values()),
            *(r.get("event_id") for r in relations.values()),
            *(op.get("eventId") for op in selected_ops),
        ]
        if x is not None
    })
    ev_cites = fetch_v3_citations(con, "Events", ev_ids_needed, scope="event")

    for tid, pt in point_by_id.items():
        if f"T{tid}" not in citations and pt.get("event_id") in ev_cites:
            citations[f"T{tid}"] = list(ev_cites[pt["event_id"]])
    for rid, rel in relations.items():
        rkey = format_relation_key(rid)
        if is_duty_transfer_id(rid):
            merged: dict[int, dict[str, Any]] = {}
            for da_id in (rel.get("source_da_id"), rel.get("target_da_id")):
                for c in da_cites.get(da_id, []):
                    merged[c["id"]] = c
            if not merged and rel.get("event_id") in ev_cites:
                for c in ev_cites[rel["event_id"]]:
                    merged[c["id"]] = c
            if merged:
                citations[rkey] = list(merged.values())
        elif rkey not in citations and rel.get("event_id") in ev_cites:
            citations[rkey] = list(ev_cites[rel["event_id"]])

    for op in selected_ops:
        c_list: list[dict[str, Any]] = []
        if op.get("dutyAssignmentId") in da_cites:
            c_list = list(da_cites[op["dutyAssignmentId"]])
        elif op.get("relationId") in rel_cites:
            c_list = list(rel_cites[op["relationId"]])
        elif op.get("stateId") in st_cites:
            c_list = list(st_cites[op["stateId"]])
        elif op.get("eventId") in ev_cites:
            c_list = list(ev_cites[op["eventId"]])
        op["citations"] = c_list

    # 6. Static & attested org duties (保留同一 label 的全部 dutyAssignmentIds 与合并引文)
    duty_names = {
        int(r["id"]): str(r["canonical_name"])
        for r in con.execute("SELECT id, canonical_name FROM Duties")
    }
    org_duties: dict[str, list[dict[str, Any]]] = {}
    if orgs:
        raw_od_rows = fetch_v3_duty_assignments(con, orgs, action="attest", order_by_time=True)
        extra_da_ids = sorted({int(r["id"]) for r in raw_od_rows if int(r["id"]) not in da_cites})
        if extra_da_ids:
            da_cites.update(fetch_v3_citations(con, "DutyAssignments", extra_da_ids, scope="own"))
        extra_ev_ids = sorted({
            int(r["event_id"])
            for r in raw_od_rows
            if r["event_id"] is not None and int(r["event_id"]) not in ev_cites
        })
        if extra_ev_ids:
            ev_cites.update(fetch_v3_citations(con, "Events", extra_ev_ids, scope="event"))
        grouped_od: dict[tuple[int, str], dict[str, Any]] = {}
        for r in raw_od_rows:
            label = str(r["duty_name"] or "").strip()
            if not label:
                continue
            eid = int(r["entity_id"])
            da_id = int(r["id"])
            ev_id = int(r["event_id"]) if r["event_id"] is not None else None
            c_list = list(da_cites.get(da_id) or (ev_cites.get(ev_id) if ev_id is not None else None) or [])
            if c_list:
                citations[f"DA{da_id}"] = c_list
            k = (eid, label)
            if k not in grouped_od:
                entry = {
                    "dutyId": int(r["duty_id"]),
                    "dutyAssignmentId": da_id,
                    "dutyAssignmentIds": [da_id],
                    "eventId": ev_id,
                    "eventIds": [ev_id] if ev_id is not None else [],
                    "label": label,
                    "category": r["duty_category"],
                    "isShared": bool(r["is_shared"]),
                    "scopeNote": r["scope_note"],
                    "summary": r["summary"],
                    "timepointId": None,
                    "rawTime": r["raw_time"],
                    "timeType": str(r["time_type"] or ""),
                    "yearStart": int(r["year_start"]) if r["year_start"] is not None else None,
                    "yearEnd": int(r["year_end"]) if r["year_end"] is not None else None,
                    "month": int(r["month"]) if r["month"] is not None else None,
                    "atomicOpIds": [int(op["id"]) for op in ops_by_da.get(da_id, [])],
                    "citations": list(c_list),
                }
                grouped_od[k] = entry
                org_duties.setdefault(str(eid), []).append(entry)
            else:
                existing = grouped_od[k]
                if da_id not in existing["dutyAssignmentIds"]:
                    existing["dutyAssignmentIds"].append(da_id)
                if ev_id is not None and ev_id not in existing["eventIds"]:
                    existing["eventIds"].append(ev_id)
                for op in ops_by_da.get(da_id, []):
                    if int(op["id"]) not in existing["atomicOpIds"]:
                        existing["atomicOpIds"].append(int(op["id"]))
                seen_cid = {c["id"] for c in existing["citations"]}
                for c in c_list:
                    if c["id"] not in seen_cid:
                        existing["citations"].append(c)
                        seen_cid.add(c["id"])

    # 7. DataConflicts
    data_conflicts: list[dict[str, Any]] = []
    for r in con.execute(
        "SELECT id, entity_id, state_id, relation_id, conflict_type, summary, resolution_status FROM DataConflicts ORDER BY id"
    ):
        eid = int(r["entity_id"]) if r["entity_id"] is not None else None
        rid = int(r["relation_id"]) if r["relation_id"] is not None else None
        if (eid in org_set) or (rid in rel_ids_set):
            data_conflicts.append({
                "id": int(r["id"]),
                "entity_id": eid,
                "timepoint_id": int(r["state_id"]) if r["state_id"] is not None else None,
                "relation_id": rid,
                "conflict_type": str(r["conflict_type"]),
                "summary": str(r["summary"] or ""),
                "resolution_status": str(r["resolution_status"] or "coexist"),
            })

    return {
        "schemaVersion": 3,
        "dutyNames": duty_names,
        "orgDuties": org_duties,
        "unresolvedTransferIds": [],
        "atomicOperations": selected_ops,
        "timepoints": sorted(point_by_id.values(), key=lambda r: r["id"]),
        "relations": sorted(
            relations.values(),
            key=lambda r: (0, int(r["id"])) if isinstance(r["id"], int) and not isinstance(r["id"], bool) else (1, str(r["id"])),
        ),
        "citations": citations,
        "buildRecords": {},
        "dataConflicts": data_conflicts,
    }
