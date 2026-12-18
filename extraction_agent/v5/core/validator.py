"""Strict zero-fallback validators for every V5 stage boundary."""

from __future__ import annotations

from typing import Any

from extraction_agent.graph.contract import relation_endpoint_error

from .calendar import NormalizedDate, dates_compatible_for_dedup, dates_compatible_for_event
from .models import (
    ACTIONS_BY_KIND,
    ALL_KINDS,
    AXES,
    AXIS_KINDS,
    CLAIM_OPTION_KEYS,
    CONTROL_MODES,
    DUTY_CATEGORIES,
    ENTITY_CLASSES,
    ENTITY_FLAGS,
    MEMBER_TYPES,
    OFFICE_NATURES,
    QUOTA_SCOPES,
    STATE_EFFECTS,
    db_type_for_class,
    is_dynamic_claim,
)
from .spans import quote_exists_in_entry, quote_precedes, verify_excerpt_coverage


def _non_empty_str(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} 必须为非空字符串")
    return value.strip()


def validate_ground_output(
    entry: dict[str, Any],
    payload: dict[str, Any],
    *,
    min_coverage: float = 0.85,
) -> dict[str, Any]:
    """Validate Stage 1A grounding output strictly against the entry text."""
    if not isinstance(payload, dict):
        raise ValueError("1A 输出必须为 JSON 对象")
    raw_excerpts = payload.get("excerpts")
    raw_skipped = payload.get("skipped", [])
    raw_mentions = payload.get("mentions")
    raw_cannot_link = payload.get("cannot_link", [])
    if not isinstance(raw_excerpts, list):
        raise ValueError("excerpts 必须为数组")
    if not isinstance(raw_skipped, list):
        raise ValueError("skipped 必须为数组")
    if not isinstance(raw_mentions, list):
        raise ValueError("mentions 必须为数组")
    if not isinstance(raw_cannot_link, list):
        raise ValueError("cannot_link 必须为数组")

    excerpts: list[dict[str, Any]] = []
    excerpt_by_id: dict[str, dict[str, Any]] = {}
    for item in raw_excerpts:
        if not isinstance(item, dict):
            raise ValueError("excerpts 元素必须为对象")
        ex_id = _non_empty_str(item.get("id"), "excerpt.id")
        if ex_id in excerpt_by_id:
            raise ValueError(f"重复的片段编号：{ex_id}")
        quote = _non_empty_str(item.get("quote"), f"片段 {ex_id} 的 quote")
        axes = item.get("axes")
        if not isinstance(axes, list) or not axes:
            raise ValueError(f"片段 {ex_id} 的 axes 必须为非空数组")
        clean_axes: list[str] = []
        for axis in axes:
            if axis not in AXES:
                raise ValueError(f"片段 {ex_id} 包含未知轴：{axis!r}")
            if axis not in clean_axes:
                clean_axes.append(axis)
        anchor_id = item.get("time_anchor_id")
        anchor_time = item.get("anchor_time")
        if anchor_id is not None:
            anchor_id = _non_empty_str(anchor_id, f"片段 {ex_id} 的 time_anchor_id")
            if anchor_id not in excerpt_by_id:
                raise ValueError(f"片段 {ex_id} 的 time_anchor_id {anchor_id!r} 必须指向本条前序片段")
            if not quote_precedes(entry, excerpt_by_id[anchor_id]["quote"], quote):
                raise ValueError(f"片段 {ex_id} 的锚点片段 {anchor_id!r} 不在同栏上文")
            anchor_time = _non_empty_str(anchor_time, f"片段 {ex_id} 指定 time_anchor_id 时必须给出 anchor_time")
            if anchor_time not in excerpt_by_id[anchor_id]["quote"]:
                raise ValueError(f"片段 {ex_id} 的 anchor_time {anchor_time!r} 未逐字出现在锚点片段 {anchor_id!r} 中")
        elif anchor_time is not None:
            raise ValueError(f"片段 {ex_id} 填写 anchor_time 时须同时提供 time_anchor_id")
        clean_excerpt = {
            "id": ex_id,
            "quote": quote,
            "axes": clean_axes,
        }
        if anchor_id is not None:
            clean_excerpt["time_anchor_id"] = anchor_id
            clean_excerpt["anchor_time"] = anchor_time
        excerpts.append(clean_excerpt)
        excerpt_by_id[ex_id] = clean_excerpt

    skipped: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_skipped):
        if not isinstance(item, dict):
            raise ValueError(f"skipped[{idx}] 必须为对象")
        skipped.append({
            "quote": _non_empty_str(item.get("quote"), f"skipped[{idx}].quote"),
            "reason": _non_empty_str(item.get("reason"), f"skipped[{idx}].reason"),
        })

    coverage = verify_excerpt_coverage(entry, excerpts, skipped, min_coverage=min_coverage)

    mentions: list[dict[str, Any]] = []
    mention_ids: set[str] = set()
    for item in raw_mentions:
        if not isinstance(item, dict):
            raise ValueError("mentions 元素必须为对象")
        mid = _non_empty_str(item.get("id"), "mention.id")
        if mid in mention_ids:
            raise ValueError(f"重复的实体提及编号：{mid}")
        title = _non_empty_str(item.get("title"), f"mention {mid}.title")
        entity_class = item.get("entity_class")
        if entity_class not in ENTITY_CLASSES:
            raise ValueError(f"mention {mid} 的 entity_class 非法：{entity_class!r}")
        member_type = item.get("member_type")
        if entity_class == "collective":
            if member_type not in MEMBER_TYPES:
                raise ValueError(f"合称 mention {mid} 必须声明合法 member_type（机构或官职）")
        elif member_type is not None:
            raise ValueError(f"非合称 mention {mid} 不得填写 member_type")
        clean_mention: dict[str, Any] = {
            "id": mid,
            "title": title,
            "entity_class": entity_class,
        }
        if member_type is not None:
            clean_mention["member_type"] = member_type
        if isinstance(item.get("note"), str) and item["note"].strip():
            clean_mention["note"] = item["note"].strip()
        mentions.append(clean_mention)
        mention_ids.add(mid)

    cannot_link: list[list[str]] = []
    for pair in raw_cannot_link:
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError("cannot_link 每项必须为长度为 2 的提及编号数组")
        a_id, b_id = pair
        if a_id not in mention_ids or b_id not in mention_ids or a_id == b_id:
            raise ValueError(f"cannot_link 对 {pair!r} 引用了不存在或相同的提及编号")
        ordered = sorted([a_id, b_id])
        if ordered not in cannot_link:
            cannot_link.append(ordered)

    return {
        "excerpts": excerpts,
        "skipped": skipped,
        "mentions": mentions,
        "cannot_link": cannot_link,
        "coverage": coverage,
    }


def validate_claim(
    claim: dict[str, Any],
    mentions_by_id: dict[str, dict[str, Any]],
    *,
    axis: str | None = None,
    entry: dict[str, Any] | None = None,
    excerpts_by_id: dict[str, dict[str, Any]] | None = None,
    allow_metadata: bool = False,
) -> dict[str, Any]:
    """Strictly validate a single orthogonal claim with zero implicit fallback repairs."""
    if not isinstance(claim, dict):
        raise ValueError("事实必须为对象")
    kind = claim.get("kind")
    if not kind:
        allowed_hint = "、".join(AXIS_KINDS[axis]) if axis is not None else "、".join(ALL_KINDS)
        raise ValueError(f"缺少必填字段 kind（类别），须填写：{allowed_hint}")
    if kind not in ALL_KINDS:
        raise ValueError(f"未知事实类别 kind={kind!r}")
    if axis is not None and kind not in AXIS_KINDS[axis]:
        raise ValueError(f"{axis} 轴不允许输出 kind={kind!r}（仅允许：{'、'.join(AXIS_KINDS[axis])}）")

    a_id = _non_empty_str(claim.get("a"), "主体 a")
    if a_id not in mentions_by_id:
        raise ValueError(f"主体编号 {a_id!r} 未在实体表中声明")
    a_ent = mentions_by_id[a_id]
    a_class = a_ent["entity_class"]
    if a_class == "generic":
        raise ValueError(f"泛称 {a_id!r}({a_ent['title']}) 不能作为事实主体")
    a_db_type = db_type_for_class(a_class, a_ent.get("member_type"))
    if a_db_type is None:
        raise ValueError(f"主体 {a_id!r} 缺少有效的机构/官职类型")

    b_raw = claim.get("b")
    b_id: str | None = None
    b_ent: dict[str, Any] | None = None
    b_db_type: str | None = None
    if b_raw is not None and b_raw != "":
        b_id = _non_empty_str(b_raw, "对方 b")
        if b_id not in mentions_by_id:
            raise ValueError(f"对方编号 {b_id!r} 未在实体表中声明")
        b_ent = mentions_by_id[b_id]
        if b_ent["entity_class"] == "generic":
            raise ValueError(f"泛称 {b_id!r}({b_ent['title']}) 不能作为事实对方")
        if b_ent["entity_class"] == "collective":
            raise ValueError(f"合称 {b_id!r}({b_ent['title']}) 不能作为关系对方")
        b_db_type = db_type_for_class(b_ent["entity_class"], b_ent.get("member_type"))
        if b_db_type is None:
            raise ValueError(f"对方 {b_id!r} 缺少有效的机构/官职类型")

    # Enforce strict collective boundary: collectives only participate in 统称与实例 (subject) or static record.
    if a_class == "collective":
        if kind == "实体状态":
            if claim.get("event_type") != "record":
                raise ValueError(f"合称 {a_id!r} 不能产生设废/改名等动态实体状态")
        elif kind != "统称与实例":
            raise ValueError(f"合称 {a_id!r} 只能作为「统称与实例」主体，禁止参与 {kind}")

    raw_time = _non_empty_str(claim.get("time"), "time 原文纪年")
    summary = _non_empty_str(claim.get("summary"), "summary 简述")
    start, end = claim.get("start"), claim.get("end")
    if (start, end) != (None, None):
        if not (type(start) is int and type(end) is int and start <= end):
            raise ValueError("start/end 必须为有序整数对或同时为 null")

    # Validate verbatim evidence
    evidence = claim.get("evidence")
    if not isinstance(evidence, list) or not evidence:
        raise ValueError("事实必须提供非空 evidence 数组")
    clean_evidence: list[dict[str, Any]] = []
    for ev in evidence:
        if not isinstance(ev, dict):
            raise ValueError("evidence 元素必须为对象")
        eid = ev.get("id")
        if type(eid) is not int:
            raise ValueError("evidence.id 必须为整数词条号")
        quote = _non_empty_str(ev.get("quote"), "evidence.quote")
        if entry is not None and eid == int(entry["id"]) and not quote_exists_in_entry(entry, quote):
            raise ValueError(f"引文不在词条 {eid} 的单栏原文内：{quote!r}")
        ev_item = {"id": eid, "quote": quote}
        if ev_item not in clean_evidence:
            clean_evidence.append(ev_item)

    # Validate optional excerpt_id & time_anchor
    excerpt_id = claim.get("excerpt_id")
    time_anchor = claim.get("time_anchor")
    if excerpt_id is not None:
        excerpt_id = _non_empty_str(excerpt_id, "excerpt_id")
        if excerpts_by_id is not None:
            if excerpt_id not in excerpts_by_id:
                raise ValueError(f"excerpt_id {excerpt_id!r} 不存在")
            if time_anchor is None and excerpts_by_id[excerpt_id].get("time_anchor_id"):
                time_anchor = {
                    "id": excerpts_by_id[excerpt_id]["time_anchor_id"],
                    "time": excerpts_by_id[excerpt_id]["anchor_time"],
                }

    # Validate option keys strictly
    base_keys = {"a", "b", "kind", "time", "start", "end", "summary", "evidence", "excerpt_id", "time_anchor"}
    if allow_metadata:
        base_keys |= {"id", "entry_id", "axis", "event_group", "merged_from"}
    unknown_keys = set(claim.keys()) - base_keys - CLAIM_OPTION_KEYS
    if unknown_keys:
        raise ValueError(f"包含不支持的字段：{sorted(unknown_keys)}")

    # Axis- and kind-specific contract checks (covering ALL 25 subtypes strictly)
    if kind == "实体状态":
        if b_id is not None:
            raise ValueError("实体状态只能填主体 a，不能填对方 b")
        if "action" in claim:
            raise ValueError("实体状态不使用 action 字段")
        event_type = claim.get("event_type")
        effect = claim.get("effect")
        if effect not in STATE_EFFECTS.get(event_type, frozenset()):
            raise ValueError(
                f"实体状态必须同时提供相符的 event_type 和 effect（收到 {event_type!r}/{effect!r}）"
            )
        if event_type == "rename" and not (claim.get("after") or claim.get("before")):
            raise ValueError("改名（rename）必须至少提供 before 或 after 原文名称")
        if event_type == "grade_change":
            if a_db_type != "官职":
                raise ValueError("品级变更（grade_change）主体必须为官职")
            if not (claim.get("grade") or claim.get("after")):
                raise ValueError("品级变更（grade_change）必须填写 grade 或 after")
        if event_type == "nature_change":
            if a_db_type != "官职":
                raise ValueError("性质变更（nature_change）主体必须为官职")
            if not (claim.get("nature") or claim.get("after")):
                raise ValueError("性质变更（nature_change）必须填写 nature 或 after")
        if claim.get("grade") is not None and a_db_type != "官职":
            raise ValueError("只有官职可以填写 grade")
        if claim.get("nature") is not None:
            if a_db_type != "官职":
                raise ValueError("只有官职可以填写 nature")
            if claim["nature"] not in OFFICE_NATURES:
                raise ValueError(f"官职性质 nature 非法：{claim['nature']!r}")
        if claim.get("duty_name") is not None or claim.get("duty_category") is not None:
            raise ValueError("实体状态不能填写职事字段")
        if claim.get("independent") is not None or claim.get("control_mode") is not None:
            raise ValueError("实体状态不能填写层级字段")
    else:
        if "event_type" in claim or "effect" in claim:
            raise ValueError(f"{kind} 不使用 event_type/effect，请使用 action（前后演变用 a_effect/b_effect）")
        action = claim.get("action")
        if action is None:
            raise ValueError(f"{kind} 必须显式填写 action（静态见载请显式写 'attest'）")
        if action not in ACTIONS_BY_KIND[kind]:
            raise ValueError(f"{kind} 不允许 action={action!r}")

        if kind == "职事":
            _non_empty_str(claim.get("duty_name"), "职事记录的 duty_name")
            if claim.get("duty_category") is not None and claim["duty_category"] not in DUTY_CATEGORIES:
                raise ValueError(f"职事类别 duty_category 非法：{claim['duty_category']!r}")
            if action in ("transfer", "share", "unshare"):
                if b_id is None:
                    raise ValueError(f"职事 {action} 必须填写对方 b")
                if a_id == b_id or a_db_type != b_db_type:
                    raise ValueError(f"职事 {action} 双方必须为两个不同的同类主体")
            elif action in ("assign", "revoke"):
                if b_id is not None:
                    raise ValueError(f"单方职事 {action} 不能填写对方 b")
            elif action == "attest" and b_id is not None:
                if a_id == b_id or a_db_type != b_db_type:
                    raise ValueError("双方静态共掌必须为两个不同的同类主体")
        else:
            if b_id is None:
                raise ValueError(f"{kind} 必须同时填写主体 a 和对方 b")
            if kind == "统称与实例" and a_class != "collective":
                raise ValueError(f"统称与实例的主体 {a_id!r} 必须标记为 entity_class='collective'")
            if axis == "层级" and kind == "兼管" and (a_db_type, b_db_type) != ("机构", "机构"):
                raise ValueError("层级轴的「兼管」仅允许机构→机构（官职兼领机构归编制轴）")
            if axis == "编制" and kind == "兼管" and (a_db_type, b_db_type) != ("官职", "机构"):
                raise ValueError("编制轴的「兼管」仅允许官职→机构（机构兼管机构归层级轴）")
            err = relation_endpoint_error(kind, a_db_type, b_db_type, same_entity=(a_id == b_id))
            if err:
                raise ValueError(err)

            if kind == "前后演变":
                if claim.get("a_effect") not in ("deactivate", "preserve", "attest"):
                    raise ValueError("前后演变必须填写 a_effect（deactivate/preserve/attest）")
                if claim.get("b_effect") not in ("activate", "preserve", "attest"):
                    raise ValueError("前后演变必须填写 b_effect（activate/preserve/attest）")
            else:
                if "a_effect" in claim or "b_effect" in claim:
                    raise ValueError(f"{kind} 不能填写 a_effect/b_effect")

            if kind == "上下级机构":
                if "independent" in claim:
                    if type(claim["independent"]) is not bool:
                        raise ValueError("independent 必须为布尔值 true/false")
                    if claim["independent"] and action != "detach":
                        raise ValueError("仅解除隶属（detach）可以填写 independent=true")
                if claim.get("control_mode") is not None and claim["control_mode"] not in CONTROL_MODES:
                    raise ValueError(f"control_mode 非法：{claim['control_mode']!r}")
            else:
                if "independent" in claim or "control_mode" in claim:
                    raise ValueError(f"{kind} 不能填写 independent 或 control_mode")

            if kind == "编制隶属":
                if action == "quota_change" and not (claim.get("quota") or claim.get("after")):
                    raise ValueError("员额变化（quota_change）必须填写新员额 quota 或 after")
                if claim.get("quota_scope") is not None and claim["quota_scope"] not in QUOTA_SCOPES:
                    raise ValueError(f"quota_scope 非法：{claim['quota_scope']!r}")
            else:
                if "quota" in claim or "quota_scope" in claim:
                    raise ValueError(f"{kind} 不能填写 quota 或 quota_scope")

    if "local_event_key" in claim and claim["local_event_key"] is not None:
        _non_empty_str(claim["local_event_key"], "local_event_key")
        if not is_dynamic_claim(claim):
            raise ValueError("静态见载事实不能绑定 local_event_key")

    clean = {
        "a": a_id,
        "kind": kind,
        "time": raw_time,
        "start": start,
        "end": end,
        "summary": summary,
        "evidence": clean_evidence,
    }
    if b_id is not None:
        clean["b"] = b_id
    if excerpt_id is not None:
        clean["excerpt_id"] = excerpt_id
    if time_anchor is not None:
        clean["time_anchor"] = time_anchor
    if axis is not None:
        clean["axis"] = axis
    for key in CLAIM_OPTION_KEYS:
        if key in claim and claim[key] is not None and claim[key] != "":
            clean[key] = claim[key]
    if "id" in claim:
        clean["id"] = claim["id"]
    if "event_group" in claim and claim["event_group"] is not None:
        clean["event_group"] = claim["event_group"]
    return clean


def validate_link_output(
    entry_mentions: dict[str, dict[str, Any]],
    payload: dict[str, Any],
    cannot_link_pairs: set[tuple[str, str]],
    *,
    is_valid_anchor: Any,
) -> dict[str, Any]:
    """Strictly validate Stage 2A per-entry dictionary linking output."""
    if not isinstance(payload, dict):
        raise ValueError("Stage 2A 输出必须为 JSON 对象")
    raw_links = payload.get("links")
    if not isinstance(raw_links, list):
        raise ValueError("links 必须为数组")

    seen: set[str] = set()
    clean_links: list[dict[str, Any]] = []
    dict_members: dict[tuple[int, str, str | None], list[str]] = {}

    for idx, item in enumerate(raw_links):
        if not isinstance(item, dict):
            raise ValueError(f"links[{idx}] 必须为对象")
        mid = _non_empty_str(item.get("mention_id"), f"links[{idx}].mention_id")
        if mid not in entry_mentions:
            raise ValueError(f"links[{idx}] 引用了不在本词条内的提及：{mid!r}")
        if mid in seen:
            raise ValueError(f"提及 {mid!r} 重复出现在 links 中")
        seen.add(mid)

        mention = entry_mentions[mid]
        m_class = mention["entity_class"]
        m_mtype = mention.get("member_type")
        mode = item.get("mode")
        if mode not in ("dict", "unlisted"):
            raise ValueError(f"links[{idx}].mode 必须为 'dict' 或 'unlisted'（收到 {mode!r}）")

        flags = item.get("flags", [])
        if not isinstance(flags, list) or any(f not in ENTITY_FLAGS for f in flags):
            raise ValueError(f"提及 {mid!r} 的 flags 非法：{flags!r}")
        aliases = item.get("aliases", [])
        if not isinstance(aliases, list) or any(not isinstance(a, str) or not a.strip() for a in aliases):
            raise ValueError(f"提及 {mid!r} 的 aliases 必须为非空字符串数组")

        clean: dict[str, Any] = {
            "mention_id": mid,
            "mode": mode,
            "aliases": list(dict.fromkeys(a.strip() for a in aliases)),
            "flags": list(dict.fromkeys(flags)),
        }
        if mode == "dict":
            if m_class == "generic":
                raise ValueError(f"泛称提及 {mid!r} 不能锚定到具体辞典词条，请标为 unlisted")
            raw_did = item.get("dict_entry_id")
            if type(raw_did) is not int or not is_valid_anchor(raw_did):
                raise ValueError(
                    f"提及 {mid!r} 的 dict_entry_id={raw_did!r} 不是有效的非占位辞典词条编号"
                )
            clean["dict_entry_id"] = raw_did
            key = (raw_did, m_class, m_mtype)
            for prev_mid in dict_members.get(key, ()):
                pair = tuple(sorted((prev_mid, mid)))
                if pair in cannot_link_pairs:
                    raise ValueError(
                        f"提及 {pair[0]} 与 {pair[1]} 在 cannot_link 中不可合并，不能同时锚定到词条 {raw_did}"
                    )
            dict_members.setdefault(key, []).append(mid)
        else:
            canon = _non_empty_str(item.get("canonical_title"), f"links[{idx}].canonical_title")
            clean["canonical_title"] = canon
            sp = item.get("scope_parent_mention_id")
            if sp is not None and sp != "":
                sp_str = _non_empty_str(sp, f"links[{idx}].scope_parent_mention_id")
                if sp_str not in entry_mentions:
                    raise ValueError(f"提及 {mid!r} 的 scope_parent_mention_id {sp_str!r} 不在本词条提及中")
                if sp_str == mid:
                    raise ValueError(f"提及 {mid!r} 的 scope_parent_mention_id 不能指向自身")
                clean["scope_parent_mention_id"] = sp_str

        clean_links.append(clean)

    missing = sorted(set(entry_mentions) - seen)
    if missing:
        raise ValueError(f"Stage 2A 遗漏了本词条提及：{missing}")
    return {"links": clean_links}


def validate_resolve_output(
    cluster_mentions: dict[str, dict[str, Any]],
    payload: dict[str, Any],
    cannot_link_pairs: set[tuple[str, str]],
    *,
    allowed_duty_keys: set[tuple[str, str]] | None = None,
) -> dict[str, Any]:
    """Strictly validate Stage 2 entity-resolution output for one candidate cluster."""
    if not isinstance(payload, dict):
        raise ValueError("Stage 2 输出必须为 JSON 对象")
    groups = payload.get("groups")
    if not isinstance(groups, list):
        raise ValueError("groups 必须为数组")

    seen: set[str] = set()
    clean_groups: list[dict[str, Any]] = []
    for idx, group in enumerate(groups):
        if not isinstance(group, dict):
            raise ValueError(f"groups[{idx}] 必须为对象")
        title = _non_empty_str(group.get("canonical_title"), f"groups[{idx}].canonical_title")
        entity_class = group.get("entity_class")
        if entity_class not in ENTITY_CLASSES:
            raise ValueError(f"groups[{idx}].entity_class 非法：{entity_class!r}")
        member_type = group.get("member_type")
        if entity_class == "collective":
            if member_type not in MEMBER_TYPES:
                raise ValueError(f"合称组 {title!r} 必须提供 member_type")
        elif member_type is not None:
            raise ValueError(f"非合称组 {title!r} 不得填写 member_type")
        members = group.get("members")
        if not isinstance(members, list) or not members:
            raise ValueError(f"组 {title!r} 的 members 必须为非空数组")
        clean_members: list[str] = []
        for mid in members:
            if mid not in cluster_mentions:
                raise ValueError(f"组 {title!r} 引用了不在本簇内的提及：{mid!r}")
            if mid in seen:
                raise ValueError(f"提及 {mid!r} 被重复分配到多个实体组")
            seen.add(mid)
            clean_members.append(mid)
            m_class = cluster_mentions[mid]["entity_class"]
            m_db = db_type_for_class(m_class, cluster_mentions[mid].get("member_type"))
            g_db = db_type_for_class(entity_class, member_type)
            if m_class == "generic" and entity_class != "generic":
                raise ValueError(f"泛称 {mid!r} 不能直接归入具体实体 {title!r}")
            if m_class != "generic" and entity_class == "generic":
                raise ValueError(
                    f"提及 {mid!r} 已在 Stage 1 参与具体事实，不能静默降为 generic；请保留原类别并加 flags=['suspect_generic']"
                )
            if m_class == "collective" and entity_class != "collective":
                raise ValueError(f"合称 {mid!r} 不能与具体实体 {title!r} 合并")
            if m_class in ("org", "office") and entity_class == "collective":
                raise ValueError(
                    f"具体实体提及 {mid!r} 不能在 Stage 2 直接改为 collective；请保留原类别并加 flags=['suspect_collective']"
                )
            if m_db != g_db:
                raise ValueError(f"提及 {mid!r}({m_db}) 与目标组 {title!r}({g_db}) 类型不一致，禁止跨类合并")
        # Enforce cannot_link within group
        for i in range(len(clean_members)):
            for j in range(i + 1, len(clean_members)):
                pair = tuple(sorted((clean_members[i], clean_members[j])))
                if pair in cannot_link_pairs:
                    raise ValueError(f"组 {title!r} 违反 cannot_link 约束：{pair[0]} 与 {pair[1]} 不可合并")
        flags = group.get("flags", [])
        if not isinstance(flags, list) or any(f not in ENTITY_FLAGS for f in flags):
            raise ValueError(f"组 {title!r} 的 flags 非法：{flags!r}")
        aliases = group.get("aliases", [])
        if not isinstance(aliases, list) or any(not isinstance(a, str) or not a.strip() for a in aliases):
            raise ValueError(f"组 {title!r} 的 aliases 必须为非空字符串数组")
        item: dict[str, Any] = {
            "canonical_title": title,
            "entity_class": entity_class,
            "members": clean_members,
            "aliases": list(dict.fromkeys(a.strip() for a in aliases if a.strip() != title)),
            "flags": list(dict.fromkeys(flags)),
        }
        if member_type is not None:
            item["member_type"] = member_type
        clean_groups.append(item)

    missing = sorted(set(cluster_mentions) - seen)
    if missing:
        raise ValueError(f"Stage 2 遗漏了本簇提及：{missing}")

    seen_titles: set[tuple[str, str]] = set()
    for group in clean_groups:
        tkey = (group["entity_class"], group["canonical_title"])
        if tkey in seen_titles:
            raise ValueError(
                f"同一消歧簇中存在多个拆开的不同组共用相同规范名 {group['canonical_title']!r}："
                "若为同一实体请合并为一组，若为不同实体请保留各自名称或加括注区分"
            )
        seen_titles.add(tkey)

    raw_duty_groups = payload.get("duty_groups", [])
    if not isinstance(raw_duty_groups, list):
        raise ValueError("duty_groups 必须为数组")
    clean_duty_groups: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_duty_groups):
        if not isinstance(item, dict):
            raise ValueError(f"duty_groups[{idx}] 必须为对象")
        canon = _non_empty_str(item.get("canonical_name"), f"duty_groups[{idx}].canonical_name")
        variants = item.get("variants")
        if not isinstance(variants, list) or not variants:
            raise ValueError(f"duty_groups[{idx}].variants 必须为非空数组")
        clean_vars = [_non_empty_str(v, f"duty_groups[{idx}].variant") for v in variants]
        group_index = item.get("group_index")
        if type(group_index) is not int or not (0 <= group_index < len(clean_groups)):
            raise ValueError(f"duty_groups[{idx}].group_index 超出 groups 范围")
        if allowed_duty_keys is not None:
            # Verify each variant exists among mentions in that group
            valid_for_group = {
                name for mid, name in allowed_duty_keys if mid in clean_groups[group_index]["members"]
            }
            unknown = [v for v in clean_vars if v not in valid_for_group]
            if unknown:
                raise ValueError(f"duty_groups[{idx}] 引用了不存在于该主体的职责名：{unknown}")
        clean_duty_groups.append({
            "group_index": group_index,
            "canonical_name": canon,
            "variants": list(dict.fromkeys(clean_vars)),
        })

    return {"groups": clean_groups, "duty_groups": clean_duty_groups}


def validate_align_output(
    bucket_claim_ids: set[str],
    claims_by_id: dict[str, dict[str, Any]],
    normalized_by_id: dict[str, NormalizedDate],
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Strictly validate Stage 3 alignment output (pure index groups, zero edits)."""
    if not isinstance(payload, dict):
        raise ValueError("Stage 3 输出必须为 JSON 对象")
    allowed_top = {"dedup_groups", "event_groups", "notes"}
    extra_top = set(payload.keys()) - allowed_top
    if extra_top:
        raise ValueError(f"Stage 3 只允许输出 dedup_groups/event_groups/notes，禁止改动字段：{sorted(extra_top)}")

    dedup_raw = payload.get("dedup_groups", [])
    event_raw = payload.get("event_groups", [])
    if not isinstance(dedup_raw, list) or not isinstance(event_raw, list):
        raise ValueError("dedup_groups 和 event_groups 必须为数组")

    seen_dedup: set[str] = set()
    clean_dedup: list[list[str]] = []
    for idx, group in enumerate(dedup_raw):
        if not isinstance(group, list) or len(group) < 2:
            raise ValueError(f"dedup_groups[{idx}] 必须包含至少 2 条事实编号")
        ids = list(dict.fromkeys(group))
        if len(ids) < 2:
            raise ValueError(f"dedup_groups[{idx}] 去重后少于 2 条")
        for cid in ids:
            if cid not in bucket_claim_ids:
                raise ValueError(f"dedup_groups[{idx}] 引用了不在本桶内的事实：{cid!r}")
            if cid in seen_dedup:
                raise ValueError(f"事实 {cid!r} 出现在多个 dedup_groups 中")
            seen_dedup.add(cid)
        first = claims_by_id[ids[0]]
        for cid in ids[1:]:
            other = claims_by_id[cid]
            if (
                other["kind"] != first["kind"]
                or other["a"] != first["a"]
                or other.get("b") != first.get("b")
                or other.get("action") != first.get("action")
                or other.get("event_type") != first.get("event_type")
                or other.get("effect") != first.get("effect")
                or other.get("a_effect") != first.get("a_effect")
                or other.get("b_effect") != first.get("b_effect")
            ):
                raise ValueError(
                    f"dedup_groups[{idx}] 中的 {ids[0]} 与 {cid} 类别/端点/动作/存续不同，不能去重合并"
                )
            if not dates_compatible_for_dedup(normalized_by_id[ids[0]], normalized_by_id[cid]):
                raise ValueError(
                    f"dedup_groups[{idx}] 中的 {ids[0]} 与 {cid} 纪年冲突，不能去重合并"
                )
        clean_dedup.append(ids)

    clean_events: list[dict[str, Any]] = []
    for idx, group in enumerate(event_raw):
        if isinstance(group, list):
            ids = list(dict.fromkeys(group))
            reason = ""
        elif isinstance(group, dict):
            raw_ids = group.get("claim_ids")
            if not isinstance(raw_ids, list):
                raise ValueError(f"event_groups[{idx}].claim_ids 必须为数组")
            ids = list(dict.fromkeys(raw_ids))
            reason = str(group.get("reason") or "").strip()
        else:
            raise ValueError(f"event_groups[{idx}] 必须为数组或含 claim_ids 的对象")
        if len(ids) < 2:
            raise ValueError(f"event_groups[{idx}] 必须包含至少 2 条动态事实")
        for cid in ids:
            if cid not in bucket_claim_ids:
                raise ValueError(f"event_groups[{idx}] 引用了不在本桶内的事实：{cid!r}")
            if not is_dynamic_claim(claims_by_id[cid]):
                raise ValueError(f"event_groups[{idx}] 中的 {cid!r} 是静态见载，不能并入变化事件")
        for i in range(len(ids)):
            for j in range(i + 1, len(ids)):
                if not dates_compatible_for_event(normalized_by_id[ids[i]], normalized_by_id[ids[j]]):
                    raise ValueError(
                        f"event_groups[{idx}] 中的 {ids[i]} 与 {ids[j]} 纪年不兼容，不能绑定为同一次事件"
                    )
        clean_events.append({"claim_ids": ids, "reason": reason})

    return {"dedup_groups": clean_dedup, "event_groups": clean_events}
