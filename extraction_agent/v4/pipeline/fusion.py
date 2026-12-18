"""Identity, single-owner synthesis and bounded conflict review."""
from collections import defaultdict
from itertools import combinations

from .agents import check
from .materialize import _normalized
from .edits import apply_edits, INSTRUCTIONS


def collect(parts):
    entities, facts = {}, []
    for eid, part in parts.items():
        for f in part["facts"]:
            row = f.copy()
            for side in ("a", "b"):
                if side in row:
                    local = row[side]
                    row[side] = f"{eid}:{local}"
                    entities[row[side]] = part["entities"][local]
            facts.append(row)
    return entities, facts


def resolve(entities, facts, ask):
    profiles = {k: [v["title"], v["type"], []] for k, v in entities.items()}
    for f in facts:
        for key in (f["a"], f.get("b")):
            if key:
                profiles[key][-1].append([f["summary"], f["evidence"][0]["quote"]])
    pairs = [[f["a"], f["b"]] for f in facts if "b" in f]
    result = ask("""请把几篇词条放在一起读，找出哪些地方说的是同一个机构或同一个官职。

profiles 里每项依次列出名称、类型，以及有关它的摘要和引文。编号由词条号和条内临时编号组成。不同词条中的临时编号各自独立。
先看原文说的是哪个时期、归谁管、管什么，再看有没有分立或合并的记载。不同部门各自设置的同名机构要分开，几个机构的合称也不能和其中一个合并。只有上下文能证明简称和全称指同一个对象时，才把它们归在一起。
edges 中每一对编号已经有关系相连。若把它们合为一个，就会变成自己和自己发生关系，所以必须分开。

提交格式
{"groups":[],"pending":[]}
groups 必填数组。每组是两项数组，第一项为正式名称字符串，第二项为原编号字符串数组。pending 可选，填写疑点及理由的字符串数组。空数组表示没有对应内容。
每组至少有两个不同编号，一个编号只能出现一次。单独的对象不用列出。拿不准的先分开，把疑点写进 pending。""", dict(profiles=profiles, edges=pairs))
    mapping, table = {}, entities.copy()
    for title, members in result["groups"]:
        if len(members) < 2 or not title or any(m in mapping for m in members):
            raise ValueError("身份组重叠或不完整")
        types = {entities[m]["type"] for m in members}
        if len(types) != 1 or len(set(members)) != len(members):
            raise ValueError("身份类型混杂或重复")
        for m in members:
            mapping[m] = members[0]
            del table[m]
        table[members[0]] = dict(title=title, type=types.pop())
    unified = []
    for f in facts:
        row = {k: mapping.get(v, v) if k in ("a", "b") else v for k, v in f.items()}
        check(row, table)
        unified.append(row)
    return dict(entities=table, mapping=mapping, facts=unified, pending=result.get("pending", []))


def owners(facts):
    groups = defaultdict(list)
    for i, f in facts.items():
        groups[f.get("b", f["a"])].append(i)
    return groups


def decide(ids, facts, entities, ask, pending=()):
    involved = {facts[i].get("b", facts[i]["a"]) for i in ids}
    owned = {i: facts[i] for i in ids}
    context = {i: f for i, f in facts.items() if f["a"] in involved and i not in owned}
    keys = {f[k] for f in [*owned.values(), *context.values()] for k in ("a", "b") if k in f}
    sources = {ev["id"] for f in owned.values() for ev in f["evidence"]}
    data = dict(entities={k: entities[k] for k in sorted(keys)}, owned=owned, context=context,
                sources=[e for e in ask.entries if e["id"] in sources], pending=pending)
    focus = "请通读整批记录，对照原文复查上轮留下的疑点。已有的事实不用再补一遍。\n" if pending else "请核对各篇词条关于同一个机构或官职的记载。它归谁管？哪些时期发生了变化？只补本组讨论的对象。\n"
    result = ask(focus + INSTRUCTIONS, data)
    return apply_edits(ids, facts, entities, result, ask.entries, ask.name)


def conflicts(facts, *, before_grouping=False):
    dates = {i: _normalized(f)[1:3] for i, f in facts.items()}

    def overlap(x, y):
        left, right = dates[x], dates[y]
        return not any(a is not None and b is not None and a < b
                       for a, b in ((left[1], right[0]), (right[1], left[0])))


    hierarchy = defaultdict(list)
    for i, f in facts.items():
        if f["kind"] == "上下级机构":
            hierarchy[f["a"], f["b"]].append(i)
    for (a, b), ids in hierarchy.items():
        if a < b and (b, a) in hierarchy:
            for x, y in ((x, y) for x in ids for y in hierarchy[b, a]):
                if overlap(x, y):
                    yield "互为上级", [x, y]
                    break
    for key, ids in owners(facts).items():
        for x, y in combinations(ids, 2):
            a, b = facts[x], facts[y]
            different_parent = (a["kind"] == b["kind"] == "上下级机构" and a["a"] != b["a"])
            if different_parent and a.get("control_mode") == b.get("control_mode") == "dual":
                continue
            if different_parent and {a.get("action"), b.get("action")} == {"attach", "detach"}:
                if a.get("event_group") and a["event_group"] == b.get("event_group"):
                    continue
                # 先交给归组阶段判断。未获确认的组合在最终检查中仍会报告。
                if before_grouping and not (a.get("independent") or b.get("independent")):
                    continue
            opposite_actions = (a["a"] == b["a"] and a.get("b") == b.get("b") and
                                a["kind"] == b["kind"] and
                                {a.get("action"), b.get("action")} in ({"attach", "detach"}, {"assign", "revoke"}))
            opposite = {a.get("effect"), b.get("effect")} == {"activate", "deactivate"}
            if not (different_parent or opposite_actions or opposite):
                continue
            if overlap(x, y):
                yield key, ids
                break


def reconcile(facts, entities, ask, pending=()):
    """Review the final set of operations together, including newly added facts."""
    titles = {entities[f["b"]]["title"] for f in facts.values() if f["kind"] == "上下级机构"}
    definitions = [[e["id"], e["title"], (e["text"] or "")[:240],
                    (e.get("fields", {}).get("职源与沿革") or "")[:160]]
                   for e in getattr(ask, "references", ()) if e["title"] in titles]
    data = dict(entities=entities, facts=facts, sources=ask.entries, definitions=definitions, previous_pending=pending)
    result = ask("""请做最后一次对读。重点查两个问题。名单里的名称是否都代表单独的机构？几条看起来相似的记录，究竟是重复记载、同一次变革的不同部分，还是先后发生的几件事？

先看名单和人数
definitions 给出了同名专条的节选，必要时可查全文。专条只用来辨认名称。合称不能另算一个机构。分别保留有据的具体机构和合并后正式成立的机构。不能只因为名字短就排除它。
如果一条静态隶属记录误把泛称或合称当成下属机构，用 aggregate 写下事实编号、专条编号和依据。程序会把它改为上级的一条记事，保留原引文和总人数，不把人数分给各院。不要再撤回这条记录。
同名机构出现在不同朝代，若没有证据证明它一直延续，用 split 把两处记载分开，注明还有什么待考。前代的记载不能直接当成本朝机构的起点，也不能据此推断罢废。

再按原文判断哪些事发生在一起
把概述这次变革的记录（包括 preserve）、每一条隶属变化和相关编制变化放进同一组。日期最完整的主体记录放在前面。不同出处若重复记了同一对机构的同一动作，也放在这一组，程序会合并证据。
只有年和写明月日的记载可以互相补充。明确记了不同月日、分次发生或仅仅同年同名的事情要分开。groups 每组至少两条，编号不能重复，也不要放入仅说明当时状况的 attest 记录。
静态的隶属或编制记录只有在双方、原纪年、属性和含义都一致时才用 merge 合并。保留较具体的一条和所有引文。两条都没写时间，也可能分别说的是独立和合署两个时期。
若引文明明说独立，记录却仍写成隶属，或有其他明确无据的说法，用 withdraw 撤回并说明依据。不要为去重而删证据。复查 previous_pending，把仍未解决的问题都写入 pending。

同一次承继的各条来源与后继、改隶的解除与建立、职位调属的撤去与接收、随同发生的属性变化和职事调整都应归入对应变革。职事移交必须有交接依据，不能靠归组推断。\n提交格式
{"groups":[],"aggregate":{},"merge":[],"withdraw":{},"split":[],"pending":[]}
groups 必填，每组是至少两个整数事实编号组成的数组。没有可合并的变动填 []。
aggregate 和 withdraw 可选，均为对象。键填事实编号的字符串，值填非空依据。
merge 可选，每项为三项数组，顺序为待并入编号、保留编号、理由。
split 可选，每项为四项数组，顺序为事实编号、需分开的一方（a 或 b）、有据的名称、理由。数组中的事实编号用整数。
pending 为仍待核问题的字符串数组。省略时沿用此前意见，确认全部解决才填 []。""", data)
    rows = dict(facts)
    audit = []
    operations = [dict(tool="split", id=i, side=side, title=name, reason=reason)
              for i, side, name, reason in result.get("split", [])]
    created = {}
    for i, keep, reason in result.get("merge", []):
        f = rows[int(i)]
        if f["kind"] not in ("上下级机构", "编制隶属") or f.get("action", "attest") != "attest":
            raise ValueError("静态合并仅限同义的隶属与编制")
        operations.append(dict(tool="merge", id=i, keep=keep, reason=reason))
    if operations:
        decision = apply_edits(list(rows), rows, entities, dict(edits=operations, pending=[]), ask.entries, "events")
        rows, created, audit = decision["rows"], decision["created"], decision["edits"]
    for key, reason in result.get("aggregate", {}).items():
        i = int(key)
        f = rows[i]
        if not reason or f["kind"] != "上下级机构" or f.get("action", "attest") != "attest":
            raise ValueError("泛称转记事仅限有依据的静态上下级边")
        label = entities[f["b"]]["title"]
        summary = f["summary"] if label in f["summary"] else label + "：" + f["summary"]
        if f.get("quota") and f["quota"] not in summary:
            summary += "（" + f["quota"] + "）"
        rows[i] = {k: f[k] for k in ("a", "time", "start", "end", "time_anchor", "evidence") if k in f}
        rows[i].update(kind="实体状态", event_type="record", effect="attest", summary="合称或泛称记载：" + summary)
        audit.append(dict(operation=dict(tool="aggregate", id=i, reason=reason), before=f, after=rows[i]))
    for key, reason in result.get("withdraw", {}).items():
        i = int(key)
        if not reason:
            raise ValueError("撤回需要说明证据")
        audit.append(dict(operation=dict(tool="withdraw", id=i, reason=reason), before=rows.pop(i), after=None))
    seen = set()
    for n, group in enumerate(result["groups"]):
        retained = {}
        dates = [set() for _ in range(3)]
        for key in group:
            i = int(key)
            f = rows[i]
            if i in seen:
                raise ValueError(f"事实 {i} 重复归组")
            seen.add(i)
            if (f.get("action", "attest") == "attest" and f.get("event_type") in (None, "record")
                    and not (f["kind"] == "实体状态" and f.get("effect") == "preserve")):
                raise ValueError(f"事实 {i} 是静态记录")
            norm = _normalized(f)
            month = (norm[3], bool(norm[5])) if norm[3] is not None else None
            for seen_dates, value in zip(dates, (norm[1], month, norm[4])):
                if value is not None:
                    seen_dates.add(value)
                if len(seen_dates) > 1:
                    raise ValueError(f"第 {n + 1} 组的变动纪年不同，请分组")

            rows[i] = dict(f, event_group=n + 1)
            if f["kind"] not in ("上下级机构", "编制隶属") and f.get("event_type") != "rename":
                continue
            signature = tuple(f.get(k) for k in ("kind", "a", "b", "action", "a_effect", "b_effect", "quota", "event_type", "effect", "before", "after", "independent", "control_mode", "quota_scope"))
            # Within one evidenced event, retain a more precise version of
            # the same date. Different day readings remain independent.
            candidates = retained.setdefault(signature, [])
            def compatible(other):
                left, right = sorted((f["time"], other["time"]), key=len)
                return (left == right or (left.endswith(("年", "月")) and right.startswith(left))) and all(
                    f.get(k) is None or other.get(k) is None or f[k] == other[k] for k in ("start", "end"))

            keep = next((j for j in candidates if compatible(rows[j])), None)
            if keep is None:
                candidates.append(i)
                continue
            if len(f["time"]) > len(rows[keep]["time"]):
                candidates.remove(keep)
                candidates.append(i)
                keep, i = i, keep
            old = rows[keep]["evidence"]
            rows[keep] = dict(rows[keep], evidence=old + [ev for ev in rows[i]["evidence"] if ev not in old])
            audit.append(dict(operation=dict(tool="merge", id=i, keep=keep, reason="同一变动的重复关系"),
                              before=rows.pop(i), after=rows[keep]))
    return dict(rows=rows, created=created, edits=audit, groups=result["groups"], pending=result.get("pending", list(pending)))
