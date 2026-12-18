"""Stage 3: Sharded cross-entry deduplication and composite event grouping.

Pure index grouping: outputs ONLY dedup_groups and event_groups.
ZERO fact editing, adding, splitting, or withdrawing.
"""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
from typing import Any

from extraction_agent.v5.core.calendar import (
    NormalizedDate,
    date_precision_key,
    dates_compatible_for_dedup,
    dates_compatible_for_event,
    normalize_fact_time,
)
from extraction_agent.v5.core.models import is_dynamic_claim, save_json
from extraction_agent.v5.core.validator import validate_align_output
from extraction_agent.v5.runtime.runner import TaskRunner, load_prompt


def _normalize_claims(claims: list[dict[str, Any]]) -> dict[str, NormalizedDate]:
    result: dict[str, NormalizedDate] = {}
    for claim in claims:
        anchor = claim.get("time_anchor") or {}
        result[claim["id"]] = normalize_fact_time(
            claim["time"],
            anchor_time=anchor.get("time"),
            anchor_id=anchor.get("id"),
            start=claim.get("start"),
            end=claim.get("end"),
        )
    return result


def build_alignment_buckets(
    claims: list[dict[str, Any]],
    normalized_by_id: dict[str, NormalizedDate],
    *,
    max_bucket_size: int = 50,
) -> list[list[str]]:
    """Deterministically shard claims that may deduplicate or share a composite event.

    Connects two claims if they share at least one canonical entity_id AND have compatible dates.
    Drops single-entry, single-axis components (nothing to deduplicate or cross-bind).
    """
    claims_by_id = {c["id"]: c for c in claims}
    by_entity: dict[str, list[str]] = defaultdict(list)
    for c in claims:
        by_entity[c["a"]].append(c["id"])
        if c.get("b"):
            by_entity[c["b"]].append(c["id"])

    parent = {c["id"]: c["id"] for c in claims}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    for cids in by_entity.values():
        unique = list(dict.fromkeys(cids))
        for i in range(len(unique)):
            ci = claims_by_id[unique[i]]
            ni = normalized_by_id[unique[i]]
            for j in range(i + 1, len(unique)):
                cj = claims_by_id[unique[j]]
                nj = normalized_by_id[unique[j]]
                same_signature = (
                    ci["kind"] == cj["kind"]
                    and ci["a"] == cj["a"]
                    and ci.get("b") == cj.get("b")
                    and ci.get("action") == cj.get("action")
                    and ci.get("event_type") == cj.get("event_type")
                )
                if same_signature and dates_compatible_for_dedup(ni, nj):
                    union(unique[i], unique[j])
                elif is_dynamic_claim(ci) and is_dynamic_claim(cj) and dates_compatible_for_event(ni, nj):
                    union(unique[i], unique[j])

    # Also bridge dynamic claims in the exact same year+month whose actors are directly linked
    # by a static 上下级机构 or 编制隶属 relation (e.g. 淳化四年十月改总计司 + 置左/右计司).
    static_neighbors: dict[str, set[str]] = defaultdict(set)
    for c in claims:
        if c["kind"] in ("上下级机构", "编制隶属") and c.get("b"):
            static_neighbors[c["a"]].add(c["b"])
            static_neighbors[c["b"]].add(c["a"])

    dyn_by_ym: dict[tuple[int, int, int], list[str]] = defaultdict(list)
    for c in claims:
        if not is_dynamic_claim(c):
            continue
        nd = normalized_by_id[c["id"]]
        if nd.year_start is not None and nd.month is not None and nd.year_end == nd.year_start:
            dyn_by_ym[(nd.year_start, nd.month, nd.is_leap_month)].append(c["id"])

    for ym_cids in dyn_by_ym.values():
        if len(ym_cids) < 2:
            continue
        for i in range(len(ym_cids)):
            ci = claims_by_id[ym_cids[i]]
            ni = normalized_by_id[ym_cids[i]]
            ents_i = {ci["a"], *([ci["b"]] if ci.get("b") else [])}
            nb_i = set().union(*(static_neighbors.get(e, set()) for e in ents_i))
            if not nb_i:
                continue
            for j in range(i + 1, len(ym_cids)):
                cj = claims_by_id[ym_cids[j]]
                ents_j = {cj["a"], *([cj["b"]] if cj.get("b") else [])}
                if (ents_j & nb_i) and dates_compatible_for_event(ni, normalized_by_id[ym_cids[j]]):
                    union(ym_cids[i], ym_cids[j])

    groups: dict[str, list[str]] = defaultdict(list)
    for c in claims:
        groups[find(c["id"])].append(c["id"])

    buckets: list[list[str]] = []
    for members in groups.values():
        if len(members) < 2:
            continue
        entry_ids = {claims_by_id[cid]["entry_id"] for cid in members}
        axes = {claims_by_id[cid].get("axis") for cid in members}
        dyn_count = sum(1 for cid in members if is_dynamic_claim(claims_by_id[cid]))
        sigs = [
            (
                claims_by_id[cid]["kind"],
                claims_by_id[cid]["a"],
                claims_by_id[cid].get("b"),
                claims_by_id[cid].get("action"),
                claims_by_id[cid].get("event_type"),
                claims_by_id[cid].get("duty_name"),
            )
            for cid in members
        ]
        has_dup_sig = len(sigs) > len(set(sigs))
        # Need LLM alignment if spanning >=2 entries, OR >=2 axes with >=2 dynamic claims,
        # OR same-entry duplicate claims sharing identical signature.
        if len(entry_ids) < 2 and not (len(axes) >= 2 and dyn_count >= 2) and not has_dup_sig:
            continue
        ordered = sorted(members)
        for offset in range(0, len(ordered), max_bucket_size):
            chunk = ordered[offset : offset + max_bucket_size]
            if len(chunk) >= 2:
                buckets.append(chunk)

    return sorted(buckets, key=lambda b: b[0])


def _apply_dedup_groups(
    claims: list[dict[str, Any]],
    normalized_by_id: dict[str, NormalizedDate],
    dedup_groups: list[list[str]],
) -> tuple[list[dict[str, Any]], dict[str, str], dict[str, list[str]]]:
    """Merge verbatim citations and keep finest date for each validated dedup group."""
    claims_by_id = {c["id"]: c for c in claims}
    parent = {c["id"]: c["id"] for c in claims}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for group in dedup_groups:
        root = find(group[0])
        for cid in group[1:]:
            other = find(cid)
            if other != root:
                parent[other] = root

    grouped: dict[str, list[str]] = defaultdict(list)
    for c in claims:
        grouped[find(c["id"])].append(c["id"])

    merged_claims: list[dict[str, Any]] = []
    old_to_rep: dict[str, str] = {}
    rep_local_keys: dict[str, list[str]] = defaultdict(list)

    for members in grouped.values():
        # Pick the claim with the finest date precision (tie-break by stable id).
        rep_id = max(
            members,
            key=lambda cid: (date_precision_key(normalized_by_id[cid]), -len(cid), cid),
        )
        rep = dict(claims_by_id[rep_id])
        combined_evidence: list[dict[str, Any]] = []
        seen_ev: set[tuple[int, str]] = set()
        for cid in members:
            old_to_rep[cid] = rep_id
            c = claims_by_id[cid]
            if c.get("local_event_key"):
                rep_local_keys[rep_id].append(c["local_event_key"])
            for ev in c["evidence"]:
                key = (int(ev["id"]), ev["quote"])
                if key not in seen_ev:
                    seen_ev.add(key)
                    combined_evidence.append({"id": int(ev["id"]), "quote": ev["quote"]})
            # Preserve optional attribute payloads if missing on rep but attested on duplicate.
            for opt in ("before", "after", "quota", "quota_scope", "grade", "nature", "control_mode", "independent", "duty_category"):
                if opt not in rep and opt in c:
                    rep[opt] = c[opt]
        rep["evidence"] = combined_evidence
        if len(members) > 1:
            rep["merged_from"] = sorted(members)
        merged_claims.append(rep)

    merged_claims.sort(key=lambda c: c["id"])
    return merged_claims, old_to_rep, dict(rep_local_keys)


def _assign_event_groups(
    merged_claims: list[dict[str, Any]],
    normalized_by_id: dict[str, NormalizedDate],
    rep_local_keys: dict[str, list[str]],
    event_groups: list[dict[str, Any]],
    old_to_rep: dict[str, str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Bind validated local_event_key and cross-entry event_groups without violating date compatibility."""
    claims_by_id = {c["id"]: c for c in merged_claims}
    dynamic_ids = [c["id"] for c in merged_claims if is_dynamic_claim(c)]
    parent = {cid: cid for cid in dynamic_ids}
    members_of: dict[str, set[str]] = {cid: {cid} for cid in dynamic_ids}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    rejected_transitive: list[dict[str, Any]] = []

    def safe_union(a: str, b: str, source: str) -> None:
        if a not in parent or b not in parent:
            return
        ra, rb = find(a), find(b)
        if ra == rb:
            return
        # Guard against transitive merging across incompatible dates!
        for x in members_of[ra]:
            for y in members_of[rb]:
                if not dates_compatible_for_event(normalized_by_id[x], normalized_by_id[y]):
                    rejected_transitive.append({
                        "claim_a": x,
                        "claim_b": y,
                        "source": source,
                        "reason": "传递合并将导致不兼容纪年被并入同一事件，已拒绝合并",
                    })
                    return
        if ra > rb:
            ra, rb = rb, ra
        parent[rb] = ra
        members_of[ra].update(members_of.pop(rb))

    # 1. Bind same-entry local_event_key groups first.
    by_local_key: dict[str, list[str]] = defaultdict(list)
    for cid in dynamic_ids:
        for lkey in rep_local_keys.get(cid, []):
            by_local_key[lkey].append(cid)
    for lkey, cids in sorted(by_local_key.items()):
        unique = list(dict.fromkeys(cids))
        for other in unique[1:]:
            safe_union(unique[0], other, f"local:{lkey}")

    # 2. Bind Stage 3 validated event_groups.
    for idx, eg in enumerate(event_groups):
        mapped = list(dict.fromkeys(old_to_rep[cid] for cid in eg["claim_ids"] if cid in old_to_rep))
        mapped = [cid for cid in mapped if cid in parent]
        for other in mapped[1:]:
            safe_union(mapped[0], other, f"s3_event_{idx}")

    # Assign stable event_group strings only to multi-claim groups.
    group_counter = 0
    for root in sorted(members_of):
        group_ids = sorted(members_of[root])
        if len(group_ids) >= 2:
            group_counter += 1
            eg_name = f"ev_{group_counter:04d}"
            for cid in group_ids:
                claims_by_id[cid]["event_group"] = eg_name

    return merged_claims, rejected_transitive


def run_stage3(
    stage2_output: dict[str, Any],
    runner: TaskRunner,
    work_dir: Path,
    *,
    max_bucket_size: int = 50,
    max_rounds: int = 6,
) -> dict[str, Any]:
    """Execute Stage 3 cross-entry deduplication & event alignment and write 03_align.json."""
    entities: dict[str, dict[str, Any]] = stage2_output["entities"]
    claims: list[dict[str, Any]] = stage2_output["resolved_claims"]
    claims_by_id = {c["id"]: c for c in claims}
    normalized_by_id = _normalize_claims(claims)

    buckets = build_alignment_buckets(claims, normalized_by_id, max_bucket_size=max_bucket_size)
    align_prompt = load_prompt("s3_align.txt")

    def _align_bucket(idx_bucket: tuple[int, list[str]]) -> tuple[int, dict[str, Any], dict[str, Any]]:
        idx, bucket = idx_bucket
        bucket_set = set(bucket)
        bucket_claims = []
        for cid in bucket:
            c = claims_by_id[cid]
            nd = normalized_by_id[cid]
            bucket_claims.append({
                "id": cid,
                "entry_id": c["entry_id"],
                "axis": c.get("axis"),
                "kind": c["kind"],
                "a": c["a"],
                "a_title": entities[c["a"]]["title"],
                **({"b": c["b"], "b_title": entities[c["b"]]["title"]} if c.get("b") else {}),
                "time": c["time"],
                "normalized_time": {
                    "type": nd.time_type,
                    "year_start": nd.year_start,
                    "year_end": nd.year_end,
                    "month": nd.month,
                    "is_leap_month": nd.is_leap_month,
                    "day": nd.day,
                },
                "is_dynamic": is_dynamic_claim(c),
                "summary": c["summary"],
                "evidence": c["evidence"],
                **{
                    k: c[k]
                    for k in ("event_type", "effect", "action", "a_effect", "b_effect", "duty_name", "independent", "control_mode", "quota", "before", "after", "local_event_key")
                    if k in c
                },
            })
        run_out = runner.run_task(
            f"s3_bucket_{idx:04d}",
            align_prompt,
            {"claims": bucket_claims},
            validator=lambda raw: validate_align_output(bucket_set, claims_by_id, normalized_by_id, raw),
            max_rounds=max_rounds,
            allow_tools=False,
        )
        return idx, run_out["result"], run_out["meta"]

    bucket_results = runner.run_parallel(list(enumerate(buckets)), _align_bucket)
    bucket_results.sort(key=lambda item: item[0])

    all_dedup: list[list[str]] = []
    all_events: list[dict[str, Any]] = []
    bucket_meta: list[dict[str, Any]] = []
    for _, res, meta in bucket_results:
        all_dedup.extend(res["dedup_groups"])
        all_events.extend(res["event_groups"])
        bucket_meta.append(meta)

    merged_claims, old_to_rep, rep_local_keys = _apply_dedup_groups(claims, normalized_by_id, all_dedup)
    aligned_claims, rejected_transitive = _assign_event_groups(
        merged_claims, normalized_by_id, rep_local_keys, all_events, old_to_rep
    )

    stage3_output = {
        "stage": "s3_align",
        "bucket_count": len(buckets),
        "input_claim_count": len(claims),
        "aligned_claim_count": len(aligned_claims),
        "entities": entities,
        "dedup_groups": all_dedup,
        "event_groups": all_events,
        "rejected_transitive_merges": rejected_transitive,
        "aligned_claims": aligned_claims,
        "meta": {"buckets": bucket_meta},
    }
    save_json(Path(work_dir) / "03_align.json", stage3_output, indent=2)
    return stage3_output
