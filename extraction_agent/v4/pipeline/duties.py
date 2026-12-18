"""Store holder–duty evidence without changing the holder's lifecycle."""
import json

from extraction_agent.graph.atomic_deriver import derive_event_atomic_subtypes


def write_duties(db, records, cite):
    """Write the batch once, after all participating timepoints have event IDs."""
    if not records:
        return
    points = {tid: (holder, event) for tid, holder, event in db.execute(
        "SELECT id,entity_id,event_id FROM Timepoints")}
    types = {str(i): kind for i, kind in db.execute("SELECT id,type FROM Entities")}

    # Only an explicit pair links the same duty across holders. Otherwise even
    # identical wording in two separate offices stays local to each office.
    parents = {}

    def root(key):
        while key in parents:
            parents[key] = parents.get(parents[key], parents[key])
            key = parents[key]
        return key

    for f, a, b in records:
        name, action = f["summary"], f.get("action", "attest")
        holder, event = points[a]
        if action != "attest" and event is None:
            raise ValueError("职事变化缺少事件")
        if b is None:
            if action not in ("attest", "assign", "revoke"):
                raise ValueError("职事交接或共掌需要双方")
            continue
        other, other_event = points[b]
        if (action not in ("attest", "transfer", "share", "unshare") or event != other_event
                or holder == other or types[str(holder)] != types[str(other)]):
            raise ValueError("同一职事的交接或共掌须有同一事件内两个不同的同类主体")
        left, right = root((name, holder)), root((name, other))
        if left != right:
            parents[right] = left

    duties = {}
    for f, a, b in records:
        name, change = f["summary"], f.get("action", "attest")
        holder, event = points[a]
        key = root((name, holder))
        if key not in duties:
            duties[key] = db.execute(
                "INSERT INTO Duties(canonical_name,identity_scope) VALUES(?,?)",
                (name, f"entity:{key[1]}")).lastrowid
        did = duties[key]
        shared = b is not None and change != "transfer"
        if change == "transfer":
            actions = [(a, "revoke"), (b, "assign")]
        elif shared:
            # The continuing party does not gain a new duty on each change.
            actions = [(a, "attest"), (b, {"share": "assign", "unshare": "revoke", "attest": "attest"}[change])]
        else:
            actions = [(a, change)]
        operations = []
        for tid, action in actions:
            entity = points[tid][0]
            aid = db.execute("""INSERT INTO DutyAssignments
                (event_id,duty_id,timepoint_id,entity_id,action,is_shared) VALUES(?,?,?,?,?,?)""",
                (event, did, tid, entity, action, int(shared))).lastrowid
            cite("DutyAssignments", aid, f["evidence"])
            if action != "attest":
                operations.append(dict(op=action.title(), edge_kind="E_D", holder=str(entity),
                                       duty=name, duty_id=did, tid=tid))

        # Derive a transfer from the explicitly paired fact only. Two unrelated
        # changes in one event must not imply a handover.
        for op in derive_event_atomic_subtypes(operations, types):
            entity = int(op["holder"])
            if shared:
                # The general classifier expects multiple simultaneous Assigns.
                # Here the source already attests the continuing co-holder.
                kind = types[op["holder"]]
                code = 15 if kind == "机构" else 17
                op.update(subtype_code=code, subtype_label=kind + "同期共掌",
                          sub_variant=f"{code}b_shared", is_shared=True,
                          continuing_holder=holder, membership_action=change)
            oid = db.execute("""INSERT INTO AtomicOperations
                (event_id,timepoint_id,axis,op,edge_kind,subtype_code,subtype_label,
                 source_ids_json,target_ids_json,payload_json)
                VALUES(?,?,'C',?,'E_D',?,?,?,?,?)""",
                (event, op["tid"], op["op"], op["subtype_code"], op["subtype_label"],
                 json.dumps([entity]), json.dumps([did]), json.dumps(op, ensure_ascii=False))).lastrowid
            cite("AtomicOperations", oid, f["evidence"])
