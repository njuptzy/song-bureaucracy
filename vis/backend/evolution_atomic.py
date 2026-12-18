"""Shared V2 native `AtomicOperations` reader, per-edge / per-timepoint operator matcher,
and deterministic classification derivation helpers.

Single source of truth shared across:
- `payload_builder.py`
- `dictionary_verify.py`
- `formal_model_api.py`
- `evidence_review.py`
- `revision_store.py` (preview & operator sync)
- `build_evolution_semantics.mjs` (`READ_EVIDENCE`)
"""

from __future__ import annotations

from collections import defaultdict
import json
from typing import Any

SYNTHETIC_UNDATED_TP_BASE = 8_000_000

OP_TO_EVENT_TYPE = {
    "Add": "establish",
    "Remove": "abolish",
    "Transform": "reorganize",
    "Attach": "affiliation_change",
    "Detach": "affiliation_change",
    "Assign": "staffing_change",
    "Revoke": "staffing_change",
    "UpdateAttr": "rename",
}

AXIS_TO_CHANGE_GROUP = {
    "A": "存废变化",
    "B": "隶属与编制变化",
    "C": "职责与职掌变化",
    "D": "改名与改置",
}

EXPECTED_EDGE_KINDS = {
    "前后演变": ("E_T",),
    "上下级机构": ("E_H",),
    "官职上下级": ("E_H",),
    "兼管": ("E_H", "E_S"),
    "编制隶属": ("E_S",),
    "官职兼任": ("E_S",),
    "统称与实例": (),
}


def _json(value: Any, default: Any) -> Any:
    if isinstance(value, type(default)):
        return value
    try:
        result = json.loads(value or "")
    except (TypeError, ValueError):
        return default
    return result if isinstance(result, type(default)) else default


def synthetic_undated_tp_id(entity_id: int) -> int:
    """Deterministic synthetic undated timepoint ID for 0-timepoint canonical institutions."""
    return SYNTHETIC_UNDATED_TP_BASE + int(entity_id)


def synthetic_undated_institution_timepoint(entity_id: int, title: str, inst_category: str | None) -> dict[str, Any]:
    """Build deterministic undated `attest` timepoint dict for a 0-timepoint canonical institution."""
    tid = synthetic_undated_tp_id(entity_id)
    return {
        "id": tid,
        "entity_id": int(entity_id),
        "prev_id": None,
        "succ_id": None,
        "time": "原文未载",
        "raw_time": "原文未载",
        "event": f"{title}见存",
        "event_type": "record",
        "lifecycle_effect": "attest",
        "attr_category": inst_category or "",
        "attr_officer_type": "",
        "attr_grade": "",
        "attr_nature": "",
        "attr_system": "",
        "duty_state": "",
        "change_group": "非变化",
        "change_type": "非变化",
        "change_review_status": "auto_v2",
        "year_start": None,
        "year_end": None,
        "period_start": None,
        "period_end": None,
        "month": None,
        "is_leap_month": 0,
        "day": None,
        "end_month": None,
        "end_is_leap_month": 0,
        "end_day": None,
        "month_text": "",
        "day_text": "",
        "end_month_text": "",
        "end_day_text": "",
        "sort_order": None,
        "time_type": "undated",
        "parse_note": "原文未载时间",
    }


def read_atomic_operations(conn) -> list[dict[str, Any]]:
    """Read native V2 `AtomicOperations` rows into normalized camelCase dicts."""
    cols = {r[1] for r in conn.execute("PRAGMA table_info(AtomicOperations)")}
    if not {
        "id", "timepoint_id", "relation_id", "subtype_code", "subtype_label",
        "op", "axis", "source_ids_json", "target_ids_json", "edge_kind", "payload_json",
    } <= cols:
        return []
    event_col = "event_id" if "event_id" in cols else "NULL"
    rows = conn.execute(
        f"""SELECT id, {event_col}, timepoint_id, relation_id, subtype_code, subtype_label,
                   axis, op, edge_kind, source_ids_json, target_ids_json, payload_json
            FROM AtomicOperations ORDER BY id"""
    )
    out = []
    for aid, eid, tid, rid, sc, sl, axis, op, ek, sources, targets, payload in rows:
        pl = _json(payload, {})
        out.append({
            "id": aid,
            "eventId": eid,
            "timepointId": tid,
            "relationId": rid,
            "subtypeCode": sc,
            "subtypeLabel": sl,
            "axis": axis,
            "op": op,
            "edgeKind": ek,
            "sourceIds": _json(sources, []),
            "targetIds": _json(targets, []),
            "payload": pl,
        })
    return out


def index_atomic_operations(operations: list[dict[str, Any]]) -> tuple[dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]]]:
    """Index normalized `AtomicOperations` dicts by `(relationId, timepointId, eventId)`."""
    by_rel: dict[Any, list[dict[str, Any]]] = defaultdict(list)
    by_tp: dict[Any, list[dict[str, Any]]] = defaultdict(list)
    by_ev: dict[Any, list[dict[str, Any]]] = defaultdict(list)
    for ao in operations:
        rid = ao.get("relationId") if "relationId" in ao else ao.get("relation_id")
        tid = ao.get("timepointId") if "timepointId" in ao else ao.get("timepoint_id")
        eid = ao.get("eventId") if "eventId" in ao else ao.get("event_id")
        if rid is not None:
            by_rel[rid].append(ao)
        if tid is not None:
            by_tp[tid].append(ao)
        if eid is not None:
            by_ev[eid].append(ao)
    return by_rel, by_tp, by_ev


def _ao_field(ao: dict[str, Any], camel: str, snake: str, default: Any = None) -> Any:
    if camel in ao:
        return ao[camel]
    if snake in ao:
        return ao[snake]
    return default


def _ao_ids(ao: dict[str, Any], camel: str, snake: str) -> list[Any]:
    if camel in ao and isinstance(ao[camel], list):
        return ao[camel]
    return _json(ao.get(snake), [])


def _ao_payload(ao: dict[str, Any]) -> dict[str, Any]:
    pl = ao.get("payload")
    if isinstance(pl, dict):
        return pl
    return _json(ao.get("payload_json"), {})


def ao_participant_entity_ids(ao: dict[str, Any]) -> set[Any]:
    """Return participating `Entities.id` values for an `AtomicOperation` (excluding `Duties.id`)."""
    pl = _ao_payload(ao)
    if pl.get("domain") == "duty":
        return set()
    srcs = _ao_ids(ao, "sourceIds", "source_ids_json")
    tgts = _ao_ids(ao, "targetIds", "target_ids_json")
    ek = _ao_field(ao, "edgeKind", "edge_kind")
    if ek == "E_D":
        return set(srcs)
    return set(srcs) | set(tgts)


def match_relation_atomic_ops(
    rel_id: Any,
    event_id: Any,
    relation_type: str,
    sub_eid: Any,
    obj_eid: Any,
    aos_by_rel: dict[Any, list[dict[str, Any]]],
    aos_by_ev: dict[Any, list[dict[str, Any]]],
    canonical_map: dict[Any, Any] | None = None,
) -> list[dict[str, Any]]:
    """Match an edge `(sub_eid -> obj_eid)` to its exact `AtomicOperations` without cross-edge event pollution."""
    direct = list(aos_by_rel.get(rel_id, ()))
    if direct:
        return direct
    expected_eks = EXPECTED_EDGE_KINDS.get(relation_type, ())
    if event_id is None or not expected_eks:
        return []
    canon = canonical_map or {}
    s_set = {sub_eid, canon.get(sub_eid, sub_eid)}
    o_set = {obj_eid, canon.get(obj_eid, obj_eid)}
    matched: list[dict[str, Any]] = []
    for ao in aos_by_ev.get(event_id, ()):
        ek = _ao_field(ao, "edgeKind", "edge_kind")
        if ek not in expected_eks:
            continue
        srcs = {x for x in _ao_ids(ao, "sourceIds", "source_ids_json")}
        tgts = {x for x in _ao_ids(ao, "targetIds", "target_ids_json")}
        srcs_c = srcs | {canon.get(x, x) for x in srcs}
        tgts_c = tgts | {canon.get(x, x) for x in tgts}
        if relation_type == "前后演变":
            if (s_set & srcs_c) and (o_set & tgts_c):
                matched.append(ao)
        else:
            if ((s_set & srcs_c) and (o_set & tgts_c)) or ((o_set & srcs_c) and (s_set & tgts_c)):
                matched.append(ao)
    return matched


def match_timepoint_atomic_ops(
    tp_id: Any,
    entity_id: Any,
    event_id: Any,
    aos_by_tp: dict[Any, list[dict[str, Any]]],
    aos_by_ev: dict[Any, list[dict[str, Any]]],
    canonical_map: dict[Any, Any] | None = None,
) -> list[dict[str, Any]]:
    """Match a timepoint `(tp_id, entity_id)` to its `AtomicOperations` without bystander pollution."""
    if event_id is None:
        return list(aos_by_tp.get(tp_id, ()))
    canon = canonical_map or {}
    e_set = {entity_id, canon.get(entity_id, entity_id)}
    seen_ids: set[Any] = set()
    out: list[dict[str, Any]] = []
    for ao in aos_by_tp.get(tp_id, ()):
        aid = ao.get("id")
        seen_ids.add(aid)
        out.append(ao)
    for ao in aos_by_ev.get(event_id, ()):
        aid = ao.get("id")
        if aid in seen_ids:
            continue
        tid = _ao_field(ao, "timepointId", "timepoint_id")
        part_ids = ao_participant_entity_ids(ao)
        part_c = part_ids | {canon.get(x, x) for x in part_ids}
        if tid == tp_id or bool(e_set & part_c):
            seen_ids.add(aid)
            out.append(ao)
    return out


def derive_change_group(axis: str | None, op: str | None, subtype_label: str | None) -> str:
    lbl = subtype_label or ""
    if "合并" in lbl or "并入" in lbl or "合掌" in lbl:
        return "职责与职掌变化" if "合掌" in lbl else ("编制变化" if "职位" in lbl else "合并")
    if "分拆" in lbl or "拆分" in lbl or "分出" in lbl or "分设" in lbl or "分掌" in lbl:
        return "职责与职掌变化" if "分掌" in lbl else ("编制变化" if "职位" in lbl else "分拆")
    if op in ("Attach", "Detach") or "隶属" in lbl or "改隶" in lbl or "兼管" in lbl or "下属" in lbl or "独立" in lbl:
        return "隶属变化"
    if op in ("Assign", "Revoke"):
        return "职责与职掌变化" if axis == "C" and ("职事" in lbl or "职掌" in lbl) else (
            "编制变化" if ("职位" in lbl or "兼领" in lbl or "归属" in lbl) else AXIS_TO_CHANGE_GROUP.get(axis or "", "存废变化")
        )
    if op == "UpdateAttr" or "员额" in lbl or "品级" in lbl or "改名" in lbl or "改称" in lbl:
        if "员额" in lbl or "品级" in lbl or "官职" in lbl or "职位" in lbl:
            return "编制变化"
        return "改名与改置"
    if op == "Transform" or "改置" in lbl:
        return "编制变化" if ("官职" in lbl or "职位" in lbl) else "改名与改置"
    return AXIS_TO_CHANGE_GROUP.get(axis or "", "存废变化")


def _transform_kind(code: int | None, lbl: str) -> str:
    if "并入" in lbl:
        return "incorporate"
    if "合并" in lbl or "合成" in lbl or "合掌" in lbl:
        return "merge"
    if "分拆" in lbl or "拆分" in lbl or "分出" in lbl or "分设" in lbl or "分掌" in lbl:
        return "split"
    if "改置" in lbl:
        return "reorganize"
    if code == 7:
        return "incorporate"
    if code in (8, 9):
        return "merge"
    if code in (4, 5, 6):
        return "split"
    return "reorganize"


def derive_event_type(ops: list[dict[str, Any]], lifecycle_effect: str | None) -> str:
    if not ops:
        if lifecycle_effect == "activate":
            return "establish"
        if lifecycle_effect == "deactivate":
            return "abolish"
        return "record"
    priority = [
        "Transform", "UpdateAttr", "Remove", "Add",
        "Attach", "Detach", "Assign", "Revoke",
    ]
    ops_sorted = sorted(
        ops,
        key=lambda o: priority.index(_ao_field(o, "op", "op")) if _ao_field(o, "op", "op") in priority else 99,
    )
    top = ops_sorted[0]
    op = _ao_field(top, "op", "op") or ""
    lbl = _ao_field(top, "subtypeLabel", "subtype_label") or ""
    code = _ao_field(top, "subtypeCode", "subtype_code")
    ek = _ao_field(top, "edgeKind", "edge_kind") or ""
    pl = _ao_payload(top)
    if op == "Add" and ("复置" in lbl or "恢复" in lbl or pl.get("is_restore")):
        return "restore"
    if op == "Transform":
        return _transform_kind(code, lbl)
    if op == "UpdateAttr":
        if code in (22, 23) or pl.get("attr_key") == "name" or "改名" in lbl or "改称" in lbl:
            return "rename"
        if code == 25:
            if pl.get("role_after") or pl.get("sub_variant") == "25b_nature":
                return "nature_change"
            if pl.get("grade_after") or pl.get("sub_variant") == "25a_grade":
                return "grade_change"
            return "attribute_change"
        return "staffing_change"
    if op in ("Assign", "Revoke") and (ek == "E_D" or "职事" in lbl or "职掌" in lbl):
        if pl.get("is_shared") or "共掌" in lbl or pl.get("sub_variant") in ("15b_shared", "17b_shared"):
            return "duty_shared"
        if code in (14, 16):
            return "duty_change"
        return "duty_transfer"
    return OP_TO_EVENT_TYPE.get(op, "record")


def derive_relation_subtype(rel_type: str, ops: list[dict[str, Any]]) -> str | None:
    if rel_type != "前后演变" or not ops:
        return None
    priority = ["Transform", "UpdateAttr", "Assign", "Revoke"]
    ordered = sorted(
        ops,
        key=lambda o: priority.index(_ao_field(o, "op", "op")) if _ao_field(o, "op", "op") in priority else 99,
    )
    for o in ordered:
        op = _ao_field(o, "op", "op")
        lbl = _ao_field(o, "subtypeLabel", "subtype_label") or ""
        code = _ao_field(o, "subtypeCode", "subtype_code")
        ek = _ao_field(o, "edgeKind", "edge_kind")
        pl = _ao_payload(o)
        if op == "Transform":
            kind = _transform_kind(code, lbl)
            if kind == "incorporate":
                return "演变·并入"
            if kind == "merge":
                return "演变·合并"
            if kind == "split":
                return "演变·分拆"
            return "演变·改置"
        if op == "UpdateAttr" and (code in (22, 23) or pl.get("attr_key") == "name" or "改名" in lbl or "改称" in lbl):
            return "演变·改称"
        if ek == "E_D" or "职事" in lbl or "职掌" in lbl:
            return "职掌·移交"
    return None


def derive_review_status(ops: list[dict[str, Any]], default_when_ops: str = "auto_v2") -> str:
    if not ops:
        return "非变化"
    statuses = []
    for o in ops:
        pl = _ao_payload(o)
        st = pl.get("review_status")
        if st:
            statuses.append(str(st))
    if "待核" in statuses:
        return "待核"
    if "已归类" in statuses:
        return "已归类"
    return statuses[0] if statuses else default_when_ops


def derive_timepoint_classification(ops: list[dict[str, Any]], lifecycle_effect: str | None) -> tuple[str, str, str, str]:
    """Return `(event_type, change_group, change_type, change_review_status)` for a `Timepoints` row."""
    ev_type = derive_event_type(ops, lifecycle_effect)
    if not ops:
        return ev_type, "非变化", "非变化", "auto_v2"
    cg = "、".join(dict.fromkeys(
        derive_change_group(_ao_field(o, "axis", "axis"), _ao_field(o, "op", "op"), _ao_field(o, "subtypeLabel", "subtype_label"))
        for o in ops
    ))
    ct = "、".join(dict.fromkeys(
        (_ao_field(o, "subtypeLabel", "subtype_label") or _ao_field(o, "op", "op") or "")
        for o in ops
        if (_ao_field(o, "subtypeLabel", "subtype_label") or _ao_field(o, "op", "op"))
    )) or "非变化"
    rev = derive_review_status(ops, "auto_v2")
    return ev_type, cg, ct, rev


def derive_relation_classification(rel_type: str, ops: list[dict[str, Any]]) -> tuple[str | None, int | None, str, str, str]:
    """Return `(relation_subtype, subtype_code, change_group, change_type, change_review_status)` for a `Relationships` row."""
    r_sub = derive_relation_subtype(rel_type, ops)
    if not ops:
        return r_sub, None, "非变化", "非变化", "auto_v2"
    first_code = next((_ao_field(o, "subtypeCode", "subtype_code") for o in ops if _ao_field(o, "subtypeCode", "subtype_code") is not None), None)
    cg = "、".join(dict.fromkeys(
        derive_change_group(_ao_field(o, "axis", "axis"), _ao_field(o, "op", "op"), _ao_field(o, "subtypeLabel", "subtype_label"))
        for o in ops
    ))
    ct = "、".join(dict.fromkeys(
        (_ao_field(o, "subtypeLabel", "subtype_label") or _ao_field(o, "op", "op") or "")
        for o in ops
        if (_ao_field(o, "subtypeLabel", "subtype_label") or _ao_field(o, "op", "op"))
    )) or "非变化"
    rev = derive_review_status(ops, "auto_v2")
    return r_sub, first_code, cg, ct, rev


def format_v2_quota(quota_min: int | None, quota_max: int | None, quota_text: str | None = None) -> tuple[int | None, str | None]:
    """Derive legacy `(staff_quota, quantity_kind)` from V2 `quota_min` / `quota_max`."""
    staff_quota = quota_min if quota_min is not None else quota_max
    if quota_min is not None and quota_min == quota_max:
        quantity_kind = "exact"
    elif quota_min is not None or quota_max is not None:
        quantity_kind = "range"
    else:
        quantity_kind = None
    return staff_quota, quantity_kind


def duty_transfers(operations: list[dict[str, Any]], canonical: dict[Any, Any] | None = None):
    """Pair the recorded holder's revocation and assignment for one event and one duty."""
    canonical = canonical or {}
    by_duty: dict[tuple[Any, Any, Any], dict[str, list[tuple[Any, dict[str, Any]]]]] = defaultdict(lambda: defaultdict(list))
    for action in operations:
        code, label = action["subtypeCode"], action["subtypeLabel"]
        if action["edgeKind"] != "E_D" or (code not in (15, 17) and "移交" not in (label or "")) or action["op"] not in ("Revoke", "Assign"):
            continue
        if "移交" not in (label or "") or "共掌" in (label or "") or action["payload"].get("is_shared"):
            continue
        if action["eventId"] is None or action["timepointId"] is None:
            continue
        if len(action["sourceIds"]) != 1 or len(action["targetIds"]) != 1:
            continue
        holder, duty = action["sourceIds"][0], action["targetIds"][0]
        if not isinstance(holder, int) or not isinstance(duty, int):
            continue
        by_duty[(action["eventId"], duty, code)][action["op"]].append((canonical.get(holder, holder), action))
    for (event, duty, code), group in by_duty.items():
        if len({s for s, _ in group["Revoke"]}) > 1 and len({t for t, _ in group["Assign"]}) > 1:
            continue
        for source, revoke in group["Revoke"]:
            for target, assign in group["Assign"]:
                if source == target:
                    continue
                a, b = revoke["id"], assign["id"]
                pair_id = 9_000_000 + (a + b) * (a + b + 1) // 2 + b
                yield dict(
                    id=pair_id,
                    source=source,
                    target=target,
                    eventId=event,
                    dutyId=duty,
                    dutyName=revoke["payload"].get("duty") or assign["payload"].get("duty") or "",
                    subtypeCode=code,
                    subtypeLabel=revoke["subtypeLabel"],
                    subject_id=revoke["timepointId"],
                    object_id=assign["timepointId"],
                    atomicOperations=[revoke, assign],
                )
