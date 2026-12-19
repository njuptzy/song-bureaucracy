"""纯 V3 解耦 Schema 辞典对读核验（/api/dictionary/verify/<id>）与实体原子判定依据（/api/change-judgments/entity/<id>）。"""
from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from typing import Any, Callable


from v3_queries import (
    duty_owner_ids_for_entity,
    fetch_entity_titles,
    fetch_v3_atomic_ops,
    fetch_v3_citations,
    fetch_v3_duty_assignments,
)
from v3_schema import RelationType


def _axis_group(axis: str) -> str:
    return {
        "A": "机构/实体沿革",
        "B": "层级隶属",
        "C": "编制与职事",
        "D": "名称与属性",
    }.get(str(axis or "").strip().upper(), "其他变更")


def _safe_json_ids(raw: Any) -> list[int]:
    if not raw:
        return []
    try:
        vals = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:  # noqa: BLE001
        return []
    if not isinstance(vals, list):
        return []
    out: list[int] = []
    for item in vals:
        try:
            out.append(int(item))
        except (TypeError, ValueError):
            continue
    return out


def collect_v3_verify_claims(
    entries: sqlite3.Connection,
    entity_id: int,
    *,
    entity_title: str,
    existing_tables: set[str],
    normalize_match_text: Callable[[str], str],
    parse_citation_refs: Callable[[list[dict[str, Any]]], list[tuple[str, str]]],
) -> tuple[
    list[sqlite3.Row],
    list[sqlite3.Row],
    list[dict[str, Any]],
    list[int],
    dict[str, list[int]],
    dict[str, list[tuple[str, str]]],
    dict[str, list[str]],
]:
    """收集纯 V3 实体的 EntityStates + Relations + DutyAssignments（含所属官职职事）声明与引文。"""
    conflict_state_ids: set[int] = set()
    conflict_rel_ids: set[int] = set()
    if "DataConflicts" in existing_tables:
        for dc_st, dc_rel in entries.execute("SELECT state_id, relation_id FROM DataConflicts"):
            if dc_st is not None:
                conflict_state_ids.add(int(dc_st))
            if dc_rel is not None:
                conflict_rel_ids.add(int(dc_rel))

    # 1. EntityStates
    state_rows = list(entries.execute(
        """
        SELECT s.id, s.entity_id, s.event_id, s.summary, s.lifecycle_effect, s.duty_state,
               s.attr_update_kind,
               te.raw_time, te.year_start, te.year_end, te.time_type, te.sort_order,
               ev.summary AS ev_summary
        FROM EntityStates s
        JOIN TimeExpressions te ON te.id = s.time_id
        LEFT JOIN Events ev ON ev.id = s.event_id
        WHERE s.entity_id = ?
        ORDER BY COALESCE(te.sort_order, 999999999), s.id
        """,
        (entity_id,),
    ))
    state_ids = [int(r["id"]) for r in state_rows]

    # 2. Relations touching this entity (plus subordinate/office peers)
    rel_rows = list(entries.execute(
        """
        SELECT r.id, r.event_id, r.subject_entity_id, r.object_entity_id,
               r.relation_type, r.edge_action, r.evolve_kind, r.control_mode,
               r.staff_role, r.quota_min, r.quota_max, r.quota_text, r.is_quota_update, r.summary,
               e1.title AS s_name, e1.type AS s_type,
               e2.title AS o_name, e2.type AS o_type,
               te.raw_time, te.year_start, te.year_end, te.time_type, te.sort_order
        FROM Relations r
        JOIN TimeExpressions te ON te.id = r.time_id
        JOIN Entities e1 ON e1.id = r.subject_entity_id
        JOIN Entities e2 ON e2.id = r.object_entity_id
        WHERE r.subject_entity_id = ? OR r.object_entity_id = ?
        ORDER BY COALESCE(te.sort_order, 999999999), r.id
        """,
        (entity_id, entity_id),
    ))
    rel_ids = [int(r["id"]) for r in rel_rows]

    # Collect attached office IDs via shared helper so #16 office-duty citations & change judgments stay 100% aligned
    duty_owner_ids = duty_owner_ids_for_entity(entries, entity_id, rel_rows)
    da_rows = fetch_v3_duty_assignments(entries, duty_owner_ids, order_by_time=True)
    da_ids = [int(r["id"]) for r in da_rows]

    # 3. AtomicOperations lookup by state / relation / duty_assignment (indexed WHERE IN, zero full-table scan)
    ao_by_state: dict[int, list[dict[str, Any]]] = defaultdict(list)
    ao_by_rel: dict[int, list[dict[str, Any]]] = defaultdict(list)
    ao_by_da: dict[int, list[dict[str, Any]]] = defaultdict(list)
    if "AtomicOperations" in existing_tables and (state_ids or rel_ids or da_ids):
        _all_ao, ao_by_rel, ao_by_state, ao_by_da, _ao_by_ev = fetch_v3_atomic_ops(
            entries,
            state_ids=state_ids,
            relation_ids=rel_ids,
            da_ids=da_ids,
        )

    # 4. Citations across EntityStates / Relations / DutyAssignments / Events / Entities
    has_cites = "Citations" in existing_tables
    cits_by_state = fetch_v3_citations(entries, "EntityStates", state_ids, conflict_ids=conflict_state_ids, scope="own") if has_cites else {}
    cits_by_rel = fetch_v3_citations(entries, "Relations", rel_ids, conflict_ids=conflict_rel_ids, scope="own") if has_cites else {}
    cits_by_da = fetch_v3_citations(entries, "DutyAssignments", da_ids, scope="own") if has_cites else {}

    needed_ev_ids = sorted({
        int(r["event_id"])
        for r in [*state_rows, *rel_rows, *da_rows]
        if r["event_id"] is not None
    })
    cits_by_ev = fetch_v3_citations(entries, "Events", needed_ev_ids, scope="event") if (has_cites and needed_ev_ids) else {}

    # Entity source dict_entry_ids
    entity_source_dids: list[int] = []
    ent_cols = {r[1] for r in entries.execute("PRAGMA table_info(Entities)")}
    if "source_entry_id" in ent_cols:
        row_se = entries.execute("SELECT source_entry_id FROM Entities WHERE id = ?", (entity_id,)).fetchone()
        if row_se and row_se[0] is not None:
            entity_source_dids.append(int(row_se[0]))
    if has_cites:
        for cr in entries.execute(
            "SELECT DISTINCT dict_entry_id FROM Citations WHERE target_table = 'Entities' AND target_id = ? AND dict_entry_id IS NOT NULL ORDER BY id",
            (entity_id,),
        ):
            did = int(cr[0])
            if did not in entity_source_dids:
                entity_source_dids.append(did)

    claims: list[dict[str, Any]] = []
    claim_dict_ids: dict[str, list[int]] = {}
    claim_doc_hints: dict[str, list[tuple[str, str]]] = {}
    claim_norm_quotes: dict[str, list[str]] = {}

    def _register_claim_quotes(cid: str, cits: list[dict[str, Any]]) -> None:
        dids = list(dict.fromkeys(c["dictEntryId"] for c in cits if c.get("dictEntryId") is not None))
        claim_dict_ids[cid] = dids
        claim_doc_hints[cid] = parse_citation_refs(cits) if not dids else []
        claim_norm_quotes[cid] = [
            nq for nq in (normalize_match_text(c["quotation"]) for c in cits) if len(nq) >= 6
        ]

    for st in state_rows:
        sid = int(st["id"])
        cid = f"T{sid}"
        cits = cits_by_state.get(sid) or (cits_by_ev.get(int(st["event_id"])) if st["event_id"] is not None else None) or []
        aos = ao_by_state.get(sid, [])
        first_ao = aos[0] if aos else None
        cg = _axis_group(first_ao["axis"]) if first_ao else "机构/实体沿革"
        ct = (
            f"#{first_ao['subtypeCode']} {first_ao['subtypeLabel']}"
            if first_ao and first_ao["subtypeCode"]
            else (st["lifecycle_effect"] or "record")
        )
        has_conflict = (sid in conflict_state_ids) or any(c["conflictFlag"] for c in cits)
        claims.append({
            "claimId": cid,
            "kind": "timepoint",
            "id": sid,
            "stateId": sid,
            "time": st["raw_time"] or "",
            "yearStart": st["year_start"],
            "yearEnd": st["year_end"],
            "timeType": st["time_type"],
            "sortOrder": st["sort_order"],
            "event": st["summary"] or st["ev_summary"] or f"{entity_title}记录",
            "eventType": st["lifecycle_effect"] or "preserve",
            "lifecycleEffect": st["lifecycle_effect"] or "preserve",
            "dutyState": st["duty_state"] or "normal",
            "changeGroup": cg,
            "changeType": ct,
            "subtypeCode": str(first_ao["subtypeCode"]) if first_ao and first_ao["subtypeCode"] else "",
            "atomicOpIds": [int(a["id"]) for a in aos],
            "changeReviewStatus": "auto_v3",
            "hasConflict": has_conflict,
            "citations": cits,
            "modelReasons": [],
            "modelUncertains": [],
            "linkedDocIds": [],
        })
        _register_claim_quotes(cid, cits)

    for rel in rel_rows:
        rid = int(rel["id"])
        cid = f"R{rid}"
        cits = cits_by_rel.get(rid) or (cits_by_ev.get(int(rel["event_id"])) if rel["event_id"] is not None else None) or []
        is_out = int(rel["subject_entity_id"]) == int(entity_id)
        peer_id = int(rel["object_entity_id"] if is_out else rel["subject_entity_id"])
        peer_title = rel["o_name"] if is_out else rel["s_name"]
        peer_type = rel["o_type"] if is_out else rel["s_type"]
        aos = ao_by_rel.get(rid, [])
        first_ao = aos[0] if aos else None
        cg = _axis_group(first_ao["axis"]) if first_ao else (
            "编制与职事" if rel["relation_type"] == RelationType.STAFFING else "层级隶属"
        )
        ct = (
            f"#{first_ao['subtypeCode']} {first_ao['subtypeLabel']}"
            if first_ao and first_ao["subtypeCode"]
            else (rel["evolve_kind"] or rel["edge_action"] or rel["relation_type"])
        )
        staff_quota = rel["quota_text"]
        if not staff_quota and rel["quota_min"] is not None:
            qmin, qmax = rel["quota_min"], rel["quota_max"]
            staff_quota = f"{qmin}-{qmax}" if qmax is not None and qmax != qmin else str(qmin)
        summary = rel["summary"] or f"{rel['s_name']} → {rel['o_name']}"
        if rel["relation_type"] == RelationType.STAFFING and staff_quota and str(staff_quota) not in summary:
            summary += f"（员额 {staff_quota}）"
        has_conflict = (rid in conflict_rel_ids) or any(c["conflictFlag"] for c in cits)
        claims.append({
            "claimId": cid,
            "kind": "relationship",
            "id": rid,
            "relationId": rid,
            "relationType": rel["relation_type"],
            "relationSubtype": rel["evolve_kind"] or rel["edge_action"] or "",
            "direction": "outgoing" if is_out else "incoming",
            "peerId": peer_id,
            "peerTitle": peer_title,
            "peerType": peer_type,
            "time": rel["raw_time"] or "",
            "yearStart": rel["year_start"],
            "yearEnd": rel["year_end"],
            "timeType": rel["time_type"],
            "sortOrder": rel["sort_order"],
            "event": summary,
            "sourceEvent": "",
            "targetEvent": "",
            "changeGroup": cg,
            "changeType": ct,
            "subtypeCode": str(first_ao["subtypeCode"]) if first_ao and first_ao["subtypeCode"] else "",
            "atomicOpIds": [int(a["id"]) for a in aos],
            "changeReviewStatus": "auto_v3",
            "hasConflict": has_conflict,
            "citations": cits,
            "modelReasons": [],
            "modelUncertains": [],
            "linkedDocIds": [],
        })
        _register_claim_quotes(cid, cits)

    for da in da_rows:
        daid = int(da["id"])
        cid = f"DA{daid}"
        cits = cits_by_da.get(daid) or (cits_by_ev.get(int(da["event_id"])) if da["event_id"] is not None else None) or []
        aos = ao_by_da.get(daid, [])
        first_ao = aos[0] if aos else None
        ct = (
            f"#{first_ao['subtypeCode']} {first_ao['subtypeLabel']}"
            if first_ao and first_ao["subtypeCode"]
            else f"职事·{da['action'] or 'attest'}"
        )
        owner_prefix = f"{da['owner_name']} · " if int(da["entity_id"]) != int(entity_id) else ""
        has_da_conflict = any(c["conflictFlag"] for c in cits)
        claims.append({
            "claimId": cid,
            "kind": "duty_assignment",
            "id": daid,
            "dutyAssignmentId": daid,
            "dutyId": int(da["duty_id"]),
            "ownerEntityId": int(da["entity_id"]),
            "ownerTitle": da["owner_name"],
            "time": da["raw_time"] or "",
            "yearStart": da["year_start"],
            "yearEnd": da["year_end"],
            "timeType": da["time_type"],
            "sortOrder": da["sort_order"],
            "event": da["summary"] or f"{owner_prefix}{da['duty_name']}",
            "changeGroup": "编制与职事",
            "changeType": ct,
            "subtypeCode": str(first_ao["subtypeCode"]) if first_ao and first_ao["subtypeCode"] else "",
            "atomicOpIds": [int(a["id"]) for a in aos],
            "changeReviewStatus": "auto_v3",
            "hasConflict": has_da_conflict,
            "citations": cits,
            "modelReasons": [],
            "modelUncertains": [],
            "linkedDocIds": [],
        })
        _register_claim_quotes(cid, cits)

    return (
        state_rows,
        rel_rows,
        claims,
        entity_source_dids,
        claim_dict_ids,
        claim_doc_hints,
        claim_norm_quotes,
    )


def build_v3_entity_change_judgments(
    entries: sqlite3.Connection,
    entity_id: int,
    existing_tables: set[str],
) -> dict[str, Any]:
    """纯 V3 实体四轴原子操作判定依据，供左栏时间线展开 `▸ 判定依据`。"""
    state_ids = {int(r[0]) for r in entries.execute("SELECT id FROM EntityStates WHERE entity_id = ?", (entity_id,))}
    rel_ids = {
        int(r[0])
        for r in entries.execute(
            "SELECT id FROM Relations WHERE subject_entity_id = ? OR object_entity_id = ?",
            (entity_id, entity_id),
        )
    }
    owner_ids = duty_owner_ids_for_entity(entries, entity_id)
    ph_owners = ",".join("?" for _ in owner_ids)
    da_ids = {int(r[0]) for r in entries.execute(f"SELECT id FROM DutyAssignments WHERE entity_id IN ({ph_owners})", owner_ids)}

    tp_ops: dict[str, list[dict[str, Any]]] = defaultdict(list)
    rel_ops: dict[str, list[dict[str, Any]]] = defaultdict(list)
    da_ops: dict[str, list[dict[str, Any]]] = defaultdict(list)

    if "AtomicOperations" in existing_tables and (state_ids or rel_ids or da_ids):
        all_ao, _by_rel, _by_st, _by_da, _by_ev = fetch_v3_atomic_ops(
            entries,
            state_ids=state_ids,
            relation_ids=rel_ids,
            da_ids=da_ids,
        )
        needed_eids = {
            int(i)
            for ao in all_ao
            for i in [*(ao.get("sourceIds") or []), *(ao.get("targetIds") or [])]
            if isinstance(i, int) or (isinstance(i, str) and i.isdigit())
        }
        ent_names = fetch_entity_titles(entries, needed_eids)
        for ao in all_ao:
            sid = ao.get("stateId")
            rid = ao.get("relationId")
            daid = ao.get("dutyAssignmentId")
            item = {
                "id": int(ao["id"]),
                "axis": ao.get("axis") or "",
                "op": ao.get("op") or "",
                "edgeKind": ao.get("edgeKind") or "",
                "subtypeCode": str(ao["subtypeCode"]) if ao.get("subtypeCode") is not None else "",
                "subtypeLabel": ao.get("subtypeLabel") or "",
                "sources": [ent_names.get(int(i), f"#{i}") for i in ao.get("sourceIds") or []],
                "targets": [ent_names.get(int(i), f"#{i}") for i in ao.get("targetIds") or []],
            }
            if sid in state_ids:
                tp_ops[str(sid)].append(item)
            if rid in rel_ids:
                rel_ops[str(rid)].append(item)
            if daid in da_ids:
                da_ops[str(daid)].append(item)

    def _wrap(ops_map: dict[str, list[dict[str, Any]]]) -> dict[str, dict[str, Any]]:
        return {
            key: {
                "actions": [],
                "modelCategoryConflict": False,
                "modelDetailConflict": False,
                "modelResponses": [],
                "flags": [],
                "quotes": [],
                "atomicOps": ops,
            }
            for key, ops in ops_map.items()
        }

    return {
        "entityId": int(entity_id),
        "timepoints": _wrap(tp_ops),
        "relations": _wrap(rel_ops),
        "dutyAssignments": _wrap(da_ops),
    }
