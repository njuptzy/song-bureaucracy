"""Apply model-proposed identities to individually cited occurrences in the original entries."""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from itertools import combinations
import json

from . import scoped_identity as si

SYSTEM = """你在核对宋代官制辞典的实体指代。请读当前词条全文和提供的对读材料，对每个编号独立判断。
候选仅是其他阶段提出的假设。隶属、编制、时期、同义、同名异物由你结合原文判断。
同一处指代在声明、关系和事件里应采用同一身份。可选择适用的候选名，也可保留本名。
同形且需拆分、证据不足时写 pending。不同上级中的同名对象不得仅凭名称合并。
每项返回 {"id":整数,"target":"候选名或本名或null","quote":"当前词条支持该判断的连续原句","reason":"简要依据"}。
target 为 null 代表待核。返回 {"decisions":[...]}，每个编号恰好一次。"""


def resolve_identities(bundles, global_plan, cross_plan, staffing_plan, runner, workers=4):
    copies = deepcopy(bundles)
    options = defaultdict(set)
    split_names = set()
    guidance = defaultdict(list)
    barred = {frozenset(si.name(p.get(k)) for k in ("entity_a", "entity_b"))
              for p in global_plan.get("blocked_identity_pairs", []) if isinstance(p, dict)}
    groups = []
    for sp in global_plan.get("homonym_splits", []):
        src = si.name(sp.get("original_title"))
        choices = {si.name(r.get("new_title")) for r in sp.get("splits", []) if isinstance(r, dict)} - {""}
        if src and len(choices) > 1:
            split_names.add(src)
            options[src].update(choices)
            guidance[src].append(sp)
            groups.append(sorted(choices))
    for plan in (global_plan, cross_plan, staffing_plan):
        for row in plan.get("synonym_merges", []):
            src, dst = (si.name(row.get(k)) for k in ("from_title", "to_title"))
            if src and dst and src != dst and frozenset((src, dst)) not in barred:
                options[src].add(dst)
                guidance[src].append(row)
    mentions = [si._mentions(b) for b in copies]
    types = defaultdict(set)
    samples = defaultdict(dict)
    for rows in mentions:
        for m in rows:
            if m.kind:
                types[m.title].add(m.kind)
            if m.quotation and (m.is_declaration or m.parent or m.office):
                sample = {"entry_id": m.entry_id, "headword": m.entry["title"], "quote": m.quotation}
                samples[m.title].setdefault((m.entry_id, m.quotation), sample)
    jobs = []
    for b, rows in zip(copies, mentions):
        local = defaultdict(list)
        for m in rows:
            if m.title in options:
                local[(m.title, m.kind, m.quotation)].append(m)
        if local:
            jobs.append((b, list(local.values())))
    def review(job):
        bundle, slots = job
        result = []
        for start in range(0, len(slots), 18):
            chunk = slots[start:start + 18]
            candidates = []
            for i, group in enumerate(chunk):
                m = group[0]
                allowed = {m.title} | options[m.title]
                allowed = {dst for dst in allowed if frozenset((dst, m.title)) not in barred
                           and (not types[dst] or m.kind in types[dst])}
                candidates.append({"id": i, "name": m.title, "type": m.kind, "quote": m.quotation,
                                   "paths": [v.path for v in group], "choices": sorted(allowed)})
            titles = sorted({m.title for group in chunk for m in group})
            related = {key for item in candidates for key in item["choices"]}
            payload = {"entry": bundle["entry"], "occurrences": candidates,
                       "proposals": {t: guidance[t] for t in titles},
                       "sources": {t: list(samples[t].values())[:4] for t in sorted(related)}}
            response = runner.call_json([{"role":"system","content":SYSTEM},
                                         {"role":"user","content":json.dumps(payload, ensure_ascii=False)}],
                                        tag=f"v2c_er_occ_{bundle['entry']['entry_id']}_{start}")
            answers = defaultdict(list)
            for row in response.get("decisions", []) if isinstance(response.get("decisions"), list) else []:
                if isinstance(row, dict) and type(row.get("id")) is int:
                    answers[row["id"]].append(row)
            for item, group in zip(candidates, chunk):
                m = group[0]
                answer = answers[item["id"]][0] if len(answers[item["id"]]) == 1 else {}
                dst = si.name(answer.get("target"))
                quote = answer.get("quote")
                ok = bool(m.kind and dst in item["choices"] and isinstance(quote, str)
                          and len(quote.strip()) >= 2 and quote in m.entry["full_text"]
                          and (m.title not in split_names or dst in options[m.title]))
                evidence = ([{"entry_id":m.entry_id, "page":m.entry.get("page",""), "quotation":quote}]
                            if ok else ([m.evidence()] if m.quotation else []))
                for ref in group:
                    result.append((ref, si._decision(ref,"2",dst if ok else ref.title,
                        str(answer.get("reason") or "该处缺少有效的有据判断"),evidence,item["choices"],
                        unresolved=not ok, requires_resolution=not ok and ref.title in split_names)))
        # Ensure every fact can be associated with a consistent *local* declaration.
        # A declaration and a fact may legitimately describe different homonyms in the same entry.
        # Admission independently checks those bindings and holds orphan references.
        for ref, decision in result:
            if decision["status"] == "resolved":
                ref.slot[ref.key] = decision["resolved_name"]
        bundle["identity_decisions"] = [d for _, d in result]
        return Counter(d["status"] for _,d in result)
    stats = Counter()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for tally in pool.map(review, jobs):
            stats.update(tally)
    blocked = [tuple(pair) for pair in barred if len(pair)==2]
    for group in groups:
        blocked.extend(combinations(group,2))
    return copies, blocked, dict(stats), groups
