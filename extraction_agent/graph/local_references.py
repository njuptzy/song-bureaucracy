"""Validate entry-local entity references before projecting them to the ER format."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
import re


def bind(raw: dict, text: str, ground, issues: list[dict], *, admission) -> dict:
    compiled = deepcopy(raw)
    declarations = {}
    counts = Counter(
        row["local_id"] for group in ("entities", "non_entity_mentions")
        for row in (compiled[group] if isinstance(compiled.get(group), list) else [])
        if isinstance(row, dict) and isinstance(row.get("local_id"), str)
    )
    for group, allowed in (("entities", admission.ENTITY_TYPES),
                           ("non_entity_mentions", admission.NON_ENTITY_TYPES)):
        rows = compiled.get(group, [])
        if not isinstance(rows, list):
            issues.append({"path": group, "reason": "invalid_record_group", "payload": rows})
            rows = []
        compiled[group] = []
        for i, row in enumerate(rows):
            key = row.get("local_id") if isinstance(row, dict) else None
            if not isinstance(key, str) or not re.fullmatch(r"L[1-9][0-9]*", key) or counts[key] != 1:
                error = "invalid_or_duplicate_local_id"
            elif not admission.clean_name(row.get("title")) or not isinstance(row.get("type"), str) or row["type"] not in allowed:
                error = "invalid_local_declaration"
            elif not ground(row.get("quote"), text) or not isinstance(row.get("supporting_quotes", []), list) or any(
                not ground(q, text) for q in row.get("supporting_quotes", [])
            ):
                error = "unverified_local_declaration"
            else:
                compiled[group].append(row)
                if group == "entities":
                    declarations[key] = row
                continue
            issues.append({"path": f"{group}[{i}]", "reason": error, "payload": row})

    # Walk the same endpoint contract as admission. No title-based fallback:
    # an unknown reference must be resolved in the source-aware review pass.
    rejected = []
    for fact in admission._facts(compiled, text):
        fields, relation, error = admission._layout(fact)
        resolved = {}
        refs = {}
        actors = []
        for field in fields:
            ids = admission._values(fact.data, field)
            if not ids or any(key not in declarations for key in ids):
                error = "unresolved_local_reference"
                break
            types = {declarations[key]["type"] for key in ids}
            if len(types) != 1 or fact.data.get(field + "_type") not in (None, *types):
                error = "conflicting_local_type"
                break
            labels = [declarations[key]["title"] for key in ids]
            multiple = field in ("sources", "targets")
            refs[field] = ids if multiple else ids[0]
            resolved[field] = labels if multiple else labels[0]
            resolved[field + "_type"] = next(iter(types))
            actors.append([(key, declarations[key]["type"]) for key in ids])
        if not error and relation:
            for a in actors[0]:
                for b in actors[1]:
                    error = admission._relation_error(relation, a, b, fact.data)
                    if error:
                        break
                if error:
                    break
        if error:
            path = ".".join(map(str, fact.path))
            issues.append({"path": path, "reason": error, "payload": deepcopy(fact.original)})
            rejected.append(fact.path)
        else:
            fact.original.update(resolved, local_refs=refs)

    # Delete by descending original index, leaving the model draft intact for review.
    for path in reversed(rejected):
        parent = compiled
        for key in path[:-1]:
            parent = parent[key]
        del parent[path[-1]]
    return compiled
