"""Unified deterministic 25-subtype projection across all 4 orthogonal axes and duties.

Self-contained V5 implementation calling only extraction_agent.graph.atomic_deriver
and extraction_agent.graph.schema (zero cross-version import of v1_4/events.py).
"""

from __future__ import annotations

from collections import defaultdict
import json
import sqlite3
from typing import Any, Callable

from extraction_agent.graph.atomic_deriver import SUBTYPE_LABELS, derive_event_atomic_subtypes
from extraction_agent.graph.schema import parse_quota


def _copy_citations(
    db: sqlite3.Connection,
    target_table: str,
    target_id: int,
    origin_table: str,
    origin_ids: list[int],
) -> None:
    for origin_id in origin_ids:
        db.execute(
            """
            INSERT INTO Citations(
                target_table, target_id, dict_entry_id, citation, quotation,
                source_doc_id, source_spans_json
            )
            SELECT ?, ?, dict_entry_id, citation, quotation, source_doc_id, source_spans_json
            FROM Citations
            WHERE target_table = ? AND target_id = ?
            EXCEPT
            SELECT target_table, target_id, dict_entry_id, citation, quotation,
                   source_doc_id, source_spans_json
            FROM Citations
            WHERE target_table = ? AND target_id = ?
            """,
            (target_table, target_id, origin_table, origin_id, target_table, target_id),
        )


def _connected_components(nodes: list[int], edges: list[tuple[int, int]]) -> list[list[int]]:
    neighbors: dict[int, set[int]] = defaultdict(set)
    for a, b in edges:
        neighbors[a].add(b)
        neighbors[b].add(a)
    remaining = set(nodes) | set(neighbors.keys())
    groups: list[list[int]] = []
    while remaining:
        stack = [min(remaining)]
        comp: set[int] = set()
        while stack:
            cur = stack.pop()
            if cur in remaining:
                remaining.remove(cur)
                comp.add(cur)
                stack.extend(neighbors[cur])
        groups.append(sorted(comp))
    return groups


def _derive_non_duty_operations(
    points: dict[int, sqlite3.Row],
    rels: dict[int, sqlite3.Row],
    state_events: dict[int, str],
    rel_meta: dict[int, dict[str, Any]],
    claims_by_tid: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Derive 1–13, 18–25 atomic operations for one confirmed event."""
    out: list[dict[str, Any]] = []
    ops: list[dict[str, Any]] = []
    transforms: dict[int, tuple[int, int]] = {}

    for tid, row in points.items():
        ev_type = state_events.get(tid)
        claim = claims_by_tid.get(tid, {})
        actor = str(row["entity_id"])
        if ev_type == "rename" and row["lifecycle_effect"] == "preserve":
            code = 22 if row["type"] == "机构" else 23
            out.append({
                "tid": tid,
                "axis": "D",
                "op": "UpdateAttr",
                "attr_key": "name",
                "source": actor,
                "target": actor,
                "edge_kind": None,
                "summary": row["summary"],
                "name_before": claim.get("before"),
                "name_after": claim.get("after"),
                "subtype_code": code,
                "subtype_label": SUBTYPE_LABELS[code],
            })
        elif ev_type in ("grade_change", "nature_change") and row["type"] == "官职":
            is_grade = ev_type == "grade_change"
            attr = "grade" if is_grade else "role"
            ops.append({
                "op": "Retype",
                "tid": tid,
                "target": actor,
                f"{attr}_before": claim.get("before"),
                f"{attr}_after": claim.get("after") or claim.get("grade" if is_grade else "nature"),
            })
        elif ev_type in ("establish", "restore") and row["lifecycle_effect"] == "activate":
            ops.append({
                "op": "Add",
                "target": actor,
                "tid": tid,
                "is_restore": ev_type == "restore",
            })
        elif ev_type == "abolish" and row["lifecycle_effect"] == "deactivate":
            ops.append({
                "op": "Remove",
                "target": actor,
                "tid": tid,
            })

    for rid, row in rels.items():
        a_tid, b_tid = row["subject_tp_id"], row["object_tp_id"]
        s_ent, t_ent = str(points[a_tid]["entity_id"]), str(points[b_tid]["entity_id"])
        action, kind = row["edge_action"], row["relation_type"]
        meta = rel_meta.get(rid, {})
        claim = claims_by_tid.get(a_tid, {})
        base = {"rids": [rid], "relation_type": kind, "source": s_ent, "target": t_ent}

        if kind == "编制隶属" and meta.get("quota_change"):
            ops.append({
                **base,
                "op": "Reweight",
                "inst": s_ent,
                "office": t_ent,
                "quota_before": claim.get("before"),
                "quota_after": claim.get("quota") or claim.get("after"),
            })
        elif action in ("attach", "detach"):
            ops.append({
                **base,
                "op": action.title(),
                "parent": s_ent,
                "child": t_ent,
                "is_multi_parent": row["control_mode"] == "dual",
            })
        elif action in ("assign", "revoke"):
            inst, office = (t_ent, s_ent) if kind == "兼管" else (s_ent, t_ent)
            ops.append({
                **base,
                "op": action.title(),
                "inst": inst,
                "office": office,
            })
        elif action == "evolve":
            # Epistemic guard: if either endpoint's lifecycle is 'attest' (unknown),
            # preserve the grounded Relationships edge without fabricating Transform #3–#9.
            if (
                points[a_tid]["lifecycle_effect"] in ("preserve", "deactivate")
                and points[b_tid]["lifecycle_effect"] in ("preserve", "activate")
            ):
                transforms[rid] = (a_tid, b_tid)

    # Connect succession pairs within this event by canonical entity ID.
    actor_pairs = {
        rid: (points[a_tid]["entity_id"], points[b_tid]["entity_id"])
        for rid, (a_tid, b_tid) in transforms.items()
    }
    for comp in _connected_components([], list(actor_pairs.values())):
        comp_set = set(comp)
        rids = [rid for rid, (src_e, _) in actor_pairs.items() if src_e in comp_set]
        pairs = [
            (str(points[a_tid]["entity_id"]), str(points[b_tid]["entity_id"]))
            for a_tid, b_tid in (transforms[rid] for rid in rids)
        ]
        sources = [s for s, _ in pairs]
        targets = [t for _, t in pairs]
        for rid, (s, t) in zip(rids, pairs):
            a_tid, b_tid = transforms[rid]
            if points[a_tid]["lifecycle_effect"] == "preserve":
                targets.append(s)
            if points[b_tid]["lifecycle_effect"] == "preserve":
                sources.append(t)
        ops.append({
            "op": "Transform",
            "sources": sources,
            "targets": targets,
            "evolution_pairs": pairs,
            "rids": rids,
        })

    entity_types = {str(row["entity_id"]): row["type"] for row in points.values()}
    for item in derive_event_atomic_subtypes(ops, entity_types):
        code = item["subtype_code"]
        if code == 11:
            subject_tid = rels[item["rids"][0]]["subject_tp_id"]
            if claims_by_tid.get(subject_tid, {}).get("independent") is not True:
                item["subtype_code"] = None
                item["subtype_label"] = "解除隶属"
        elif code == 24:
            before_q = parse_quota(item.get("quota_before"))
            after_q = parse_quota(item.get("quota_after"))
            if before_q[0] is not None and after_q[0] is not None:
                item["sub_variant"] = "24a_count"
            elif {before_q[2], after_q[2]} == {"indeterminate", "per_office"}:
                item["sub_variant"] = "24b_mode"
        elif code == 25:
            item["sub_variant"] = "25a_grade" if "grade_after" in item else "25b_nature"

        if item["op"] == "Add" and "tid" not in item:
            matches = [
                tid for tid, row in points.items()
                if str(row["entity_id"]) == item["target"] and row["lifecycle_effect"] == "activate"
            ]
            if len(matches) != 1:
                continue
            item["tid"] = matches[0]
        out.append(item)

    return out


def _insert_atomic_operation(db: sqlite3.Connection, event_id: int, item: dict[str, Any]) -> int:
    payload = dict(item)
    tid = payload.pop("tid", None)
    rids = payload.pop("rids", [])
    if payload["op"] == "Transform":
        src, dst = payload["sources"], payload["targets"]
    elif payload["op"] == "Remove":
        src, dst = [payload["target"]], []
    else:
        src = [payload["source"]] if "source" in payload else []
        dst = [payload["target"]]
    if rids:
        payload["relation_ids"] = rids
    oid = db.execute(
        """
        INSERT INTO AtomicOperations(
            event_id, timepoint_id, relation_id, axis, op, edge_kind,
            subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            event_id,
            tid,
            rids[0] if len(rids) == 1 else None,
            payload["axis"],
            payload["op"],
            payload["edge_kind"],
            payload["subtype_code"],
            payload["subtype_label"],
            json.dumps([int(x) for x in src]),
            json.dumps([int(x) for x in dst]),
            json.dumps(payload, ensure_ascii=False),
        ),
    ).lastrowid
    _copy_citations(
        db,
        "AtomicOperations",
        oid,
        "Relationships" if rids else "Timepoints",
        rids if rids else [tid],
    )
    return oid


def _materialize_duties(
    db: sqlite3.Connection,
    duty_records: list[tuple[dict[str, Any], int, int | None]],
    cite_fn: Callable[[str, int, list[dict[str, Any]]], None],
) -> dict[str, int]:
    """Write Duties, DutyAssignments, and Axis-C E_D AtomicOperations (#14, #15a/b, #16, #17a/b)."""
    if not duty_records:
        return {"duties": 0, "duty_assignments": 0, "duty_ops": 0}

    points = {
        tid: (holder, event_id)
        for tid, holder, event_id in db.execute("SELECT id, entity_id, event_id FROM Timepoints")
    }
    entity_types = {str(eid): etype for eid, etype in db.execute("SELECT id, type FROM Entities")}

    # Only explicitly paired duty records unify the same duty across holders.
    parents: dict[tuple[str, str | None, int], tuple[str, str | None, int]] = {}

    def find_root(key: tuple[str, str | None, int]) -> tuple[str, str | None, int]:
        while key in parents:
            parents[key] = parents.get(parents[key], parents[key])
            key = parents[key]
        return key

    for claim, a_tid, b_tid in duty_records:
        duty_name = claim["duty_name"]
        duty_cat = claim.get("duty_category")
        action = claim["action"]
        holder, event_id = points[a_tid]
        if action != "attest" and event_id is None:
            raise ValueError("职事变化缺少事件编号")
        if b_tid is None:
            if action not in ("attest", "assign", "revoke"):
                raise ValueError("职事移交或共掌需要双方")
            continue
        other, other_event = points[b_tid]
        if (
            action not in ("attest", "transfer", "share", "unshare")
            or event_id != other_event
            or holder == other
            or entity_types[str(holder)] != entity_types[str(other)]
        ):
            raise ValueError("同一职事的移交或共掌须有同一事件内两个不同的同类主体")
        left = find_root((duty_name, duty_cat, holder))
        right = find_root((duty_name, duty_cat, other))
        if left != right:
            parents[right] = left

    duty_ids: dict[tuple[str, str | None, int], int] = {}
    assignments_count = 0
    ops_count = 0

    for claim, a_tid, b_tid in duty_records:
        duty_name = claim["duty_name"]
        duty_cat = claim.get("duty_category")
        change = claim["action"]
        holder, event_id = points[a_tid]
        root_key = find_root((duty_name, duty_cat, holder))
        if root_key not in duty_ids:
            duty_ids[root_key] = db.execute(
                """
                INSERT INTO Duties(canonical_name, category, description, identity_scope)
                VALUES (?, ?, ?, ?)
                """,
                (duty_name, duty_cat, claim["summary"], f"entity:{root_key[2]}"),
            ).lastrowid
        did = duty_ids[root_key]

        shared = b_tid is not None and change != "transfer"
        if change == "transfer":
            actions = [(a_tid, "revoke"), (b_tid, "assign")]
        elif shared:
            b_action = {"share": "assign", "unshare": "revoke", "attest": "attest"}[change]
            actions = [(a_tid, "attest"), (b_tid, b_action)]
        else:
            actions = [(a_tid, change)]

        raw_ops: list[dict[str, Any]] = []
        for tid, action in actions:
            ent_id = points[tid][0]
            aid = db.execute(
                """
                INSERT INTO DutyAssignments(
                    event_id, duty_id, timepoint_id, entity_id, action, is_shared, scope_note
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (event_id, did, tid, ent_id, action, int(shared), claim["summary"]),
            ).lastrowid
            assignments_count += 1
            cite_fn("DutyAssignments", aid, claim["evidence"])
            if action != "attest":
                raw_ops.append({
                    "op": action.title(),
                    "edge_kind": "E_D",
                    "holder": str(ent_id),
                    "duty": duty_name,
                    "duty_category": duty_cat,
                    "duty_id": did,
                    "tid": tid,
                })

        # Derive transfer strictly per explicitly paired claim; unrelated single-holder
        # revoke + assign in the same event NEVER synthesize a transfer.
        for op in derive_event_atomic_subtypes(raw_ops, entity_types):
            ent_id = int(op["holder"])
            if shared:
                kind = entity_types[op["holder"]]
                code = 15 if kind == "机构" else 17
                op.update(
                    subtype_code=code,
                    subtype_label=kind + "同期共掌",
                    sub_variant=f"{code}b_shared",
                    is_shared=True,
                    continuing_holder=holder,
                    membership_action=change,
                )
            oid = db.execute(
                """
                INSERT INTO AtomicOperations(
                    event_id, timepoint_id, axis, op, edge_kind,
                    subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json
                )
                VALUES (?, ?, 'C', ?, 'E_D', ?, ?, ?, ?, ?)
                """,
                (
                    event_id,
                    op["tid"],
                    op["op"],
                    op["subtype_code"],
                    op["subtype_label"],
                    json.dumps([ent_id]),
                    json.dumps([did]),
                    json.dumps(op, ensure_ascii=False),
                ),
            ).lastrowid
            ops_count += 1
            cite_fn("AtomicOperations", oid, claim["evidence"])

    return {
        "duties": len(duty_ids),
        "duty_assignments": assignments_count,
        "duty_ops": ops_count,
    }


def project_events_and_operations(
    db: sqlite3.Connection,
    *,
    state_events: dict[int, str],
    rel_meta: dict[int, dict[str, Any]],
    event_links: list[tuple[int, int]],
    claims_by_tid: dict[int, dict[str, Any]],
    duty_records: list[tuple[dict[str, Any], int, int | None]],
    cite_fn: Callable[[str, int, list[dict[str, Any]]], None],
) -> dict[str, int]:
    """Deterministically build Events, Duties, DutyAssignments, and all 25-subtype AtomicOperations."""
    dynamic_rels: dict[int, sqlite3.Row] = {}
    for rid, meta in rel_meta.items():
        row = db.execute("SELECT * FROM Relationships WHERE id = ?", (rid,)).fetchone()
        if row is not None and (row["edge_action"] != "attest" or meta.get("quota_change")):
            dynamic_rels[rid] = row

    dynamic_nodes = [tid for tid, kind in state_events.items() if kind and kind != "record"]
    pairs: list[tuple[int, int]] = [(r["subject_tp_id"], r["object_tp_id"]) for r in dynamic_rels.values()]
    pairs.extend(event_links)
    for claim, a_tid, b_tid in duty_records:
        if claim["action"] != "attest":
            dynamic_nodes.append(a_tid)
            if b_tid is not None:
                pairs.append((a_tid, b_tid))

    events_created = 0
    non_duty_ops = 0

    for comp in _connected_components(dynamic_nodes, pairs):
        points = {
            tid: db.execute(
                """
                SELECT p.*, e.title, e.type
                FROM Timepoints p
                JOIN Entities e ON e.id = p.entity_id
                WHERE p.id = ?
                """,
                (tid,),
            ).fetchone()
            for tid in comp
        }
        rels = {rid: r for rid, r in dynamic_rels.items() if r["subject_tp_id"] in points}
        placeholders = ",".join("?" for _ in comp)
        raw_time = db.execute(
            f"""
            SELECT t.raw_time
            FROM Timepoints t
            JOIN NormalizedTimes n ON n.timepoint_id = t.id
            WHERE t.id IN ({placeholders})
            ORDER BY (n.time_type = 'exact') DESC,
                     (n.day IS NOT NULL) DESC,
                     (n.month IS NOT NULL) DESC,
                     t.id ASC
            LIMIT 1
            """,
            comp,
        ).fetchone()[0]
        summary = "；".join(dict.fromkeys(points[tid]["summary"] for tid in comp))
        event_id = db.execute(
            "INSERT INTO Events(raw_time, summary) VALUES (?, ?)",
            (raw_time, summary),
        ).lastrowid
        events_created += 1

        db.executemany("UPDATE Timepoints SET event_id = ? WHERE id = ?", [(event_id, tid) for tid in comp])
        _copy_citations(db, "Events", event_id, "Timepoints", comp)
        if rels:
            rel_ids = list(rels.keys())
            db.executemany("UPDATE Relationships SET event_id = ? WHERE id = ?", [(event_id, rid) for rid in rel_ids])
            _copy_citations(db, "Events", event_id, "Relationships", rel_ids)

        actors = [
            dict(r)
            for r in db.execute(
                """
                SELECT DISTINCT p.entity_id, e.title, p.lifecycle_effect AS role
                FROM Timepoints p
                JOIN Entities e ON e.id = p.entity_id
                WHERE p.event_id = ?
                ORDER BY p.entity_id
                """,
                (event_id,),
            )
        ]
        db.execute(
            "UPDATE Events SET participants_json = ? WHERE id = ?",
            (json.dumps(actors, ensure_ascii=False), event_id),
        )

        derived = _derive_non_duty_operations(points, rels, state_events, rel_meta, claims_by_tid)
        for item in derived:
            _insert_atomic_operation(db, event_id, item)
            non_duty_ops += 1

    duty_stats = _materialize_duties(db, duty_records, cite_fn)
    return {
        "events": events_created,
        "non_duty_ops": non_duty_ops,
        **duty_stats,
    }
