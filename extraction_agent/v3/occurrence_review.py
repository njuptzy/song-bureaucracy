"""Resolve pending occurrences against cited branches, never against a global name map."""
from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from hashlib import sha256
from itertools import combinations
import json

from . import branch_options, headword_evidence, prompts_v3, scoped_identity as identity


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


@dataclass
class Question:
    payload: dict
    binding: tuple | None
    targets: list[tuple[identity.Mention, dict]] = field(default_factory=list)
    attested_eras: set[str] = field(default_factory=set)


def _context(m):
    text = m.entry["full_text"]
    pos = text.find(m.quotation)
    if pos != text.rfind(m.quotation):
        return ""
    return text[max(0, pos - 120):pos + len(m.quotation) + 120]


def _binding(m):
    if m.local_id:
        return m.entry_id, m.local_id
    if m.quotation.count(m.title) == 1 and _context(m):
        return m.entry_id, m.title, m.entry["full_text"].index(m.quotation) + m.quotation.index(m.title)
    return None


def _passage(entry, quote):
    text = entry["full_text"]
    pos = text.find(quote)
    return {"headword": entry.get("title"), "definition": text.splitlines()[0][:180],
            "context": text[max(0, pos - 100):pos + len(quote) + 100] if pos == text.rfind(quote) else ""}


def _questions(original, current, plan, *, legacy=False, dynamic=False):
    # Sibling branches may include the original spelling. A prohibition
    # against merging siblings does not prohibit assigning a mention.
    denied = [(p["entity_a"], p["entity_b"]) for p in plan.get("blocked_identity_pairs") or []
              if isinstance(p, dict) and p.get("entity_a") and p.get("entity_b")]
    entries = {b["entry"]["entry_id"]: b["entry"] for b in original}
    options = branch_options.build_options(original, plan, denied, contextual=not legacy, dynamic=dynamic)
    fallback = {} if legacy else headword_evidence.build_headword_options(original, plan, denied)
    skipped = Counter()
    questions = {}
    known = defaultdict(set)
    for src, dst in zip(original, current, strict=True):
        decisions = dst.get("identity_decisions", [])
        if not any(d.get("requires_resolution") for d in decisions):
            continue
        eid = src["entry"]["entry_id"]
        if eid != dst["entry"]["entry_id"]:
            raise ValueError("消歧前后词条顺序不同")
        source = {m.path: m for m in identity._mentions(src)}
        peers = list(source.values())
        actual = {m.path: m for m in identity._mentions(dst)}
        for path, m in source.items():
            if path in actual and (binding := _binding(m)):
                if not any(d.get("requires_resolution") and tuple(d["path"]) == path for d in decisions):
                    known[binding].add(actual[path].title)
        for d in decisions:
            if d.get("status") != "unresolved" or not d.get("requires_resolution"):
                continue
            path = tuple(d["path"])
            m, target = source.get(path), actual.get(path)
            if (not m or not target or len(m.quotation) < 4 or eid != d.get("source_entry_id")
                    or (m.local_id is not None and not m.local_id)
                    or m.title != identity.name(d["original_name"]) or target.title != identity.name(d["resolved_name"])
                    or m.quotation != target.quotation or not m.kind):
                skipped["unverified_source"] += 1
                continue
            candidates = {identity.name(c) for c in d["candidates"]}
            choices = [c for c in options.get((eid, path), ())
                       if c["title"] in candidates and len(c["quotation"].strip()) >= 4]
            if not candidates and not choices:
                choices = fallback.get((eid, path), [])
            if not choices and not dynamic:
                skipped["no_eligible_branch"] += 1
                continue
            scoped = identity._declaration_scope(m, peers) if m.is_declaration else m
            if dynamic:
                scoped = identity.with_date_context(scoped)
            payload = dict(entry_id=eid, headword=m.entry.get("title"), name=m.title, type=m.kind,
                           attested_years=identity._year_interval(scoped),
                           local_id=m.local_id, quotation=m.quotation, context=_context(m),
                           raw_time=m.raw_time, era_scope=m.era, period=m.row.get("period"), choices=choices)
            if not legacy:
                payload.update(definition=m.entry["full_text"].splitlines()[0][:200],
                               catalog=m.entry.get("catalog", ""), schema=2)
                if dynamic:
                    payload["schema"] = 3
                    payload["era_scope"] = scoped.era
                    if scoped.quotation != m.quotation:
                        payload["date_context"] = scoped.quotation
                payload["choices"] = [dict(c, **_passage(entries[c["entry_id"]], c["quotation"]))
                                      for c in choices]
            # Only share a reply across different facts if they point to a
            # single written occurrence, or to the same explicit inventory ID.
            if not m.local_id and (not payload["context"] or m.quotation.count(m.title) != 1):
                payload["path"] = list(path)
            digest = sha256(_json(payload).encode()).hexdigest()
            question = questions.setdefault(digest, Question(payload, _binding(m)))
            question.targets.append((target, d))
            if scoped.era:
                question.attested_eras.add(scoped.era)
    if not legacy:
        indexed = {}
        for q in questions.values():
            q.payload["uses"] = sorted({str(m.path[0]) + "." + str(m.path[-1]) for m, _ in q.targets})
            indexed[sha256(_json(q.payload).encode()).hexdigest()] = q
        questions = indexed
    return questions, known, skipped


def _batches(questions, skipped):
    batches, batch = [], []
    for key, q in questions.items():
        item = dict(q.payload, id=key[:16])
        if len(_json([item])) > 16000:
            skipped["oversize"] += len(q.targets)
            continue
        if len(batch) >= 12 or len(_json(batch + [item])) > 16000:
            batches.append(batch)
            batch = []
        batch.append(item)
    if batch:
        batches.append(batch)
    return batches


def _ask(runner, batch):
    content = _json(batch)
    result = runner.call_json([
        {"role": "system", "content": prompts_v3.OCCURRENCE_REVIEW_SYSTEM},
        {"role": "user", "content": content},
    ], tag="v3_identity_" + sha256(content.encode()).hexdigest()[:16])
    rows = result.get("decisions") if isinstance(result, dict) else None
    votes = defaultdict(list)
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                votes[row["id"]].append(row)
    return {q["id"]: votes[q["id"]][0] for q in batch if len(votes[q["id"]]) == 1}


def _valid_choice(payload, reply):
    choice = reply.get("choice")
    if type(choice) is not int or not 1 <= choice <= len(payload["choices"]):
        return None
    candidate = payload["choices"][choice - 1]
    if candidate.get("basis") == "retrieved":
        if reply.get("same_identity") is not True:
            return None
        if (candidate.get("via") not in ("alias", "original")
                and payload["name"] not in candidate["quotation"]):
            return None
    if not isinstance(reply.get("reason"), str) or not reply["reason"].strip():
        return None
    era = reply.get("era_scope")
    if candidate.get("era_scope") and candidate["era_scope"] != era:
        return None
    if era is not None and (era not in ("song", "pre_song") or payload["era_scope"] not in ("", era)):
        return None
    if candidate.get("basis") == "headword":
        proof = reply.get("paired_quote")
        if (reply.get("same_identity") is not True or not isinstance(proof, str)
                or len(proof.strip()) < 4 or proof not in candidate["paired_source"]["quotation"]):
            return None
    if candidate.get("needs_period_evidence"):
        proof = reply.get("period_quote")
        if (reply.get("period_fit") is not True or not isinstance(proof, str) or len(proof.strip()) < 4
                or not any(proof in payload.get(field, "") for field in ("quotation", "context", "definition", "date_context"))):
            return None
    years = payload["attested_years"]
    if years and ((era == "pre_song" and years[0] >= 960)
                  or (era == "song" and (years[1] < 960 or years[0] > 1279))):
        return None
    era = era or payload["era_scope"]
    low, high = candidate.get("year_min"), candidate.get("year_max")
    if era == "pre_song" and low is not None and low >= 960:
        return None
    if era == "song" and ((low is not None and low > 1279) or (high is not None and high < 960)):
        return None
    for field_name, source in (("quote", payload), ("anchor", candidate)):
        quoted = reply.get(field_name)
        if not isinstance(quoted, str) or len(quoted.strip()) < 4 or quoted not in source["quotation"]:
            return None
    return candidate


def _collisions(original, current, blocked, chosen):
    """Check the joint effect before mutating any occurrence."""
    sources = defaultdict(set)
    for q, candidate, _, _ in chosen:
        sources[candidate["title"]].add(q.payload["name"])
    if not sources:
        return set()
    forbidden = {frozenset(map(identity.name, pair)) for pair in blocked}
    for bundle in original:
        forbidden.update(branch_options._separate_pairs(bundle))
    for bundle in current:
        for decision in bundle.get("identity_decisions", []):
            dst = identity.name(decision["resolved_name"])
            if dst in sources and decision["status"] == "resolved":
                sources[dst].add(identity.name(decision["original_name"]))
    return {(src, dst) for dst, names in sources.items() for pair in combinations(names, 2)
            if frozenset(pair) in forbidden for src in pair}


def complete(original, current, plan, blocked, runner, run_batches, max_workers):
    """Review in place only on the rewritten graph. Archive replies, not model-chosen paths."""
    archive = plan.get("occurrence_review", {"version": 2, "replies": {}})
    legacy = runner is None and archive.get("version") == 1
    questions, known, skipped = _questions(original, current, plan, legacy=legacy)
    batches = _batches(questions, skipped)
    keys = {k[:16]: k for k in questions}
    if len(keys) != len(questions):
        raise ValueError("逐处消歧编号重复")
    if archive.get("version") not in (1, 2) or not isinstance(archive.get("replies"), dict):
        raise ValueError("逐处消歧记录格式不符")
    replies = archive["replies"]
    accepted = set(archive.get("accepted", []))
    if runner is not None:
        replies = {k: r for k, r in replies.items() if k in accepted and k in questions and isinstance(r, dict)
                   and r.get("id") == k[:16] and _valid_choice(questions[k].payload, r)}
        pending = [[q for q in b if keys[q["id"]] not in replies] for b in batches]
        for result in run_batches("Stage2 identities", [b for b in pending if b], lambda b: _ask(runner, b), max_workers):
            replies.update({keys[k]: v for k, v in result.items()})
        plan["occurrence_review"] = {"version": 2, "replies": replies, "accepted": []}
    return _apply(original, current, blocked, questions, known, replies, skipped, batches,
                  new_archive=plan["occurrence_review"] if runner is not None else None, accepted=accepted)


def _apply(original, current, blocked, questions, known, replies, skipped, batches, *, new_archive, accepted):
    keys_by_question = {id(q): key for key, q in questions.items()}
    chosen = []
    counts = Counter()
    for key, q in questions.items():
        if new_archive is None and key not in accepted:
            continue
        reply = replies.get(key)
        if not isinstance(reply, dict) or reply.get("id") != key[:16]:
            continue
        candidate = _valid_choice(q.payload, reply)
        if candidate and q.attested_eras and reply.get("era_scope") and q.attested_eras != {reply["era_scope"]}:
            counts["inconsistent_era"] += 1
            continue
        if not candidate:
            counts["uncertain" if reply.get("choice") == 0 else "invalid"] += 1
            continue
        local = q.binding
        if local:
            known[local].add(candidate["title"])
        chosen.append((q, candidate, reply, local))

    hits = defaultdict(set)
    collisions = _collisions(original, current, blocked, chosen)
    eligible = []
    for q, candidate, reply, local in chosen:
        if (q.payload["name"], candidate["title"]) in collisions:
            counts["blocked_convergence"] += 1
            continue
        if local and len(known[local]) != 1:
            counts["inconsistent_identity"] += 1
            continue
        eligible.append((q, candidate, reply))
    # A link between two headwords must be endorsed at both declarations
    # before any dependent fact can share the resulting identity.
    endorsed = {(q.payload["entry_id"], c["entry_id"], c["title"])
                for q, c, _ in eligible if c.get("basis") == "headword"
                and any(m.is_declaration for m, _ in q.targets)}
    for q, candidate, reply in eligible:
        if candidate.get("basis") == "headword":
            a, b, name = q.payload["entry_id"], candidate["entry_id"], candidate["title"]
            if (a, b, name) not in endorsed or (b, a, name) not in endorsed:
                counts["unconfirmed_headword"] += 1
                continue
        if new_archive is not None:
            new_archive["accepted"].append(keys_by_question[id(q)])
        for m, decision in q.targets:
            m.slot[m.key] = candidate["title"]
            decision.update(stage="2-review", status="resolved", requires_resolution=False,
                            resolved_name=candidate["title"], reason=reply["reason"],
                            evidence=[m.evidence(), {"entry_id": candidate["entry_id"],
                                                    "quotation": candidate["quotation"]}],
                            review_id=reply["id"])
            if candidate.get("needs_period_evidence"):
                decision["period_evidence"] = {"entry_id": m.entry_id, "quotation": reply["period_quote"]}
            if candidate.get("basis") == "headword":
                decision["paired_evidence"] = candidate["paired_source"]
            counts["resolved_occurrences"] += 1
        hits[q.payload["name"]].add(candidate["title"])
    # Newly supported branches must stay separate from the other resolved
    # branches of that name during graph construction and later review.
    if hits:
        for b in current:
            for decision in b.get("identity_decisions", []):
                source = identity.name(decision["original_name"])
                if source in hits and decision["status"] == "resolved" and decision["stage"] == "2A":
                    hits[source].add(identity.name(decision["resolved_name"]))
        forbidden = {frozenset(pair) for pair in blocked}
        for titles in hits.values():
            for pair in combinations(sorted(titles), 2):
                if frozenset(pair) not in forbidden:
                    blocked.append(pair)
                    forbidden.add(frozenset(pair))
    sent = sum(map(len, batches))
    return {"questions": sent, "batches": len(batches), "skipped_occurrences": dict(skipped),
            "covered_occurrences": sum(len(q.targets) for q in questions.values()) - skipped["oversize"],
            "missing_replies": sent - sum(k in replies for k in questions), **counts}
