"""Ground branch examples separately from the occurrence the model must judge."""

from __future__ import annotations

from collections import defaultdict
from itertools import product

from . import entity_admission as admission
from . import scoped_identity as scoped


def _separate_pairs(bundle: dict):
    """Neither end of a hierarchy or succession can stand in for the other."""
    for fact in admission._facts(bundle.get("compiled") or {}, bundle["entry"].get("full_text", "")):
        fields, relation, _ = admission._layout(fact)
        if relation not in ("@hierarchy", "上下级机构", "@transform", "前后演变"):
            continue
        left, right = (admission._values(fact.data, field) for field in fields)
        for a, b in product(left, right):
            yield frozenset((scoped.name(a), scoped.name(b)))


def _anchor(rules, entries):
    for rule in rules:
        for _, evidence in scoped._as_dicts(rule.get("evidence")):
            eid, quote = evidence.get("entry_id"), evidence.get("quotation")
            if type(eid) is not int or eid not in entries or not isinstance(quote, str):
                continue
            text = entries[eid].get("full_text") or ""
            if quote.strip() and quote in text and (len(quote.strip()) >= 4 or quote == text.splitlines()[0]):
                return {"entry_id": eid, "quotation": quote}
    return None


def _limits(rule):
    kind = rule.get("entity_type")
    tag = rule.get("scope_tag")
    if tag in ("机构", "官职"):
        if kind is not None and tag != kind:
            return None
        kind = tag
    era = rule.get("era_scope")
    if era is None:
        era = ""
    if kind not in (None, "机构", "官职") or era not in ("", "pre_song", "song"):
        return None
    years = []
    for field in ("year_min", "year_max"):
        raw = rule.get(field)
        if raw is not None and (type(raw) not in (str, int) or not str(raw).isdecimal()):
            return None
        years.append(int(raw) if raw is not None else None)
    return kind, era, *years


def build_options(bundles, plan, blocked_pairs, *, contextual=False, dynamic=False) -> dict[tuple[int, tuple], list[dict]]:
    """Return only eligible choices, never a decision or a modified stage-one bundle."""
    rules = defaultdict(list)
    restrictions = defaultdict(set)
    for _, split in scoped._as_dicts(plan.get("homonym_splits")):
        source = scoped.name(split.get("original_title"))
        for _, rule in scoped._as_dicts(split.get("splits")):
            target = scoped.name(rule.get("new_title"))
            if source and target:
                rules[source, target].append(rule)
                restrictions[target].add(_limits(rule))
    if not rules:
        return {}

    denied = {frozenset(map(scoped.name, pair)) for pair in blocked_pairs}
    entries = {b["entry"]["entry_id"]: b["entry"] for b in bundles}
    types = defaultdict(set)
    occurrences = []
    sources = {source for source, _ in rules}
    for bundle in bundles:
        denied.update(_separate_pairs(bundle))
        mentions = scoped._mentions(bundle)
        for m in mentions:
            if m.declared_kind:
                types[m.title].add(m.declared_kind)
            if m.title in sources and m.kind and m.quotation:
                occurrences.append(scoped._declaration_scope(m, mentions) if m.is_declaration else m)

    choices = defaultdict(list)
    for (source, target), branches in rules.items():
        if frozenset((source, target)) in denied:
            continue
        limits = restrictions[target]
        if len(limits) != 1 or None in limits:
            continue
        kind, era, low, high = next(iter(limits))
        declared = types[target] | ({kind} if kind else set())
        proof = _anchor(branches, entries)
        if len(declared) != 1 or not proof:
            continue
        option = {"title": target, "type": declared.pop(), **proof}
        if era:
            option["era_scope"] = era
        choices[source].append((option, low, high))

    result = {}
    for m in occurrences:
        years = scoped._year_interval(scoped.with_date_context(m) if dynamic else m)
        for option, low, high in choices[m.title]:
            if m.kind != option["type"] or (m.era and option.get("era_scope", m.era) != m.era):
                continue
            if years:
                era = option.get("era_scope") or m.era
                if (era == "pre_song" and years[0] >= 960) or (era == "song" and (years[1] < 960 or years[0] > 1279)):
                    continue
            choice = dict(option)
            if low is not None or high is not None:
                if low is not None and high is not None and high < low:
                    continue
                if years and ((low is not None and years[0] < low) or (high is not None and years[1] > high)):
                    continue
                if not years and (not contextual or m.raw_time or m.era == "pre_song"):
                    continue
                if contextual:
                    choice.update(year_min=low, year_max=high, needs_period_evidence=not years or (
                        dynamic and not scoped._year_interval(m)))
            result.setdefault((m.entry_id, m.path), []).append(choice)
    return result
