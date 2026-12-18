"""Keep grounded entry-local identities separate from global name resolution."""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass

from . import scoped_identity as scope
from .entity_admission import ENTITY_TYPES, clean_name, _same_evidence


@dataclass
class LocalEntity:
    title: str
    entry: dict
    decisions: list


def _unlinked(bundle, local):
    """Keep the old spelling local when only the declaration was renamed."""
    entry = bundle["entry"]
    eid = entry["entry_id"]
    decisions = bundle["identity_decisions"]
    renamed = defaultdict(list)
    mentions = {m.path: m for m in scope._mentions(bundle)}
    declared = {m.title for m in mentions.values() if m.is_declaration}
    excluded = {scope.name(r.get("title")) for _, r in scope._as_dicts(
        bundle["compiled"].get("non_entity_mentions"))}
    for d in decisions:
        m = mentions.get(tuple(d["path"]))
        if (not m or not m.is_declaration or not m.quotation or not m.kind
                or d.get("source_entry_id") != eid or d.get("status") != "resolved"
                or scope.name(d.get("resolved_name")) != m.title):
            continue
        if any(ev.get("entry_id") == eid and ev.get("quotation") == m.quotation
               for _, ev in scope._as_dicts(d.get("evidence"))):
            renamed[scope.name(d.get("original_name"))].append(m)

    keys = {}
    for d in decisions:
        m = mentions.get(tuple(d["path"]))
        if (not m or m.is_declaration or m.local_id is not None or not m.quotation or m.declared_kind
                or m.title in declared or m.title in excluded or len(renamed[m.title]) != 1
                or d.get("source_entry_id") != eid or d.get("status") != "unresolved"
                or d.get("requires_resolution", True) or scope.name(d.get("original_name")) != m.title
                or scope.name(d.get("resolved_name")) != m.title):
            continue
        owner, = renamed[m.title]
        if (owner.era and m.era and owner.era != m.era) or not any(
                ev.get("entry_id") == eid and ev.get("quotation") == m.quotation
                for _, ev in scope._as_dicts(d.get("evidence"))):
            continue
        # Carry only the original model type, never the other identity's dates or attributes.
        group = (m.title, m.era, m.quotation)
        if group not in keys:
            key = f"\ue000{eid}:ref:{len(keys)}\ue001"
            keys[group] = key
            local[key] = LocalEntity(clean_name(d["original_name"]), entry, [])
            bundle["compiled"]["entities"].append({"title": key, "type": owner.kind, "quote": m.quotation})
        key = keys[group]
        m.slot[m.key] = key
        local[key].decisions.append(dict(d))


def _keep_numbered_groups(bundle, local):
    """Do not split a uniquely signed local ID between a global and a pending identity."""
    entry = bundle["entry"]
    eid = entry["entry_id"]
    groups = defaultdict(list)
    for m in scope._mentions(bundle):
        if isinstance(m.local_id, str) and m.local_id:
            groups[m.local_id].append(m)
    if not groups:
        return
    excluded = {row.get("local_id") for _, row in scope._as_dicts(bundle["compiled"].get("non_entity_mentions"))
                if isinstance(row.get("local_id"), str)}
    history = defaultdict(list)
    for d in bundle["identity_decisions"]:
        if d.get("source_entry_id") == eid:
            history[tuple(d["path"])].append(d)
    for ref, group in groups.items():
        owners = [m for m in group if m.is_declaration]
        if ref in excluded or len(owners) != 1 or not owners[0].kind or not owners[0].quotation:
            continue
        owner = owners[0]
        records = [d for m in group for d in history[m.path]]
        if not any(d.get("status") == "unresolved" for d in records):
            continue
        def original(m):
            return clean_name(history[m.path][0]["original_name"]) if history[m.path] else m.title
        title = original(owner)
        if (not title or any(scope.name(original(m)) != scope.name(title) for m in group)
                or any(m.declared_kind and m.declared_kind != owner.kind for m in group)
                or len({m.era for m in group if m.era}) > 1):
            continue
        if any(scope.name(row.get("title")) == scope.name(title) and isinstance(row.get("quote"), str)
               and any(_same_evidence(row["quote"], m.quotation) for m in group)
               for _, row in scope._as_dicts(bundle["compiled"].get("non_entity_mentions"))):
            continue
        key = f"\ue000{eid}:id:{owner.path[1]}\ue001"
        local[key] = LocalEntity(title, entry, [dict(d) for d in records])
        for m in group:
            m.slot[m.key] = key
        for d in records:
            d["requires_resolution"] = False


def _bind(bundle, locals_by_key):
    entry = bundle["entry"]
    decisions = bundle["identity_decisions"]
    eid = entry["entry_id"]
    required = {tuple(d["path"]): d for d in decisions if d.get("status") == "unresolved"}
    if not required:
        return
    mentions = scope._mentions(bundle)
    names = defaultdict(list)
    ids = defaultdict(list)
    exclusions = defaultdict(list)
    for _, row in scope._as_dicts(bundle["compiled"].get("non_entity_mentions")):
        exclusions[scope.name(row.get("title"))].append(row.get("quote"))
        if isinstance(row.get("local_id"), str):
            ids[row["local_id"]].append(None)
    for m in mentions:
        if not m.is_declaration:
            continue
        old = required.get(m.path, {}).get("original_name") or m.title
        names[scope.name(old)].append(m)
        if isinstance(m.local_id, str):
            ids[m.local_id].append(m)

    bound = {}
    for m in mentions:
        d = required.get(m.path)
        if not d or d.get("source_entry_id") != eid:
            continue
        title = clean_name(d.get("original_name"))
        if not title or scope.name(d.get("resolved_name")) != m.title:
            continue
        # Legacy declarations may cite a typed fact rather than carry a
        # separate definition. Admission below requires the fact's own quote.
        implicit = m.is_declaration and not m.row.get("quote") and not d.get("evidence")
        if not implicit and (not m.quotation or not any(
                ev.get("entry_id") == eid and ev.get("quotation") == m.quotation
                for _, ev in scope._as_dicts(d.get("evidence")))):
            continue
        if any(isinstance(q, str) and _same_evidence(q, m.quotation) for q in exclusions[scope.name(title)]):
            continue
        if m.is_declaration:
            if m.declared_kind not in ENTITY_TYPES:
                continue
            if m.local_id is not None and (not isinstance(m.local_id, str) or not m.local_id
                                           or len(ids[m.local_id]) != 1):
                continue
            owner = m
        else:
            if m.local_id is not None:
                if not isinstance(m.local_id, str) or not m.local_id:
                    continue
                candidates = ids[m.local_id]
            else:
                candidates = names[scope.name(title)]
                if not candidates and m.declared_kind in ENTITY_TYPES and d.get("requires_resolution"):
                    # The normal admission pass creates the declaration from
                    # this explicit endpoint type only if the fact passes.
                    key = f"\ue000{eid}:typed:{len(locals_by_key)}\ue001"
                    locals_by_key[key] = LocalEntity(title, entry, [dict(d)])
                    m.slot[m.key] = key
                    d["requires_resolution"] = False
                    continue
                if len(candidates) > 1:
                    candidates = [c for c in candidates if c.quotation == m.quotation
                                  and (not m.declared_kind or c.declared_kind == m.declared_kind)]
            if len(candidates) != 1:
                continue
            owner = candidates[0]
            if (owner is None or owner.path not in bound
                    or scope.name(bound[owner.path].title) != scope.name(title)
                    or (m.declared_kind and owner.declared_kind != m.declared_kind)
                    or (m.era and owner.era and m.era != owner.era)):
                continue
        if owner is m:
            key = f"\ue000{eid}:{m.path[1]}\ue001"
            local = LocalEntity(title, entry, [])
            locals_by_key[key] = bound[m.path] = local
        else:
            key = owner.slot[owner.key]
            local = bound[owner.path]
        local.decisions.append(dict(d))
        m.slot[m.key] = key
        # Leave the original ER result unresolved. Only the local reference
        # is now usable by the regular quotation, type and relation checks.
        d["requires_resolution"] = False


def localize(bundles):
    """Build private graph inputs. The archived proposals and paths stay intact."""
    local = {}
    result = []
    for bundle in bundles:
        if any(d.get("status") == "unresolved" for d in bundle.get("identity_decisions") or [] if isinstance(d, dict)):
            bundle = deepcopy(bundle)
            _keep_numbered_groups(bundle, local)
            _bind(bundle, local)
            _unlinked(bundle, local)
        result.append(bundle)
    return result, local


def display(value, local):
    """Project internal participant keys back to original names in public JSON."""
    if isinstance(value, str) and value in local:
        return local[value].title
    if isinstance(value, dict):
        return {k: display(v, local) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [display(v, local) for v in value]
    return value
