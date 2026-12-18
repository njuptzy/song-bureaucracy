"""Grounded, copy-on-write changes to a single V3 compiled entry."""
from __future__ import annotations

from copy import deepcopy
import re

from extraction_agent.v3 import entity_admission, entry_review, local_references
from extraction_agent.v3.pipeline_v3 import _ground_stage1_span
from extraction_agent.v3.entity_admission import STATIC_GROUPS, _facts


EDIT_HELP = """changes 是非空数组。每项如
{"group":"relations_attest","index":null,"quote":"乙局隶甲院。","reason":"补明载隶属","row":{"subject":"L1","object":"L2","relation_type":"上下级机构","raw_time":"","quote":"乙局隶甲院。"}}
新增时 change 和 row 引文相同只需填外层 quote。raw_time 必须取原句连续片段，包含期间内的标点，不得把区间终点当作另一个事件。index=null 追加，整数表示替换原数组从0起的一整行。不得删除，不得遗失原引文。引用当前词条的 local_id（L1 等），不写数据库编号或 local_refs。
group 及 row 字段：entities(local_id,title,type=机构或官职)，aliases(entity,alias,kind)，entities_attest(entity,summary)，relations_attest(subject,object,relation_type，机构→机构为上下级机构、机构→官职为编制隶属，可附 quota_text)，duties_attest(holder,duty_name)，events(raw_time,summary,atomic_ops)。
各行 quote 和可选 supporting_quotes 都须逐字摘自当前条（至少四字符或完整首行）。无纪年 raw_time 留空。静态见存不作设废改隶。events 每个操作有独立 quote，或明确 use_event_quote=true。操作如 Add(target)、Remove(target)、Rename(source,target)、Attach/Detach(edge_kind=E_H,parent,child)、Assign/Revoke(edge_kind=E_S,inst,office)。"""

_GROUPS = set(STATIC_GROUPS) | {"entities", "aliases", "events"}


def _exact(quote, text):
    return quote if quote and _ground_stage1_span(quote, text) == quote else None


def _preserve(before, after):
    if before.get("quote") != after.get("quote"):
        raise ValueError("不得移除或替换原引文，可用 supporting_quotes 补据")
    for key in ("supporting_quotes", "source_item_ids"):
        if not isinstance(after.get(key, []), list) or any(
                item not in after.get(key, []) for item in before.get(key, [])):
            raise ValueError(f"不得丢失 {key}")
    if before.get("raw_time") and not after.get("raw_time"):
        raise ValueError("不得清空已有纪年")
    if "local_id" in before and any(before.get(k) != after.get(k) for k in ("title", "type")):
        raise ValueError("已有实体身份不可原位改写")


def _check_changes(changes):
    if not isinstance(changes, list) or not changes:
        raise ValueError("changes 必须是非空数组")
    for item in changes:
        if not isinstance(item, dict) or set(item) != {"group", "index", "row", "quote", "reason"}:
            raise ValueError("需要 group,index,row,quote,reason")
        group, row = item["group"], item["row"]
        if group not in _GROUPS or not isinstance(row, dict):
            raise ValueError("无效编辑分组或试图删除记录")
        if group == "events":
            ops = row.get("atomic_ops")
            if not isinstance(ops, list) or not ops or not all(isinstance(op, dict) for op in ops):
                raise ValueError("事件需有 atomic_ops")
            for op in ops:
                if op.get("use_event_quote") is True and "quote" not in op:
                    op["quote"] = row.get("quote")
        elif "atomic_ops" in row:
            raise ValueError("只有事件可含 atomic_ops")
        for record in [row, *row.get("atomic_ops", [])]:
            if "local_refs" in record:
                raise ValueError("端点直接填写 L 编号")
            for key in ("summary", "description", "title", "scope_note", "grade", "appointment_note"):
                if record.get(key) is not None and not isinstance(record[key], str):
                    raise ValueError(f"{key} 必须为文本")
            for key in ("raw_time", "period", "quota_text", "quota_before", "quota_after"):
                value = record.get(key)
                if value not in (None, "") and (not isinstance(value, str) or not any(
                        value in q for q in [record.get("quote"), *record.get("supporting_quotes", [])]
                        if isinstance(q, str))):
                    raise ValueError(f"{key}={value!r} 未在引文中连续出现，保留原标点；单次事件仅填该次纪年。")


_LOCAL_ID_RE = re.compile(r"^L([1-9][0-9]*)$")


def ensure_local_ids(compiled, text=""):
    """Return a copy of compiled with deterministic L1..Ln IDs and local_refs."""
    raw = deepcopy(compiled) if isinstance(compiled, dict) else {}
    used = set()
    for group in ("entities", "non_entity_mentions"):
        rows = raw.get(group)
        if not isinstance(rows, list):
            continue
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("local_id"), str):
                m = _LOCAL_ID_RE.match(row["local_id"])
                if m:
                    used.add(int(m.group(1)))
    next_id = max(used, default=0) + 1
    by_id = {}
    by_title_type = {}
    by_title = {}
    for group in ("entities", "non_entity_mentions"):
        rows = raw.get(group)
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            lid = row.get("local_id")
            if not (isinstance(lid, str) and _LOCAL_ID_RE.match(lid)):
                while next_id in used:
                    next_id += 1
                lid = f"L{next_id}"
                used.add(next_id)
                next_id += 1
                row["local_id"] = lid
            if group == "entities":
                by_id[lid] = row
                cname = entity_admission.clean_name(row.get("title"))
                etype = row.get("type")
                if cname:
                    by_title.setdefault(cname, []).append(lid)
                    if isinstance(etype, str):
                        by_title_type.setdefault((cname, etype), []).append(lid)

    def _resolve_one(val, expected_type):
        if isinstance(val, str) and val in by_id:
            return val
        cname = entity_admission.clean_name(val)
        if not cname:
            return None
        if isinstance(expected_type, str):
            hits = by_title_type.get((cname, expected_type), [])
            if len(hits) == 1:
                return hits[0]
        hits = by_title.get(cname, [])
        if len(hits) == 1:
            return hits[0]
        return None

    for fact in _facts(raw, text):
        row = fact.original
        if isinstance(row.get("local_refs"), dict) and row["local_refs"]:
            continue
        fields, _, _ = entity_admission._layout(fact)
        refs = {}
        ok = True
        for field in fields:
            val = row.get(field)
            expected_type = row.get(field + "_type")
            if field in ("sources", "targets"):
                if not isinstance(val, list) or not val:
                    ok = False
                    break
                mapped = [_resolve_one(v, expected_type) for v in val]
                if any(m is None for m in mapped):
                    ok = False
                    break
                refs[field] = mapped
            else:
                mapped = _resolve_one(val, expected_type)
                if mapped is None:
                    ok = False
                    break
                refs[field] = mapped
        if ok and refs:
            row["local_refs"] = refs
    return raw


def _check_declarations(entities, changes):
    identities = {(entity_admission.clean_name(e["title"]), e["type"]): e["local_id"] for e in entities}
    for item in changes:
        if item["group"] != "entities" or item.get("index") is not None:
            continue
        row = item["row"]
        if not all(isinstance(row.get(k), str) and row[k].strip() for k in ("local_id", "title", "type")):
            raise ValueError("新增实体须提供 local_id、title、type")
        key = (entity_admission.clean_name(row["title"]), row["type"])
        if key in identities:
            raise ValueError(f"{row['title']} 已有 {identities[key]}，同一主体请复用编号，同名异人或异机构请待核")
        identities[key] = row["local_id"]


def _apply(bundle, changes):
    _check_changes(changes)
    text = bundle["entry"]["full_text"]
    raw = ensure_local_ids(bundle["compiled"], text)
    _check_declarations(raw["entities"], changes)
    # Compiled rows use titles for materialization. Restore the local identifiers
    # before validation, so two actors with the same title stay distinct.
    for fact in _facts(raw, text):
        row = fact.original
        row.update(row.pop("local_refs", {}))
    pre_issues = []
    local_references.bind(raw, text, _exact, pre_issues)
    baseline_issues = {(iss["path"], iss["reason"]) for iss in pre_issues}
    draft, audit = entry_review.apply_review(
        raw, {"changes": changes, "pending": []}, text, _exact)
    if audit["status"] != "applied":
        raise ValueError(f"编辑未生效 {audit['pending']}")
    touched_prefixes = set()
    for change in audit["changes"]:
        grp, idx = change["group"], change.get("index")
        if grp in STATIC_GROUPS:
            touched_prefixes.add(f"static_attestations.{grp}.{idx}")
        else:
            touched_prefixes.add(f"{grp}.{idx}")
            touched_prefixes.add(f"{grp}[{idx}]")
        before, after = change["original"], change["row"]
        if before is None:
            continue
        _preserve(before, after)
        if change["group"] == "events":
            if len(before["atomic_ops"]) > len(after["atomic_ops"]):
                raise ValueError("不得删除事件操作")
            for old, new in zip(before["atomic_ops"], after["atomic_ops"]):
                _preserve(old, new)
    issues = []
    compiled = local_references.bind(draft, text, _exact, issues)
    new_issues = [
        iss for iss in issues
        if (iss["path"], iss["reason"]) not in baseline_issues
        or any(iss["path"] == p or iss["path"].startswith(p + ".") for p in touched_prefixes)
    ]
    if new_issues:
        raise ValueError(f"局部引用校验失败 {new_issues[0]['reason']} {new_issues[0]['path']}")
    result = deepcopy(bundle)
    result["compiled"] = compiled
    return result


def edit_bundle(bundle, changes):
    """Apply one complete batch or reject it without mutating either input."""
    try:
        return _apply(bundle, deepcopy(changes))
    except (KeyError, TypeError, AttributeError, IndexError) as exc:
        raise ValueError(f"无效编辑结构 {exc}") from exc
