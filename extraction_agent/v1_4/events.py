"""Project the current entry's V1 tool decisions into the graph, in its transaction."""
import json
from collections import defaultdict

from extraction_agent.graph.atomic_deriver import derive_event_atomic_subtypes, SUBTYPE_LABELS
from extraction_agent.graph.schema import parse_quota


def _cite(conn, table, target, origin, ids):
    for key in ids:
        conn.execute("""
            INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,
                                  source_doc_id,source_spans_json)
            SELECT ?,?,dict_entry_id,citation,quotation,source_doc_id,source_spans_json
            FROM Citations WHERE target_table=? AND target_id=?
            EXCEPT SELECT target_table,target_id,dict_entry_id,citation,quotation,
                          source_doc_id,source_spans_json FROM Citations
            WHERE target_table=? AND target_id=?""", (table, target, origin, key, table, target))


def _groups(nodes, edges):
    # Explicit sharing of a timepoint binds changes. Equal date strings do not.
    neighbors = defaultdict(set)
    for a, b in edges:
        neighbors[a].add(b)
        neighbors[b].add(a)
    remaining = set(nodes) | neighbors.keys()
    while remaining:
        pending = [min(remaining)]
        group = set()
        while pending:
            point = pending.pop()
            if point in remaining:
                remaining.remove(point)
                group.add(point)
                pending.extend(neighbors[point])
        yield sorted(group)


def _operations(points, edges, event_types, subtypes, facts_by_tid):
    # Use IDs as actor keys to keep homonyms separate in the shared classifier.
    ops, transforms = [], {}
    for tid, p in points.items():
        kind = event_types.get(tid)
        fact = facts_by_tid.get(tid, {})
        if kind == "rename" and p["lifecycle_effect"] == "preserve":
            code = 22 if p["type"] == "机构" else 23
            actor = str(p["entity_id"])
            yield dict(tid=tid, axis="D", op="UpdateAttr", attr_key="name",
                       source=actor, target=actor, edge_kind=None, summary=p["summary"],
                       name_before=fact.get("before"), name_after=fact.get("after"),
                       subtype_code=code, subtype_label=SUBTYPE_LABELS[code])
        if kind in ("grade_change", "nature_change") and p["type"] == "官职":
            grade = kind == "grade_change"
            attr = "grade" if grade else "role"
            ops.append(dict(op="Retype", tid=tid, target=str(p["entity_id"]),
                            **{attr + "_before": fact.get("before"),
                               attr + "_after": fact.get("after") or fact.get("grade" if grade else "nature")}))
        if kind in ("establish", "restore") and p["lifecycle_effect"] == "activate":
            ops.append(dict(op="Add", target=str(p["entity_id"]), tid=tid, is_restore=kind == "restore"))
        elif kind == "abolish" and p["lifecycle_effect"] == "deactivate":
            ops.append(dict(op="Remove", target=str(p["entity_id"]), tid=tid))
    for rid, row in edges.items():
        a, b = row["subject_tp_id"], row["object_tp_id"]
        s, t = str(points[a]["entity_id"]), str(points[b]["entity_id"])
        action, kind = row["edge_action"], row["relation_type"]
        fact = facts_by_tid.get(a, {})
        raw = dict(rids=[rid], relation_type=kind, source=s, target=t)
        if kind == "编制隶属" and fact.get("action") == "quota_change":
            ops.append(dict(raw, op="Reweight", inst=s, office=t, quota_before=fact.get("before"),
                            quota_after=fact.get("quota") or fact.get("after")))
        elif action in ("attach", "detach"):
            ops.append(dict(raw, op=action.title(), parent=s, child=t,
                            is_multi_parent=row["control_mode"] == "dual"))
        elif action in ("assign", "revoke"):
            inst, office = (t, s) if kind == "兼管" else (s, t)
            ops.append(dict(raw, op=action.title(), inst=inst, office=office))
        elif action == "evolve":
            flags = {event_types.get(a), event_types.get(b), subtypes[rid]}
            if "duty_transfer" in flags:
                continue
            if "rename" in flags:
                ops.append(dict(raw, op="Rename"))
            elif (points[a]["lifecycle_effect"] in ("preserve", "deactivate")
                  and (not facts_by_tid or points[b]["lifecycle_effect"] in ("preserve", "activate"))):
                transforms[rid] = (a, b)
    # V4 emits distinct timepoints for the same actor on different edges.
    # Within one confirmed event, connect the succession graph by entity ID.
    actor_pairs = {rid: (points[a]["entity_id"], points[b]["entity_id"])
                   for rid, (a, b) in transforms.items()}
    for group in _groups([], actor_pairs.values()):
        rids = [r for r, (a, _) in actor_pairs.items() if a in group]
        pairs = [(str(points[a]["entity_id"]), str(points[b]["entity_id"]))
                 for a, b in (transforms[r] for r in rids)]
        sources = [s for s, t in pairs]
        targets = [t for s, t in pairs]
        for r, (s, t) in zip(rids, pairs):
            a, b = transforms[r]
            if points[a]["lifecycle_effect"] == "preserve":
                targets.append(s)
            if points[b]["lifecycle_effect"] == "preserve":
                sources.append(t)
        ops.append(dict(op="Transform", sources=sources, targets=targets,
                        evolution_pairs=pairs, rids=rids))
    types = {str(p["entity_id"]): p["type"] for p in points.values()}
    for item in derive_event_atomic_subtypes(ops, types):
        code = item["subtype_code"]
        if code == 11 and facts_by_tid:
            subject = edges[item["rids"][0]]["subject_tp_id"]
            if facts_by_tid[subject].get("independent") is not True:
                item.update(subtype_code=None, subtype_label="解除隶属")
        if code == 24:
            before, after = (parse_quota(item[key]) for key in ("quota_before", "quota_after"))
            if before[0] is not None and after[0] is not None:
                item["sub_variant"] = "24a_count"
            elif {before[2], after[2]} == {"indeterminate", "per_office"}:
                item["sub_variant"] = "24b_mode"
        if code == 25:
            item["sub_variant"] = "25a_grade" if "grade_after" in item else "25b_nature"
        # The classifier may suggest an Add for a newly attached child. Accept
        # it only if the model actually supplied that child's activation point.
        if item["op"] == "Add" and "tid" not in item:
            matches = [tid for tid, p in points.items()
                       if str(p["entity_id"]) == item["target"] and p["lifecycle_effect"] == "activate"]
            if len(matches) != 1:
                continue
            item["tid"] = matches[0]
        yield item


def _write_operation(conn, event, item):
    tid = item.pop("tid", None)
    rids = item.pop("rids", [])
    if item["op"] == "Transform":
        src, dst = item["sources"], item["targets"]
    elif item["op"] == "Remove":
        src, dst = [item["target"]], []
    else:
        src, dst = ([item["source"]] if "source" in item else []), [item["target"]]
    if rids:
        item["relation_ids"] = rids
    oid = conn.execute("""
        INSERT INTO AtomicOperations(event_id,timepoint_id,relation_id,axis,op,edge_kind,
            subtype_code,subtype_label,source_ids_json,target_ids_json,payload_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (event, tid, rids[0] if len(rids) == 1 else None, item["axis"], item["op"], item["edge_kind"],
         item["subtype_code"], item["subtype_label"], json.dumps(list(map(int, src))),
         json.dumps(list(map(int, dst))), json.dumps(item, ensure_ascii=False))).lastrowid
    _cite(conn, "AtomicOperations", oid, "Relationships" if rids else "Timepoints", rids or [tid])


def finalize_entry(conn, event_types, relation_subtypes, *, event_links=(), facts_by_tid=None):
    """Called before releasing the outermost savepoint. Never commit independently."""
    edges = {}
    facts_by_tid = facts_by_tid or {}
    for rid in relation_subtypes:
        row = conn.execute("SELECT * FROM Relationships WHERE id=?", (rid,)).fetchone()
        quota_change = facts_by_tid.get(row["subject_tp_id"], {}).get("action") == "quota_change"
        if (row["edge_action"] != "attest" or quota_change) and row["event_id"] is None:
            edges[rid] = row
    nodes = [tid for tid, kind in event_types.items() if kind and kind != "record"]
    pairs = [(r["subject_tp_id"], r["object_tp_id"]) for r in edges.values()]
    pairs.extend(event_links)
    for group in _groups(nodes, pairs):
        points = {tid: conn.execute("""
            SELECT p.*,e.title,e.type FROM Timepoints p JOIN Entities e ON e.id=p.entity_id
            WHERE p.id=?""", (tid,)).fetchone() for tid in group}
        rels = {rid: r for rid, r in edges.items() if r["subject_tp_id"] in points}
        prior = {p["event_id"] for p in points.values() if p["event_id"] is not None}
        if len(prior) > 1:
            raise ValueError("动态关系引用了不同的既有事件，须分别建立对应时间点")
        if prior:
            event = prior.pop()
        else:
            p = points[group[0]]
            raw_time, summary = p["raw_time"], p["summary"]
            if event_links and any(a in points for a, _ in event_links):
                # The first row can be a single participant, or a year-only
                # overview. Keep all participant descriptions and prefer the
                # most precise attested date of this explicitly shared event.
                summary = "；".join(dict.fromkeys(row["summary"] for row in points.values()))
                raw_time = conn.execute(f"""
                    SELECT t.raw_time FROM Timepoints t
                    JOIN NormalizedTimes n ON n.timepoint_id=t.id
                    WHERE t.id IN ({','.join('?' for _ in group)})
                    ORDER BY (n.time_type='exact') DESC, (n.day IS NOT NULL) DESC,
                             (n.month IS NOT NULL) DESC, t.id LIMIT 1""", group).fetchone()[0]
            event = conn.execute("INSERT INTO Events(raw_time,summary) VALUES (?,?)",
                                 (raw_time, summary)).lastrowid
        for table, ids in (("Timepoints", group), ("Relationships", rels)):
            conn.executemany(f"UPDATE {table} SET event_id=? WHERE id=?", [(event, i) for i in ids])
            _cite(conn, "Events", event, table, ids)
        actors = [dict(r) for r in conn.execute("""
            SELECT DISTINCT p.entity_id,e.title,p.lifecycle_effect AS role
            FROM Timepoints p JOIN Entities e ON p.entity_id=e.id WHERE p.event_id=?""", (event,))]
        conn.execute("UPDATE Events SET participants_json=? WHERE id=?",
                     (json.dumps(actors, ensure_ascii=False), event))
        fresh = {tid: event_types.get(tid) for tid in group if points[tid]["event_id"] is None}
        for item in _operations(points, rels, fresh, relation_subtypes, facts_by_tid):
            _write_operation(conn, event, item)
