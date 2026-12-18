"""Admit explicitly typed model candidates with evidence in their own entry."""

from __future__ import annotations

from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass
import re
from typing import Any

from .atomic_deriver import strict_ground_quote
from .contract import ENDPOINTS, relation_endpoint_error


ENTITY_TYPES = frozenset({"机构", "官职"})
CATEGORIES = frozenset({"内廷机构", "中央机构", "路级机构", "州县机构", "军队机构"})
NON_ENTITY_TYPES = frozenset({"人物", "建筑", "器物", "地点", "地名", "称谓", "概念", "未详"})
ALIAS_KINDS = frozenset({"简称", "全称", "别称", "旧称"})
STATIC_GROUPS = {
    "entities_attest": "Timepoints(attest)",
    "relations_attest": "Relationships(attest)",
    "duties_attest": "DutyAssignments(attest)",
}
NAME_WRAPPERS = str.maketrans("", "", '“”"「」『』')


def clean_name(value: Any) -> str:
    return "".join(value.translate(NAME_WRAPPERS).split()) if isinstance(value, str) else ""


def _ground(value: Any, text: str) -> str | None:
    if not isinstance(value, str) or not text:
        return None
    matched = strict_ground_quote(value, text)
    if matched:
        return matched
    first_line = text.splitlines()[0].strip() if text else ""
    for part in re.split(r"(?<=[。！？；])", value.strip()):
        s = part.strip()
        if not s:
            continue
        if (len(s) >= 4 or s == first_line) and len(s) >= 2:
            sub = strict_ground_quote(s, text)
            if sub and "\n[" not in sub:
                return sub
    return None


def _restore_dropped_stage1_entity_declarations(bundle: dict) -> None:
    """Restore explicit Stage 1 entity declarations dropped solely due to short lead lines ('官名。'/'职名。')
    or skipped '[字段]' markers when an exact single-section verbatim clause exists in full_text."""
    entry = bundle.get("entry") or {}
    text = entry.get("full_text") or ""
    compiled = bundle.get("compiled")
    if not text or not isinstance(compiled, dict):
        return
    issues = (bundle.get("evidence_audit") or {}).get("issues")
    if not isinstance(issues, list) or not issues:
        return
    entities = compiled.get("entities")
    if not isinstance(entities, list):
        entities = compiled["entities"] = []
    existing = {
        (clean_name(r.get("title")), r.get("type"))
        for r in entities
        if isinstance(r, dict)
    }
    for issue in issues:
        if not isinstance(issue, dict) or issue.get("reason") != "unverified_record_quote":
            continue
        if not str(issue.get("path") or "").startswith("entities["):
            continue
        payload = issue.get("payload")
        if not isinstance(payload, dict):
            continue
        nm, st = clean_name(payload.get("title")), payload.get("type")
        if not nm or st not in ENTITY_TYPES or (nm, st) in existing:
            continue
        grounded = _ground(payload.get("quote"), text)
        if grounded and "\n[" not in grounded:
            entities.append({**payload, "quote": grounded})
            existing.add((nm, st))


@dataclass
class EntityAdmission:
    bundles: list[dict[str, Any]]
    types: dict[str, str]
    categories: dict[str, str]
    decisions: list[dict[str, Any]]
    stats: dict[str, int]


@dataclass
class Fact:
    path: tuple[str | int, ...]
    kind: str
    original: Any
    data: Any
    raw_quote: Any
    quote: str | None
    event: dict | None = None
    event_anchored: bool = True


def _alias_fields(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    normalized = dict(value)
    for key, old_key in (("entity", "title"), ("alias", "name"), ("entity_type", "title_type")):
        if not normalized.get(key) and clean_name(value.get(old_key)):
            normalized[key] = value[old_key]
    return normalized


def _facts(compiled: dict, text: str) -> list[Fact]:
    result = []

    def add(path, kind, value, event=None):
        container = value
        if event is not None and (not isinstance(value, dict) or "quote" not in value):
            container = event
        raw_quote = container.get("quote") if isinstance(container, dict) else None
        data = _alias_fields(value) if kind == "EntityAliases" else value
        result.append(Fact(path, kind, value, data, raw_quote, _ground(raw_quote, text),
                           event, event is None or _ground(event.get("quote"), text) is not None))

    def add_group(path, kind, value):
        if isinstance(value, list):
            for index, row in enumerate(value):
                add((*path, index), kind, row)
        elif value is not None:
            add(path, kind, value)

    add_group(("aliases",), "EntityAliases", compiled.get("aliases"))
    static = compiled.get("static_attestations")
    if isinstance(static, dict):
        for key, kind in STATIC_GROUPS.items():
            add_group(("static_attestations", key), kind, static.get(key))
    elif static is not None:
        add(("static_attestations",), "StaticAttestations", static)
    events = compiled.get("events")
    if isinstance(events, list):
        for index, event in enumerate(events):
            path = ("events", index)
            atoms = event.get("atomic_ops") if isinstance(event, dict) else None
            if not isinstance(atoms, list) or not atoms:
                add(path, "Events", event)
            else:
                for op_index, operation in enumerate(atoms):
                    add((*path, "atomic_ops", op_index), "AtomicOperations", operation, event=event)
    elif events is not None:
        add(("events",), "Events", events)
    return result


def _values(data: dict, key: str) -> list[str]:
    value = data.get(key)
    values = value if key in ("sources", "targets") else [value]
    if isinstance(values, list) and all(clean_name(item) for item in values):
        return values
    return []


def _layout(fact: Fact) -> tuple[tuple[str, ...], str | None, str | None]:
    """Return entity fields and the relationship contract to validate after typing."""
    data = fact.data
    if not isinstance(data, dict) or fact.kind in {"Events", "StaticAttestations"}:
        return (), None, "malformed_record"
    if fact.kind == "EntityAliases":
        keys = ("entity",)
        for key, old_key in (("entity", "title"), ("alias", "name"), ("entity_type", "title_type")):
            a, b = clean_name(data.get(key)), clean_name(data.get(old_key))
            if a and b and a != b:
                return keys, None, "ambiguous_alias_fields"
        alias = clean_name(data.get("alias"))
        if not alias:
            return keys, None, "missing_alias"
        if alias == clean_name(data.get("entity")):
            return keys, None, "alias_same_as_title"
        kind = data.get("kind")
        if not isinstance(kind, str) or kind not in ALIAS_KINDS:
            return keys, None, "unknown_alias_kind"
        if fact.quote and alias not in clean_name(fact.quote):
            return keys, None, "alias_not_in_quotation"
        return keys, None, None
    if fact.kind == "Timepoints(attest)":
        return ("entity",), None, None
    if fact.kind == "DutyAssignments(attest)":
        error = None if clean_name(data.get("duty_name")) else "missing_duty"
        return ("holder",), None, error
    if fact.kind == "Relationships(attest)":
        relation = data.get("relation_type")
        if not isinstance(relation, str) or relation not in ENDPOINTS:
            return ("subject", "object"), None, "unknown_relation_type"
        return ("subject", "object"), relation, None

    operation, edge = data.get("op"), data.get("edge_kind")
    attribute = data.get("attr_key")
    if operation in ("Attach", "Detach"):
        error = None if edge in (None, "", "E_H") else "unknown_edge_kind"
        return ("parent", "child"), "@hierarchy", error
    if operation in ("Assign", "Revoke") and edge == "E_D":
        return ("holder",), None, None if clean_name(data.get("duty")) else "missing_duty"
    if operation in ("Assign", "Revoke", "Reweight") or (operation == "UpdateAttr" and attribute == "quota"):
        if operation in ("Assign", "Revoke") and edge != "E_S":
            return (), None, "unknown_edge_kind"
        relation = data.get("relation_type") or "编制隶属"
        if relation == "兼管" or (relation == "编制隶属" and data.get("is_concurrent")):
            return ("office", "inst"), "兼管", None
        if relation in ("编制隶属", "官职兼任"):
            return ("inst", "office"), relation, None
        return ("inst", "office"), None, "unknown_relation_type"
    if operation in ("Add", "Remove", "Retype") or (operation == "UpdateAttr" and attribute != "name"):
        return ("target",), None, None
    if operation in ("Rename", "Convert", "Split", "Merge", "Transform", "UpdateAttr"):
        if data.get("domain") == "duty" or edge == "E_D" or data.get("is_partial"):
            # These old operations are accepted only with explicit typed holders.
            keys = ("source_holder", "target_holder")
            error = None if clean_name(data.get("duty")) else "missing_duty"
            return keys, None, error
        source_key = "sources" if operation == "Merge" or (operation == "Transform" and "sources" in data) else "source"
        target_key = "targets" if operation == "Split" or (operation == "Transform" and "targets" in data) else "target"
        relation = "@transform" if operation in ("Transform", "Split", "Merge") else "前后演变"
        return (source_key, target_key), relation, None
    return (), None, "unknown_operation"


def _same_evidence(a: str, b: str) -> bool:
    return bool(a and b and (a in b or b in a))


def _context_types(claims, exclusions, title, quote):
    """Only unambiguous legacy names can be looked up without local IDs."""
    rows = claims.get(title, {})
    if quote in rows:
        return rows[quote]
    scoped = {t for q, kinds in rows.items() if _same_evidence(q, quote) for t in kinds}
    if scoped or exclusions.get(title):
        return scoped
    return {t for kinds in rows.values() for t in kinds}


def _local_reference(data: dict, field: str, index: int):
    refs = data.get("local_refs", {})
    if not isinstance(refs, dict):
        return ""
    if field not in refs:
        return None
    ref = refs[field]
    if field in ("sources", "targets"):
        if not isinstance(ref, list) or len(ref) != len(_values(data, field)):
            return ""
        ref = ref[index]
    return ref if isinstance(ref, str) else ""


def declaration_problems(compiled: dict, text: str) -> list[dict]:
    """Return only contradictions and missing declarations; never infer a type."""
    problems = []
    claims = defaultdict(lambda: defaultdict(set))
    excluded = defaultdict(set)
    known_ids = set()
    requested = set()
    for group, allowed in (("entities", ENTITY_TYPES), ("non_entity_mentions", NON_ENTITY_TYPES)):
        rows = compiled.get(group)
        if not isinstance(rows, list):
            continue
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or not (name := clean_name(row.get("title"))):
                continue
            if not (q := _ground(row.get("quote"), text)):
                continue
            if not isinstance(row.get("type"), str) or row["type"] not in allowed:
                problems.append({"group": group, "index": index, "title": name, "quote": q,
                                 "previous_type": row.get("type")})
                requested.add((name, q))
            elif group == "entities":
                claims[name][q].add(row["type"])
                if isinstance(row.get("local_id"), str) and row["local_id"]:
                    known_ids.add((row["local_id"], name))
            else:
                excluded[name].add(q)
    for fact in _facts(compiled, text):
        fields, _, error = _layout(fact)
        if error or not fact.event_anchored or not fact.quote:
            continue
        for field in fields:
            if fact.data.get(f"{field}_type") is not None:
                continue
            for i, value in enumerate(_values(fact.data, field)):
                name = clean_name(value)
                ref = _local_reference(fact.data, field, i)
                if ref is not None:
                    if (ref, name) in known_ids:
                        continue
                elif len(_context_types(claims, excluded, name, fact.quote)) == 1:
                    continue
                if (name, fact.quote) in requested or any(_same_evidence(q, fact.quote) for q in excluded[name]):
                    continue
                path = [*fact.path, field]
                if field in ("sources", "targets"):
                    path.append(i)
                problems.append({"group": "missing", "title": name, "quote": fact.quote, "path": path})
                requested.add((name, fact.quote))
    return problems


def _relation_error(relation: str, first: tuple[str, str], second: tuple[str, str], row: dict) -> str | None:
    actual = relation
    if relation == "@hierarchy":
        if row.get("relation_type") == "兼管":
            actual = "兼管"
        elif first[1] == second[1] == "官职":
            actual = "官职上下级"
        else:
            actual = "兼管" if row.get("is_concurrent") else "上下级机构"
    elif relation == "@transform":
        actual = "前后演变"
    return relation_endpoint_error(actual, first[1], second[1], same_entity=first == second and relation != "@transform")


def _canonical_titles(kinds: dict[str, set[str]]) -> dict[tuple[str, str], str]:
    titles = {}
    reserved = set(kinds)
    for name in sorted(kinds):
        for kind in sorted(kinds[name]):
            title = name
            if len(kinds[name]) > 1:
                title = f"{name}（{kind}）"
                suffix = 2
                while title in reserved:
                    title = f"{name}（{kind}{suffix}）"
                    suffix += 1
                reserved.add(title)
            titles[(name, kind)] = title
    return titles


def prepare_entity_admission(bundles: list[dict], _by_title: dict[str, list[dict]]) -> EntityAdmission:
    """Check entry-local model claims and keep the input paths of held records."""
    copies = deepcopy(bundles)
    for bundle in copies:
        _restore_dropped_stage1_entity_declarations(bundle)
    decisions: list[dict] = []
    counts: Counter[str] = Counter()
    kinds: dict[str, set[str]] = defaultdict(set)
    categories: dict[tuple[str, str], set[str]] = defaultdict(set)
    rewrites = []

    def record(entry, path, kind, reason, raw, quote=None, raw_quote=None, **detail):
        if detail.get("status") != "resolved":
            counts[reason] += 1
        decisions.append({
            "review_scope": "entity_admission", "reason": reason, "record_kind": kind,
            "dict_entry_id": entry["entry_id"], "entry_title": entry.get("title", ""),
            "page": entry.get("page", ""), "path": list(path), "quotation": quote,
            "raw_quote": raw_quote if isinstance(raw_quote, str) else "", "record": deepcopy(raw), **detail,
        })

    def register(entry, path, kind, raw, quote, row, bindings):
        rewrites.append((entry, path, kind, raw, quote, row, bindings))
        for actors in bindings.values():
            for name, entity_type in actors:
                kinds[name].add(entity_type)

    global_declared: dict[str, set[str]] = defaultdict(set)
    for bundle in copies:
        compiled_pre = bundle.get("compiled")
        if not isinstance(compiled_pre, dict):
            continue
        for raw in compiled_pre.get("entities") or []:
            if isinstance(raw, dict):
                nm, st = clean_name(raw.get("title")), raw.get("type")
                if nm and isinstance(st, str) and st in ENTITY_TYPES:
                    global_declared[nm].add(st)

    for bundle in copies:
        entry = bundle["entry"]
        text = entry.get("full_text") or ""
        compiled = bundle.get("compiled")
        if not isinstance(compiled, dict):
            record(entry, (), "CompiledBundle", "malformed_record", compiled)
            compiled = bundle["compiled"] = {}

        identity = [item for item in bundle.get("identity_decisions") or [] if isinstance(item, dict)]
        pending = []
        for decision in identity:
            path = tuple(decision.get("path") or ())
            resolved = decision.get("status") == "resolved"
            if not resolved and decision.get("requires_resolution", True):
                pending.append((path, decision))

        def blocked(path):
            return [item for at, item in pending if at and (at[:len(path)] == path or path[:len(at)] == at)]

        facts = [(fact, *_layout(fact)) for fact in _facts(compiled, text)]
        legacy_quotes = defaultdict(dict)
        for fact, fields, _, problem in facts:
            if problem or not fact.quote or not fact.event_anchored or blocked(fact.path):
                continue
            for key in fields:
                stated = fact.data.get(f"{key}_type")
                if stated is not None and (not isinstance(stated, str) or stated not in ENTITY_TYPES):
                    continue
                for value in _values(fact.data, key):
                    legacy_quotes[clean_name(value)].setdefault(stated, fact.quote)

        non_entities = defaultdict(set)
        decls = []
        for group, kind in (("non_entity_mentions", "IdentityMention"), ("entities", "Entities")):
            rows = compiled.get(group)
            if rows is None:
                continue
            if not isinstance(rows, list):
                record(entry, (group,), kind, "malformed_record", rows)
                continue
            for index, raw in enumerate(rows):
                path = (group, index)
                if not isinstance(raw, dict):
                    record(entry, path, kind, "malformed_record", raw)
                    continue
                name, stated, raw_quote = clean_name(raw.get("title")), raw.get("type"), raw.get("quote")
                quote = _ground(raw_quote, text)
                quote_missing = raw_quote is None or raw_quote == ""
                if quote_missing and group == "entities" and isinstance(stated, str):
                    references = legacy_quotes.get(name, {})
                    quote = references.get(stated) or references.get(None)
                if held := blocked(path):
                    record(entry, path, kind, "identity_unresolved", raw, quote, raw_quote, identity_decisions=held)
                elif not name:
                    record(entry, path, kind, "missing_entity_name", raw, quote, raw_quote)
                elif isinstance(stated, str) and stated in NON_ENTITY_TYPES:
                    if not quote:
                        reason = "missing_entity_quotation" if quote_missing else "ungrounded_quote"
                        record(entry, path, kind, reason, raw, None, raw_quote)
                        continue
                    non_entities[name].add(quote)
                    reason = "entity_identity_unknown" if stated == "未详" else "non_entity_mention"
                    record(entry, path, kind, reason, raw, quote, raw_quote,
                           status="open" if stated == "未详" else "resolved")
                elif group != "entities" or not isinstance(stated, str) or stated not in ENTITY_TYPES:
                    record(entry, path, kind, "unknown_entity_type", raw, quote, raw_quote)
                elif not quote:
                    reason = "missing_entity_quotation" if quote_missing else "ungrounded_quote"
                    record(entry, path, kind, reason, raw, None, raw_quote)
                else:
                    decls.append((path, raw, quote, name, stated))

        def excludes(name, quote):
            return any(_same_evidence(q, quote) for q in non_entities[name])

        declared = defaultdict(set)
        claims = defaultdict(lambda: defaultdict(set))
        local_ids = defaultdict(list)
        resolved = {tuple(item.get("path") or ()): item for item in identity if item.get("status") == "resolved"}
        renamed = defaultdict(list)

        def previous_name(path, current, quotation):
            decision = resolved.get(path, {})
            if (decision.get("source_entry_id") != entry["entry_id"]
                    or clean_name(decision.get("resolved_name")) != current):
                return None
            if any(isinstance(ev, dict) and ev.get("entry_id") == entry["entry_id"]
                   and ev.get("quotation") == quotation for ev in decision.get("evidence") or []):
                return clean_name(decision.get("original_name"))
            return None

        all_declarations = []
        entity_evidence = set()
        for path, raw, quote, name, stated in decls:
            if excludes(name, quote):
                record(entry, path, "Entities", "conflicting_entity_type", raw, quote, raw.get("quote"))
                continue
            declared[name].add(stated)
            claims[name][quote].add(stated)
            old = previous_name((*path, "title"), name, quote)
            if old and old != name:
                renamed[old].append({"path": list(path), "title": name, "type": stated, "quotation": quote})
            if isinstance(raw.get("local_id"), str) and raw["local_id"]:
                local_ids[raw["local_id"]].append((name, stated, (*path, "title")))
            entity_evidence.add((name, stated, quote))
            row = {**raw, "quote": quote}
            register(entry, path, "Entities", raw, quote, row, {"title": [(name, stated)]})
            if stated == "机构" and isinstance(raw.get("inst_category"), str) and raw["inst_category"] in CATEGORIES:
                categories[(name, stated)].add(raw["inst_category"])
            all_declarations.append(row)

        rebuilt = {"entities": all_declarations, "aliases": [],
                   "static_attestations": {key: [] for key in STATIC_GROUPS}, "events": []}
        kept_events = {}
        ungrounded_events = set()
        for fact, fields, relation, problem in facts:
            def hold(reason, **detail):
                if fact.event is not None:
                    detail["event"] = {key: value for key, value in fact.event.items() if key != "atomic_ops"}
                record(entry, fact.path, fact.kind, reason, fact.original, fact.quote, fact.raw_quote, **detail)

            if not fact.event_anchored:
                index = fact.path[1]
                if index not in ungrounded_events:
                    record(entry, fact.path[:2], "Events", "ungrounded_quote", fact.event,
                           raw_quote=fact.event.get("quote"))
                    ungrounded_events.add(index)
                continue
            if not fact.quote:
                hold("ungrounded_quote", contract_error=problem)
                continue
            if held := blocked(fact.path):
                hold("identity_unresolved", identity_decisions=held)
                continue
            if problem:
                hold(problem)
                continue

            bindings = {}
            for key in fields:
                values = _values(fact.data, key)
                if not values:
                    hold("missing_entity_name", field=key)
                    break
                stated = fact.data.get(f"{key}_type")
                if stated is not None and (not isinstance(stated, str) or stated not in ENTITY_TYPES):
                    hold("unknown_entity_type", field=key)
                    break
                actors = []
                for index, value in enumerate(values):
                    name = clean_name(value)
                    path = (*fact.path, key, index) if key in ("sources", "targets") else (*fact.path, key)
                    if fact.kind == "EntityAliases" and not fact.original.get("entity"):
                        path = (*fact.path, "title")
                    allowed = _context_types(claims, non_entities, name, fact.quote)
                    ref = _local_reference(fact.data, key, index)
                    if ref is not None:
                        matches = local_ids.get(ref, ())
                        if len(matches) != 1:
                            problem = "ambiguous_local_reference" if matches else "unknown_local_reference"
                            hold(problem, field=key, local_id=ref, problem_participant=value)
                            break
                        entity_name, entity_kind, decl_path = matches[0]
                        if entity_name != name:
                            # ER may have independently resolved the declaration and
                            # this occurrence. Compare their original names before
                            # admitting the per-occurrence title.
                            original = clean_name(resolved.get(path, {}).get("original_name")) or name
                            declared_original = clean_name(resolved.get(decl_path, {}).get("original_name")) or entity_name
                            if original != declared_original:
                                problem = "mismatched_local_reference"
                                hold(problem, field=key, local_id=ref, problem_participant=value)
                                break
                        allowed = {entity_kind}
                    elif not allowed and not stated and not excludes(name, fact.quote):
                        # ER may have changed just one occurrence. A verified
                        # decision carries its original type, never a blanket alias.
                        old = previous_name(path, name, fact.quote)
                        if old and not excludes(old, fact.quote):
                            allowed = _context_types(claims, non_entities, old, fact.quote)
                        candidates = renamed.get(old or name)
                        if not allowed and candidates:
                            problem = "identity_reference_unresolved"
                            hold(problem, field=key, problem_participant=value, declarations=candidates)
                            break
                    if excludes(name, fact.quote):
                        problem = "conflicting_entity_type" if stated or allowed else "explicit_non_entity_mention"
                    elif stated and allowed and stated not in allowed:
                        problem = "conflicting_entity_type"
                    elif not stated and len(allowed) != 1:
                        problem = "ambiguous_entity_type" if allowed else "unknown_entity_type"
                    if problem:
                        hold(problem, problem_participant=value, field=key)
                        break
                    actors.append((name, stated or next(iter(allowed))))
                if problem:
                    break
                bindings[key] = actors
            if len(bindings) != len(fields):
                continue

            if fact.kind == "EntityAliases":
                owner_name, owner_type = bindings["entity"][0]
                alias_name = clean_name(fact.data.get("alias"))
                alias_types = declared.get(alias_name) or global_declared.get(alias_name, set())
                if alias_types and owner_type not in alias_types:
                    hold("cross_type_alias", alias=alias_name, owner_type=owner_type,
                         alias_types=sorted(alias_types))
                    continue

            if relation:
                first, second = (bindings[key] for key in fields)
                errors = [(a, b, error) for a in first for b in second
                          if (error := _relation_error(relation, a, b, fact.data))]
                if errors:
                    if relation == "统称与实例" and errors[0][0] == errors[0][1]:
                        counts["dropped_self_collective"] += 1
                    hold("incompatible_relation_endpoints", endpoint_error=errors[0][2])
                    continue

            row = dict(fact.data)
            register(entry, fact.path, fact.kind, fact.original, fact.quote, row, bindings)
            for field, actors in bindings.items():
                if not fact.data.get(f"{field}_type"):
                    continue
                for name, stated in actors:
                    evidence = (name, stated, fact.quote)
                    if evidence in entity_evidence:
                        continue
                    entity_evidence.add(evidence)
                    declaration = {"title": name, "type": stated, "quote": fact.quote}
                    all_declarations.append(declaration)
                    register(entry, (*fact.path, field), "Entities", fact.original, fact.quote, declaration,
                             {"title": [(name, stated)]})
            if fact.event is not None:
                index = fact.path[1]
                event = kept_events.setdefault(index, {**fact.event, "atomic_ops": []})
                event["atomic_ops"].append(row)
            elif fact.path[0] == "aliases":
                rebuilt["aliases"].append(row)
            else:
                rebuilt["static_attestations"][fact.path[1]].append(row)
        rebuilt["events"] = list(kept_events.values())
        compiled.update(rebuilt)

    names = _canonical_titles(kinds)
    for entry, path, kind, raw, quote, row, bindings in rewrites:
        for field, actors in bindings.items():
            chosen = [names[actor] for actor in actors]
            row[field] = chosen if field in ("sources", "targets") else chosen[0]
    return EntityAdmission(copies, {title: kind for (_, kind), title in names.items()},
                           {names[actor]: next(iter(values)) for actor, values in categories.items() if len(values) == 1},
                           decisions, dict(counts))
