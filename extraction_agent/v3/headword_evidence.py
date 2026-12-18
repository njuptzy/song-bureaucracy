"""Offer two independent headword accounts for review without asserting identity."""

from collections import defaultdict

from . import scoped_identity as scoped


def _usable(m):
    if not m.kind or len(m.quotation.strip()) < 4 or m.era not in ("", "song"):
        return False
    years = scoped._year_interval(m)
    return not years or (years[0] >= 960 and years[1] <= 1279)


def _proof(m):
    return {"entry_id": m.entry_id, "quotation": m.quotation}


def build_headword_options(original, plan, denied):
    """Only occurrences in the two headwords can ask whether both describe one entity."""
    heads = defaultdict(list)
    for bundle in original:
        heads[scoped.name(bundle["entry"].get("title"))].append(bundle)
    eligible = {name for name, entries in heads.items() if name and len(entries) == 2}
    for _, split in scoped._as_dicts(plan.get("homonym_splits")):
        eligible.discard(scoped.name(split.get("original_title")))
    for group in (plan.get("synonym_merges"), plan.get("pass2b_synonym_merges"),
                  (plan.get("staffing_identity_review") or {}).get("synonym_merges")):
        for _, merge in scoped._as_dicts(group):
            eligible.discard(scoped.name(merge.get("from_title")))
            eligible.discard(scoped.name(merge.get("to_title")))
    for left, right in denied:
        if scoped.name(left) == scoped.name(right):
            eligible.discard(scoped.name(left))
    if not eligible:
        return {}

    kinds = defaultdict(set)
    mentions = defaultdict(list)
    for bundle in original:
        head = scoped.name(bundle["entry"].get("title"))
        for m in scoped._mentions(bundle):
            if m.title not in eligible:
                continue
            if m.declared_kind:
                kinds[m.title].add(m.declared_kind)
            if m.title == head:
                mentions[m.entry_id].append(m)

    options = {}
    for title in sorted(eligible):
        a, b = (bundle["entry"]["entry_id"] for bundle in heads[title])
        if a == b or len(kinds[title]) != 1:
            continue
        anchors = []
        for eid in (a, b):
            declarations = [m for m in mentions[eid] if m.is_declaration]
            if len(declarations) != 1 or not _usable(declarations[0]):
                break
            anchors.append(declarations[0])
        if len(anchors) != 2:
            continue
        for own, other in (anchors, reversed(anchors)):
            for m in mentions[own.entry_id]:
                if not _usable(m) or (m.local_id is not None and m.local_id != own.local_id):
                    continue
                # The other account must supply more than a repeated excerpt.
                if any(q in other.quotation or other.quotation in q for q in (m.quotation, own.quotation)):
                    continue
                options[m.entry_id, m.path] = [{
                    "title": title, "type": m.kind, "basis": "headword",
                    **_proof(other), "paired_source": _proof(own),
                }]
    return options
