"""Apply the agent's decisions to a private set of candidate facts."""
from .agents import CHANGE_RULES, OPTIONS, check
from .materialize import _source


INSTRUCTIONS = """请以原文为准。前面整理的记录可能有错，发现错误就直接改。owned 是你可以修改的记录，context 只供对照，sources 是辞典原文。记录里的 a 指主体，b 指和它发生关系的另一方。

先看变的是机构本身，还是它归谁管
一个部门原先归上级管，后来独立办事，再后来又归回原上级，这三段通常说的还是同一个部门。分治、置使、合署或复隶本身都不足以另建机构。沿用同一个编号，把每段的隶属和官职记清楚，别把当时的身份拼到机构名称里。
若有两个同名机构同时存在、原文明确另置了机构，或改制后另有机关接收事务，就要说明为什么应当分开。原上级被撤销后，接收事务的机关即使与旧下属同名，也要查清身份。罢废和事务去向都有依据时，两件事都要留下。

再按时间核对
逐次核对分开、合并和再分开的记载。原文明确说某部门独立，就解除它和原上级的关系。后来恢复隶属，再补回这层关系。逐个检查相关部门，补漏前先看相同双方、时段和动作是否已有记录。别把独立期间写成仍归原上级管。
只说当时有哪些官职，不能推断为当年新设。改名仍沿用原编号，kind 填“实体状态”，event_type 填 rename，effect 填 preserve，摘要写清原名和新名。别称和写法差异不算改名，也不另建记录。
时间取原文能支持的最细程度。改日期时一起核对起止年和相应引文。不要猜缺失的年月日。保留多处证据。有异说、证据不足或必须结合其他组才能判断时，把具体疑点写进 pending。能确定的错误应当在这轮改掉。

怎样提出修改
每项写清 tool（操作）、id（事实编号）和 reason（简短的原文依据）。程序按顺序处理。
• patch 改已有记录。在 set 里只写要改的字段，填 null 可去掉该字段。
• add 以 id 指定的记录为底稿，用 set 改出一条新记录。可用来补漏或分开不同时段。
• split 把同名但不同的对象分开。side 填 a 或 b，title 写有依据的名称，ids 列出所有要一起改的 owned 编号，包含 id。只有列出的记录会改，原对象在任一方出现都可迁移。
• merge 把重复记录并入 keep 指定的编号，保留双方引文。只有双方、动作、时间、属性和含义相同才合并。
• withdraw 撤回没有原文支持的说法。原文还能独立证明的事实要保留。

填写 set 时可用的字段
a、b 填已有编号。若原文明确提到另一个尚无编号的机构，可在 patch 或 add 中把相应一方填为含 title（正式名称）和 type（类型）的对象。同组从同一对象新建的同名同类记录会复用编号，确实需要区分时分别用 split。不要因为缺编号就省掉双方的关系。
kind 是类别，summary 是摘要，time 是原纪年，start 和 end 是起止年。实体状态记录和单方职事只填 a。grade 是品级，quota 是员额，event_type 是事件类型。
action 仅描述现状时填 attest。上下级机构从上级写到下级，建立用 attach，解除用 detach。编制隶属从机构写到官职，用 assign 或 revoke。前后演变从原机构写到后继，用 evolve。
effect 表示存续情况，双方分别用 a_effect 和 b_effect。可填 activate、deactivate、attest、preserve 或 ignore。
patch 和 add 默认保留原引文。换证据时，在 set 的 evidence 列表中逐项填写 id（词条编号）和 quote（连续原文）。
提交格式
顶层必填 {"edits":[],"pending":[]}。edits 按操作顺序排列。pending 是仍待核的原因字符串列表。没有内容的数组留空。
每个操作是一个对象。tool 必填操作名，id 必填 owned 中的整数事实编号，reason 必填非空依据。
patch、add 必填非空 set 对象，只放改动字段。a、b 是编号字符串或含 title 和 type 的新对象。evidence 为非空数组，每项包含词条编号 id 和逐字引文 quote。补充属性直接放在 set 内。
split 必填 side 和 title。side 只能为 a 或 b。ids 是可选的整数编号数组，省略时仅处理 id。
merge 必填 keep，值为另一条保留事实的整数编号。withdraw 不需要其他字段。\n""" + CHANGE_RULES


def apply_edits(ids, facts, entities, result, entries, namespace):
    rows = {i: facts[i].copy() for i in ids}
    sources = {int(e["id"]): e for e in entries}
    created, additions, log = {}, [], []
    replacements = {}
    fields = {"a", "b", "kind", "summary", "time", "start", "end", "evidence"} | OPTIONS
    pending = result["pending"]
    if not isinstance(pending, list) or not isinstance(result["edits"], list):
        raise ValueError("edits 与 pending 应为数组")
    for n, op in enumerate(result["edits"]):
        tool, i = op["tool"], int(op["id"])
        if i not in rows or not op["reason"].strip():
            raise ValueError(f"编号 {i} 不可编辑或缺依据")
        original = rows[i]
        detail = {}
        if tool == "withdraw":
            del rows[i]
        elif tool == "split":
            side = op["side"]
            if side not in ("a", "b") or not op["title"].strip():
                raise ValueError("split 需要端点和名称")
            old = original[side]
            key = f"split:{namespace}:{n}"
            created[key] = dict(title=op["title"], type=(entities | created)[old]["type"])
            detail["moved"] = {}
            for j in sorted({i, *map(int, op.get("ids", []))}):
                if j not in rows or old not in (rows[j]["a"], rows[j].get("b")):
                    raise ValueError(f"编号 {j} 不在本组或不含待拆身份")
                detail["moved"][j] = rows[j]
                rows[j] = {k: key if k in ("a", "b") and v == old else v for k, v in rows[j].items()}
        elif tool in ("patch", "add"):
            patch = op["set"]
            if not patch or set(patch) - fields:
                raise ValueError("set 只能修改事实字段")
            row = {k: v for k, v in (original | patch).items() if v is not None}
            if row.get("time") != original["time"] or row.get("evidence") != original["evidence"]:
                row.pop("time_anchor", None)
            if row.get("time") != original["time"]:
                for field in ("start", "end"):
                    if field not in patch:
                        row.pop(field, None)
            for side in ("a", "b"):
                entity = row.get(side)
                if isinstance(entity, dict):
                    if entity["type"] not in ("机构", "官职") or not entity["title"].strip():
                        raise ValueError("新端点需要正式名称及实体类型")
                    identity = (original.get(side, (i, side)), entity["type"], entity["title"])
                    key = replacements.setdefault(identity, f"new:{namespace}:{n}:{side}")
                    created[key] = entity
                    row[side] = key
            if not row["evidence"]:
                raise ValueError("不能移除全部引文")
            for item in row["evidence"]:
                _source(sources[int(item["id"])], item["quote"])
            if tool == "patch":
                rows[i] = row
            else:
                additions.append(row)
        elif tool == "merge":
            keep = int(op["keep"])
            target = rows[keep]
            if i == keep or any(target.get(k) != original.get(k) for k in (fields | {"time_anchor"}) - {"summary", "evidence"}):
                raise ValueError(f"{i} 与 {keep} 不满足合并条件，请先核对两条事实")
            evidence = target["evidence"]
            detail["keep_before"] = target
            rows[keep] = dict(target, evidence=evidence + [v for v in original["evidence"] if v not in evidence])
            detail["keep_after"] = rows[keep]
            del rows[i]
        else:
            raise ValueError("未知工具 " + tool)
        log.append(dict(operation=op, before=original, after=row if tool == "add" else rows.get(i), **detail))
    table = entities | created
    for row in [*rows.values(), *additions]:
        check(row, table)
    return dict(rows=rows, additions=additions, created=created, edits=log, pending=pending)
