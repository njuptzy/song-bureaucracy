"""Stage 2: Dictionary-anchored entity linking (2A) + scoped consolidation (2B).

Pure identity projection:
- Step 2A links every active mention per entry against the authoritative DictionaryIndex
  (headwords + structured short-name/alias fields + parent scope + catalog locality),
  or marks genuinely unlisted sub-entities with optional scope_parent_mention_id.
- Deterministic structural admission gate retains all dictionary-anchored entities and only
  unlisted entities that participate in a substantive structural relation (上下级/编制/演变/
  兼管/统称与实例/双边职事) connected to anchored entities, transparently logging dropped
  low-information background mentions.
- Step 2B runs lean cross-entry consolidation ONLY for rename-bridged dictionary anchors,
  parent-scoped or same-name unlisted buckets, and multi-duty normalization.
NEVER edits, adds, splits, or withdraws factual content of retained claims.
"""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
import re
from typing import Any

from extraction_agent.v5.core.models import db_type_for_class, save_json
from extraction_agent.v5.core.validator import validate_link_output, validate_resolve_output
from extraction_agent.v5.runtime.dict_ref import norm_lookup_key
from extraction_agent.v5.runtime.runner import TaskRunner, load_prompt

TITLE_NORM_RE = re.compile(r'[\s"“”‘’\'「」『』《》（）()\[\]【】、，。；：！？.,;:!?—\-]+')
PAREN_QUALIFIER_RE = re.compile(r"[（(][^）()]*[）)]")
MODIFIER_PREFIX_RE = re.compile(r"^(?:.*?(?:中的|所属|所归的?|所称的?|里的|内的|外的|的))")

STRUCTURAL_KINDS = frozenset({"上下级机构", "编制隶属", "前后演变", "兼管", "统称与实例"})
BILATERAL_DUTY_ACTIONS = frozenset({"transfer", "share", "unshare"})


def normalize_title(title: str) -> str:
    return TITLE_NORM_RE.sub("", (title or "").strip())


def core_title(title: str) -> str:
    """Strip parenthetical qualifiers and descriptive '…的/所属' prefixes."""
    stripped = PAREN_QUALIFIER_RE.sub("", (title or "").strip()).strip()
    norm = normalize_title(stripped)
    if not norm:
        return normalize_title(title)
    head = MODIFIER_PREFIX_RE.sub("", norm)
    return head if len(head) >= 2 else norm


def _is_one_edit_apart(a: str, b: str) -> bool:
    if len(a) < 3 or len(b) < 3:
        return False
    if len(a) > len(b):
        a, b = b, a
    if len(b) - len(a) != 1:
        return False
    i = j = diffs = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            i += 1
            j += 1
        else:
            diffs += 1
            if diffs > 1:
                return False
            j += 1
    return True


def _is_structural_claim(claim: dict[str, Any]) -> bool:
    kind = claim.get("kind")
    if kind in STRUCTURAL_KINDS:
        return True
    if kind == "职事" and claim.get("action") in BILATERAL_DUTY_ACTIONS and claim.get("b"):
        return True
    return False


def _collect_mention_summaries(
    mids: set[str],
    mentions: dict[str, dict[str, Any]],
    claims: list[dict[str, Any]],
) -> tuple[dict[str, list[dict[str, Any]]], dict[str, list[str]], dict[str, list[str]]]:
    """Collect compact contexts, duty_names, and direct same-entry structural parent mention IDs."""
    contexts: dict[str, list[dict[str, Any]]] = defaultdict(list)
    duties_by_mid: dict[str, set[str]] = defaultdict(set)
    parents_by_mid: dict[str, list[str]] = defaultdict(list)

    for claim in claims:
        a, b = claim["a"], claim.get("b")
        if a in mids:
            if len(contexts[a]) < 6:
                other_title = mentions[b]["title"] if b and b in mentions else None
                contexts[a].append({
                    "kind": claim["kind"],
                    "role": "subject",
                    "other": other_title,
                    "time": claim["time"],
                    "summary": claim["summary"],
                })
            if claim["kind"] == "职事" and claim.get("duty_name"):
                duties_by_mid[a].add(claim["duty_name"])
        if b and b in mids:
            if len(contexts[b]) < 6:
                contexts[b].append({
                    "kind": claim["kind"],
                    "role": "object",
                    "other": mentions[a]["title"] if a in mentions else None,
                    "time": claim["time"],
                    "summary": claim["summary"],
                })
            if claim["kind"] == "职事" and claim.get("duty_name"):
                duties_by_mid[b].add(claim["duty_name"])
            if claim["kind"] in ("上下级机构", "编制隶属") and a in mids:
                if a not in parents_by_mid[b]:
                    parents_by_mid[b].append(a)

    return (
        contexts,
        {mid: sorted(names) for mid, names in duties_by_mid.items()},
        dict(parents_by_mid),
    )


def _admit_mentions(
    active_mids: set[str],
    link_by_mid: dict[str, dict[str, Any]],
    claims: list[dict[str, Any]],
) -> set[str]:
    """Keep all dictionary-anchored mentions plus unlisted mentions structurally linked to them."""
    anchored = {mid for mid in active_mids if link_by_mid[mid]["mode"] == "dict"}
    if not anchored:
        # Dictionary-less synthetic run: admit all active mentions.
        return set(active_mids)

    adj: dict[str, set[str]] = defaultdict(set)
    for claim in claims:
        if not _is_structural_claim(claim):
            continue
        a, b = claim["a"], claim.get("b")
        if a in active_mids and b and b in active_mids:
            adj[a].add(b)
            adj[b].add(a)

    admitted = set(anchored)
    frontier = set(anchored)
    # 2-hop structural reachability from dictionary anchors retains direct sub-orgs/offices
    # and collective bridges while dropping isolated passing background mentions.
    for _ in range(2):
        nxt: set[str] = set()
        for node in frontier:
            for nb in adj.get(node, ()):
                if nb not in admitted:
                    admitted.add(nb)
                    nxt.add(nb)
        frontier = nxt
        if not frontier:
            break
    return admitted


def _disambiguate_final_titles(
    entities: dict[str, dict[str, Any]],
    dict_index: Any,
) -> None:
    """Ensure distinct final entities do not collide on identical display titles."""
    by_title: dict[str, list[str]] = defaultdict(list)
    for eid, ent in entities.items():
        by_title[ent["title"]].append(eid)

    for title, eids in by_title.items():
        if len(eids) < 2:
            continue
        has_concrete = any(entities[eid]["entity_class"] in ("org", "office") for eid in eids)
        for eid in eids:
            ent = entities[eid]
            if ent["entity_class"] == "collective" and has_concrete:
                ent["title"] = f"{title}(合称)"
                continue
            did = ent.get("dict_entry_id")
            if did is not None and dict_index is not None:
                leaf = dict_index.catalog_leaf(did)
                short_leaf = leaf.split("/")[-1] if leaf else f"词条{did}"
                short_leaf = re.sub(r"^[一二三四五六七八九十]+、", "", short_leaf)
                if short_leaf and short_leaf != title:
                    ent["title"] = f"{title}({short_leaf})"


def run_stage2(
    stage1_output: dict[str, Any],
    runner: TaskRunner,
    work_dir: Path,
    *,
    max_cluster_size: int = 40,
    max_rounds: int = 6,
) -> dict[str, Any]:
    """Execute Stage 2: 2A dictionary linking -> structural admission -> 2B lean consolidation."""
    mentions: dict[str, dict[str, Any]] = stage1_output["mentions"]
    claims: list[dict[str, Any]] = stage1_output["claims"]
    cannot_link_pairs: set[tuple[str, str]] = {
        tuple(sorted(pair)) for pair in stage1_output.get("cannot_link", [])
    }

    # 1. Exclude mentions referenced by zero claims.
    referenced_mids: set[str] = set()
    for claim in claims:
        referenced_mids.add(claim["a"])
        if claim.get("b"):
            referenced_mids.add(claim["b"])
    active_mentions = {mid: m for mid, m in mentions.items() if mid in referenced_mids}
    orphan_mentions = {mid: m for mid, m in mentions.items() if mid not in referenced_mids}

    all_contexts, all_duties, all_parents = _collect_mention_summaries(
        set(active_mentions), active_mentions, claims
    )

    # 2. Step 2A: Per-entry dictionary linking (parallel across entries).
    by_entry: dict[int, list[str]] = defaultdict(list)
    for mid in sorted(active_mentions):
        by_entry[int(active_mentions[mid]["entry_id"])].append(mid)

    has_dict_anchors = any(
        runner.dict_index.is_valid_anchor(int(e["id"])) for e in runner.dict_index.entries
    )
    link_prompt = load_prompt("s2_link.txt")

    def _link_entry(pair: tuple[int, list[str]]) -> tuple[int, dict[str, Any], dict[str, Any] | None]:
        eid, entry_mids = pair
        if not has_dict_anchors:
            links = [
                {
                    "mention_id": mid,
                    "mode": "unlisted",
                    "canonical_title": active_mentions[mid]["title"],
                    "aliases": [],
                    "flags": [],
                }
                for mid in entry_mids
            ]
            return eid, {"links": links}, None

        entry_meta = runner.dict_index.get(eid) or {}
        entry_title = str(entry_meta.get("title") or "")
        entry_title_norm = norm_lookup_key(entry_title)
        entry_mset = set(entry_mids)
        local_cannot = [
            list(p) for p in sorted(cannot_link_pairs) if p[0] in entry_mset and p[1] in entry_mset
        ]
        mention_items: list[dict[str, Any]] = []
        for mid in entry_mids:
            m = active_mentions[mid]
            pids = [p for p in all_parents.get(mid, []) if p in entry_mset]
            ptitles = [active_mentions[p]["title"] for p in pids]
            cands = runner.dict_index.recall_candidates(
                m["title"],
                parent_titles=ptitles,
                entry_id=eid,
                limit=6,
            )
            item: dict[str, Any] = {
                "id": mid,
                "title": m["title"],
                "entity_class": m["entity_class"],
                "is_entry_subject": (
                    bool(entry_title_norm)
                    and norm_lookup_key(m["title"]) == entry_title_norm
                    and runner.dict_index.is_valid_anchor(eid)
                ),
                "parent_ids": pids,
                "parent_titles": ptitles,
                "contexts": all_contexts.get(mid, []),
                "candidates": cands,
            }
            if m.get("member_type") is not None:
                item["member_type"] = m["member_type"]
            mention_items.append(item)

        task_input = {
            "entry_id": eid,
            "entry_title": entry_title,
            "entry_catalog": runner.dict_index.catalog_leaf(eid),
            "mentions": mention_items,
            "cannot_link": local_cannot,
        }
        entry_mentions_map = {mid: active_mentions[mid] for mid in entry_mids}
        run_out = runner.run_task(
            f"s2_link_{eid}",
            link_prompt,
            task_input,
            validator=lambda raw: validate_link_output(
                entry_mentions_map,
                raw,
                cannot_link_pairs,
                is_valid_anchor=runner.dict_index.is_valid_anchor,
            ),
            max_rounds=max_rounds,
            allow_tools=True,
        )
        return eid, run_out["result"], run_out["meta"]

    link_results = runner.run_parallel(sorted(by_entry.items()), _link_entry)
    link_results.sort(key=lambda x: x[0])

    link_by_mid: dict[str, dict[str, Any]] = {}
    link_meta: list[dict[str, Any]] = []
    for _, res, meta in link_results:
        if meta is not None:
            link_meta.append(meta)
        for lnk in res["links"]:
            link_by_mid[lnk["mention_id"]] = lnk

    # 3. Deterministic structural admission gate (transparent audit for dropped unlisted mentions).
    admitted_mids = _admit_mentions(set(active_mentions), link_by_mid, claims)
    dropped_mentions: list[dict[str, Any]] = []
    for mid in sorted(set(active_mentions) - admitted_mids):
        dropped_mentions.append({
            "mention_id": mid,
            "entry_id": active_mentions[mid]["entry_id"],
            "title": active_mentions[mid]["title"],
            "entity_class": active_mentions[mid]["entity_class"],
            "reason": "无辞典词条且无实质结构关联",
        })

    kept_claims: list[dict[str, Any]] = []
    dropped_claims: list[dict[str, Any]] = []
    for claim in claims:
        if claim["a"] in admitted_mids and (not claim.get("b") or claim["b"] in admitted_mids):
            kept_claims.append(claim)
        else:
            dropped_claims.append({
                "claim_id": claim["id"],
                "entry_id": claim["entry_id"],
                "kind": claim["kind"],
                "a": claim["a"],
                "b": claim.get("b"),
                "summary": claim["summary"],
                "reason": "主体或对象为未立条且无结构关联的背景提及",
            })

    # Recompute referenced set after dropping orphan background claims.
    kept_ref_mids: set[str] = set()
    for claim in kept_claims:
        kept_ref_mids.add(claim["a"])
        if claim.get("b"):
            kept_ref_mids.add(claim["b"])
    admitted_mids &= kept_ref_mids

    # 4. Build Step 2B proto-entities:
    #    - Dictionary-linked mentions auto-group by (dict_entry_id, entity_class, member_type);
    #    - Unlisted mentions stay individual until scoped/proper-noun Step 2B buckets merge them.
    proto: dict[str, dict[str, Any]] = {}
    mid_to_proto: dict[str, str] = {}
    dict_groups: dict[tuple[int, str, str | None], list[str]] = defaultdict(list)
    unlisted_mids: list[str] = []

    for mid in sorted(admitted_mids):
        lnk = link_by_mid[mid]
        m = active_mentions[mid]
        if lnk["mode"] == "dict":
            key = (int(lnk["dict_entry_id"]), m["entity_class"], m.get("member_type"))
            dict_groups[key].append(mid)
        else:
            unlisted_mids.append(mid)

    seq = 0
    dict_proto_ids: list[str] = []
    for (did, eclass, mtype), mids in sorted(dict_groups.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2] or "")):
        seq += 1
        pid = f"p{seq}"
        entry_meta = runner.dict_index.get(did) or {}
        canon_title = str(entry_meta.get("title") or active_mentions[mids[0]]["title"]).strip()
        aliases: list[str] = []
        flags: list[str] = []
        for mid in mids:
            mid_to_proto[mid] = pid
            lnk = link_by_mid[mid]
            mtitle = active_mentions[mid]["title"]
            if mtitle != canon_title:
                aliases.append(mtitle)
            aliases.extend(lnk.get("aliases", []))
            flags.extend(lnk.get("flags", []))
        proto[pid] = {
            "id": pid,
            "anchor_mode": "dict",
            "dict_entry_id": did,
            "title": canon_title,
            "entity_class": eclass,
            **({"member_type": mtype} if mtype is not None else {}),
            "members": sorted(mids),
            "aliases": list(dict.fromkeys(a for a in aliases if a and a != canon_title)),
            "flags": list(dict.fromkeys(flags)),
        }
        dict_proto_ids.append(pid)

    unlisted_proto_ids: list[str] = []
    for mid in sorted(unlisted_mids):
        seq += 1
        pid = f"p{seq}"
        lnk = link_by_mid[mid]
        m = active_mentions[mid]
        canon_title = lnk["canonical_title"]
        aliases = list(lnk.get("aliases", []))
        if m["title"] != canon_title:
            aliases.append(m["title"])
        sp_mid = lnk.get("scope_parent_mention_id")
        proto[pid] = {
            "id": pid,
            "anchor_mode": "unlisted",
            "dict_entry_id": None,
            "scope_parent_mid": sp_mid,
            "title": canon_title,
            "entity_class": m["entity_class"],
            **({"member_type": m["member_type"]} if m.get("member_type") is not None else {}),
            "members": [mid],
            "aliases": list(dict.fromkeys(a for a in aliases if a and a != canon_title)),
            "flags": list(dict.fromkeys(lnk.get("flags", []))),
        }
        mid_to_proto[mid] = pid
        unlisted_proto_ids.append(pid)

    # 5. Form lean Step 2B consolidation clusters (ONLY where cross-entry confirmation or duty
    #    normalization is actually needed — zero global string snowball!).
    consolidate_clusters: list[list[str]] = []
    in_consolidate: set[str] = set()

    # 5a. Rename-bridged dictionary anchors (e.g. dict:978 三司 <-> dict:982 总计司).
    by_class_dict: dict[tuple[str, str | None], list[str]] = defaultdict(list)
    for pid in dict_proto_ids:
        p = proto[pid]
        by_class_dict[(p["entity_class"], p.get("member_type"))].append(pid)

    for _, pids in sorted(by_class_dict.items(), key=lambda kv: (kv[0][0], kv[0][1] or "")):
        if len(pids) < 2:
            continue
        uf = {pid: pid for pid in pids}

        def find_d(x: str) -> str:
            while uf[x] != x:
                uf[x] = uf[uf[x]]
                x = uf[x]
            return x

        def union_d(a: str, b: str) -> None:
            ra, rb = find_d(a), find_d(b)
            if ra != rb:
                if ra < rb:
                    uf[rb] = ra
                else:
                    uf[ra] = rb

        name_to_pids: dict[str, list[str]] = defaultdict(list)
        for pid in pids:
            for nm in (proto[pid]["title"], *proto[pid]["aliases"]):
                cn = core_title(nm)
                if len(cn) >= 2:
                    name_to_pids[cn].append(pid)

        pid_set = set(pids)
        for claim in kept_claims:
            if claim.get("kind") != "实体状态" or claim.get("event_type") != "rename":
                continue
            a_pid = mid_to_proto.get(claim["a"])
            if a_pid not in pid_set:
                continue
            for key in ("before", "after"):
                val_core = core_title(claim.get(key) or "")
                if len(val_core) < 2:
                    continue
                for cn, matched in name_to_pids.items():
                    if cn == val_core or _is_one_edit_apart(cn, val_core):
                        for other_pid in matched:
                            if other_pid != a_pid:
                                union_d(a_pid, other_pid)

        grouped: dict[str, list[str]] = defaultdict(list)
        for pid in pids:
            grouped[find_d(pid)].append(pid)
        for members in grouped.values():
            if len(members) >= 2:
                ordered = sorted(members)
                for offset in range(0, len(ordered), max_cluster_size):
                    chunk = ordered[offset : offset + max_cluster_size]
                    consolidate_clusters.append(chunk)
                    in_consolidate.update(chunk)

    # 5b. Unlisted proto-entities:
    #     - Scoped unlisted mentions bucket strictly by (entity_class, member_type, parent_proto_id);
    #     - Unscoped proper-noun unlisted mentions bucket by (entity_class, member_type) + exact/1-edit core_title.
    scoped_buckets: dict[tuple[str, str | None, str], list[str]] = defaultdict(list)
    unscoped_by_class: dict[tuple[str, str | None], list[str]] = defaultdict(list)
    for pid in unlisted_proto_ids:
        p = proto[pid]
        sp_mid = p.get("scope_parent_mid")
        sp_pid = mid_to_proto.get(sp_mid) if sp_mid else None
        if sp_pid and sp_pid != pid:
            p["scope_parent_proto"] = sp_pid
            scoped_buckets[(p["entity_class"], p.get("member_type"), sp_pid)].append(pid)
        else:
            unscoped_by_class[(p["entity_class"], p.get("member_type"))].append(pid)

    for _, members in sorted(scoped_buckets.items(), key=lambda kv: (kv[0][0], kv[0][1] or "", kv[0][2])):
        if len(members) >= 2:
            ordered = sorted(members)
            for offset in range(0, len(ordered), max_cluster_size):
                chunk = ordered[offset : offset + max_cluster_size]
                consolidate_clusters.append(chunk)
                in_consolidate.update(chunk)

    for _, pids in sorted(unscoped_by_class.items(), key=lambda kv: (kv[0][0], kv[0][1] or "")):
        if len(pids) < 2:
            continue
        uf = {pid: pid for pid in pids}

        def find_u(x: str) -> str:
            while uf[x] != x:
                uf[x] = uf[uf[x]]
                x = uf[x]
            return x

        def union_u(a: str, b: str) -> None:
            ra, rb = find_u(a), find_u(b)
            if ra != rb:
                if ra < rb:
                    uf[rb] = ra
                else:
                    uf[ra] = rb

        cores = {pid: core_title(proto[pid]["title"]) for pid in pids}
        for i in range(len(pids)):
            ci = cores[pids[i]]
            for j in range(i + 1, len(pids)):
                cj = cores[pids[j]]
                if ci and cj and (ci == cj or _is_one_edit_apart(ci, cj)):
                    union_u(pids[i], pids[j])

        grouped: dict[str, list[str]] = defaultdict(list)
        for pid in pids:
            grouped[find_u(pid)].append(pid)
        for members in grouped.values():
            if len(members) >= 2:
                ordered = sorted(members)
                for offset in range(0, len(ordered), max_cluster_size):
                    chunk = ordered[offset : offset + max_cluster_size]
                    consolidate_clusters.append(chunk)
                    in_consolidate.update(chunk)

    # 5c. Single proto-entities not in any multi-proto cluster that have >= 2 distinct duty_names
    #     (needs LLM duty_groups normalization).
    def _duties_for_proto(pid: str) -> list[str]:
        names: set[str] = set()
        for mid in proto[pid]["members"]:
            names.update(all_duties.get(mid, []))
        return sorted(names)

    for pid in sorted(proto):
        if pid in in_consolidate:
            continue
        if len(_duties_for_proto(pid)) >= 2:
            consolidate_clusters.append([pid])
            in_consolidate.add(pid)

    consolidate_clusters.sort(key=lambda c: c[0])
    resolve_prompt = load_prompt("s2_resolve.txt")

    def _run_consolidate(idx_cluster: tuple[int, list[str]]) -> tuple[int, dict[str, Any], dict[str, Any]]:
        idx, pids = idx_cluster
        proto_mentions: dict[str, dict[str, Any]] = {}
        local_cannot: set[tuple[str, str]] = set()
        allowed_duty_keys: set[tuple[str, str]] = set()
        mention_items: list[dict[str, Any]] = []

        for i, pid in enumerate(pids):
            p = proto[pid]
            proto_mentions[pid] = {
                "id": pid,
                "title": p["title"],
                "entity_class": p["entity_class"],
                **({"member_type": p["member_type"]} if p.get("member_type") is not None else {}),
            }
            for j in range(i + 1, len(pids)):
                pj = proto[pids[j]]
                if any(
                    tuple(sorted((ma, mb))) in cannot_link_pairs
                    for ma in p["members"]
                    for mb in pj["members"]
                ):
                    local_cannot.add(tuple(sorted((pid, pids[j]))))

            ctxs: list[dict[str, Any]] = []
            for mid in p["members"]:
                for c in all_contexts.get(mid, []):
                    if len(ctxs) < 6:
                        ctxs.append(c)
            dnames = _duties_for_proto(pid)
            for dn in dnames:
                allowed_duty_keys.add((pid, dn))

            item: dict[str, Any] = {
                "id": pid,
                "anchor_mode": p["anchor_mode"],
                "dict_entry_id": p["dict_entry_id"],
                "entry_ids": sorted({active_mentions[m]["entry_id"] for m in p["members"]}),
                "title": p["title"],
                "aliases": p["aliases"],
                "entity_class": p["entity_class"],
                "contexts": ctxs,
                "duty_names": dnames,
            }
            if p.get("member_type") is not None:
                item["member_type"] = p["member_type"]
            if p.get("scope_parent_proto"):
                sp = proto[p["scope_parent_proto"]]
                item["scope_parent"] = {"title": sp["title"], "dict_entry_id": sp["dict_entry_id"]}
            mention_items.append(item)

        task_input = {
            "mentions": mention_items,
            "cannot_link": [list(pair) for pair in sorted(local_cannot)],
            "dictionary_previews": runner.dict_index.exact_definitions([proto[pid]["title"] for pid in pids]),
        }
        run_out = runner.run_task(
            f"s2_consolidate_{idx:04d}",
            resolve_prompt,
            task_input,
            validator=lambda raw: validate_resolve_output(
                proto_mentions,
                raw,
                local_cannot,
                allowed_duty_keys=allowed_duty_keys,
            ),
            max_rounds=max_rounds,
            allow_tools=True,
        )
        return idx, run_out["result"], run_out["meta"]

    consolidate_results = runner.run_parallel(list(enumerate(consolidate_clusters)), _run_consolidate)
    consolidate_results.sort(key=lambda x: x[0])

    # 6. Assemble final entities, mention_map, and duty_map.
    entities: dict[str, dict[str, Any]] = {}
    mention_map: dict[str, str] = {}
    duty_map: dict[str, dict[str, str]] = defaultdict(dict)
    consolidate_meta: list[dict[str, Any]] = []
    entity_seq = 0

    def _register_final(
        *,
        title: str,
        entity_class: str,
        member_type: str | None,
        member_mids: list[str],
        aliases: list[str],
        flags: list[str],
        anchor_mode: str,
        dict_entry_id: int | None,
        dict_entry_ids: list[int],
        duty_groups: list[dict[str, Any]] = (),
    ) -> str:
        nonlocal entity_seq
        entity_seq += 1
        eid = f"e{entity_seq}"
        db_type = db_type_for_class(entity_class, member_type)
        source_entry_ids = sorted({int(active_mentions[mid]["entry_id"]) for mid in member_mids})
        rec: dict[str, Any] = {
            "id": eid,
            "title": title,
            "entity_class": entity_class,
            "type": db_type,
            "anchor_mode": anchor_mode,
            "dict_entry_id": dict_entry_id,
            "dict_entry_ids": sorted(set(dict_entry_ids)),
            "members": list(dict.fromkeys(member_mids)),
            "aliases": list(dict.fromkeys(a for a in aliases if a and a != title)),
            "flags": list(dict.fromkeys(flags)),
            "source_entry_ids": source_entry_ids,
        }
        if member_type is not None:
            rec["member_type"] = member_type
        entities[eid] = rec
        for mid in rec["members"]:
            mention_map[mid] = eid
        for dgroup in duty_groups:
            canon = dgroup["canonical_name"]
            for var in dgroup["variants"]:
                duty_map[eid][var] = canon
        return eid

    # 6a. Proto-entities untouched by Step 2B
    for pid in sorted(proto):
        if pid in in_consolidate:
            continue
        p = proto[pid]
        did = p["dict_entry_id"]
        _register_final(
            title=p["title"],
            entity_class=p["entity_class"],
            member_type=p.get("member_type"),
            member_mids=p["members"],
            aliases=p["aliases"],
            flags=p["flags"],
            anchor_mode=p["anchor_mode"],
            dict_entry_id=did,
            dict_entry_ids=[did] if did is not None else [],
        )

    # 6b. Consolidated groups from Step 2B
    for _, res, meta in consolidate_results:
        consolidate_meta.append(meta)
        for g_idx, group in enumerate(res["groups"]):
            src_pids = group["members"]
            all_mids = [m for pid in src_pids for m in proto[pid]["members"]]
            all_aliases = list(group.get("aliases", []))
            all_flags = list(group.get("flags", []))
            dids: list[int] = []
            for pid in src_pids:
                p = proto[pid]
                if p["title"] != group["canonical_title"]:
                    all_aliases.append(p["title"])
                all_aliases.extend(p["aliases"])
                all_flags.extend(p["flags"])
                if p["dict_entry_id"] is not None:
                    dids.append(p["dict_entry_id"])
            # Primary dict_entry_id: prefer the entry matching canonical_title, else earliest id.
            primary_did: int | None = None
            if dids:
                canon_norm = norm_lookup_key(group["canonical_title"])
                matching = [
                    d for d in sorted(set(dids))
                    if norm_lookup_key(str((runner.dict_index.get(d) or {}).get("title") or "")) == canon_norm
                ]
                primary_did = matching[0] if matching else min(dids)
            dg = [d for d in res.get("duty_groups", []) if d["group_index"] == g_idx]
            _register_final(
                title=group["canonical_title"],
                entity_class=group["entity_class"],
                member_type=group.get("member_type"),
                member_mids=all_mids,
                aliases=all_aliases,
                flags=all_flags,
                anchor_mode="dict" if primary_did is not None else "unlisted",
                dict_entry_id=primary_did,
                dict_entry_ids=dids,
                duty_groups=dg,
            )

    _disambiguate_final_titles(entities, runner.dict_index)

    # 7. Pure identity projection of retained claims (zero mutation of claim semantics).
    resolved_claims: list[dict[str, Any]] = []
    for claim in kept_claims:
        projected = dict(claim)
        projected["a"] = mention_map[claim["a"]]
        if "b" in claim:
            projected["b"] = mention_map[claim["b"]]
        if claim["kind"] == "职事" and claim.get("duty_name"):
            holder_id = projected["a"]
            raw_duty = claim["duty_name"]
            projected["duty_name"] = duty_map.get(holder_id, {}).get(raw_duty, raw_duty)
        resolved_claims.append(projected)

    anchored_entity_count = sum(1 for e in entities.values() if e["anchor_mode"] == "dict")
    unlisted_entity_count = sum(1 for e in entities.values() if e["anchor_mode"] == "unlisted")

    stage2_output = {
        "stage": "s2_resolve",
        "link_task_count": len(link_meta),
        "consolidate_cluster_count": len(consolidate_clusters),
        "cluster_count": len(link_results) + len(consolidate_clusters),
        "llm_cluster_count": len(link_meta) + len(consolidate_meta),
        "unreferenced_mention_count": len(orphan_mentions),
        "dropped_mention_count": len(dropped_mentions),
        "dropped_claim_count": len(dropped_claims),
        "anchored_entity_count": anchored_entity_count,
        "unlisted_entity_count": unlisted_entity_count,
        "dropped_mentions": dropped_mentions,
        "dropped_claims": dropped_claims,
        "entities": entities,
        "mention_map": mention_map,
        "duty_map": dict(duty_map),
        "resolved_claims": resolved_claims,
        "meta": {"link_entries": link_meta, "consolidate_clusters": consolidate_meta},
    }
    save_json(Path(work_dir) / "02_resolve.json", stage2_output, indent=2)
    return stage2_output
