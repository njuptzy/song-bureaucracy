"""Read-only review index. A group shares a question, never a verdict."""

from __future__ import annotations

import json
import sqlite3
from collections import Counter
from pathlib import Path


def _identity_key(source: dict) -> tuple | None:
    """Group only one pending occurrence with the same entry-local evidence."""
    decisions = source.get("identity_decisions")
    record = source.get("record")
    path = source.get("path")
    if (source.get("review_scope") != "entity_admission"
            or not isinstance(decisions, list) or len(decisions) != 1
            or not isinstance(record, dict) or not isinstance(path, list) or not path):
        return None
    decision = decisions[0]
    if not isinstance(decision, dict) or decision.get("status") != "unresolved":
        return None
    entry = source.get("dict_entry_id")
    title = decision.get("original_name")
    quote = source.get("quotation")
    candidates = decision.get("candidates")
    evidence = decision.get("evidence")
    if (not isinstance(entry, int) or decision.get("source_entry_id") != entry
            or not isinstance(title, str) or not title.strip()
            or not isinstance(quote, str) or not quote.strip()
            or not isinstance(candidates, list) or not candidates
            or not all(isinstance(c, str) and c.strip() for c in candidates)
            or not isinstance(evidence, list) or len(evidence) != 1
            or not isinstance(evidence[0], dict) or evidence[0].get("entry_id") != entry
            or evidence[0].get("quotation") != quote):
        return None

    # Resolve the local ID of this endpoint, not the other side of a relation.
    at = decision.get("path")
    if not isinstance(at, list) or at[:len(path)] != path:
        return None
    slot = at[len(path):]
    if len(slot) not in (1, 2) or not isinstance(slot[0], str):
        return None
    if path[0] == "entities":
        local_id = record.get("local_id")
        kind = record.get("type")
    else:
        refs = record.get("local_refs", {})
        if not isinstance(refs, dict):
            return None
        field = "entity" if path[0] == "aliases" else slot[0]
        local_id = refs.get(field)
        if len(slot) == 2 and field in refs:
            idx = slot[1]
            if not isinstance(local_id, list) or not isinstance(idx, int) or not 0 <= idx < len(local_id):
                return None
            local_id = local_id[idx]
        kind = record.get(f"{field}_type", record.get("title_type") if path[0] == "aliases" else None)
    if local_id is not None and (not isinstance(local_id, str) or not local_id.strip()):
        return None
    if kind is not None and kind not in ("机构", "官职"):
        return None

    event = source.get("event", {})
    if not isinstance(event, dict):
        return None
    scope = []
    for key in ("raw_time", "era_scope", "period"):
        values = [item.get(key) for item in (decision, event, record) if item.get(key)]
        if not all(isinstance(value, str) for value in values) or len(set(values)) > 1:
            return None
        scope.append(values[0] if values else "")
    return entry, title, local_id, kind, tuple(sorted(candidates)), quote, *scope


def write_review_queue(conn: sqlite3.Connection, path: Path) -> dict:
    """Export all open rows exactly once, keeping indeterminate mentions separate."""
    groups = {}
    counts = Counter()
    rows = conn.execute(
        "SELECT id, summary, sources_json FROM DataConflicts WHERE resolution_status='open' ORDER BY id"
    )
    for cid, summary, raw in rows:
        try:
            source = json.loads(raw)
        except (TypeError, ValueError):
            source = raw
        data = source if isinstance(source, dict) else {}
        category = data.get("reason") or data.get("review_scope")
        if not isinstance(category, str) or not category:
            category = "unclassified"
        key = _identity_key(data) if category == "identity_unresolved" else None
        group = groups.setdefault(key or cid, {"category": category, "conflict_ids": [], "records": []})
        group["conflict_ids"].append(cid)
        group["records"].append({"id": cid, "summary": summary, "source": source})
        counts[category] += 1

    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as out:
        for group in groups.values():
            out.write(json.dumps(group, ensure_ascii=False) + "\n")
    return {
        "open_records": sum(counts.values()),
        "review_groups": len(groups),
        "records_by_category": dict(counts),
        "groups_by_category": dict(Counter(group["category"] for group in groups.values())),
    }
