#!/usr/bin/env python3
"""四轴五类原子操作推导（1–25 类）、事件证据与谱系守恒。"""

from __future__ import annotations

import json
import re
import sqlite3
from collections import defaultdict
from typing import Any

from .contract import atomic_spec_error, quarantine_relations, terminated_sources

PUNCT_RE = re.compile(r'[\s"“”‘’\'「」『』《》（）()\[\]【】、，。；：！？.,;:!?—\-]+')
CLAUSE_SPLIT_RE = re.compile(r"[。！？；\n]+")
BOOK_IN_TIME_RE = re.compile(r"《[^》]+》[中内外前后]?")
LEADING_ERA_PAREN_RE = re.compile(r"^[（(]([\u4e00-\u9fff]{2,4})[）)]")


def clean_raw_time_text(raw_time: str | None) -> str:
    """Clean stray book titles or wrapping parens around era names from raw_time while preserving '原文未载'."""
    rt = (raw_time or "").strip()
    if not rt or rt in ("原文未载", "未载", "无纪年", "不详", "无"):
        return "原文未载"
    rt = BOOK_IN_TIME_RE.sub("", rt).strip()
    rt = LEADING_ERA_PAREN_RE.sub(r"\1", rt).strip()
    # Strip stray leading prepositions ONLY (NEVER strip '至' — era names 至道 / 至和 / 至德 start with 至!)
    rt = re.sub(r"^[于在自]+", "", rt).strip()
    return rt or "原文未载"


def reconcile_event_deactivations(conn: sqlite3.Connection) -> int:
    """Reset any Timepoints.lifecycle_effect='deactivate' to 'preserve' if NO remaining active
    AtomicOperation on that event justifies terminating that entity_id.
    """
    rows = conn.execute(
        "SELECT id, entity_id, event_id FROM Timepoints WHERE lifecycle_effect = 'deactivate' AND event_id IS NOT NULL"
    ).fetchall()
    reset_count = 0
    for tp_id, ent_id, ev_id in rows:
        justified = False
        for op, sj, tj, pay_j in conn.execute(
            "SELECT op, source_ids_json, target_ids_json, payload_json FROM AtomicOperations WHERE event_id=?",
            (ev_id,),
        ).fetchall():
            if ent_id in terminated_sources(op, json.loads(sj), json.loads(tj), json.loads(pay_j)):
                justified = True
                break
        if not justified:
            conn.execute("UPDATE Timepoints SET lifecycle_effect = 'preserve' WHERE id = ?", (tp_id,))
            reset_count += 1
    if reset_count:
        conn.commit()
    return reset_count


def reconcile_event_activations(conn: sqlite3.Connection, event_ids: set[int]) -> int:
    """Reset former activation markers when no retained operation introduces that entity."""
    reset_count = 0
    for event_id in event_ids:
        supported = set()
        for op, sources, targets in conn.execute(
            "SELECT op, source_ids_json, target_ids_json FROM AtomicOperations WHERE event_id=?",
            (event_id,),
        ):
            if op == "Add":
                supported.update(json.loads(targets))
            elif op == "Transform":
                supported.update(set(json.loads(targets)) - set(json.loads(sources)))
        for timepoint_id, entity_id in conn.execute(
            "SELECT id, entity_id FROM Timepoints WHERE event_id=? AND lifecycle_effect='activate'",
            (event_id,),
        ):
            if entity_id not in supported:
                conn.execute("UPDATE Timepoints SET lifecycle_effect='preserve' WHERE id=?", (timepoint_id,))
                reset_count += 1
    return reset_count


def strict_ground_quote(quote: str, entry_full_text: str) -> str | None:
    """Strictly verify and anchor a quotation to an EXACT substring of entry_full_text.

    Rules (zero hallucination / zero silent fallback):
    1. Empty or <2-char quotes return None.
    2. Direct exact substring match (or after stripping outer quote marks) returns exact substring.
    3. Punctuation-stripped exact contiguous span (len >= 4) maps back to exact original slice.
    4. NEVER uses 4-gram fuzzy guessing, NEVER returns ungrounded raw input, NEVER fabricates entry[:40].
    """
    q = (quote or "").strip()
    if not q or not entry_full_text:
        return None
    if len(q) >= 2 and q in entry_full_text:
        return q
    q_strip = q.strip('“”"\'「」『』 ')
    if len(q_strip) >= 2 and q_strip in entry_full_text:
        return q_strip
    q_norm = PUNCT_RE.sub("", q)
    if len(q_norm) >= 4:
        norm_chars: list[str] = []
        raw_idx: list[int] = []
        for idx, ch in enumerate(entry_full_text):
            if not PUNCT_RE.match(ch):
                norm_chars.append(ch)
                raw_idx.append(idx)
        pos = "".join(norm_chars).find(q_norm)
        if pos != -1:
            start = raw_idx[pos]
            end = raw_idx[pos + len(q_norm) - 1] + 1
            last_non_punct = max((i for i, ch in enumerate(q_strip) if not PUNCT_RE.match(ch)), default=-1)
            if last_non_punct >= 0:
                for ch in q_strip[last_non_punct + 1 :]:
                    if end < len(entry_full_text) and entry_full_text[end] == ch and ch != "\n":
                        end += 1
                    else:
                        break
            exact = entry_full_text[start:end]
            if exact and exact in entry_full_text:
                return exact
    return None


def find_verbatim_clause_for_term(term: str, entry_full_text: str) -> str | None:
    """Locate an exact verbatim clause in entry_full_text that literally contains term."""
    t = (term or "").strip()
    if len(t) < 2 or not entry_full_text or t not in entry_full_text:
        return None
    for clause in CLAUSE_SPLIT_RE.split(entry_full_text):
        c = clause.strip()
        if t in c and c in entry_full_text:
            return c
    return t if t in entry_full_text else None

# 细类编号与标签以 09_官制演变建模与视觉编码规范 为准。
SUBTYPE_LABELS = {
    1: "设置", 2: "罢废", 3: "机构改置", 4: "分出独立机构",
    5: "整体拆分为新机构", 6: "职位分拆", 7: "并入既有机构",
    8: "合成新机构", 9: "职位合并", 10: "划为下属", 11: "转为独立",
    12: "改隶", 13: "多头统属／兼管", 14: "机构职事增减",
    15: "机构职事移交与共掌", 16: "官职职事增减", 17: "官职职事移交与共掌",
    18: "增置职位", 19: "省罢职位", 20: "官职兼领与兼任", 21: "官职归属变更",
    22: "机构改名", 23: "官职改称", 24: "员额增减", 25: "品级与性质类别变更",
}

OP_TO_AXIS = {
    "Add": "A", "Remove": "A", "Transform": "A",
    "Attach": "B", "Detach": "B", "Assign": "C", "Revoke": "C", "UpdateAttr": "D",
}

ATTRIBUTE_KEYS = {"Rename": "name", "Reweight": "quota", "Retype": "grade/type"}


def clean_actor_name(value: Any) -> str:
    return re.sub(r'[“”"「」『』\s]', "", value) if isinstance(value, str) else ""


def _actor_names(raw: dict[str, Any], key: str) -> list[str]:
    values = raw.get(f"{key}s")
    if not isinstance(values, list):
        values = [raw.get(key)]
    return list(dict.fromkeys(name for value in values if (name := clean_actor_name(value))))


def _transform_input(raw: dict[str, Any]) -> dict[str, Any]:
    sources = _actor_names(raw, "source")
    targets = _actor_names(raw, "target")
    if raw.get("source_survives") is True:
        targets = list(dict.fromkeys(sources + targets))
    if raw.get("target_preexists") is True:
        sources = list(dict.fromkeys(sources + targets))
    item = {
        **raw, "op": "Transform", "domain": "entity",
        "sources": sources, "targets": targets,
    }
    for key, names in (("source", sources), ("target", targets)):
        if len(names) == 1:
            item[key] = names[0]
        else:
            item.pop(key, None)
    # Subset membership is authoritative, including for input that only states S and T.
    item["source_survives"] = bool(set(sources) & set(targets))
    item["target_preexists"] = bool(targets) and set(targets) <= set(sources)
    return item


def _transform_code(sources: list, targets: list, is_office: bool) -> int | None:
    """Classify the sets before/after a transformation using the documented cardinality rules."""
    source_set, target_set = set(sources), set(targets)
    if not source_set or not target_set or source_set == target_set:
        return None
    shared = source_set & target_set
    if is_office:
        if len(source_set) == 1 and len(target_set) > 1:
            return 6
        if len(source_set) > 1 and len(target_set) == 1:
            return 9
        return None
    if target_set <= source_set:
        return 7
    if len(source_set) == 1 and len(target_set) > 1:
        return 4 if shared else 5
    if not shared:
        return 8 if len(source_set) > 1 and len(target_set) == 1 else 3
    return None


def transform_projection(sources: list, targets: list, code: int, declared=None) -> list[tuple] | None:
    """Project explicit succession pairs, or a determinate one-to-many or many-to-one transform."""
    origins = [source for source in sources if code != 7 or source not in targets]
    possible = [(source, target) for source in origins for target in targets if source != target]
    if not possible:
        return None
    if declared is None:
        return possible if len(origins) == 1 or len(targets) == 1 else None
    if not isinstance(declared, list) or not all(
        isinstance(pair, (tuple, list)) and len(pair) == 2 and tuple(pair) in possible for pair in declared
    ):
        return None
    pairs = list(dict.fromkeys(tuple(pair) for pair in declared))
    if {source for source, _ in pairs} != {source for source, _ in possible}:
        return None
    if {target for _, target in pairs} != {target for _, target in possible}:
        return None
    return pairs


def duty_identity_parts(operation: dict[str, Any]) -> tuple[str, str | None, str]:
    def text(key: str) -> str:
        value = operation.get(key)
        return value.strip() if isinstance(value, str) else ""

    return (
        text("duty") or text("duty_name"),
        text("duty_category") or None,
        text("duty_scope"),
    )


def derive_event_atomic_subtypes(
    ops: list[dict[str, Any]],
    entity_types: dict[str, str],
    *,
    unresolved: list[tuple[dict[str, Any], str]] | None = None,
) -> list[dict[str, Any]]:
    """Compile old saved bundles and current inputs into 1–25 classified atomic operations."""
    def etype(name: str) -> str:
        return entity_types[name]

    def hold(raw: dict[str, Any], reason: str) -> None:
        if unresolved is not None:
            unresolved.append((raw, reason))

    prepared: list[dict[str, Any]] = []
    transforms: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for raw in ops:
        if not isinstance(raw, dict):
            continue
        item = dict(raw)
        for key in ("source", "target", "parent", "child", "holder", "inst", "office"):
            if key in item:
                item[key] = clean_actor_name(item[key])
        op = item.get("op")
        if item.get("domain") == "duty" or item.get("edge_kind") == "E_D" or item.get("is_partial"):
            actor_keys = ("holder", "source_holder", "target_holder")
        else:
            actor_keys = ("source", "target", "parent", "child", "holder", "inst", "office")
        unknown = [name for key in actor_keys for name in _actor_names(item, key)
                   if entity_types.get(name) not in ("机构", "官职")]
        if unknown:
            hold(raw, "参与方缺少明确的机构或官职类型：" + "、".join(dict.fromkeys(unknown)))
            continue
        if op in ("Attach", "Detach") and item.get("relation_type") == "兼管":
            item["is_concurrent"] = True
        if (op in ("Attach", "Detach") and item.get("is_concurrent")
                and item.get("parent") and item.get("child")
                and etype(item.get("parent")) == "官职" and etype(item.get("child")) == "机构"):
            item.update(op="Assign" if op == "Attach" else "Revoke", edge_kind="E_S",
                        relation_type="兼管", inst=item.get("child"), office=item.get("parent"))
            item.pop("parent", None)
            item.pop("child", None)
            op = item["op"]
        if op in ("Split", "Merge", "Convert", "Transform"):
            if item.get("domain") == "duty" or item.get("edge_kind") == "E_D" or item.get("is_partial"):
                # Older inputs could model duty changes as entity replacement. Only admit explicit holder/duty pairs.
                if item.get("duty") and item.get("source_holder") and item.get("target_holder"):
                    for action, key in (("Revoke", "source_holder"), ("Assign", "target_holder")):
                        prepared.append({
                            **{k: item[k] for k in (
                                "duty", "duty_category", "duty_scope", "description",
                                "quote", "supporting_quotes", "source_item_ids",
                            ) if k in item},
                            "op": action, "edge_kind": "E_D", "holder": clean_actor_name(item[key]),
                        })
                else:
                    hold(raw, "旧职事拆分、合掌或部分划拨缺少可核的职事与交接双方")
                continue
            transforms.append((raw, _transform_input(item)))
            continue
        if op in ATTRIBUTE_KEYS:
            item.update(op="UpdateAttr", attr_key=ATTRIBUTE_KEYS[op])
        if op in ("Assign", "Revoke"):
            item["edge_kind"] = item.get("edge_kind") or ("E_D" if item.get("duty") else "E_S")
        prepared.append(item)

    hierarchy_pairs = {
        (o.get("parent"), o.get("child"))
        for o in prepared
        if o.get("op") == "Attach" and not o.get("is_concurrent")
    }
    existing_adds = {o.get("target") for o in prepared if o.get("op") == "Add"}
    for raw, item in transforms:
        sources, targets = item["sources"], item["targets"]
        actors = set(sources + targets)
        if not sources or not targets or len({etype(name) for name in actors}) != 1:
            hold(raw, "演替缺少参与方或跨越机构、官职两层")
            continue
        is_office = etype(sources[0]) == "官职"
        if len(sources) == 1 and sources[0] in targets and not is_office:
            children = [t for t in targets if (sources[0], t) in hierarchy_pairs]
            for child in children:
                if child not in existing_adds:
                    origin = {k: item[k] for k in ("quote", "supporting_quotes", "source_item_ids") if k in item}
                    prepared.append({"op": "Add", "target": child, **origin})
                    existing_adds.add(child)
            if children:
                targets = [t for t in targets if t not in children]
                if sources == targets:
                    continue
                item = _transform_input({**item, "targets": targets})
        if is_office and len(sources) == len(targets) == 1 and sources != targets:
            # Existing old/new staffing actions already express a same-position replacement.
            old, new = sources[0], targets[0]
            old_holders = {o.get("inst") for o in prepared if o.get("op") == "Revoke" and o.get("edge_kind") == "E_S" and o.get("office") == old}
            new_holders = {o.get("inst") for o in prepared if o.get("op") == "Assign" and o.get("edge_kind") == "E_S" and o.get("office") == new}
            if (old_holders & new_holders) - {None, ""}:
                continue
            hold(raw, "一对一官职替换缺少同机构下旧官省罢与新官增置证据")
            continue
        code = _transform_code(sources, targets, is_office)
        if code is None:
            hold(raw, "演替参与集合不满足现行细类的判定条件")
            continue
        pairs = transform_projection(sources, targets, code, item.get("evolution_pairs"))
        if pairs is None:
            hold(raw, "演替缺少明确来源与后继对应，未生成推测关系")
            continue
        item["evolution_pairs"] = pairs
        prepared.append(item)

    hierarchy = defaultdict(set)
    staffing = defaultdict(set)
    duties = defaultdict(set)
    shared_duties = defaultdict(set)
    for item in prepared:
        op = item.get("op")
        if op in ("Attach", "Detach") and not (item.get("is_concurrent") or item.get("is_multi_parent")):
            hierarchy[op, item.get("child")].add(item.get("parent"))
        if op in ("Assign", "Revoke") and item.get("edge_kind") == "E_D" and item.get("holder"):
            identity = (duty_identity_parts(item), etype(item["holder"]))
            duties[op, identity].add(item["holder"])
            if op == "Assign" and item.get("is_shared") is True:
                shared_duties[identity].add(item["holder"])
        if op in ("Assign", "Revoke") and item.get("edge_kind") == "E_S":
            if not item.get("is_concurrent") and item.get("relation_type") not in ("兼管", "官职兼任"):
                staffing[op, item.get("office")].add(item.get("inst"))

    derived: list[dict[str, Any]] = []
    for item in prepared:
        op = item.get("op")
        code, edge_kind, variant, label = None, item.get("edge_kind"), None, None
        if op in ("Add", "Remove") and item.get("target"):
            code, edge_kind = (1 if op == "Add" else 2), None
        elif op == "Transform":
            code = _transform_code(item["sources"], item["targets"], etype(item["sources"][0]) == "官职")
            edge_kind = "E_T"
        elif op in ("Attach", "Detach") and item.get("parent") and item.get("child"):
            parent, child = item["parent"], item["child"]
            if parent == child or etype(parent) != etype(child):
                hold(item, "层级两端同一或类型不同，缺少有效层级端点")
                continue
            edge_kind = "E_H"
            other = "Detach" if op == "Attach" else "Attach"
            if item.get("is_concurrent") and etype(parent) == "机构":
                code, label, variant = 13, "机构兼管", "13b_concurrent"
            elif item.get("is_multi_parent"):
                code, label, variant = 13, "多头统属", "13a_multi_parent"
            elif (hierarchy[other, child] - {parent, "", None}):
                code = 12
            else:
                code = 10 if op == "Attach" else 11
        elif op in ("Assign", "Revoke") and edge_kind == "E_D" and item.get("holder") and item.get("duty"):
            holder = item["holder"]
            holder_type = etype(holder)
            identity = (duty_identity_parts(item), holder_type)
            other = "Revoke" if op == "Assign" else "Assign"
            is_office = holder_type == "官职"
            declared_shared = item.pop("is_shared", False) is True
            item["is_shared"] = False
            if duties[other, identity] - {holder}:
                code = 17 if is_office else 15
                label = "官职职事移交" if is_office else "机构职事移交"
                variant = f"{code}a_transfer"
            elif (op == "Assign" and declared_shared and len(shared_duties[identity]) > 1
                  and not duties["Revoke", identity]):
                code = 17 if is_office else 15
                label = "官职同期共掌" if is_office else "机构同期共掌"
                variant = f"{code}b_shared"
                item["is_shared"] = True
            else:
                code = 16 if is_office else 14
                if declared_shared:
                    hold(item, "同掌声明缺少同事件、同范围的多方赋予记录")
        elif op in ("Assign", "Revoke") and edge_kind == "E_S" and item.get("inst") and item.get("office"):
            inst, office = item["inst"], item["office"]
            other = "Revoke" if op == "Assign" else "Assign"
            if item.get("relation_type") == "官职兼任":
                code, label, variant = 20, "官职兼任", "20b_concurrent_office"
            elif item.get("is_concurrent") or item.get("relation_type") == "兼管":
                code, label, variant = 20, "官职兼领与复专", "20a_concurrent"
            elif staffing[other, office] - {inst, "", None}:
                code = 21
            else:
                code = 18 if op == "Assign" else 19
        elif op == "UpdateAttr":
            key = item.get("attr_key")
            if key == "name" and item.get("source") and item.get("target") and item["source"] != item["target"]:
                if etype(item["source"]) == etype(item["target"]):
                    code, edge_kind = (23 if etype(item["source"]) == "官职" else 22), "E_T"
            elif key == "quota" and item.get("inst") and item.get("office"):
                code, edge_kind = 24, "E_S"
            elif key == "grade/type" and item.get("target") and etype(item["target"]) == "官职":
                code, edge_kind = 25, None

        if code is None:
            hold(item, "算子动词或参数不满足现行细类")
            continue
        item.update(axis=OP_TO_AXIS[op], edge_kind=edge_kind, subtype_code=code, subtype_label=label or SUBTYPE_LABELS[code])
        item.pop("sub_variant", None)
        if variant:
            item["sub_variant"] = variant
        derived.append(item)
    return derived


def recompute_canonical_entities(
    conn: sqlite3.Connection,
    *,
    blocked_pairs: list[tuple[str, str]] | None = None,
) -> dict[str, int]:
    """Compute canonical entity IDs from UpdateAttr(name) operations.

    Implements 09 §6.0 + 03 §1 rules:
    1. Allows Rename to co-occur with Attach/Detach or duty transfers within the same event_id
       (e.g. 御药院 -> 内药局, 在京榷货务 -> 在京市易西务下界 BOTH share canonical_entity_id!).
    2. Strictly blocks merging when:
       - identity_uncertain is marked (sets identity_note='身份待核');
       - cross-type (机构 vs 官职);
       - dual-role jilu vs zhishi (e.g. 给事中 zhishi vs 通议大夫 jilu);
       - same-day musical-chairs chain (a -> b and b -> c on the same exact date -> e.g. 假承务郎->登仕郎->修职郎);
       - explicit Agent 3 blocked_pairs (homonyms / non-equivalent pairs).
    """
    ents = {
        r[0]: {"id": r[0], "title": r[1], "type": r[2], "note": r[3] or ""}
        for r in conn.execute("SELECT id, title, type, identity_note FROM Entities").fetchall()
    }
    conn.execute("UPDATE Entities SET canonical_entity_id = id")

    # Gather office_role sets per entity for jilu/zhishi isolation
    ent_roles: dict[int, set[str]] = defaultdict(set)
    for eid, role in conn.execute(
        "SELECT DISTINCT entity_id, office_role FROM Timepoints WHERE office_role IS NOT NULL"
    ).fetchall():
        ent_roles[eid].add(role)

    # Gather normalized time per relationship / event for same-day musical-chairs detection
    rel_dates: dict[int, tuple[str | None, int | None, int | None, int | None]] = {}
    for rid, tt, ys, mo, dy in conn.execute(
        """
        SELECT r.id, nt.time_type, nt.year_start, nt.month, nt.day
        FROM Relationships r
        LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = r.subject_tp_id
        """
    ).fetchall():
        rel_dates[rid] = (tt, ys, mo, dy)

    # Blocked title pairs normalized
    blocked_title_pairs: set[frozenset[str]] = set()
    for a, b in blocked_pairs or []:
        if a and b:
            blocked_title_pairs.add(frozenset({re.sub(r"\s+", "", a), re.sub(r"\s+", "", b)}))

    # Extract the links between the old and new title nodes.
    rename_edges: list[tuple[int, int, tuple, bool]] = []
    for ao_id, rel_id, src_json, tgt_json, pay_json in conn.execute(
        """
        SELECT id, relation_id, source_ids_json, target_ids_json, payload_json
        FROM AtomicOperations
        WHERE axis = 'D' AND op = 'UpdateAttr' AND subtype_code IN (22, 23)
        """
    ).fetchall():
        srcs = json.loads(src_json or "[]")
        tgts = json.loads(tgt_json or "[]")
        pay = json.loads(pay_json or "{}")
        uncertain = bool(pay.get("identity_uncertain"))
        dt = rel_dates.get(rel_id, (None, None, None, None)) if rel_id else (None, None, None, None)
        for s in srcs:
            for t in tgts:
                if isinstance(s, int) and isinstance(t, int) and s in ents and t in ents and s != t:
                    rename_edges.append((s, t, dt, uncertain))

    # Detect same-day musical-chairs nodes (an entity that is BOTH renamed_to AND renamed_from on the same exact year/month)
    in_by_date: dict[tuple, set[int]] = defaultdict(set)
    out_by_date: dict[tuple, set[int]] = defaultdict(set)
    for s, t, dt, unc in rename_edges:
        tt, ys, mo, dy = dt
        if tt == "exact" and ys is not None:
            # Same-day protection only when the evidence gives a day.
            dkey = (ys, mo, dy)
            out_by_date[(dkey, s)].add(t)
            in_by_date[(dkey, t)].add(s)

    musical_chairs_nodes: set[int] = set()
    for (dkey, node), outs in out_by_date.items():
        if in_by_date.get((dkey, node)):
            # Exclude genuine cyclic back-and-forth (unlikely on same day)
            if not (outs & in_by_date[(dkey, node)]):
                musical_chairs_nodes.add(node)

    parent = {eid: eid for eid in ents}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            # Prefer smaller ID (earliest attested canonical entity)
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    blocked_count = 0
    uncertain_count = 0
    # V3 局部身份不可通过改名自动归并；旧库没有这个字段。
    local_ids = set()
    if any(col[1] == "identity_status" for col in conn.execute("PRAGMA table_info(Entities)")):
        local_ids = {row[0] for row in conn.execute("SELECT id FROM Entities WHERE identity_status='local'")}
    for s, t, dt, unc in rename_edges:
        if s in local_ids or t in local_ids:
            blocked_count += 1
            continue
        if unc:
            uncertain_count += 1
            for x in (s, t):
                if "身份待核" not in ents[x]["note"]:
                    new_note = (ents[x]["note"] + "；身份待核").lstrip("；")
                    ents[x]["note"] = new_note
                    conn.execute("UPDATE Entities SET identity_note = ? WHERE id = ?", (new_note, x))
            continue
        if ents[s]["type"] != ents[t]["type"]:
            blocked_count += 1
            continue
        if dt[0] == "pre_song":
            blocked_count += 1
            continue
        if s in musical_chairs_nodes or t in musical_chairs_nodes:
            blocked_count += 1
            continue
        # Dual-role jilu vs zhishi guard
        rs, rt = ent_roles.get(s, set()), ent_roles.get(t, set())
        if ("职事官" in rs and "寄禄官" in rt and "职事官" not in rt) or (
            "职事官" in rt and "寄禄官" in rs and "职事官" not in rs
        ):
            blocked_count += 1
            continue
        pair_key = frozenset({re.sub(r"\s+", "", ents[s]["title"]), re.sub(r"\s+", "", ents[t]["title"])})
        if pair_key in blocked_title_pairs:
            blocked_count += 1
            continue
        union(s, t)

    links = 0
    for eid in ents:
        root = find(eid)
        if root != eid:
            links += 1
        conn.execute("UPDATE Entities SET canonical_entity_id = ? WHERE id = ?", (root, eid))
    conn.commit()
    return {"canonical_links": links, "blocked_merges": blocked_count, "identity_uncertain": uncertain_count}


def atomic_operation_record(conn: sqlite3.Connection, ao_id: int) -> dict[str, Any] | None:
    cursor = conn.execute("SELECT * FROM AtomicOperations WHERE id=?", (ao_id,))
    row = cursor.fetchone()
    return dict(zip((col[0] for col in cursor.description), row)) if row else None


def operation_relations(conn: sqlite3.Connection, operation: dict[str, Any]) -> set[int]:
    """Return an operation's relation rows, including all branches of a Transform."""
    if operation["op"] != "Transform":
        return {operation["relation_id"]} if operation["relation_id"] else set()
    sources = json.loads(operation["source_ids_json"])
    targets = json.loads(operation["target_ids_json"])
    payload = json.loads(operation["payload_json"])
    declared = payload.get("evolution_pairs")
    if declared:
        sources_by_name = dict(zip(payload["sources"], sources))
        targets_by_name = dict(zip(payload["targets"], targets))
        pairs = {(sources_by_name[source], targets_by_name[target]) for source, target in declared}
    else:
        pairs = set(transform_projection(sources, targets, operation["subtype_code"]) or [])
    return {
        rid for rid, source, target in conn.execute("""
            SELECT r.id, s.entity_id, t.entity_id FROM Relationships r
            JOIN Timepoints s ON s.id=r.subject_tp_id
            JOIN Timepoints t ON t.id=r.object_tp_id
            WHERE r.event_id=? AND r.relation_type='前后演变' AND r.edge_action='evolve'
        """, (operation["event_id"],))
        if (source, target) in pairs
    }


def unshared_operation_relations(conn: sqlite3.Connection, operation: dict[str, Any]) -> set[int]:
    targets = operation_relations(conn, operation)
    if not targets:
        return targets
    for (sibling_id,) in conn.execute(
        "SELECT id FROM AtomicOperations WHERE event_id=? AND id<>?",
        (operation["event_id"], operation["id"]),
    ):
        targets -= operation_relations(conn, atomic_operation_record(conn, sibling_id))
    for relation_id in targets.copy():
        if conn.execute(
            "SELECT 1 FROM AtomicOperations WHERE relation_id=? AND id<>? LIMIT 1",
            (relation_id, operation["id"]),
        ).fetchone():
            targets.remove(relation_id)
    return targets


def quarantine_operation(
    conn: sqlite3.Connection, operation: dict[str, Any], reason: str, *, remove_relations: bool = True,
) -> None:
    """Preserve the disputed assertion and verbatim evidence before removing it from the graph."""
    ao_id = operation["id"]
    cursor = conn.execute(
        "SELECT * FROM Citations WHERE target_table='AtomicOperations' AND target_id=? ORDER BY id",
        (ao_id,),
    )
    fields = [col[0] for col in cursor.description]
    evidence = [dict(zip(fields, row)) for row in cursor]
    rel_ids = unshared_operation_relations(conn, operation) if remove_relations else set()
    conn.execute(
        "INSERT INTO DataConflicts (conflict_type, summary, sources_json, resolution_status) VALUES ('fact_conflict', ?, ?, 'open')",
        (reason, json.dumps({
            "reason": "disputed_atomic_operation", "operation": operation, "citations": evidence,
            "entry_ids": sorted({cite["dict_entry_id"] for cite in evidence if cite["dict_entry_id"] is not None}),
        }, ensure_ascii=False)),
    )
    conn.execute("DELETE FROM Citations WHERE target_table='AtomicOperations' AND target_id=?", (ao_id,))
    conn.execute("DELETE FROM AtomicOperations WHERE id=?", (ao_id,))
    if rel_ids:
        quarantine_relations(conn, dict.fromkeys(rel_ids, reason))


def rewrite_linked_operation(
    conn: sqlite3.Connection, ao_id: int, relation_id: int, spec: dict[str, Any],
) -> None:
    """Synchronize an edge's operation and its payload after an orientation or type correction."""
    stp, otp, se, oe = conn.execute("""
        SELECT r.subject_tp_id, r.object_tp_id, ts.entity_id, ot.entity_id
        FROM Relationships r JOIN Timepoints ts ON ts.id=r.subject_tp_id
        JOIN Timepoints ot ON ot.id=r.object_tp_id WHERE r.id=?
    """, (relation_id,)).fetchone()
    axis, op, code = spec["axis"], spec["op"], spec["subtype_code"]
    if error := atomic_spec_error(axis, op, code):
        raise ValueError(error)
    link_tp = otp if axis == "B" else stp
    conn.execute("""
        UPDATE AtomicOperations
        SET timepoint_id=?, axis=?, op=?, edge_kind=?, subtype_code=?, subtype_label=?,
            source_ids_json=?, target_ids_json=?, payload_json=?
        WHERE id=?
    """, (link_tp, axis, op, spec["edge_kind"], code, spec["subtype_label"],
          json.dumps([se]), json.dumps([oe]), json.dumps(spec, ensure_ascii=False), ao_id))


def reconcile_subordination_merges(conn: sqlite3.Connection) -> int:
    """Hold contradictory abolition claims where the same event explicitly retains the source as a child."""
    operations = conn.execute("""
        SELECT id FROM AtomicOperations WHERE op='Transform' AND subtype_code IN (7, 8)
    """).fetchall()
    has_subordination = defaultdict(set)
    for event, source, target in conn.execute("""
        SELECT r.event_id, p.entity_id, c.entity_id FROM Relationships r
        JOIN Timepoints p ON p.id=r.subject_tp_id JOIN Timepoints c ON c.id=r.object_tp_id
        WHERE r.event_id IS NOT NULL AND r.relation_type='上下级机构' AND r.edge_action='attach'
    """):
        has_subordination[event].add((source, target))
    fixed = 0
    for (ao_id,) in operations:
        operation = atomic_operation_record(conn, ao_id)
        if not operation:
            continue
        sources = json.loads(operation["source_ids_json"])
        targets = json.loads(operation["target_ids_json"])
        ended = terminated_sources("Transform", sources, targets, json.loads(operation["payload_json"]))
        if any((p, c) in has_subordination[operation["event_id"]] for p in targets for c in ended):
            quarantine_operation(conn, operation, "同次变革明确保留原机构为下属，建制终止待核")
            fixed += 1
    return fixed


def enforce_guardrails(
    conn: sqlite3.Connection,
    *,
    blocked_pairs: list[tuple[str, str]] | None = None,
) -> dict[str, int]:
    """Run all deterministic Engine 2 guardrails on the shared SQLite schema."""
    stats = {
        "dropped_presong_cross": 0,
        "dropped_self_collective": 0,
        "repaired_staff_direction": 0,
        "dropped_invalid_staff": 0,
        "reconciled_subordination_merges": 0,
        "dedup_rels_deleted": 0,
        "merged_events_deleted": 0,
        "empty_events_deleted": 0,
        "canonical_links": 0,
        "blocked_merges": 0,
    }
    ents = {r[0]: {"title": r[1], "type": r[2]} for r in conn.execute("SELECT id, title, type FROM Entities").fetchall()}
    tps = {
        r[0]: {"entity_id": r[1], "time_type": r[2], "year_start": r[3], "month": r[4], "day": r[5], "is_leap": r[6] or 0}
        for r in conn.execute(
            """
            SELECT t.id, t.entity_id, nt.time_type, nt.year_start, nt.month, nt.day, nt.is_leap_month
            FROM Timepoints t LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            """
        ).fetchall()
    }

    # Relationship invariants and evidence-preserving quarantine.
    drop_rels: dict[int, str] = {}
    for rid, sid, oid, rtype in conn.execute(
        "SELECT id, subject_tp_id, object_tp_id, relation_type FROM Relationships"
    ).fetchall():
        sm, om = tps.get(sid), tps.get(oid)
        if not sm or not om:
            drop_rels[rid] = "关系端点缺失"
            continue
        if (sm["time_type"] == "pre_song") != (om["time_type"] == "pre_song"):
            drop_rels[rid] = "宋前事件与宋代关系端点混接"
            stats["dropped_presong_cross"] += 1
            continue
        se, oe = ents[sm["entity_id"]], ents[om["entity_id"]]
        if rtype == "统称与实例" and sm["entity_id"] == om["entity_id"]:
            drop_rels[rid] = "统称关系不能指向自身"
            stats["dropped_self_collective"] += 1
            continue
        if rtype == "编制隶属":
            if se["type"] == "官职" and oe["type"] == "机构":
                conn.execute("UPDATE Relationships SET subject_tp_id=?, object_tp_id=? WHERE id=?", (oid, sid, rid))
                for ao_id, pay_json in conn.execute(
                    "SELECT id, payload_json FROM AtomicOperations WHERE relation_id=?", (rid,),
                ):
                    payload = json.loads(pay_json)
                    payload.update(inst=oe["title"], office=se["title"], relation_type="编制隶属")
                    rewrite_linked_operation(conn, ao_id, rid, payload)
                stats["repaired_staff_direction"] += 1
            elif se["type"] != "机构" or oe["type"] != "官职":
                drop_rels[rid] = "编制隶属两端必须为机构到官职"
                stats["dropped_invalid_staff"] += 1
                continue
    quarantine_relations(conn, drop_rels)
    # Quarantine contradictory 'deactivate' on subordination-merges (e.g. 1003 三部合归三司同日隶三司)
    stats["reconciled_subordination_merges"] = reconcile_subordination_merges(conn)

    # 2. Coarse-vs-fine same-entity-pair relationship & event deduplication (preserving all citations, zero orphan events)
    dedup_res = deduplicate_relationships(conn)
    stats["dedup_rels_deleted"] = dedup_res["rels_deleted"]
    stats["merged_events_deleted"] = dedup_res["events_deleted"]
    stats["empty_events_deleted"] = cleanup_empty_events(conn)

    # 3. Canonical entity lineage recomputation (native AtomicOperations Rename)
    canon_res = recompute_canonical_entities(conn, blocked_pairs=blocked_pairs)
    stats.update(canon_res)
    return stats


def deduplicate_citations(conn: sqlite3.Connection) -> int:
    """Remove identical rows while preserving distinct sources and source spans."""
    cur = conn.execute(
        """
        DELETE FROM Citations
        WHERE id NOT IN (
            SELECT MIN(id) FROM Citations
            GROUP BY target_table, target_id, dict_entry_id, citation, quotation, source_doc_id, source_spans_json
        )
        """
    )
    return cur.rowcount


def _copy_event_citations(conn: sqlite3.Connection, src_ev: int, dst_ev: int) -> None:
    """Copy Events citations from src_ev to dst_ev without removing src_ev's citations."""
    for deid, cite, quot, sdoc, spans in conn.execute(
        "SELECT dict_entry_id, citation, quotation, source_doc_id, source_spans_json FROM Citations WHERE target_table='Events' AND target_id=?",
        (src_ev,),
    ).fetchall():
        exists = conn.execute(
            """
            SELECT 1 FROM Citations
            WHERE target_table='Events' AND target_id=? AND dict_entry_id=? AND quotation=?
              AND citation=? AND source_doc_id IS ? AND source_spans_json IS ?
            LIMIT 1
            """,
            (dst_ev, deid, quot, cite, sdoc, spans),
        ).fetchone()
        if not exists:
            conn.execute(
                "INSERT INTO Citations (target_table, target_id, dict_entry_id, citation, quotation, source_doc_id, source_spans_json) VALUES ('Events', ?, ?, ?, ?, ?, ?)",
                (dst_ev, deid, cite, quot, sdoc, spans),
            )


def _merge_event_into(conn: sqlite3.Connection, src_ev: int, dst_ev: int) -> bool:
    """Fully consolidate src_ev and all its child records into dst_ev, then delete src_ev."""
    if src_ev == dst_ev:
        return False
    row_src = conn.execute("SELECT participants_json FROM Events WHERE id=?", (src_ev,)).fetchone()
    row_dst = conn.execute("SELECT participants_json FROM Events WHERE id=?", (dst_ev,)).fetchone()
    if not row_src or not row_dst:
        return False

    # 1. Merge Events citations & delete src_ev's old Events citations
    _copy_event_citations(conn, src_ev, dst_ev)
    conn.execute("DELETE FROM Citations WHERE target_table='Events' AND target_id=?", (src_ev,))

    # 2. Merge participants_json (deduplicated by (entity_id, role))
    p_dst = json.loads(row_dst[0] or "[]")
    p_src = json.loads(row_src[0] or "[]")
    seen_p = {(p.get("entity_id"), p.get("role")) for p in p_dst if isinstance(p, dict)}
    for p in p_src:
        if isinstance(p, dict) and (p.get("entity_id"), p.get("role")) not in seen_p:
            seen_p.add((p.get("entity_id"), p.get("role")))
            p_dst.append(p)
    conn.execute("UPDATE Events SET participants_json=? WHERE id=?", (json.dumps(p_dst, ensure_ascii=False), dst_ev))

    # 3. Move all remaining Relationships, DutyAssignments, DutyEvolutions, AtomicOperations to dst_ev
    conn.execute("UPDATE Relationships SET event_id=? WHERE event_id=?", (dst_ev, src_ev))
    conn.execute("UPDATE DutyAssignments SET event_id=? WHERE event_id=?", (dst_ev, src_ev))
    conn.execute("UPDATE DutyEvolutions SET event_id=? WHERE event_id=?", (dst_ev, src_ev))
    conn.execute("UPDATE AtomicOperations SET event_id=? WHERE event_id=?", (dst_ev, src_ev))

    # 4. Consolidate Timepoints of src_ev into dst_ev (never collapsing opposite activate/deactivate poles)
    dst_tps_by_ent: dict[int, list[tuple[int, str]]] = defaultdict(list)
    for tp_id, ent_id, dst_le in conn.execute(
        "SELECT id, entity_id, lifecycle_effect FROM Timepoints WHERE event_id=? ORDER BY id", (dst_ev,)
    ).fetchall():
        dst_tps_by_ent[ent_id].append((tp_id, dst_le))

    for src_tp_id, ent_id, src_le in conn.execute(
        "SELECT id, entity_id, lifecycle_effect FROM Timepoints WHERE event_id=? ORDER BY id", (src_ev,)
    ).fetchall():
        cand_idx: int | None = None
        for idx, (cand_tp_id, dst_le) in enumerate(dst_tps_by_ent[ent_id]):
            if {src_le, dst_le} == {"activate", "deactivate"}:
                continue
            if dst_le == src_le:
                cand_idx = idx
                break
            if cand_idx is None:
                cand_idx = idx
        if cand_idx is not None and dst_tps_by_ent[ent_id][cand_idx][0] != src_tp_id:
            dst_tp_id, dst_le = dst_tps_by_ent[ent_id][cand_idx]
            # Re-point all FK references from src_tp_id -> dst_tp_id
            conn.execute("UPDATE Relationships SET subject_tp_id=? WHERE subject_tp_id=?", (dst_tp_id, src_tp_id))
            conn.execute("UPDATE Relationships SET object_tp_id=? WHERE object_tp_id=?", (dst_tp_id, src_tp_id))
            conn.execute("UPDATE DutyAssignments SET timepoint_id=? WHERE timepoint_id=?", (dst_tp_id, src_tp_id))
            conn.execute("UPDATE DutyEvolutions SET timepoint_id=? WHERE timepoint_id=?", (dst_tp_id, src_tp_id))
            conn.execute("UPDATE AtomicOperations SET timepoint_id=? WHERE timepoint_id=?", (dst_tp_id, src_tp_id))
            conn.execute("UPDATE DataConflicts SET timepoint_id=? WHERE timepoint_id=?", (dst_tp_id, src_tp_id))
            conn.execute(
                "UPDATE Citations SET target_id=? WHERE target_table='Timepoints' AND target_id=?",
                (dst_tp_id, src_tp_id),
            )
            if src_le in ("activate", "deactivate") and dst_le in ("attest", "preserve"):
                conn.execute(
                    "UPDATE Timepoints SET lifecycle_effect=? WHERE id=?",
                    (src_le, dst_tp_id),
                )
                dst_tps_by_ent[ent_id][cand_idx] = (dst_tp_id, src_le)
            conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id=?", (src_tp_id,))
            conn.execute("DELETE FROM Timepoints WHERE id=?", (src_tp_id,))
        else:
            conn.execute("UPDATE Timepoints SET event_id=? WHERE id=?", (dst_ev, src_tp_id))
            dst_tps_by_ent[ent_id].append((src_tp_id, src_le))

    # 5. Delete now-empty src_ev from Events
    conn.execute("DELETE FROM Events WHERE id=?", (src_ev,))
    return True


def _atomic_payload_signature(payload: dict[str, Any]) -> str:
    """Keep conflicting values and distinct duties separate during corroboration."""
    keys = (
        "sub_variant", "attr_key", "is_restore", "identity_uncertain", "duty_id", "duty",
        "scope_note", "quota_before", "quota_after", "grade_before", "grade_after",
        "role_before", "role_after", "is_shared",
    )
    return json.dumps({k: payload[k] for k in keys if payload.get(k)}, ensure_ascii=False)


def _dedup_atomic_operations_preserving_citations(conn: sqlite3.Connection) -> None:
    """Consolidate identical operations and overlapping descriptions of a split or merge."""
    titles = dict(conn.execute("SELECT id, title FROM Entities"))
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for ao_id, event_id, relation_id, op, code, sj, tj, pay_j in conn.execute("""
        SELECT id, event_id, relation_id, op, subtype_code, source_ids_json, target_ids_json, payload_json
        FROM AtomicOperations ORDER BY id
    """):
        sources, targets, payload = json.loads(sj), json.loads(tj), json.loads(pay_j)
        sig = (event_id, op, code, _atomic_payload_signature(payload))
        if op == "Transform" and code in (4, 5, 6):
            key, variable = (*sig, tuple(sorted(sources))), set(targets)
        elif op == "Transform" and code in (7, 8, 9):
            key, variable = (*sig, tuple(sorted(targets))), set(sources)
        else:
            key = (*sig, relation_id, tuple(sources), tuple(targets))
            variable = set()
        groups[key].append({"id": ao_id, "sources": sources, "targets": targets, "payload": payload, "participants": variable})

    def absorb(keep: dict, duplicate: dict) -> None:
        conn.execute(
            "UPDATE Citations SET target_id=? WHERE target_table='AtomicOperations' AND target_id=?",
            (keep["id"], duplicate["id"]),
        )
        conn.execute("DELETE FROM AtomicOperations WHERE id=?", (duplicate["id"],))

    for group in groups.values():
        if len(group) < 2:
            continue
        retained = []
        for row in group:
            if row["payload"].get("op") != "Transform":
                if retained:
                    absorb(retained[0], row)
                else:
                    retained.append(row)
                continue
            is_split = row["payload"]["subtype_code"] in (4, 5, 6)
            fixed = set(row["sources"] if is_split else row["targets"])
            counterpart = next((r for r in retained if r["participants"] & row["participants"] - fixed), None)
            if counterpart is None:
                retained.append(row)
                continue
            dest_key = "targets" if is_split else "sources"
            counterpart[dest_key] = list(dict.fromkeys(counterpart[dest_key] + row[dest_key]))
            counterpart["participants"].update(row["participants"])
            payload = dict(counterpart["payload"])
            payload["evolution_pairs"] = list(dict.fromkeys(
                tuple(pair) for hold in (payload, row["payload"]) for pair in hold.get("evolution_pairs", [])
            ))
            for field in ("sources", "targets"):
                payload[field] = [titles[eid] for eid in counterpart[field]]
                if len(payload[field]) == 1:
                    payload[field[:-1]] = payload[field][0]
                else:
                    payload.pop(field[:-1], None)
            conn.execute(
                "UPDATE AtomicOperations SET source_ids_json=?, target_ids_json=?, payload_json=? WHERE id=?",
                (json.dumps(counterpart["sources"]), json.dumps(counterpart["targets"]),
                 json.dumps(payload, ensure_ascii=False), counterpart["id"]),
            )
            counterpart["payload"] = payload
            absorb(counterpart, row)


def cleanup_empty_events(conn: sqlite3.Connection, event_ids: set[int] | None = None) -> int:
    """Remove any Events row that carries 0 AtomicOperations, 0 Relationships, 0 DutyAssignments, and 0 DutyEvolutions."""
    if event_ids == set():
        return 0
    limit = f"AND e.id IN ({','.join('?' for _ in event_ids)})" if event_ids is not None else ""
    empty_ids = [
        r[0]
        for r in conn.execute(
            f"""
            SELECT e.id FROM Events e
            WHERE NOT EXISTS (SELECT 1 FROM AtomicOperations ao WHERE ao.event_id = e.id)
              AND NOT EXISTS (SELECT 1 FROM Relationships r WHERE r.event_id = e.id)
              AND NOT EXISTS (SELECT 1 FROM DutyAssignments da WHERE da.event_id = e.id)
              AND NOT EXISTS (SELECT 1 FROM DutyEvolutions de WHERE de.event_id = e.id)
              {limit}
            """, tuple(event_ids or ()),
        ).fetchall()
    ]
    deleted = 0
    for ev_id in empty_ids:
        # Remove unreferenced Timepoints owned by this empty event
        for (tp_id,) in conn.execute("SELECT id FROM Timepoints WHERE event_id=?", (ev_id,)).fetchall():
            in_use = (
                conn.execute("SELECT 1 FROM Relationships WHERE subject_tp_id=? OR object_tp_id=? LIMIT 1", (tp_id, tp_id)).fetchone()
                or conn.execute("SELECT 1 FROM DutyAssignments WHERE timepoint_id=? LIMIT 1", (tp_id,)).fetchone()
                or conn.execute("SELECT 1 FROM DutyEvolutions WHERE timepoint_id=? LIMIT 1", (tp_id,)).fetchone()
                or conn.execute("SELECT 1 FROM AtomicOperations WHERE timepoint_id=? LIMIT 1", (tp_id,)).fetchone()
                or conn.execute("SELECT 1 FROM DataConflicts WHERE timepoint_id=? LIMIT 1", (tp_id,)).fetchone()
            )
            if in_use:
                conn.execute("UPDATE Timepoints SET event_id=NULL WHERE id=?", (tp_id,))
            else:
                conn.execute(
                    "UPDATE Citations SET target_table='Events', target_id=? "
                    "WHERE target_table='Timepoints' AND target_id=?",
                    (ev_id, tp_id),
                )
                conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id=?", (tp_id,))
                conn.execute("DELETE FROM Timepoints WHERE id=?", (tp_id,))
        citations = conn.execute(
            "SELECT DISTINCT dict_entry_id, citation, quotation, source_doc_id, source_spans_json FROM Citations "
            "WHERE target_table='Events' AND target_id=?",
            (ev_id,),
        ).fetchall()
        if citations:
            raw_time, summary = conn.execute("SELECT raw_time, summary FROM Events WHERE id=?", (ev_id,)).fetchone()
            conn.execute(
                "INSERT INTO DataConflicts (conflict_type, summary, sources_json, resolution_status) VALUES ('fact_conflict', ?, ?, 'open')",
                ("事件已无可入图的变化事实", json.dumps({
                    "reason": "empty_event", "event_id": ev_id, "raw_time": raw_time, "summary": summary,
                    "citations": [{"dict_entry_id": deid, "citation": ref, "quotation": quote,
                                   "source_doc_id": doc, "source_spans_json": spans}
                                  for deid, ref, quote, doc, spans in citations],
                }, ensure_ascii=False)),
            )
        conn.execute("DELETE FROM Citations WHERE target_table='Events' AND target_id=?", (ev_id,))
        conn.execute("DELETE FROM Events WHERE id=?", (ev_id,))
        deleted += 1
    if deleted:
        conn.commit()
    return deleted


def deduplicate_relationships(conn: sqlite3.Connection) -> dict[str, int]:
    """Collapse duplicate / coarse-vs-fine relationships between same (sub_eid, obj_eid, relation_type, edge_action)
    occurring on compatible dates, AND cleanly consolidate merged Events without ever leaving citation-less Events.

    Two-phase guarantee:
    - Case A (src_ev has 0 remaining independent ops/duties after dedup): fully consolidate src_ev
      (citations, participants, sibling edges, timepoints) into dst_ev and delete src_ev.
    - Case B (src_ev still carries other distinct ops/duties): preserve src_ev AND keep src_ev's own
      Events citations intact while copying corroborating citations to dst_ev.
    """
    ev_richness: dict[int, int] = defaultdict(int)
    for ev_id, cnt in conn.execute("SELECT event_id, COUNT(*) FROM Relationships WHERE event_id IS NOT NULL GROUP BY event_id").fetchall():
        ev_richness[ev_id] += cnt
    for ev_id, cnt in conn.execute("SELECT event_id, COUNT(*) FROM AtomicOperations GROUP BY event_id").fetchall():
        ev_richness[ev_id] += cnt
    for ev_id, cnt in conn.execute("SELECT event_id, COUNT(*) FROM DutyAssignments WHERE event_id IS NOT NULL GROUP BY event_id").fetchall():
        ev_richness[ev_id] += cnt

    rows = conn.execute(
        """
        SELECT r.id, r.event_id, r.subject_tp_id, r.object_tp_id, r.relation_type, r.edge_action,
               ts.entity_id, to_.entity_id,
               ns.time_type, ns.year_start, ns.month, ns.day, ns.is_leap_month,
               ns.year_end, ns.end_month, ns.end_day, ns.end_is_leap_month,
               no.time_type, no.year_start, no.month, no.day, no.is_leap_month,
               no.year_end, no.end_month, no.end_day, no.end_is_leap_month,
               r.control_mode, r.staff_role, r.quota_min, r.quota_max, r.quota_text, r.quota_scope
        FROM Relationships r
        JOIN Timepoints ts ON ts.id = r.subject_tp_id
        JOIN Timepoints to_ ON to_.id = r.object_tp_id
        LEFT JOIN NormalizedTimes ns ON ns.timepoint_id = ts.id
        LEFT JOIN NormalizedTimes no ON no.timepoint_id = to_.id
        ORDER BY r.id
        """
    ).fetchall()

    transform_relations = [
        operation_relations(conn, atomic_operation_record(conn, ao_id))
        for (ao_id,) in conn.execute("SELECT id FROM AtomicOperations WHERE op='Transform'")
    ]
    meanings = defaultdict(set)
    for rel_ids in transform_relations:
        for relation_id in rel_ids:
            meanings[relation_id].add(("Transform", None))
    for relation_id, op, code in conn.execute(
        "SELECT relation_id, op, subtype_code FROM AtomicOperations WHERE relation_id IS NOT NULL"
    ):
        if op != "Transform":
            meanings[relation_id].add((op, code))

    by_sig: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        rec = {
            "id": r[0], "event_id": r[1], "sub_tp": r[2], "obj_tp": r[3],
            "rt": r[4], "ea": r[5], "sub_eid": r[6], "obj_eid": r[7],
            "source_date": tuple(r[8:17]), "object_date": tuple(r[17:26]),
            "meaning": frozenset(meanings[r[0]]),
        }
        by_sig[(rec["sub_eid"], rec["obj_eid"], rec["rt"], rec["ea"], r[9], r[18],
                tuple(r[26:32]), rec["meaning"])].append(rec)

    def precision_rank(rec: dict) -> tuple[int, int, int, int, int]:
        # Higher is finer precision & richer event: exact day > exact month > exact year > bounded; richer event wins ties
        time_type, _, month, day, *_ = rec["source_date"]
        return (
            int(time_type == "exact"),
            int(month is not None),
            int(day is not None),
            1 if rec["event_id"] is not None else 0,
            ev_richness.get(rec["event_id"], 0) if rec["event_id"] is not None else 0,
        )

    def date_compatible(a: tuple, b: tuple, same_event: bool) -> bool:
        time_type, year, month, day, leap, *_ = a
        other_type, other_year, other_month, other_day, other_leap, *_ = b
        if time_type != other_type or year != other_year:
            return False
        if time_type != "exact":
            return same_event and a == b
        if month is None or other_month is None:
            return True
        return (month, leap) == (other_month, other_leap) and (day is None or other_day is None or day == other_day)

    def compatible(a: dict, b: dict) -> bool:
        same_event = a["event_id"] is not None and a["event_id"] == b["event_id"]
        if not same_event and any(code in (12, 21) for _, code in a.get("meaning", ())):
            # Keep both arms of a change of parent or staffing assignment in the same event.
            return False
        if not date_compatible(a["source_date"], b["source_date"], same_event):
            return False
        return "object_date" not in a or date_compatible(a["object_date"], b["object_date"], same_event)

    deleted_rels = 0
    merged_event_pairs: list[tuple[int, int]] = []
    replacements: dict[int, tuple[dict, dict]] = {}
    for sig, grp in by_sig.items():
        if len(grp) < 2:
            continue
        grp_sorted = sorted(grp, key=lambda x: (precision_rank(x), -x["id"]), reverse=True)
        kept: list[dict] = []
        for cand in grp_sorted:
            match = next((k for k in kept if compatible(k, cand)), None)
            if match is None:
                kept.append(cand)
                continue
            replacements[cand["id"]] = (cand, match)

    # A multi-branch transformation cannot move to a different event one branch at a time.
    for rel_ids in transform_relations:
        cross_event = {
            rel_id: match["event_id"] for rel_id in rel_ids
            if rel_id in replacements
            for source, match in (replacements[rel_id],)
            if source["event_id"] != match["event_id"]
        }
        if cross_event and (len(cross_event) != len(rel_ids) or len(set(cross_event.values())) != 1):
            for relation_id in cross_event:
                del replacements[relation_id]

    for source, match in replacements.values():
        conn.execute(
            "UPDATE Citations SET target_id=? WHERE target_table='Relationships' AND target_id=?",
            (match["id"], source["id"]),
        )
        if match["event_id"] != source["event_id"]:
            conn.execute("""
                UPDATE AtomicOperations SET relation_id=?, event_id=?,
                    timepoint_id=CASE
                      WHEN axis='B' THEN ?
                      WHEN (SELECT entity_id FROM Timepoints WHERE id=AtomicOperations.timepoint_id)=? THEN ?
                      ELSE ?
                    END
                WHERE relation_id=?
            """, (match["id"], match["event_id"], match["obj_tp"], match["obj_eid"],
                  match["obj_tp"], match["sub_tp"], source["id"]))
        else:
            conn.execute(
                "UPDATE AtomicOperations SET relation_id=? WHERE relation_id=?",
                (match["id"], source["id"]),
            )
        conn.execute("UPDATE DataConflicts SET relation_id=? WHERE relation_id=?", (match["id"], source["id"]))
        if match["event_id"] and source["event_id"] and match["event_id"] != source["event_id"]:
            merged_event_pairs.append((source["event_id"], match["event_id"]))
        conn.execute("DELETE FROM Relationships WHERE id=?", (source["id"],))
        deleted_rels += 1

    # Also detect identical single-entity non-relationship events (e.g. two entries both say "元丰五年，罢甲司")
    single_ao_rows = conn.execute(
        """
        SELECT ao.event_id, ao.op, COALESCE(ao.subtype_code, -1), ao.source_ids_json, ao.target_ids_json,
               nt.time_type, nt.year_start, nt.month, nt.day, nt.is_leap_month,
               nt.year_end, nt.end_month, nt.end_day, nt.end_is_leap_month, ao.payload_json
        FROM AtomicOperations ao
        LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = ao.timepoint_id
        WHERE ao.relation_id IS NULL
          AND (SELECT COUNT(*) FROM AtomicOperations x WHERE x.event_id = ao.event_id) = 1
          AND (SELECT COUNT(*) FROM Relationships r WHERE r.event_id = ao.event_id) = 0
          AND (SELECT COUNT(*) FROM DutyAssignments da WHERE da.event_id = ao.event_id) = 0
          AND (SELECT COUNT(*) FROM DutyEvolutions de WHERE de.event_id = ao.event_id) = 0
        ORDER BY ao.event_id
        """
    ).fetchall()
    by_single_sig: dict[tuple, list[dict]] = defaultdict(list)
    for ev_id, op, code, sj, tj, *rest in single_ao_rows:
        date = tuple(rest[:-1])
        payload_signature = _atomic_payload_signature(json.loads(rest[-1]))
        by_single_sig[(op, code, sj, tj, date[1], payload_signature)].append({
            "event_id": ev_id, "source_date": date, "id": ev_id,
        })
    for grp in by_single_sig.values():
        if len(grp) < 2:
            continue
        grp_sorted = sorted(grp, key=lambda x: (precision_rank(x), -x["id"]), reverse=True)
        kept_s: list[dict] = []
        for cand in grp_sorted:
            match = next((k for k in kept_s if compatible(k, cand)), None)
            if match is None:
                kept_s.append(cand)
                continue
            merged_event_pairs.append((cand["event_id"], match["event_id"]))

    # Phase 2: Event Consolidation (resolve transitive chains, full merge if no other independent ops, else copy cites safely)
    redirect: dict[int, int] = {}

    def resolve_ev(ev: int) -> int:
        seen: set[int] = set()
        while ev in redirect and ev not in seen:
            seen.add(ev)
            ev = redirect[ev]
        return ev

    deleted_events = 0
    for raw_src, raw_dst in merged_event_pairs:
        src_ev = resolve_ev(raw_src)
        dst_ev = resolve_ev(raw_dst)
        if src_ev == dst_ev:
            continue
        if not conn.execute("SELECT 1 FROM Events WHERE id=?", (src_ev,)).fetchone():
            continue
        if not conn.execute("SELECT 1 FROM Events WHERE id=?", (dst_ev,)).fetchone():
            continue

        rem_aos = conn.execute("SELECT COUNT(*) FROM AtomicOperations WHERE event_id=?", (src_ev,)).fetchone()[0]
        rem_das = conn.execute("SELECT COUNT(*) FROM DutyAssignments WHERE event_id=?", (src_ev,)).fetchone()[0]
        rem_des = conn.execute("SELECT COUNT(*) FROM DutyEvolutions WHERE event_id=?", (src_ev,)).fetchone()[0]
        # Check if all remaining single-event AOs were explicitly matched (single-entity event dedup)
        is_single_dup = (
            rem_aos == 1
            and rem_das == 0
            and rem_des == 0
            and conn.execute("SELECT COUNT(*) FROM Relationships WHERE event_id=?", (src_ev,)).fetchone()[0] == 0
            and conn.execute("SELECT COUNT(*) FROM AtomicOperations WHERE event_id=? AND relation_id IS NULL", (src_ev,)).fetchone()[0] == 1
        )
        if (rem_aos == 0 and rem_das == 0 and rem_des == 0) or is_single_dup:
            # Case A: Full consolidation -> src_ev has no remaining independent changes
            if _merge_event_into(conn, src_ev, dst_ev):
                redirect[src_ev] = dst_ev
                deleted_events += 1
        else:
            # Case B: Partial overlap -> src_ev still carries other unmerged changes;
            # keep src_ev and its own Citations intact, only copy corroboration to dst_ev!
            _copy_event_citations(conn, src_ev, dst_ev)

    # Phase 3: Deduplicate converged AtomicOperations (including overlapping Merge/Split) & Citations
    _dedup_atomic_operations_preserving_citations(conn)
    deduplicate_citations(conn)
    conn.commit()
    return {"rels_deleted": deleted_rels, "events_deleted": deleted_events}
