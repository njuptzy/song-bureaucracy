"""Shared domain checks for extraction, publication and human revisions."""
import json
from sqlite3 import Connection

I, O = "机构", "官职"
SAME_LAYER = {(I, I), (O, O)}
ENDPOINTS = {
    "上下级机构": {(I, I)}, "官职上下级": {(O, O)}, "编制隶属": {(I, O)},
    "兼管": {(I, I), (O, I)}, "官职兼任": {(O, O)}, "前后演变": SAME_LAYER,
    # A collective may describe different kinds of members; it is not a hierarchy.
    "统称与实例": {(x, y) for x in (I, O) for y in (I, O)},
}
ATOMIC_RULES = {
    1: ("A", {"Add"}), 2: ("A", {"Remove"}),
    **{code: ("A", {"Transform"}) for code in range(3, 10)},
    10: ("B", {"Attach"}), 11: ("B", {"Detach"}),
    12: ("B", {"Attach", "Detach"}), 13: ("B", {"Attach", "Detach"}),
    **{code: ("C", {"Assign", "Revoke"}) for code in (14, 15, 16, 17, 20, 21)},
    18: ("C", {"Assign"}), 19: ("C", {"Revoke"}),
    **{code: ("D", {"UpdateAttr"}) for code in range(22, 26)},
}


def relation_endpoint_error(relation_type, source_type, target_type, *, same_entity=False):
    if relation_type not in ENDPOINTS:
        return f"未知关系类型：{relation_type}"
    if (source_type, target_type) not in ENDPOINTS[relation_type]:
        return f"{relation_type}关系端点类型不一致：{source_type} → {target_type}"
    if same_entity:
        return f"{relation_type}不能指向自身"
    return None


def atomic_spec_error(axis, op, code):
    if code is None:  # 03 allows an unclassified operation, but never an unknown axis or verb.
        valid = any(a == axis and op in ops for a, ops in ATOMIC_RULES.values())
    else:
        a, ops = ATOMIC_RULES.get(code, (None, ()))
        valid = a == axis and op in ops
    return None if valid else f"原子操作与 25 细类不符：{axis}/{op}/{code}"


def terminated_sources(op, sources, targets, payload):
    """Return the entity IDs whose institution or office this operation ends."""
    if payload.get("domain") == "duty" or payload.get("is_partial"):
        return set()
    if op == "Remove":
        return set(sources)
    if op == "Transform":
        if payload.get("subtype_code") == 4 and payload.get("source_survives"):
            return set()
        return set(sources) - set(targets)
    return set()


def invalid_relations(conn: Connection):
    errors = {}
    for rid, kind, sid, oid, st, ot in conn.execute("""
        SELECT r.id,r.relation_type,s.id,o.id,s.type,o.type FROM Relationships r
        LEFT JOIN Timepoints a ON a.id=r.subject_tp_id LEFT JOIN Entities s ON s.id=a.entity_id
        LEFT JOIN Timepoints b ON b.id=r.object_tp_id LEFT JOIN Entities o ON o.id=b.entity_id
    """):
        reason = relation_endpoint_error(kind, st, ot, same_entity=sid == oid)
        if reason:
            errors[rid] = reason
    return errors


def _records(conn, query, params):
    cursor = conn.execute(query, params)
    fields = [column[0] for column in cursor.description]
    return [dict(zip(fields, row)) for row in cursor]


def quarantine_relations(conn, reasons):
    """Move the disputed edge, directly bound operations and all their evidence together."""
    for rid, reason in reasons.items():
        rel, = _records(conn, "SELECT * FROM Relationships WHERE id=?", (rid,))
        ops = _records(conn, "SELECT * FROM AtomicOperations WHERE relation_id=?", (rid,))
        evidence = _records(conn, """
            SELECT * FROM Citations WHERE (target_table='Relationships' AND target_id=?)
            OR (target_table='AtomicOperations' AND target_id IN
                (SELECT id FROM AtomicOperations WHERE relation_id=?)) ORDER BY id
        """, (rid, rid))
        points = _records(conn, """
            SELECT t.*,e.title,e.type FROM Timepoints t JOIN Entities e ON e.id=t.entity_id
            WHERE t.id IN (?,?)
        """, (rel['subject_tp_id'], rel['object_tp_id']))
        source = {"reason": "relation_contract", "detail": reason, "relation": rel,
                  "operations": ops, "endpoints": points, "citations": evidence,
                  "entry_ids": sorted({c["dict_entry_id"] for c in evidence})}
        conn.execute("""INSERT INTO DataConflicts (conflict_type,summary,sources_json,resolution_status)
                        VALUES ('fact_conflict',?,?,'open')""",
                     (reason, json.dumps(source, ensure_ascii=False)))
        conn.executemany("DELETE FROM Citations WHERE id=?", [(c['id'],) for c in evidence])
        conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))


def hard_errors(conn):
    """Return diagnostics on a fresh extraction. Existing production data is never repaired here."""
    endpoints = invalid_relations(conn)
    specs = [rid for rid, axis, op, code in conn.execute(
        "SELECT id,axis,op,subtype_code FROM AtomicOperations") if atomic_spec_error(axis, op, code)]
    result = {"relation_endpoints": len(endpoints), "atomic_specs": len(specs)}
    for target in ("Entities", "EntityAliases", "Events", "Timepoints", "Relationships",
                   "DutyAssignments", "DutyEvolutions", "AtomicOperations"):
        result["orphan_citations_" + target] = conn.execute(
            f"SELECT COUNT(*) FROM Citations c LEFT JOIN {target} t ON t.id=c.target_id "
            "WHERE c.target_table=? AND t.id IS NULL", (target,)).fetchone()[0]
        if target != "AtomicOperations":  # Counted separately below for stable report keys.
            result["missing_evidence_" + target] = conn.execute(
                f"SELECT COUNT(*) FROM {target} t WHERE NOT EXISTS (SELECT 1 FROM Citations c "
                "WHERE c.target_table=? AND c.target_id=t.id)", (target,)).fetchone()[0]
    result["relation_event_mismatches"] = conn.execute("""
        SELECT count(*) FROM Relationships r JOIN Timepoints a ON a.id=r.subject_tp_id
        JOIN Timepoints b ON b.id=r.object_tp_id WHERE r.edge_action <> 'attest'
          AND (a.event_id IS NOT r.event_id OR b.event_id IS NOT r.event_id)
        """).fetchone()[0]
    result["creation_wrong_timepoint"] = conn.execute("""
        SELECT count(*) FROM AtomicOperations a LEFT JOIN Timepoints t ON t.id=a.timepoint_id WHERE a.op='Add'
          AND (t.id IS NULL OR t.entity_id IS NOT json_extract(a.target_ids_json,'$[0]')
               OR t.lifecycle_effect!='activate')
        """).fetchone()[0]
    result["linked_relation_direction"] = conn.execute("""
        SELECT count(*) FROM AtomicOperations a JOIN Relationships r ON a.relation_id=r.id
        JOIN Timepoints s ON s.id=r.subject_tp_id JOIN Timepoints t ON t.id=r.object_tp_id
        WHERE NOT EXISTS (SELECT 1 FROM json_each(a.source_ids_json) WHERE value=s.entity_id)
           OR NOT EXISTS (SELECT 1 FROM json_each(a.target_ids_json) WHERE value=t.entity_id)
        """).fetchone()[0]
    result["missing_normalized"] = conn.execute("""
        SELECT count(*) FROM Timepoints t LEFT JOIN NormalizedTimes n ON n.timepoint_id=t.id
        WHERE n.timepoint_id IS NULL""").fetchone()[0]
    result["operations_without_citations"] = conn.execute("""
        SELECT COUNT(*) FROM AtomicOperations a WHERE NOT EXISTS (
            SELECT 1 FROM Citations c WHERE c.target_table='AtomicOperations' AND c.target_id=a.id
        )""").fetchone()[0]
    result["dynamic_relations_without_event"] = conn.execute("""
        SELECT COUNT(*) FROM Relationships WHERE edge_action <> 'attest' AND event_id IS NULL
        """).fetchone()[0]
    entity_ids = {row[0] for row in conn.execute("SELECT id FROM Entities")}
    invalid_participants = 0
    for raw, in conn.execute("SELECT participants_json FROM Events"):
        try:
            participants = json.loads(raw)
        except (TypeError, ValueError):
            invalid_participants += 1
            continue
        if not isinstance(participants, list) or any(
            not isinstance(item, dict) or type(item.get("entity_id")) is not int
            or item["entity_id"] not in entity_ids or not isinstance(item.get("role"), str)
            or not item["role"].strip() for item in participants
        ):
            invalid_participants += 1
    result["invalid_event_participants"] = invalid_participants
    return result
