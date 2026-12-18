"""Optional second look at unresolved identities, using only this dictionary."""
from __future__ import annotations

from collections import defaultdict
from hashlib import sha256

from . import branch_options, occurrence_review as review, scoped_identity as identity
from .candidate_index import CandidateIndex
from .prompts_v3 import OCCURRENCE_REVIEW_SYSTEM


_INSTRUCTIONS = """
这是对未确定身份的补查。先联合对读同名各项，再逐项回答。每项的候选编号只在本项有效。
via 只是检索途径。字面相似、同段提及、同上级、同一个人任职、改名先后，都不能证明同体。
对 basis=retrieved 的新增身份，须同时有本次称谓与候选确为同一机构或官职的直接依据，
另写 same_identity:true。候选若只是关系的另一端、并列机构或统称，不能选它。
若给了 date_context，只可用于核对原文相邻的年代是否确实适用于当前句，必须逐字给出
period_quote，不要跨事件继承年代。不可仅依靠省略的日期推定。
若缺候选，选 0，可在该项 search 中给出至多两个值得检索的原文称谓或规范全称组成的字符串数组。
若明确需要新身份、拆分或合并，选 0，在 proposal 中给出 {action:"new|split|merge",title:"建议身份",quote:"本项逐字证据"}，
reason 说明理由。提议只用于后续复核，不当成已成立的身份。
"""


def _hash(data):
    return sha256(review._json(data).encode()).hexdigest()


def _ask(runner, rows, *, final):
    instruction = "本轮已补查，请下最终判断，不再检索。" if final else "本轮可要求补查一次。"
    result = runner.call_json([
        {"role": "system", "content": OCCURRENCE_REVIEW_SYSTEM + _INSTRUCTIONS + instruction},
        {"role": "user", "content": review._json(rows)},
    ], tag="dynamic_" + _hash([final, rows])[:16])
    replies = result.get("decisions") if isinstance(result, dict) else None
    votes = defaultdict(list)
    if isinstance(replies, list):
        for row in replies:
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                votes[row["id"]].append(row)
    return {item["id"]: votes[item["id"]][0] for item in rows if len(votes[item["id"]]) == 1}


def _requests(reply):
    terms = reply.get("search")
    if reply.get("choice") != 0 or not isinstance(terms, list):
        return []
    return [s.strip() for s in terms if isinstance(s, str) and 2 <= len(s.strip()) <= 40][:2]


def _expand(q, terms, index, entries, denied, reserved):
    payload = q.payload
    source = payload["name"]
    seen = {row["title"] for row in payload["choices"]}
    for term in terms:
        added = 0
        for hit in index.search(term, payload["type"], limit=12):
            title, quote = identity.name(hit["title"]), hit["quotation"]
            if (not title or title == source or title in seen or title in reserved
                    or frozenset((title, source)) in denied or hit["type"] != payload["type"]
                    or len(quote.strip()) < 4 or quote not in entries[hit["entry_id"]]["full_text"]):
                continue
            if hit["entry_id"] == payload["entry_id"] and (
                    quote in payload["quotation"] or payload["quotation"] in quote):
                continue
            option = dict(hit, title=title, basis="retrieved", term=term,
                          **review._passage(entries[hit["entry_id"]], quote))
            payload["choices"].append(option)
            seen.add(title)
            added += 1
            if added == 3:
                break


def _round(questions, runner, run_batches, workers, final):
    skipped = defaultdict(int)
    batches = review._batches(questions, skipped)
    replies = {}
    keys = {k[:16]: k for k in questions}
    if len(keys) != len(questions):
        raise ValueError("动态消歧编号重复")
    for rows in run_batches("Stage2 lookup", batches, lambda rows: _ask(runner, rows, final=final), workers):
        replies.update({keys[short]: reply for short, reply in rows.items()})
    return replies, batches


def complete(original, current, plan, blocked, runner, run_batches, workers, *, entry_ids=None):
    """Review only the remaining positions; rebuild both searches before replay."""
    saved = plan.get("dynamic_review", {})
    if runner is None:
        if saved.get("version") != 1:
            raise ValueError("动态候选回执版本不匹配")
        entry_ids = saved["entry_ids"]
    entries = {b["entry"]["entry_id"]: b["entry"] for b in original}
    ids = set(entries if entry_ids is None else entry_ids)
    if not ids or not ids <= entries.keys():
        raise ValueError("动态候选词条范围无效")
    raw, known, skipped = review._questions(original, current, plan, dynamic=True)
    scope = [q for q in raw.values() if q.payload["entry_id"] in ids]
    index = CandidateIndex(original, current)
    denied = {frozenset(map(identity.name, pair)) for pair in blocked}
    for bundle in original:
        denied.update(branch_options._separate_pairs(bundle))
    # Search must not reintroduce a branch previously ruled out by its scope.
    reserved = set()
    for _, split in identity._as_dicts(plan.get("homonym_splits")):
        reserved.add(identity.name(split.get("original_title")))
        reserved.update(identity.name(r.get("new_title")) for _, r in identity._as_dicts(split.get("splits")))
    first = {}
    for q in sorted(scope, key=lambda q: (q.payload["name"], q.payload["entry_id"])):
        _expand(q, [q.payload["name"]], index, entries, denied, reserved)
        first[_hash(q.payload)] = q
    if runner is None:
        initial = saved["initial"]
    else:
        initial, _ = _round(first, runner, run_batches, workers, False)
    follow, final = {}, {}
    for key, q in first.items():
        reply = initial.get(key, {})
        terms = _requests(reply)
        if terms:
            _expand(q, terms, index, entries, denied, reserved)
        final_key = _hash(q.payload)
        if key != final_key:
            follow[final_key] = q
        final[final_key] = q
    if runner is None:
        extra = saved["extra"]
    else:
        extra, _ = _round(follow, runner, run_batches, workers, True)
    replies = {k: initial[k] for k in final if k not in follow and k in initial}
    replies.update({k: extra[k] for k in follow if k in extra})
    if runner is not None:
        saved = plan["dynamic_review"] = dict(version=1, entry_ids=sorted(ids), initial=initial,
                                               extra=extra, accepted=[], proposals=[])
    for key, reply in replies.items():
        proposal = reply.get("proposal")
        if runner is not None and reply.get("choice") == 0 and isinstance(proposal, dict):
            quote = proposal.get("quote")
            if (proposal.get("action") in ("new", "split", "merge") and isinstance(quote, str)
                    and len(quote.strip()) >= 4 and quote in final[key].payload["quotation"]
                    and identity.name(proposal.get("title")) and reply.get("reason")):
                saved["proposals"].append({"question": key, "entry_id": final[key].payload["entry_id"],
                                           "proposal": proposal, "reason": reply["reason"]})
    batches = review._batches(first, defaultdict(int))
    stats = review._apply(original, current, blocked, final, known, replies, skipped, batches,
                          new_archive=saved if runner is not None else None, accepted=set(saved["accepted"]))
    stats.update(lookups=sum(bool(_requests(r)) for r in initial.values()), expanded=len(follow),
                 proposed=len(saved["proposals"]))
    return stats
