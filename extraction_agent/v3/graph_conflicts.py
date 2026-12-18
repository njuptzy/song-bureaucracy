"""Record unresolved graph overlaps for expert review after model edits."""
from __future__ import annotations

from collections import defaultdict
import json
import sqlite3


def record_graph_conflicts(conn: sqlite3.Connection) -> int:
    """Record each surviving rename/hierarchy pair once, without judging its dates."""
    rename_edges = defaultdict(list)
    for rid, src, dst in conn.execute("""
        SELECT DISTINCT r.id, s.entity_id, t.entity_id
        FROM AtomicOperations a JOIN Relationships r ON a.relation_id=r.id
        JOIN Timepoints s ON s.id=r.subject_tp_id JOIN Timepoints t ON t.id=r.object_tp_id
        WHERE a.axis='D' AND a.op='UpdateAttr' AND a.subtype_code=22
          AND r.relation_type='前后演变' ORDER BY r.id
    """):
        rename_edges[frozenset((src, dst))].append(rid)
    if not rename_edges:
        return 0

    seen = set()
    for (raw,) in conn.execute("SELECT sources_json FROM DataConflicts WHERE conflict_type='fact_conflict'"):
        try:
            source = json.loads(raw)
        except (ValueError, TypeError):
            continue
        if isinstance(source, dict) and source.get("review_scope") == "rename_hierarchy":
            seen.add((source.get("rename_relation_id"), source.get("hierarchy_relation_id")))

    def evidence(rid):
        return [{"citation_id": cid, "dict_entry_id": eid, "citation": label, "quotation": quote}
                for cid, eid, label, quote in conn.execute("""
                    SELECT id, dict_entry_id, citation, quotation FROM Citations
                    WHERE target_table='Relationships' AND target_id=? ORDER BY id
                """, (rid,))]

    added = 0
    for hierarchy, parent, child, upper, lower in conn.execute("""
        SELECT r.id, s.entity_id, t.entity_id, p.title, c.title
        FROM Relationships r JOIN Timepoints s ON s.id=r.subject_tp_id
        JOIN Timepoints t ON t.id=r.object_tp_id
        JOIN Entities p ON p.id=s.entity_id JOIN Entities c ON c.id=t.entity_id
        WHERE r.relation_type='上下级机构' ORDER BY r.id
    """):
        for rename in rename_edges.get(frozenset((parent, child)), ()):
            if (rename, hierarchy) in seen:
                continue
            records = []
            for rid in (rename, hierarchy):
                cursor = conn.execute("""
                    SELECT r.id, r.relation_type, r.edge_action, s.entity_id AS subject_id,
                           t.entity_id AS object_id, s.raw_time AS subject_time, t.raw_time AS object_time
                    FROM Relationships r JOIN Timepoints s ON s.id=r.subject_tp_id
                    JOIN Timepoints t ON t.id=r.object_tp_id WHERE r.id=?
                """, (rid,))
                records.append({**dict(zip((col[0] for col in cursor.description), cursor.fetchone())),
                                "citations": evidence(rid)})
            sources = {"review_scope": "rename_hierarchy", "rename_relation_id": rename,
                       "hierarchy_relation_id": hierarchy, "relations": records,
                       "entry_ids": sorted({c["dict_entry_id"] for row in records for c in row["citations"]})}
            summary = f"「{upper}」与「{lower}」既有改名记录 R{rename}，又有上下级记录 R{hierarchy}，请核对时期与主体。"
            conn.execute("""
                INSERT INTO DataConflicts(entity_id, relation_id, conflict_type, summary, sources_json, resolution_status)
                VALUES (?, ?, 'fact_conflict', ?, ?, 'open')
            """, (parent, hierarchy, summary, json.dumps(sources, ensure_ascii=False)))
            added += 1
    return added
