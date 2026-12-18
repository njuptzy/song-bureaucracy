#!/usr/bin/env python3
"""Pure V3 decoupled payload builder for Song Bureaucracy visualization.

Reads ONLY V3 tables (`TimeExpressions`, `Entities`, `EntityAliases`, `Events`,
`EntityStates`, `Relations`, `Duties`, `DutyAssignments`, `DutyEvolutions`,
`AtomicOperations`, `Citations`, `DataConflicts`) with zero V1/V2 shims:
- Relation states carry `time` (from `TimeExpressions`), `edge_action`, `evolve_kind`,
  and `control_mode` directly without fabricating `EntityStates`.
- Dynamic duty transfers (`#15a/#15b/#17`) are derived directly from `DutyAssignments`
  + `TimeExpressions`, never bypassing relational tables to parse untyped JSON.
"""

from __future__ import annotations

from collections import defaultdict
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from dictionary_entries import (  # noqa: E402
    _build_record_sources,
    _dictionary_row_payload,
    _dictionary_source_records,
    _ordered_dictionary_sections,
)
from evolution_atomic import (  # noqa: E402
    derive_relation_classification,
    derive_timepoint_classification,
    format_v2_quota,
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
)

HIERARCHY_RELATION_TYPES = ("上下级机构", "官职上下级")

V3_CITATION_PREFIX = {
    "Entities": "E",
    "EntityStates": "T",
    "Relations": "R",
    "Events": "V",
    "DutyAssignments": "DA",
    "DutyEvolutions": "DE",
    "EntityAliases": "A",
}

SYNTHETIC_DUTY_EDGE_BASE = 9_000_000


def _connect_ro(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{Path(path).resolve()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def _time_dict(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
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


def _period_from_time(t: dict[str, Any]) -> list[dict[str, Any]]:
    ys = t.get("year_start")
    if ys is None:
        return []
    ye = t.get("year_end") if t.get("year_end") is not None else ys
    return [{
        "start": int(ys),
        "end": int(ye),
        "time_type": t["time_type"],
        "month": t.get("month"),
        "day": t.get("day"),
        "is_leap_month": bool(t.get("is_leap_month")),
    }]


def _cite_dict(row: sqlite3.Row) -> dict[str, Any]:
    did = int(row["dict_entry_id"]) if row["dict_entry_id"] is not None else None
    return {
        "id": int(row["id"]),
        "dict_entry_id": did,
        "citation": row["citation"] or "",
        "quotation": row["quotation"] or "",
        "source_doc_id": row["source_doc_id"],
        "note": f"dict_entry_id={did}" if did is not None else "",
    }


def _read_v3_atomic_ops(conn: sqlite3.Connection) -> tuple[
    list[dict[str, Any]],
    dict[int, list[dict[str, Any]]],
    dict[int, list[dict[str, Any]]],
    dict[int, list[dict[str, Any]]],
]:
    all_ops: list[dict[str, Any]] = []
    by_rel: dict[int, list[dict[str, Any]]] = defaultdict(list)
    by_state: dict[int, list[dict[str, Any]]] = defaultdict(list)
    by_ev: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for r in conn.execute(
        """SELECT id, event_id, state_id, relation_id, duty_assignment_id, duty_evolution_id,
                  axis, op, edge_kind, subtype_code, subtype_label,
                  source_ids_json, target_ids_json, payload_json
           FROM AtomicOperations ORDER BY id"""
    ):
        op = {
            "id": int(r["id"]),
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
        by_ev[op["eventId"]].append(op)
    return all_ops, by_rel, by_state, by_ev


def _build_v3_duty_transfers(
    conn: sqlite3.Connection,
    times_by_id: dict[int, dict[str, Any]],
    entities_by_id: dict[int, dict[str, Any]],
    canonical_map: dict[int, int],
    state_by_ev_entity: dict[tuple[int, int], int],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Build dynamic duty transfer & co-duty edges directly from V3 `DutyAssignments` + `TimeExpressions`."""
    rows = conn.execute(
        """SELECT da.id, da.event_id, da.time_id, da.entity_id, da.duty_id,
                  da.action, da.is_shared, da.scope_note, da.summary,
                  d.canonical_name AS duty_name, d.category AS duty_category
           FROM DutyAssignments da
           JOIN Duties d ON d.id = da.duty_id
           WHERE da.event_id IS NOT NULL
           ORDER BY da.id"""
    ).fetchall()

    by_ev_duty: dict[tuple[int, int], list[sqlite3.Row]] = defaultdict(list)
    for r in rows:
        by_ev_duty[(int(r["event_id"]), int(r["duty_id"]))].append(r)

    evo_edges: list[dict[str, Any]] = []
    change_rels: list[dict[str, Any]] = []
    tl_rels: list[dict[str, Any]] = []
    seq = 0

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
        first_eid = next(iter(by_ent))
        is_office = entities_by_id.get(first_eid, {}).get("type") == "官职"
        subtype_code = 17 if is_office else 15
        if is_shared:
            subtype_label = "官职同期共掌" if is_office else "机构同期共掌"
            sub_variant = "17b_shared" if is_office else "15b_shared"
        else:
            subtype_label = "官职职事移交" if is_office else "机构职事移交"
            sub_variant = "17a_transfer" if is_office else "15a_transfer"

        pairs: list[tuple[sqlite3.Row, sqlite3.Row]] = []
        if is_shared:
            ordered = list(by_ent.values())
            for i in range(len(ordered) - 1):
                for j in range(i + 1, len(ordered)):
                    pairs.append((ordered[i], ordered[j]))
        else:
            givers = [r for r in by_ent.values() if r["action"] == "revoke"]
            receivers = [r for r in by_ent.values() if r["action"] == "assign"]
            for g in givers:
                for rc in receivers:
                    if canonical_map.get(int(g["entity_id"]), int(g["entity_id"])) != canonical_map.get(int(rc["entity_id"]), int(rc["entity_id"])):
                        pairs.append((g, rc))

        for src_r, tgt_r in pairs:
            seq += 1
            syn_id = SYNTHETIC_DUTY_EDGE_BASE + seq
            s_eid = canonical_map.get(int(src_r["entity_id"]), int(src_r["entity_id"]))
            t_eid = canonical_map.get(int(tgt_r["entity_id"]), int(tgt_r["entity_id"]))
            t_obj = times_by_id[int(src_r["time_id"])]
            periods = _period_from_time(t_obj)
            sub_st = state_by_ev_entity.get((ev_id, s_eid))
            obj_st = state_by_ev_entity.get((ev_id, t_eid))

            evo_edges.append({
                "id": syn_id,
                "source": s_eid,
                "target": t_eid,
                "periods": periods,
                "states": [{
                    "id": syn_id,
                    "event_id": ev_id,
                    "time": t_obj,
                    "edge_action": "evolve",
                    "subject_timepoint_id": sub_st,
                    "object_timepoint_id": obj_st,
                    "change_type": subtype_label,
                    "subtype_code": subtype_code,
                    "subtype_label": subtype_label,
                    "relation_subtype": "职掌·移交",
                    "is_shared": is_shared,
                    "sub_variant": sub_variant,
                    "duty_id": duty_id,
                    "duty_name": duty_name,
                    "duty_category": duty_cat,
                    "source_da_id": int(src_r["id"]),
                    "target_da_id": int(tgt_r["id"]),
                }],
            })
            change_rels.append({
                "id": syn_id,
                "event_id": ev_id,
                "source": s_eid,
                "target": t_eid,
                "source_timepoint_id": sub_st,
                "target_timepoint_id": obj_st,
                "time": t_obj,
                "relation_type": "职掌·移交",
                "relation_subtype": "职掌·移交",
                "change_group": "职责与职掌变化",
                "change_type": subtype_label,
                "change_review_status": "auto_v3",
                "subtype_code": subtype_code,
                "subtype_label": subtype_label,
                "is_shared": is_shared,
                "sub_variant": sub_variant,
                "duty_id": duty_id,
                "duty_name": duty_name,
                "source_da_id": int(src_r["id"]),
                "target_da_id": int(tgt_r["id"]),
            })
            tl_rels.append({
                "id": syn_id,
                "event_id": ev_id,
                "subject_id": sub_st,
                "object_id": obj_st,
                "subject_entity_id": s_eid,
                "object_entity_id": t_eid,
                "time": t_obj,
                "relation_type": "职掌·移交",
                "relation_subtype": "职掌·移交",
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
                "change_group": "职责与职掌变化",
                "change_type": subtype_label,
                "change_review_status": "auto_v3",
            })

    return evo_edges, change_rels, tl_rels


def build_v3_payload_from_connections(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    *,
    entries_db_name: str,
    dict_table: str = "chapter1t12",
    include_details: bool = True,
) -> dict[str, Any]:
    """Assemble full or core frontend payload natively from a V3 SQLite connection."""
    times_by_id = {
        int(r["id"]): _time_dict(r)
        for r in entries.execute("SELECT * FROM TimeExpressions ORDER BY id")
    }
    events_by_id = {
        int(r["id"]): {
            "id": int(r["id"]),
            "time_id": int(r["time_id"]),
            "raw_time": times_by_id[int(r["time_id"])]["raw_time"],
            "summary": r["summary"] or "",
        }
        for r in entries.execute("SELECT id, time_id, summary FROM Events ORDER BY id")
    }

    all_ops, aos_by_rel, aos_by_state, _ = _read_v3_atomic_ops(entries)

    # Entities & canonical_map (note: distinct rename entities stay distinct unless canonical_entity_id points elsewhere)
    raw_entities = list(
        entries.execute(
            "SELECT id, title, type, canonical_entity_id, inst_category, identity_note, source_entry_id FROM Entities ORDER BY id"
        )
    )
    raw_by_id = {int(r["id"]): dict(r) for r in raw_entities}
    canonical_map: dict[int, int] = {}
    for eid, row in raw_by_id.items():
        cid = row.get("canonical_entity_id")
        if cid is not None and int(cid) in raw_by_id and int(cid) != eid:
            # Guard against collapsing rename chains in evolution view: only collapse if same canonical root
            # is NOT linked via an active rename edge
            canonical_map[eid] = int(cid)
        else:
            canonical_map[eid] = eid
    rename_pairs = {
        (int(r["subject_entity_id"]), int(r["object_entity_id"]))
        for r in entries.execute(
            "SELECT subject_entity_id, object_entity_id FROM Relations WHERE relation_type = '前后演变' AND evolve_kind = 'rename'"
        )
    }
    for s_id, t_id in rename_pairs:
        if canonical_map.get(s_id) == t_id:
            canonical_map[s_id] = s_id
        if canonical_map.get(t_id) == s_id:
            canonical_map[t_id] = t_id

    entities: list[dict[str, Any]] = []
    entities_by_id: dict[int, dict[str, Any]] = {}
    aliases_by_entity: dict[int, list[str]] = defaultdict(list)
    for r in entries.execute("SELECT entity_id, alias FROM EntityAliases ORDER BY id"):
        ceid = canonical_map.get(int(r["entity_id"]), int(r["entity_id"]))
        al = str(r["alias"] or "").strip()
        if al and al not in aliases_by_entity[ceid]:
            aliases_by_entity[ceid].append(al)

    for r in raw_entities:
        eid = int(r["id"])
        if canonical_map.get(eid, eid) != eid:
            continue
        ent = {
            "id": eid,
            "title": str(r["title"] or ""),
            "type": str(r["type"] or "机构"),
            "inst_category": r["inst_category"],
            "identity_note": r["identity_note"] or "",
            "source_entry_id": int(r["source_entry_id"]) if r["source_entry_id"] is not None else None,
            "aliases": aliases_by_entity.get(eid, []),
        }
        entities.append(ent)
        entities_by_id[eid] = ent

    # Dictionary metadata (catalogs & definitions for 5-category + group classification)
    dict_rows: dict[str, dict[str, Any]] = {}
    dictionary_definitions: dict[str, str] = {}
    dict_by_id: dict[int, dict[str, Any]] = {}
    for row in dictionary.execute(f"SELECT id, title, catalog, page, text, fields FROM {dict_table}"):
        d_id = int(row["id"])
        title = str(row["title"] or "").strip()
        payload = _dictionary_row_payload(row) if include_details else {
            "id": d_id,
            "title": title,
            "catalog": row["catalog"] or "",
            "page": row["page"] or "",
        }
        dict_by_id[d_id] = {"id": d_id, "title": title, "catalog": row["catalog"] or "", "page": row["page"] or ""}
        if title and title not in dict_rows:
            dict_rows[title] = payload
            if include_details:
                text_s = str(row["text"] or "").strip()
                dictionary_definitions[title] = text_s[:240]

    # EntityStates -> payload["timepoints"]
    timepoints: dict[str, list[dict[str, Any]]] = defaultdict(list)
    state_by_ev_entity: dict[tuple[int, int], int] = {}
    for r in entries.execute(
        """SELECT id, entity_id, time_id, event_id, summary, lifecycle_effect,
                  duty_state, office_role, personnel_track, grade, appointment_note
           FROM EntityStates ORDER BY id"""
    ):
        st_id = int(r["id"])
        raw_eid = int(r["entity_id"])
        ceid = canonical_map.get(raw_eid, raw_eid)
        ev_id = int(r["event_id"]) if r["event_id"] is not None else None
        t_obj = times_by_id[int(r["time_id"])]
        if ev_id is not None:
            state_by_ev_entity.setdefault((ev_id, ceid), st_id)
        matched_ops = aos_by_state.get(st_id, [])
        ev_type, cg, ct, rev_status = derive_timepoint_classification(matched_ops, r["lifecycle_effect"])
        tp = {
            "id": st_id,
            "entity_id": ceid,
            "event_id": ev_id,
            "time": t_obj["raw_time"],
            "raw_time": t_obj["raw_time"],
            "event": r["summary"] or (events_by_id[ev_id]["summary"] if ev_id in events_by_id else ""),
            "event_type": ev_type,
            "lifecycle_effect": r["lifecycle_effect"],
            "duty_state": r["duty_state"] or "",
            "office_role": r["office_role"] or "",
            "personnel_track": r["personnel_track"] or "",
            "attr_grade": r["grade"] or "",
            "attr_officer_type": r["office_role"] or "",
            "attr_nature": r["office_role"] or "",
            "attr_system": r["personnel_track"] or "",
            "appointment_note": r["appointment_note"] or "",
            "change_group": cg,
            "change_type": ct,
            "change_review_status": rev_status,
            "time_type": t_obj["time_type"],
            "year_start": t_obj["year_start"],
            "year_end": t_obj["year_end"],
            "month": t_obj["month"],
            "day": t_obj["day"],
            "is_leap_month": t_obj["is_leap_month"],
            "end_month": t_obj["end_month"],
            "end_day": t_obj["end_day"],
            "end_is_leap_month": t_obj["end_is_leap_month"],
            "sort_order": t_obj["sort_order"],
            "parse_note": t_obj["parse_note"],
        }
        timepoints[str(ceid)].append(tp)

    # Sort each entity's EntityStates by sort_order
    for eid_str, tlist in timepoints.items():
        tlist.sort(key=lambda x: (x["sort_order"] is None, x["sort_order"] or 0, x["id"]))

    # Relations -> hierarchyEdges, staffEdges, evolutionEdges, collectiveInstanceEdges, changeRelations, timelineRelations
    timeline_relations: list[dict[str, Any]] = []
    edges_by_type: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for r in entries.execute(
        """SELECT id, event_id, time_id, subject_entity_id, object_entity_id,
                  relation_type, edge_action, evolve_kind, control_mode,
                  staff_role, quota_min, quota_max, quota_text, quota_scope,
                  is_quota_update, summary
           FROM Relations ORDER BY id"""
    ):
        rid = int(r["id"])
        ev_id = int(r["event_id"]) if r["event_id"] is not None else None
        t_obj = times_by_id[int(r["time_id"])]
        raw_subj = int(r["subject_entity_id"])
        raw_obj = int(r["object_entity_id"])
        subj = canonical_map.get(raw_subj, raw_subj)
        obj = canonical_map.get(raw_obj, raw_obj)
        if subj == obj:
            continue

        rel_type = str(r["relation_type"])
        edge_action = str(r["edge_action"])
        evolve_kind = r["evolve_kind"]
        control_mode = r["control_mode"]
        matched_ops = aos_by_rel.get(rid, [])
        r_subtype, subtype_code, cg, ct, rev_status = derive_relation_classification(rel_type, matched_ops)
        staff_quota, quantity_kind = format_v2_quota(r["quota_min"], r["quota_max"], r["quota_text"])
        staff_type = r["staff_role"] or ""
        first_op = matched_ops[0] if matched_ops else None

        # Only bind real same-event EntityStates (never synthetic / fake!)
        sub_st = state_by_ev_entity.get((ev_id, subj)) if ev_id is not None else None
        obj_st = state_by_ev_entity.get((ev_id, obj)) if ev_id is not None else None

        tl_row = {
            "id": rid,
            "event_id": ev_id,
            "subject_id": sub_st,
            "object_id": obj_st,
            "subject_entity_id": subj,
            "object_entity_id": obj,
            "time": t_obj,
            "relation_type": rel_type,
            "relation_subtype": r_subtype,
            "edge_action": edge_action,
            "evolve_kind": evolve_kind,
            "control_mode": control_mode,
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
            "subtype_label": first_op.get("subtypeLabel") if first_op else "",
            "change_group": cg,
            "change_type": ct,
            "change_review_status": rev_status,
            "summary": r["summary"] or "",
        }
        timeline_relations.append(tl_row)
        edges_by_type[rel_type].append(tl_row)

    # Collective instance edges
    collective_rows = edges_by_type.get("统称与实例", [])
    collective_entity_ids = {row["subject_entity_id"] for row in collective_rows}
    collective_instance_edges = [
        {
            "id": row["id"],
            "collective": row["subject_entity_id"],
            "instance": row["object_entity_id"],
            "periods": _period_from_time(row["time"]),
            "states": [{
                "id": row["id"],
                "event_id": row["event_id"],
                "time": row["time"],
                "edge_action": row["edge_action"],
                "subject_timepoint_id": row["subject_id"],
                "object_timepoint_id": row["object_id"],
            }],
        }
        for row in collective_rows
    ]

    # Hierarchy edges (preserving edge_action & control_mode & time natively!)
    hierarchy_by_key: dict[tuple[int, int], dict[str, Any]] = {}
    for rel_type in HIERARCHY_RELATION_TYPES:
        for r in edges_by_type.get(rel_type, []):
            key = (r["subject_entity_id"], r["object_entity_id"])
            if key not in hierarchy_by_key:
                hierarchy_by_key[key] = {
                    "id": r["id"],
                    "parent": r["subject_entity_id"],
                    "child": r["object_entity_id"],
                    "relation_type": rel_type,
                    "periods": [],
                    "states": [],
                }
            hierarchy_by_key[key]["states"].append({
                "id": r["id"],
                "event_id": r["event_id"],
                "time": r["time"],
                "edge_action": r["edge_action"],
                "control_mode": r["control_mode"],
                "summary": r["summary"],
                "subject_timepoint_id": r["subject_id"],
                "object_timepoint_id": r["object_id"],
            })
            if r["edge_action"] != "detach":
                for p in _period_from_time(r["time"]):
                    if p not in hierarchy_by_key[key]["periods"]:
                        hierarchy_by_key[key]["periods"].append(p)
    hierarchy_edges = list(hierarchy_by_key.values())

    # Staff edges (preserving edge_action & quota & time natively!)
    staff_by_key: dict[tuple[int, int, str, str], dict[str, Any]] = {}
    for r in edges_by_type.get("编制隶属", []):
        sq = r["staff_quota"] if r["staff_quota"] is not None else ""
        st = r["staff_type"] or ""
        key = (r["subject_entity_id"], r["object_entity_id"], sq, st)
        if key not in staff_by_key:
            staff_by_key[key] = {
                "id": r["id"],
                "org": r["subject_entity_id"],
                "official": r["object_entity_id"],
                "staff_quota": sq,
                "staff_type": st,
                "periods": [],
                "states": [],
            }
        staff_by_key[key]["states"].append({
            "id": r["id"],
            "event_id": r["event_id"],
            "time": r["time"],
            "edge_action": r["edge_action"],
            "summary": r["summary"],
            "subject_timepoint_id": r["subject_id"],
            "object_timepoint_id": r["object_id"],
        })
        if r["edge_action"] != "revoke":
            for p in _period_from_time(r["time"]):
                if p not in staff_by_key[key]["periods"]:
                    staff_by_key[key]["periods"].append(p)
    staff_edges = list(staff_by_key.values())

    # Evolution edges
    evolution_edges: list[dict[str, Any]] = []
    change_relations: list[dict[str, Any]] = []
    for r in edges_by_type.get("前后演变", []):
        evolution_edges.append({
            "id": r["id"],
            "source": r["subject_entity_id"],
            "target": r["object_entity_id"],
            "periods": _period_from_time(r["time"]),
            "states": [{
                "id": r["id"],
                "event_id": r["event_id"],
                "time": r["time"],
                "edge_action": r["edge_action"],
                "evolve_kind": r["evolve_kind"],
                "subject_timepoint_id": r["subject_id"],
                "object_timepoint_id": r["object_id"],
                **({"change_type": r["change_type"]} if r.get("change_type") and r["change_type"] != "非变化" else {}),
                **({"subtype_code": int(r["subtype_code"])} if r.get("subtype_code") is not None else {}),
                **({"subtype_label": r["subtype_label"]} if r.get("subtype_label") else {}),
                **({"relation_subtype": r["relation_subtype"]} if r.get("relation_subtype") else {}),
            }],
        })
        change_relations.append({
            "id": r["id"],
            "event_id": r["event_id"],
            "source": r["subject_entity_id"],
            "target": r["object_entity_id"],
            "source_timepoint_id": r["subject_id"],
            "target_timepoint_id": r["object_id"],
            "time": r["time"],
            "relation_type": "前后演变",
            "relation_subtype": r["relation_subtype"],
            "evolve_kind": r["evolve_kind"],
            "subtype_code": r["subtype_code"],
            "subtype_label": r["subtype_label"],
            "change_group": r["change_group"],
            "change_type": r["change_type"],
            "change_review_status": r["change_review_status"],
        })

    # Dynamic duty transfers directly from DutyAssignments!
    duty_evo, duty_change, duty_tl = _build_v3_duty_transfers(
        entries, times_by_id, entities_by_id, canonical_map, state_by_ev_entity
    )
    evolution_edges.extend(duty_evo)
    change_relations.extend(duty_change)
    timeline_relations.extend(duty_tl)

    # DataConflicts (first-class epistemic records)
    data_conflicts: list[dict[str, Any]] = []
    for r in entries.execute(
        "SELECT id, entity_id, state_id, relation_id, conflict_type, summary, sources_json, resolution_status FROM DataConflicts ORDER BY id"
    ):
        eid = canonical_map.get(int(r["entity_id"]), int(r["entity_id"])) if r["entity_id"] is not None else None
        data_conflicts.append({
            "id": int(r["id"]),
            "entity_id": eid,
            "state_id": int(r["state_id"]) if r["state_id"] is not None else None,
            "relation_id": int(r["relation_id"]) if r["relation_id"] is not None else None,
            "conflict_type": str(r["conflict_type"]),
            "summary": str(r["summary"] or ""),
            "sources": json.loads(r["sources_json"] or "[]"),
            "resolution_status": str(r["resolution_status"] or "coexist"),
        })

    # Citations (included when include_details=True)
    citations: dict[str, list[dict[str, Any]]] = {}
    if include_details:
        for r in entries.execute(
            "SELECT id, target_table, target_id, dict_entry_id, citation, quotation, source_doc_id FROM Citations ORDER BY id"
        ):
            pref = V3_CITATION_PREFIX.get(str(r["target_table"]))
            if pref:
                citations.setdefault(f"{pref}{int(r['target_id'])}", []).append(_cite_dict(r))

    # Institution 5-category + virtual group classification
    category_counts: dict[str, int] = {}
    institution_group_counts: dict[str, dict[str, int]] = {}
    institution_group_unresolved_ids: dict[str, list[int]] = {}
    central_group_counts: dict[str, int] = {}
    central_group_unresolved_ids: list[int] = []
    unresolved_category_ids: list[int] = []
    source_order_matched = 0

    for entity in entities:
        if entity["type"] != "机构":
            continue
        src_did = entity.get("source_entry_id")
        drow = dict_by_id.get(src_did) if src_did is not None else None
        catalogs = [drow["catalog"]] if (drow and drow.get("catalog")) else []
        if entity.get("inst_category"):
            cat = entity["inst_category"]
            cat_basis = "V3 实体表显式归类"
        else:
            cat, cat_basis = classify_institution([], catalogs, title=entity["title"])
        if cat == "门类待核":
            unresolved_category_ids.append(entity["id"])
        entity["category"] = cat
        entity["category_basis"] = cat_basis

        if drow is not None:
            s_order = int(drow["id"])
            s_order_basis = f"V3 词条主键 #{drow['id']}"
        elif entity["title"] in dict_rows and dict_rows[entity["title"]].get("id") is not None:
            s_order = int(dict_rows[entity["title"]]["id"])
            s_order_basis = f"辞典同名词条 #{s_order}"
        else:
            s_order, s_order_basis = None, "未匹配辞典词条序号"
        entity["source_order"] = s_order
        entity["source_order_basis"] = s_order_basis
        if s_order is not None:
            source_order_matched += 1

        group, group_basis = classify_institution_group(cat, entity["title"], [], catalogs)
        resolved_group = group or (cat if cat == "门类待核" else f"其他{cat}")
        entity["institution_group"] = resolved_group
        entity["institution_group_basis"] = group_basis
        category_counts[cat] = category_counts.get(cat, 0) + 1
        cat_groups = institution_group_counts.setdefault(cat, {})
        cat_groups[resolved_group] = cat_groups.get(resolved_group, 0) + 1
        if not group:
            institution_group_unresolved_ids.setdefault(cat, []).append(entity["id"])
        if cat == "中央机构":
            entity["central_group"] = group or ""
            entity["central_group_basis"] = group_basis
            if group:
                central_group_counts[group] = central_group_counts.get(group, 0) + 1
            else:
                central_group_unresolved_ids.append(entity["id"])

    entity_titles = {e["title"] for e in entities}
    dictionary_payload = {t: v for t, v in dict_rows.items() if t in entity_titles}

    duty_assignments: list[dict[str, Any]] = []
    for r in entries.execute(
        """SELECT da.id, da.event_id, da.entity_id, da.duty_id, da.action,
                  COALESCE(da.is_shared, 0) AS is_shared, COALESCE(da.scope_note, '') AS scope_note,
                  COALESCE(da.summary, '') AS summary,
                  d.canonical_name AS duty_name, COALESCE(d.category, '') AS category,
                  te.raw_time, te.time_type, te.year_start, te.year_end, te.sort_order
           FROM DutyAssignments da
           JOIN Duties d ON d.id = da.duty_id
           JOIN TimeExpressions te ON te.id = da.time_id
           ORDER BY COALESCE(te.sort_order, 999999999), da.id"""
    ):
        duty_assignments.append({
            "id": int(r["id"]),
            "event_id": int(r["event_id"]) if r["event_id"] is not None else None,
            "entity_id": int(r["entity_id"]),
            "duty_id": int(r["duty_id"]),
            "duty_name": str(r["duty_name"] or ""),
            "category": str(r["category"] or ""),
            "action": str(r["action"] or "attest"),
            "is_shared": bool(r["is_shared"]),
            "scope_note": str(r["scope_note"] or ""),
            "summary": str(r["summary"] or ""),
            "time": {
                "raw_time": r["raw_time"] or "",
                "time": r["raw_time"] or "",
                "time_type": r["time_type"] or "",
                "year_start": int(r["year_start"]) if r["year_start"] is not None else None,
                "year_end": int(r["year_end"]) if r["year_end"] is not None else None,
                "sort_order": int(r["sort_order"]) if r["sort_order"] is not None else None,
            },
        })

    return {
        "schemaVersion": 3,
        "entities": entities,
        "timepoints": dict(timepoints),
        "timelineRelations": timeline_relations,
        "dutyAssignments": duty_assignments,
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
            "schemaVersion": 3,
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
            "sourceOrderMatched": source_order_matched,
            "institutionGroupNames": {k: list(v) for k, v in INSTITUTION_GROUP_NAMES.items()},
            "institutionGroupCounts": institution_group_counts,
            "institutionGroupUnresolved": {k: len(v) for k, v in institution_group_unresolved_ids.items()},
            "institutionGroupUnresolvedIds": institution_group_unresolved_ids,
            "centralGroupCounts": central_group_counts,
            "centralGroupUnresolved": len(central_group_unresolved_ids),
            "centralGroupUnresolvedIds": central_group_unresolved_ids,
            "source": entries_db_name,
            "yearMin": 960,
            "yearMax": 1279,
            "eras": [{"name": name, "start": s, "end": e} for name, (s, e) in ERA_YEARS.items() if 960 <= s <= 1279],
            "emperorReigns": [dict(reign) for reign in SONG_EMPEROR_REIGNS],
            "emperorReignsSource": {
                "title": REFERENCE_SOURCES["emperor_reign_table"][0],
                "url": REFERENCE_SOURCES["emperor_reign_table"][1],
            },
        },
    }


def build_v3_entity_details_from_dbs(
    entity_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict[str, Any]:
    """Build single-entity detail payload natively from a V3 database."""
    with closing(_connect_ro(entries_db)) as entries, closing(_connect_ro(dict_db)) as dictionary:
        ent = entries.execute(
            "SELECT id, title, type, canonical_entity_id, inst_category, identity_note, source_entry_id FROM Entities WHERE id = ?",
            (entity_id,),
        ).fetchone()
        if ent is None:
            raise ValueError(f"实体不存在: {entity_id}")

        state_rows = list(entries.execute("SELECT id, event_id FROM EntityStates WHERE entity_id = ? ORDER BY id", (entity_id,)))
        state_ids = [int(r["id"]) for r in state_rows]
        rel_rows = list(
            entries.execute(
                "SELECT id, event_id FROM Relations WHERE subject_entity_id = ? OR object_entity_id = ? ORDER BY id",
                (entity_id, entity_id),
            )
        )
        rel_ids = [int(r["id"]) for r in rel_rows]

        citations: dict[str, list[dict[str, Any]]] = {}
        ent_cites = [
            _cite_dict(r)
            for r in entries.execute(
                "SELECT id, dict_entry_id, citation, quotation, source_doc_id FROM Citations WHERE target_table = 'Entities' AND target_id = ? ORDER BY id",
                (entity_id,),
            )
        ]
        if ent_cites:
            citations[f"E{entity_id}"] = ent_cites
        if state_ids:
            ph = ",".join("?" for _ in state_ids)
            for r in entries.execute(
                f"SELECT id, target_id, dict_entry_id, citation, quotation, source_doc_id FROM Citations WHERE target_table = 'EntityStates' AND target_id IN ({ph}) ORDER BY target_id, id",
                state_ids,
            ):
                citations.setdefault(f"T{int(r['target_id'])}", []).append(_cite_dict(r))
        if rel_ids:
            ph = ",".join("?" for _ in rel_ids)
            for r in entries.execute(
                f"SELECT id, target_id, dict_entry_id, citation, quotation, source_doc_id FROM Citations WHERE target_table = 'Relations' AND target_id IN ({ph}) ORDER BY target_id, id",
                rel_ids,
            ):
                citations.setdefault(f"R{int(r['target_id'])}", []).append(_cite_dict(r))

        aliases = [
            {"id": int(r["id"]), "alias": r["alias"], "kind": r["kind"], "period": r["period"] or ""}
            for r in entries.execute("SELECT id, alias, kind, period FROM EntityAliases WHERE entity_id = ? ORDER BY id", (entity_id,))
        ]
        duties = [
            {
                "id": int(r["id"]),
                "dutyId": int(r["duty_id"]),
                "dutyName": r["canonical_name"],
                "category": r["category"],
                "action": r["action"],
                "isShared": bool(r["is_shared"]),
                "scopeNote": r["scope_note"] or "",
                "rawTime": r["raw_time"],
            }
            for r in entries.execute(
                """SELECT da.id, da.duty_id, d.canonical_name, d.category, da.action, da.is_shared, da.scope_note, te.raw_time
                   FROM DutyAssignments da
                   JOIN Duties d ON d.id = da.duty_id
                   JOIN TimeExpressions te ON te.id = da.time_id
                   WHERE da.entity_id = ? ORDER BY COALESCE(te.sort_order, 0), da.id""",
                (entity_id,),
            )
        ]
        conflicts = [
            {
                "id": int(r["id"]),
                "conflictType": r["conflict_type"],
                "summary": r["summary"],
                "resolutionStatus": r["resolution_status"],
                "sources": json.loads(r["sources_json"] or "[]"),
            }
            for r in entries.execute(
                "SELECT id, conflict_type, summary, resolution_status, sources_json FROM DataConflicts WHERE entity_id = ? ORDER BY id",
                (entity_id,),
            )
        ]

        # Dictionary sources
        dict_entry_ids = sorted({
            *(c["dict_entry_id"] for cl in citations.values() for c in cl if c.get("dict_entry_id") is not None),
            *([int(ent["source_entry_id"])] if ent["source_entry_id"] is not None else []),
        })
        dict_records = _dictionary_source_records(dictionary, dict_entry_ids, dict_table=dict_table) if dict_entry_ids else []
        title = str(ent["title"] or "")
        dict_row = dictionary.execute(
            f"SELECT id, title, catalog, page, text, fields FROM {dict_table} WHERE id = ? OR title = ? LIMIT 1",
            (ent["source_entry_id"] or -1, title),
        ).fetchone()
        dict_map = {title: _dictionary_row_payload(dict_row)} if dict_row else {}
        defs_map = {title: str(dict_row["text"] or "")[:240]} if dict_row else {}

        return {
            "entityId": entity_id,
            "entityProfiles": {
                str(entity_id): {
                    "id": entity_id,
                    "title": title,
                    "type": ent["type"],
                    "instCategory": ent["inst_category"],
                    "identityNote": ent["identity_note"] or "",
                    "aliases": aliases,
                    "duties": duties,
                    "conflicts": conflicts,
                }
            },
            "dictionary": dict_map,
            "dictionaryDefinitions": defs_map,
            "dictionarySources": {str(entity_id): dict_records},
            "citations": citations,
        }


def build_v3_relation_details_from_dbs(
    relation_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict[str, Any]:
    """Build single-relation source detail payload natively from a V3 database."""
    with closing(_connect_ro(entries_db)) as entries, closing(_connect_ro(dict_db)) as dictionary:
        row = entries.execute("SELECT id, event_id FROM Relations WHERE id = ?", (relation_id,)).fetchone()
        if row is None:
            raise ValueError(f"关系不存在: {relation_id}")
        cites = list(
            entries.execute(
                "SELECT dict_entry_id, citation, quotation FROM Citations WHERE target_table = 'Relations' AND target_id = ? ORDER BY id",
                (relation_id,),
            )
        )
        if not cites and row["event_id"] is not None:
            cites = list(
                entries.execute(
                    "SELECT dict_entry_id, citation, quotation FROM Citations WHERE target_table = 'Events' AND target_id = ? ORDER BY id",
                    (int(row["event_id"]),),
                )
            )
        dids = sorted({int(c["dict_entry_id"]) for c in cites if c["dict_entry_id"] is not None})
        records = _dictionary_source_records(dictionary, dids, dict_table=dict_table) if dids else []
        return {
            "relationId": relation_id,
            "relationshipSources": {str(relation_id): records},
        }
