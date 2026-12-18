"""Apply a reviewer's grounded changes to a copy of one entry, as a single transaction."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
import json
from typing import Callable


_STATIC = {"entities_attest", "relations_attest", "duties_attest"}
_DECLARATIONS = {"entities", "non_entity_mentions"}
_GROUPS = _STATIC | _DECLARATIONS | {"aliases", "events", "omitted_facts", "evidence_dispositions"}


def apply_review(raw: dict, review: dict, full_text: str,
                 ground: Callable[[str, str], str | None], *, bind) -> tuple[dict, dict]:
    draft = deepcopy(raw)
    audit = {"status": "unchanged", "changes": [], "pending": []}

    def reject(reason):
        audit["status"] = "pending"
        audit["pending"].append({"reason": reason, "quote": None})
        return raw, audit

    def grounded(quote):
        return isinstance(quote, str) and bool(quote.strip()) and bool(ground(quote, full_text))

    def justified(record):
        return (isinstance(record, dict) and grounded(record.get("quote"))
                and isinstance(record.get("reason"), str) and bool(record["reason"].strip()))

    def valid_quote(row, fallback=None):
        return (isinstance(row, dict) and grounded(row.get("quote", fallback))
                and isinstance(row.get("supporting_quotes", []), list)
                and all(grounded(q) for q in row.get("supporting_quotes", [])))

    if not isinstance(review, dict) or not all(isinstance(review.get(k), list) for k in ("changes", "pending")):
        audit["invalid_review"] = deepcopy(review)
        return reject("invalid_review_format")
    audit["pending"] = deepcopy(review["pending"])
    audit["changes"] = [dict(c, original=None) if isinstance(c, dict) else {"invalid": c}
                        for c in deepcopy(review["changes"])]
    if not all(justified(item) for item in audit["pending"]):
        return reject("unverified_pending_item")

    # Indices refer to the input. Leave deletion slots in place until all changes are staged.
    touched, removals = set(), []
    declared_ids = {r.get("local_id") for g in _DECLARATIONS if isinstance(raw.get(g), list)
                    for r in raw[g] if isinstance(r, dict) and isinstance(r.get("local_id"), str)}
    for change in audit["changes"]:
        group, index, row = (change.get(k) for k in ("group", "index", "row"))
        if not isinstance(group, str) or group not in _GROUPS or not {"index", "row"} <= change.keys():
            return reject("invalid_change_target")
        parent = draft.setdefault("static_attestations", {}) if group in _STATIC else draft
        source = raw.get("static_attestations", {}) if group in _STATIC else raw
        if not isinstance(parent, dict) or not isinstance(parent.setdefault(group, []), list):
            return reject("invalid_record_group")
        rows = parent[group]
        if index is not None:
            if type(index) is not int or not 0 <= index < len(source.get(group, [])):
                return reject("invalid_change_index")
            change["original"] = deepcopy(source[group][index])
            if (group, index) in touched:
                return reject("duplicate_change_target")
            touched.add((group, index))
        if not justified(change):
            return reject("unverified_change")
        if row is None:
            if index is None:
                return reject("missing_new_record")
            removals.append((group, index))
            continue
        if not isinstance(row, dict) or (group != "evidence_dispositions" and not valid_quote(row)):
            return reject("unverified_replacement")
        if group == "events":
            ops = row.get("atomic_ops")
            if not isinstance(ops, list) or not ops or any(
                not isinstance(op, dict) or not valid_quote(op, row["quote"] if op.get("use_event_quote") is True else None)
                for op in ops
            ):
                return reject("invalid_reviewed_operation")
        if group == "evidence_dispositions" and not (isinstance(row.get("source_item_id"), str)
                                                    and isinstance(row.get("reason"), str) and row["reason"].strip()):
            return reject("invalid_evidence_disposition")
        if index is None:
            if row in rows:
                return reject("duplicate_addition")
            if group in _DECLARATIONS:
                if not isinstance(row.get("local_id"), str) or row["local_id"] in declared_ids:
                    return reject("invalid_or_reused_local_id")
                declared_ids.add(row["local_id"])
            rows.append(deepcopy(row))
        else:
            if group in _DECLARATIONS and (not isinstance(change["original"], dict)
                                           or row.get("local_id") != change["original"].get("local_id")):
                return reject("changed_local_id")
            rows[index] = deepcopy(row)

    for group, index in sorted(removals, reverse=True):
        del (draft["static_attestations"] if group in _STATIC else draft)[group][index]
    if draft != raw:
        # Do not reject an unrelated correction for an issue already present in the draft.
        def problems(data):
            issues = []
            bind(data, full_text, ground, issues)
            return Counter((i["reason"], json.dumps(i["payload"], sort_keys=True)) for i in issues)

        if problems(draft) - problems(raw):
            return reject("invalid_reviewed_references")
        audit["status"] = "applied"
    elif audit["pending"]:
        audit["status"] = "pending"
    return draft, audit
