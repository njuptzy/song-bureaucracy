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
from v3_payload_builder import (
    _build_v3_duty_transfers,
    _cite_dict,
    _read_v3_atomic_ops,
    _time_dict,
)


def read_v3_evolution_evidence(con: sqlite3.Connection, request: dict[str, Any]) -> dict[str, Any]:
    orgs = [int(x) for x in request.get("orgs") or []]
    officials = [int(x) for x in request.get("officials") or []]
    org_set = set(orgs)
    official_set = set(officials)
    visible = {int(x) for x in request.get("visibleRelations") or [] if isinstance(x, int) or (isinstance(x, str) and x.isdigit())}
    linked_ids = {int(x) for x in request.get("links") or [] if isinstance(x, int) or (isinstance(x, str) and x.isdigit())}

    times_by_id = {
        int(r["id"]): _time_dict(r)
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

    all_ops, ops_by_rel, ops_by_state, ops_by_ev = _read_v3_atomic_ops(con)

    # 1. EntityStates for orgs + officials -> point_by_id
    target_eids = sorted(org_set | official_set)
    point_by_id: dict[int, dict[str, Any]] = {}
    state_by_ev_entity: dict[tuple[int, int], int] = {}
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
                state_by_ev_entity.setdefault((ev_id, eid), st_id)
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

    # 2. Relations relevant to orgs/links/visible
    relations: dict[int, dict[str, Any]] = {}
    rel_rows = list(
        con.execute(
            """SELECT id, event_id, time_id, subject_entity_id, object_entity_id,
                      relation_type, edge_action, evolve_kind, control_mode,
                      staff_role, quota_min, quota_max, quota_text, quota_scope, summary
               FROM Relations ORDER BY id"""
        )
    )
    for r in rel_rows:
        rid = int(r["id"])
        s_eid = int(r["subject_entity_id"])
        o_eid = int(r["object_entity_id"])
        rtype = str(r["relation_type"])
        want = (
            rid in linked_ids
            or (rtype == "上下级机构" and o_eid in org_set)
            or (rtype == "编制隶属" and s_eid in org_set and o_eid in official_set)
            or (rtype in ("前后演变", "兼管") and (s_eid in org_set or o_eid in org_set))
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

    # 3. Dynamic duty transfers directly from DutyAssignments
    _, duty_change_rels, _ = _build_v3_duty_transfers(
        con, times_by_id, ent_by_id, canonical_map, state_by_ev_entity
    )
    for tr in duty_change_rels:
        tid = int(tr["id"])
        if visible and tid not in visible and tid not in linked_ids:
            continue
        if tr["source"] not in org_set and tr["target"] not in org_set:
            continue
        ev_id = tr["event_id"]
        tr_ops = [
            op for op in ops_by_ev.get(ev_id, [])
            if op.get("edgeKind") == "E_D" and tr["duty_id"] in (op.get("targetIds") or [])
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
            "relation_type": "职掌·移交",
            "relation_subtype": "职掌·移交",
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

    # 5. Citations on EntityStates ('T'), Relations ('R'), DutyAssignments ('DA'), Events ('V')
    citations: dict[str, list[dict[str, Any]]] = {}

    def fetch_cites(table: str, ids: list[int]) -> dict[int, list[dict[str, Any]]]:
        out: dict[int, list[dict[str, Any]]] = defaultdict(list)
        uniq = sorted({int(x) for x in ids if isinstance(x, int)})
        for i in range(0, len(uniq), 400):
            part = uniq[i : i + 400]
            ph = ",".join("?" for _ in part)
            for row in con.execute(
                f"SELECT id, target_table, target_id, dict_entry_id, citation, quotation, source_doc_id "
                f"FROM Citations WHERE target_table = ? AND target_id IN ({ph}) ORDER BY id",
                [table, *part],
            ):
                out[int(row["target_id"])].append(_cite_dict(row))
        return out

    st_cites = fetch_cites("EntityStates", list(point_by_id.keys()))
    for tid, cl in st_cites.items():
        citations[f"T{tid}"] = cl

    real_rids = [rid for rid in relations if rid < 9_000_000]
    rel_cites = fetch_cites("Relations", real_rids)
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
    da_cites = fetch_cites("DutyAssignments", da_ids)

    ev_ids_needed = sorted({
        int(x)
        for x in [
            *(p.get("event_id") for p in point_by_id.values()),
            *(r.get("event_id") for r in relations.values()),
            *(op.get("eventId") for op in selected_ops),
        ]
        if x is not None
    })
    ev_cites = fetch_cites("Events", ev_ids_needed)

    for tid, pt in point_by_id.items():
        if f"T{tid}" not in citations and pt.get("event_id") in ev_cites:
            citations[f"T{tid}"] = list(ev_cites[pt["event_id"]])
    for rid, rel in relations.items():
        if rid >= 9_000_000:
            merged: dict[int, dict[str, Any]] = {}
            for da_id in (rel.get("source_da_id"), rel.get("target_da_id")):
                for c in da_cites.get(da_id, []):
                    merged[c["id"]] = c
            if not merged and rel.get("event_id") in ev_cites:
                for c in ev_cites[rel["event_id"]]:
                    merged[c["id"]] = c
            if merged:
                citations[f"R{rid}"] = list(merged.values())
        elif f"R{rid}" not in citations and rel.get("event_id") in ev_cites:
            citations[f"R{rid}"] = list(ev_cites[rel["event_id"]])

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

    # 6. Static & attested org duties directly from DutyAssignments + Duties + TimeExpressions
    duty_names = {
        int(r["id"]): str(r["canonical_name"])
        for r in con.execute("SELECT id, canonical_name FROM Duties")
    }
    org_duties: dict[str, list[dict[str, Any]]] = {}
    if orgs:
        ph = ",".join("?" for _ in orgs)
        raw_od_rows = list(con.execute(
            f"""SELECT da.id, da.event_id, da.entity_id, da.duty_id, d.canonical_name, COALESCE(d.category, '') AS cat,
                       COALESCE(da.is_shared, 0) AS is_shared, COALESCE(da.scope_note, '') AS scope_note,
                       COALESCE(da.summary, '') AS summary,
                       te.raw_time, te.year_start, te.year_end, te.month, te.time_type
                FROM DutyAssignments da
                JOIN Duties d ON d.id = da.duty_id
                JOIN TimeExpressions te ON te.id = da.time_id
                WHERE da.entity_id IN ({ph}) AND da.action = 'attest'
                ORDER BY COALESCE(da.is_shared, 0) ASC, COALESCE(te.sort_order, 0) ASC, da.id ASC""",
            orgs,
        ))
        extra_da_ids = sorted({int(r["id"]) for r in raw_od_rows if int(r["id"]) not in da_cites})
        if extra_da_ids:
            da_cites.update(fetch_cites("DutyAssignments", extra_da_ids))
        extra_ev_ids = sorted({
            int(r["event_id"])
            for r in raw_od_rows
            if r["event_id"] is not None and int(r["event_id"]) not in ev_cites
        })
        if extra_ev_ids:
            ev_cites.update(fetch_cites("Events", extra_ev_ids))
        seen_od: set[tuple[int, str]] = set()
        for r in raw_od_rows:
            label = str(r["canonical_name"] or "").strip()
            if not label:
                continue
            eid = int(r["entity_id"])
            k = (eid, label)
            if k in seen_od:
                continue
            seen_od.add(k)
            da_id = int(r["id"])
            ev_id = int(r["event_id"]) if r["event_id"] is not None else None
            c_list = list(da_cites.get(da_id) or (ev_cites.get(ev_id) if ev_id is not None else None) or [])
            if c_list:
                citations[f"DA{da_id}"] = c_list
            org_duties.setdefault(str(eid), []).append({
                "dutyId": int(r["duty_id"]),
                "dutyAssignmentId": da_id,
                "eventId": ev_id,
                "label": label,
                "category": r["cat"],
                "isShared": bool(r["is_shared"]),
                "scopeNote": r["scope_note"],
                "summary": r["summary"],
                "timepointId": None,
                "rawTime": r["raw_time"],
                "timeType": str(r["time_type"] or ""),
                "yearStart": int(r["year_start"]) if r["year_start"] is not None else None,
                "yearEnd": int(r["year_end"]) if r["year_end"] is not None else None,
                "citations": c_list,
            })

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
        "relations": sorted(relations.values(), key=lambda r: r["id"]),
        "citations": citations,
        "buildRecords": {},
        "dataConflicts": data_conflicts,
    }
