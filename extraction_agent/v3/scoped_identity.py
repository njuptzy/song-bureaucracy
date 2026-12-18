"""Resolve an entity name where it occurs, and preserve the evidence for each decision."""

from __future__ import annotations

from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass, replace
from itertools import combinations
import re
from typing import Any

from vis.backend import normalize_times as NT
from . import entity_admission


_BOOK_TITLE = re.compile(r"《[^》]+》")
_QUALIFIER = re.compile(r"^(.+?)[（(]([^（）()]+)[）)]$")
_ENTITY_TYPES = entity_admission.ENTITY_TYPES


def name(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r'[“”"「」『』\s]', "", value).replace("（", "(").replace("）", ")")


def _as_dicts(value: Any):
    if isinstance(value, list):
        for i, item in enumerate(value):
            if isinstance(item, dict):
                yield i, item


def _qualifier(title: str) -> tuple[str, str]:
    match = _QUALIFIER.fullmatch(title)
    return (match.group(1), match.group(2)) if match else (title, "")


def _parent_variant(a: str, b: str, parent: str) -> bool:
    """Require the two spellings to differ only by their naming of this parent."""
    if not parent or a == b:
        return False

    parent_name, _ = _qualifier(parent)

    def stem(title: str) -> str:
        base, qualifier = _qualifier(title)
        if qualifier:
            return base if qualifier in (parent, parent_name) else title
        if base.startswith(parent_name) and len(base) > len(parent_name):
            return base[len(parent_name):]
        return base

    return stem(a) == stem(b)


@dataclass
class Mention:
    entry: dict
    path: tuple[str | int, ...]
    slot: dict | list
    key: str | int
    title: str
    kind: str
    row: dict
    quotation: str
    raw_time: str
    era: str
    declared_kind: str = ""
    parent: str = ""
    office: str = ""
    local_id: str | None = None

    @property
    def entry_id(self) -> int:
        return self.entry["entry_id"]

    @property
    def is_declaration(self) -> bool:
        return self.path[0] == "entities"

    def evidence(self) -> dict:
        return {"entry_id": self.entry_id, "page": self.entry.get("page", ""), "quotation": self.quotation}

    def context(self) -> tuple[int, str, str, str, str]:
        return self.entry_id, self.title, self.kind, self.quotation, self.raw_time


def _mentions(bundle: dict) -> list[Mention]:
    entry = bundle["entry"]
    compiled = bundle.get("compiled") or {}
    local_types: dict[str, set[str]] = defaultdict(set)
    for _, row in _as_dicts(compiled.get("entities")):
        if isinstance(stated := row.get("type"), str) and stated in _ENTITY_TYPES:
            local_types[name(row.get("title"))].add(stated)
    result: list[Mention] = []
    original_names = {
        tuple(item["path"]): (name(item.get("original_name")), name(item.get("resolved_name")))
        for item in bundle.get("identity_decisions") or []
        if isinstance(item, dict) and item.get("status") == "resolved" and isinstance(item.get("path"), list)
    }

    def emit(slot: dict | list, key: str | int, path: tuple, row: dict, *,
             quote: Any, time_scope: dict, kind: str, declared_kind: str,
             parent: str = "", parent_key: str = "", office: str = "",
             local_id: str | None = None) -> None:
        title = name(slot.get(key) if isinstance(slot, dict) else slot[key])
        if not title:
            return
        quote = quote.strip() if isinstance(quote, str) else ""
        full_text = entry.get("full_text") or ""
        first_line = full_text.splitlines()[0].strip() if full_text else ""
        if quote not in full_text or (len(quote) < 4 and quote != first_line):
            quote = ""
        original_parent, resolved_parent = original_names.get(path + (parent_key,), ("", ""))
        parent_as_quoted = original_parent if parent_key and parent == resolved_parent else parent
        if not quote or (parent_as_quoted not in name(_BOOK_TITLE.sub("", quote))
                         and parent_as_quoted != name(entry.get("title"))):
            parent = ""
        result.append(Mention(entry, path + (key,), slot, key, title, kind, row, quote,
                              str(time_scope.get("raw_time") or ""), str(time_scope.get("era_scope") or ""),
                              declared_kind, parent, office, local_id))

    for i, row in _as_dicts(compiled.get("entities")):
        stated = row.get("type")
        kind = stated if isinstance(stated, str) and stated in _ENTITY_TYPES else ""
        emit(row, "title", ("entities", i), row, quote=row.get("quote"), time_scope=row,
             kind=kind, declared_kind=kind, local_id=row.get("local_id"))

    for fact in entity_admission._facts(compiled, entry.get("full_text") or ""):
        fields, relation, problem = entity_admission._layout(fact)
        bindings: dict[str, list[tuple[str, str]]] = {}
        claims: dict[str, str] = {}
        for field in fields:
            stated = fact.data.get(f"{field}_type")
            explicit = stated if isinstance(stated, str) and stated in _ENTITY_TYPES else ""
            claims[field] = explicit
            actors = []
            for value in entity_admission._values(fact.data, field):
                title = name(value)
                allowed = local_types[title]
                kind = ""
                if explicit and (not allowed or explicit in allowed):
                    kind = explicit
                elif stated is None and len(allowed) == 1:
                    kind = next(iter(allowed))
                actors.append((title, kind))
            bindings[field] = actors

        # The same endpoint contract used before materialization only checks
        # model declarations. It cannot supply a missing occurrence type.
        compatible = not problem and all(
            actors and all(kind for _, kind in actors) for actors in bindings.values()
        )
        if relation and compatible:
            sources, targets = bindings.values()
            compatible = all(not entity_admission._relation_error(relation, a, b, fact.data)
                             for a in sources for b in targets)
        quote = fact.raw_quote if fact.event_anchored else ""
        for field, actors in bindings.items():
            parent = office = parent_key = ""
            if compatible:
                if field == "child" and relation == "@hierarchy":
                    parent_key = "parent"
                elif field == "object" and relation in ("上下级机构", "编制隶属"):
                    parent_key = "subject"
                elif field == "office" and relation == "编制隶属" and fact.data.get("edge_kind") == "E_S":
                    parent_key = "inst"
                if parent_key:
                    parent = name(fact.data.get(parent_key))
                if field == "subject" and relation == "编制隶属":
                    office = name(fact.data.get("object"))
                if (field == "inst" and relation == "编制隶属" and fact.data.get("op") == "Assign"
                        and fact.data.get("edge_kind") == "E_S"):
                    office = name(fact.data.get("office"))
            for index, (_, kind) in enumerate(actors):
                slot, key, path = fact.original, field, fact.path
                if field in ("sources", "targets"):
                    slot, key, path = fact.original[field], index, (*path, field)
                elif fact.kind == "EntityAliases" and not fact.original.get("entity"):
                    key = "title"
                emit(slot, key, path, fact.data, quote=quote, time_scope=fact.event or fact.data,
                     kind=kind if compatible else "", declared_kind=claims[field],
                     parent=parent, parent_key=parent_key, office=office,
                     local_id=entity_admission._local_reference(fact.data, field, index))
    return result


def model_type_claims(bundle: dict):
    """Yield model assertions even where a relationship failed the endpoint check."""
    for mention in _mentions(bundle):
        if mention.declared_kind:
            yield mention.slot[mention.key], mention.declared_kind


def _year_interval(mention: Mention) -> tuple[int, int] | None:
    if not mention.quotation or not mention.raw_time:
        return None
    raw = re.sub(r"^(?:北宋|南宋|宋朝?)", "", mention.raw_time)
    if raw not in mention.quotation:
        return None
    date = NT.normalize_time(mention.raw_time)
    if date.time_type not in ("exact", "bounded") or date.year_start is None:
        return None
    return date.year_start, date.year_end or date.year_start


def with_date_context(m: Mention) -> Mention:
    """Only extend an exact, unique excerpt to an adjacent date in its own section."""
    if not m.quotation or not m.raw_time or _year_interval(m):
        return m
    text = m.entry["full_text"]
    pos = text.find(m.quotation)
    if pos < 0 or pos != text.rfind(m.quotation):
        return m
    left = text[max(0, pos - 120):pos].split("\n")[-1]
    if m.raw_time not in left or left.count(m.raw_time) != 1:
        return m
    return replace(m, quotation=left[left.index(m.raw_time):] + m.quotation)


def _staffing_key(mention: Mention) -> tuple | None:
    if mention.era == "pre_song" or len(mention.office) < 4 or mention.kind != "机构" or not _year_interval(mention):
        return None
    static = mention.path[:2] == ("static_attestations", "relations_attest")
    if static:
        if mention.row.get("relation_type") != "编制隶属" or mention.row.get("edge_action") not in (None, "", "attest"):
            return None
    elif mention.row.get("op") != "Assign" or mention.row.get("edge_kind") != "E_S":
        return None
    if mention.office not in name(mention.quotation) and mention.office != name(mention.entry.get("title")):
        return None
    date = NT.normalize_time(mention.raw_time)
    if date.time_type != "exact" or date.month is None:
        return None
    return date.year_start, date.month, bool(date.is_leap_month), mention.office


def staffing_accounts(bundle: dict):
    """Yield typed, dated occurrences that can support a staffing identity review."""
    for mention in _mentions(bundle):
        if key := _staffing_key(mention):
            yield mention.slot[mention.key], key, mention.quotation


def _int(value: Any) -> int | None:
    return int(value) if isinstance(value, (str, int)) and str(value).lstrip("-").isdigit() else None


def _same_span(mention: Mention, quote: str) -> bool:
    """Align nested excerpts only when they identify one written occurrence."""
    short, long = sorted((mention.quotation, quote), key=len)
    text = mention.entry["full_text"]
    return (len(short) >= 4 and short in long and long in text and mention.title in short
            and long.find(mention.title) == long.rfind(mention.title)
            and text.find(short) == text.rfind(short))


def _citations(mention: Mention, evidence: list) -> set[tuple[int, str]]:
    """Return distinct citations covering the occurrence in its own source."""
    if not mention.quotation:
        return set()
    return {
        (row["entry_id"], row["quotation"]) for _, row in _as_dicts(evidence)
        if type(row.get("entry_id")) is int and row["entry_id"] == mention.entry_id
        and isinstance(row.get("quotation"), str)
        and row["quotation"] in mention.entry["full_text"]
        and (mention.quotation in row["quotation"] or _same_span(mention, row["quotation"]))
    }


def _independent(a: tuple[int, str], b: tuple[int, str]) -> bool:
    """A shorter excerpt of the same passage is not a second witness."""
    return a[0] != b[0] or (a[1] not in b[1] and b[1] not in a[1])


def _split_evidence(mention: Mention, rule: dict) -> bool:
    if not mention.quotation or not mention.kind:
        return False
    kind = rule.get("entity_type")
    if kind is None and rule.get("scope_tag") in ("机构", "官职"):
        kind = rule["scope_tag"]
    if kind and kind != mention.kind:
        return False
    if rule.get("era_scope") and rule["era_scope"] != mention.era:
        return False
    low, high = _int(rule.get("year_min")), _int(rule.get("year_max"))
    if low is not None or high is not None:
        years = _year_interval(mention)
        if years is None or (low is not None and years[0] < low) or (high is not None and years[1] > high):
            return False
    if "evidence" in rule:
        return bool(_citations(mention, rule["evidence"]))
    # Older model plans may bind a whole entry or an explicit date interval.
    # Free-text keywords, titles and role labels never select an identity.
    if rule.get("match_entry_ids"):
        return isinstance(rule["match_entry_ids"], list) and mention.entry_id in {
            _int(eid) for eid in rule["match_entry_ids"]
        }
    return low is not None or high is not None


def _declaration_scope(m: Mention, mentions: list[Mention]) -> Mention:
    """Check an undated declaration against a single, co-cited fact scope only."""
    if not m.quotation or not m.kind or m.era or m.raw_time:
        return m
    peers = [x for x in mentions if x.title == m.title and _same_span(m, x.quotation)]
    if m.local_id is not None:
        if not isinstance(m.local_id, str) or not re.fullmatch(r"L[1-9][0-9]*", m.local_id):
            return m
        if sum(x.is_declaration and x.local_id == m.local_id for x in mentions) != 1:
            return m
    elif sum(x.is_declaration and x.title == m.title for x in mentions) != 1:
        return m
    if any(x.kind != m.kind or x.local_id != m.local_id for x in peers):
        return m
    scopes = {(x.raw_time, x.era) for x in peers if not x.is_declaration}
    if len(scopes) != 1:
        return m
    raw_time, era = scopes.pop()
    scoped = replace(m, raw_time=raw_time, era=era)
    return m if raw_time and not _year_interval(scoped) else scoped


def _decision(mention: Mention, stage: str, target: str, reason: str,
              evidence: list[dict], candidates: list[str], *, unresolved: bool = False,
              requires_resolution: bool = False) -> dict:
    return {
        "stage": stage, "status": "unresolved" if unresolved else "resolved",
        "requires_resolution": requires_resolution,
        "source_entry_id": mention.entry_id, "source_page": mention.entry.get("page", ""),
        "path": list(mention.path), "original_name": mention.slot[mention.key],
        "resolved_name": target, "reason": reason, "raw_time": mention.raw_time,
        "era_scope": mention.era, "evidence": evidence, "candidates": candidates,
    }


def _review_evidence(plan: dict) -> dict[tuple[str, str], list]:
    """Link old review artifacts to the evidence kept beside the compact proposals."""
    result: dict[tuple[str, str], list] = {}
    for _, review in _as_dicts(plan.get("verdicts")):
        if review.get("verified") is not True or review.get("verdict") != "same":
            continue
        entities = {name(value) for value in review.get("entities") or []} - {""}
        canonical = name(review.get("canonical"))
        if len(entities) == 2 and canonical in entities and isinstance(review.get("evidence"), list):
            src = next(iter(entities - {canonical}))
            result[src, canonical] = review["evidence"]
    return result


def apply_occurrence_plan(
    bundles: list[dict],
    plan: dict,
    *,
    stage: str,
    blocked_pairs: list[tuple[str, str]] = (),
    protected_groups: list[set[str]] = (),
) -> tuple[list[dict], dict, list[list[str]]]:
    """Treat ER name pairs and split rules as proposals. Route only grounded mentions."""
    copies = [{**b, "compiled": deepcopy(b.get("compiled") or {}),
               "identity_decisions": list(b.get("identity_decisions") or [])} for b in bundles]
    by_bundle = [(b, _mentions(b)) for b in copies]
    by_name: dict[str, list[Mention]] = defaultdict(list)
    by_name_parent: dict[tuple[str, str, str], list[Mention]] = defaultdict(list)
    by_staffing: dict[tuple[str, tuple], list[Mention]] = defaultdict(list)
    entries = {b["entry"]["entry_id"]: b["entry"] for b in copies}
    types: dict[str, set[str]] = defaultdict(set)
    typed_occurrences: set[str] = set()
    for _, mentions in by_bundle:
        for m in mentions:
            by_name[m.title].append(m)
            if m.declared_kind:
                types[m.title].add(m.declared_kind)
            if m.kind:
                typed_occurrences.add(m.title)
            if m.parent:
                by_name_parent[m.title, m.kind, m.parent].append(m)
            if key := _staffing_key(m):
                by_staffing[m.title, key].append(m)
    split_rules: dict[str, list[dict]] = defaultdict(list)
    for _, split in _as_dicts(plan.get("homonym_splits")):
        original = name(split.get("original_title"))
        rules = [r for _, r in _as_dicts(split.get("splits")) if name(r.get("new_title"))]
        if original and rules:
            split_rules[original].extend(rules)

    proposals: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    archived_evidence = _review_evidence(plan)
    if archived_evidence and stage == "2B":
        stage = "2C"
    for _, proposal in _as_dicts(plan.get("synonym_merges")):
        src, dst = name(proposal.get("from_title")), name(proposal.get("to_title"))
        if src and dst and src != dst:
            evidence = proposal.get("evidence", archived_evidence.get((src, dst)))
            proposals[src][dst].append({**proposal, "evidence": evidence})

    no_merge = {frozenset(map(name, pair)) for pair in blocked_pairs}
    for group in protected_groups:
        no_merge.update(frozenset(pair) for pair in combinations(map(name, group), 2))
    # Historical succession must remain a historical relation even where the spellings are close.
    for _, mentions in by_bundle:
        for m in mentions:
            if m.row.get("op") in ("Rename", "Convert"):
                src, dst = name(m.row.get("source")), name(m.row.get("target"))
                if src and dst and src != dst:
                    no_merge.add(frozenset((src, dst)))
            if m.parent:
                no_merge.add(frozenset((m.title, m.parent)))

    ambiguous = set(split_rules)
    # Different documented affiliations are a reason to review a proposed
    # unification, never a warrant to invent a new identity.
    parent_scopes: dict[str, set[str]] = defaultdict(set)
    for (title, kind, parent), anchors in by_name_parent.items():
        if kind == "机构" and any(a.era != "pre_song" for a in anchors):
            parent_scopes[title].add(parent)
    headwords = Counter(name(entry.get("title")) for entry in entries.values())
    for title, parents in parent_scopes.items():
        if len(parents) > 1 and (title in proposals or headwords[title] > 1 or (
                headwords[title] == 0 and any(headwords[p + title] for p in parents))):
            ambiguous.add(title)

    def same_kind(m: Mention, target: str) -> bool:
        return bool(m.kind and target in typed_occurrences and types[target] == {m.kind})

    def staffing_certificates() -> dict[tuple[str, str], list]:
        """Validate both dated accounts before using a review in any occurrence."""
        keys_by_title: dict[str, set[tuple]] = defaultdict(set)
        for title, key in by_staffing:
            keys_by_title[title].add(key)
        certificates: dict[tuple[str, str], list] = defaultdict(list)
        for src, targets in proposals.items():
            for dst, proposal_rows in targets.items():
                shared = keys_by_title[src] & keys_by_title[dst]
                if not shared or frozenset((src, dst)) in no_merge:
                    continue
                for proposal in proposal_rows:
                    allowed: dict[int, list[str]] = defaultdict(list)
                    for _, item in _as_dicts(proposal.get("evidence")):
                        eid, quotation = item.get("entry_id"), item.get("quotation")
                        if not isinstance(eid, int) or not isinstance(quotation, str):
                            continue
                        if len(quotation) >= 6 and quotation in entries.get(eid, {}).get("full_text", ""):
                            allowed[eid].append(quotation)

                    def cited(m: Mention) -> bool:
                        return any(quote in m.quotation or m.quotation in quote
                                   for quote in allowed.get(m.entry_id, []))

                    for key in sorted(shared):
                        for a in by_staffing[src, key]:
                            for b in by_staffing[dst, key]:
                                if a.entry_id == b.entry_id or not cited(a) or not cited(b):
                                    continue
                                evidence = [a.evidence(), b.evidence()]
                                for eid, quotations in allowed.items():
                                    for quotation in quotations:
                                        item = {"entry_id": eid, "page": entries[eid].get("page", ""),
                                                "quotation": quotation}
                                        if item not in evidence:
                                            evidence.append(item)
                                certificates[src, dst].append((key, a, b, evidence))
        return certificates

    certificates = staffing_certificates()

    def merge_evidence(m: Mention, dst: str) -> list[dict]:
        if (not same_kind(m, dst) or frozenset((m.title, dst)) in no_merge
                or m.era == "pre_song" or dst in ambiguous):
            return []
        if stage == "2C":
            for key, a, _, evidence in certificates.get((m.title, dst), []):
                if m.context() == a.context() and m.office == key[-1]:
                    return evidence
            return []
        years = _year_interval(m)
        for proposal in proposals[m.title][dst]:
            cited = proposal.get("evidence")
            source_proof = _citations(m, cited)
            if cited is not None and not source_proof:
                continue
            for other in by_name[dst]:
                if not other.quotation or other.kind != m.kind or other.era == "pre_song":
                    continue
                other_years = _year_interval(other)
                if years and other_years and (years[1] < other_years[0] or other_years[1] < years[0]):
                    continue
                if cited is not None:
                    target_proof = _citations(other, cited)
                    if not _independent((m.entry_id, m.quotation), (other.entry_id, other.quotation)):
                        continue
                    if not any(_independent(a, b) for a in source_proof for b in target_proof):
                        continue
                elif not (m.parent and m.parent == other.parent and m.parent not in ambiguous
                          and _parent_variant(m.title, dst, m.parent)):
                    # Old, uncited plans: require both grounded accounts of
                    # the exact parent-qualified spelling, not a suffix guess.
                    continue
                return [m.evidence(), other.evidence()]
        return []

    def direct(m: Mention) -> tuple[str, str, list[dict], list[str]] | None:
        if not m.quotation or not m.kind:
            return None
        if m.title in split_rules:
            matches = {name(r["new_title"]) for r in split_rules[m.title] if _split_evidence(m, r)}
            if len(matches) != 1:
                return None
            dst = next(iter(matches))
            if frozenset((m.title, dst)) in no_merge or (types.get(dst) and not same_kind(m, dst)):
                return None
            return dst, "本次出现与模型指定的唯一分支相符", [m.evidence()], [dst]
        proven = {dst: ev for dst in proposals.get(m.title, {}) if (ev := merge_evidence(m, dst))}
        if len(proven) == 1:
            dst, evidence = next(iter(proven.items()))
            return dst, "原句和对读证据明确指向同一实体", evidence, [dst]
        return None

    stats = {"resolved_occurrences": 0, "unresolved_occurrences": 0,
             "preserved_proposals": 0, "accepted_merges": 0}
    seen_merges: set[tuple[str, str]] = set()
    split_hits: dict[str, set[str]] = defaultdict(set)
    for bundle, mentions in by_bundle:
        direct_by_id = {id(m): decision for m in mentions if (decision := direct(m))}
        local: dict[tuple[str, str, str | None], list] = defaultdict(list)
        for m in mentions:
            if not m.is_declaration and (found := direct_by_id.get(id(m))):
                local[m.title, m.kind, m.local_id].append(found)
        for m in mentions:
            if m.title not in ambiguous and m.title not in proposals:
                continue
            decision = direct_by_id.get(id(m))
            if decision is None and m.is_declaration and m.title in split_rules:
                scoped = _declaration_scope(m, mentions)
                if scoped is not m and all("evidence" in rule for rule in split_rules[m.title]):
                    decision = direct(scoped)
            # A legacy declaration with no quotation can follow a unique local
            # reference. Never copy decisions across differently cited facts.
            if (decision is None and m.is_declaration and not m.row.get("quote")
                    and (m.local_id is None or isinstance(m.local_id, str))):
                choices = local[m.title, m.kind, m.local_id]
                if len({item[0] for item in choices}) == 1:
                    decision = choices[0]
            if decision is not None:
                dst, reason, evidence, candidates = decision
                bundle["identity_decisions"].append(_decision(m, stage, dst, reason, evidence, candidates))
                m.slot[m.key] = dst
                stats["resolved_occurrences"] += 1
                if m.title in ambiguous:
                    split_hits[m.title].add(dst)
                if dst in proposals.get(m.title, {}):
                    seen_merges.add((m.title, dst))
            elif m.title in ambiguous:
                candidates = sorted({name(rule["new_title"]) for rule in split_rules.get(m.title, [])}
                                    | set(proposals.get(m.title, {})))
                # Keep incomplete evidence addressable until the admission pass places it in the review ledger.
                position = ".".join(map(str, m.path))
                dst = f"{m.title}(待考 {m.entry_id}:{position})"
                reason = "本次出现缺少唯一的身份依据" if m.kind else "本次出现缺少相容的模型类型声明"
                bundle["identity_decisions"].append(_decision(
                    m, stage, dst, reason, [m.evidence()] if m.quotation else [],
                    candidates, unresolved=True, requires_resolution=True,
                ))
                m.slot[m.key] = dst
                stats["unresolved_occurrences"] += 1
            elif m.quotation or m.is_declaration:
                reason = ("归并建议缺少适用于本次出现的同一实体证据" if m.kind
                          else "本次出现缺少相容的模型类型声明")
                bundle["identity_decisions"].append(_decision(
                    m, stage, m.title, reason,
                    [m.evidence()] if m.quotation else [], sorted(proposals[m.title]), unresolved=True,
                ))
                stats["preserved_proposals"] += 1
    stats["accepted_merges"] = len(seen_merges)
    groups = [sorted(variants) for _, variants in sorted(split_hits.items()) if len(variants) > 1]
    return copies, stats, groups
