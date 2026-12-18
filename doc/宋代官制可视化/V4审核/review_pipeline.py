"""设计审核副本。无命令行入口。模型客户端由调用方提供。"""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import json
import time

from extraction_agent.v4.pipeline.agents import check, dump, OPTIONS
from extraction_agent.v4.pipeline.fusion import collect, resolve, owners, decide, conflicts, reconcile
from extraction_agent.v4.pipeline.materialize import materialize, _anchored_time

HERE = Path(__file__).resolve().parent
TOPICS = {
    "存续": {"实体状态", "前后演变"},
    "层级": {"上下级机构", "兼管", "官职上下级", "统称与实例"},
    "编制": {"编制隶属", "兼管", "官职兼任"},
    "职事": {"职事"},
}


def instruction(key):
    return (HERE / "prompts" / (key + ".txt")).read_text(encoding="utf-8").strip()


def save(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(dump(value), encoding="utf-8")
    temp.replace(path)


class Task:
    """保留原有 resolve、decide、reconcile 所需的 ask 接口。"""
    def __init__(self, name, entries, references, client, folder):
        self.name, self.entries, self.references = name, entries, references
        self.client, self.folder = client, folder
        self.trail = []
        self.rounds = 0
        self.lookups = 0

    def __call__(self, rule, data):
        # 复用后段数据组装和操作实现，统一从审核稿读取实际指令。
        key = self.name.split("_")[0]
        if key.startswith("review"):
            key = "review"
        if key in {"identity", "synthesis", "review", "events"}:
            rule = instruction(key)
        if key == "identity":
            data = dict(data, combined_labels=self.labels)
        if key == "review":
            data = dict(data, sources=self.entries)
        body = "\n\n".join([instruction("common"), rule, "本轮输入", dump(data),
                            f"本任务第 {self.rounds + 1} 次交互，共限 7 次。工具结果与格式反馈", dump(self.trail)])
        self.rounds += 1
        path = self.folder / f"round_{self.rounds:02}.json"
        record = dict(request=body)
        save(path, record)
        try:
            raw = self.client.chat(body)
            record["reply"] = raw
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise ValueError("请返回单个 JSON 对象")
            if set(result) == {"search"}:
                reply = [(r["id"], r["title"]) for r in self.references
                         if result["search"] in r["title"]][:60]
            elif set(result) == {"read"}:
                reply = next((r for r in self.references
                              if str(r["id"]) == str(result["read"])), "未找到")
            else:
                return result
            self.lookups += 1
            record["tool_result"] = reply
            self.trail.append(dict(query=result, result=reply))
            raise LookupComplete
        finally:
            save(path, record)

    def run(self, fn):
        start = time.monotonic()
        while self.rounds < 7:
            last = self.rounds
            try:
                result = fn(self)
                return dict(result=result, rounds=self.rounds, lookups=self.lookups,
                            seconds=round(time.monotonic() - start, 2))
            except LookupComplete:
                continue
            except (ValueError, KeyError, TypeError, IndexError) as error:
                if last == self.rounds:
                    raise
                feedback = dict(round=self.rounds, issue=str(error)[:240],
                                previous=json.loads((self.folder / f"round_{self.rounds:02}.json").read_text()).get("reply"),
                                instruction="纠正问题后完整重交本任务的结果。")
                save(self.folder / f"feedback_{self.rounds:02}.json", feedback)
                self.trail.append(feedback)
        raise RuntimeError(f"{self.name} 未完成，保留日志并停止，不当作空结果")


class LookupComplete(Exception):
    pass


def passages(entry):
    fields = [("正文", entry.get("text"))]
    fields.extend((k, v) for k, v in entry["fields"].items()
                  if not k.startswith("_") and isinstance(v, str))
    return {f"{entry['id']}.{i}": dict(field=k, text=v)
            for i, (k, v) in enumerate(fields) if v and v.strip()}


def read_entry(entry, ask):
    sections = passages(entry)
    result = ask(instruction("read"), dict(title=entry["title"], passages=sections))
    covered = set()
    evidence = {}
    for n, row in enumerate(result["excerpts"]):
        key, quote = row["passage"], row["quote"]
        text = sections[key]["text"]
        if not quote.strip() or quote not in text:
            raise ValueError(f"{key} 引文不连续或不在本段")
        covered.add(key)
        positions = [i for i in range(len(text)) if text.startswith(quote, i)]
        eid = f"{entry['id']}.q{n}"
        evidence[eid] = dict(row, entry_id=entry["id"], offsets=positions)
    if covered & set(result["skipped"]) or covered | set(result["skipped"]) != set(sections):
        raise ValueError("请逐段核对，已摘录和无事实的段号必须区分")
    if not evidence and not result.get("empty_reason"):
        raise ValueError("没有摘录时请说明原因")
    return dict(evidence=evidence, skipped=result["skipped"], pending=result["pending"],
                empty_reason=result.get("empty_reason"))


def identify_local(entry, read, ask):
    rows = read["evidence"]
    names = {n for r in rows.values() for n in r["mentions"]}
    definitions = [[r["id"], r["title"], (r.get("text") or "")[:240]]
                   for r in ask.references if r["title"] in names]
    answer = ask(instruction("local"), dict(entry=entry, evidence=rows, definitions=definitions))
    entities = answer["entities"]
    for obj in entities.values():
        if not obj["title"].strip() or obj["type"] not in ("机构", "官职", "职事", "泛称", "合称", "未定"):
            raise ValueError("请核对对象名称和类型")
        if not obj["evidence_ids"] or set(obj["evidence_ids"]) - rows.keys():
            raise ValueError("身份判断缺本条证据")
    route = answer["routing"]
    if len(route) != len(rows) or {r["id"] for r in route} != rows.keys():
        raise ValueError("每条摘录均需标记处理主题或待核")
    for r in route:
        if set(r["topics"]) - TOPICS.keys() or set(r["subjects"]) - entities.keys():
            raise ValueError("未知主题或对象编号")
        if not r["topics"]:
            answer["pending"].append(r["id"] + " 未归类")
    return answer


def organize(entry, read, local, topic, ids, ask):
    refs = read["evidence"]
    entities = {k: v for k, v in local["entities"].items() if v["type"] in ("机构", "官职")}
    labels = {k: dict(v, type=v["member_type"]) for k, v in local["entities"].items()
              if v["type"] == "合称" and v.get("member_type") in ("机构", "官职")}
    answer = ask(instruction("facts") + "\n" + instruction(topic), dict(
        entry=entry, routing=local["routing"], assigned=ids, excerpts=refs, identities=local["entities"]))
    rows, covered = [], set()
    for statement in answer["facts"]:
        keys = list(dict.fromkeys(statement["evidence_ids"]))
        if not set(keys).intersection(ids):
            raise ValueError("事实必须引用本主题的摘录")
        kind = statement["kind"]
        attrs = statement["attributes"]
        if kind not in TOPICS[topic] or set(attrs) - OPTIONS:
            raise ValueError("类别或属性超出范围")
        if kind == "兼管" and entities[statement["subject"]]["type"] != (
                "机构" if topic == "层级" else "官职"):
            raise ValueError("兼管的主体类型与当前主题不符")
        anchor = statement.get("anchor_evidence_id")
        if anchor and anchor not in refs:
            raise ValueError("时间依据必须指向本条摘录")
        fact = dict(a=statement["subject"], kind=kind, time=statement.get("time_text") or "原文未载",
                    summary=statement["statement"],
                    evidence=[dict(id=refs[k]["entry_id"], quote=refs[k]["quote"]) for k in keys],
                    **attrs)
        if statement.get("object"):
            fact["b"] = statement["object"]
        if kind == "统称与实例":
            if fact["a"] not in labels or fact.get("b") not in entities:
                raise ValueError("须从有明确类型的统称连到具体成员")
            check(fact, entities | labels)
        else:
            check(fact, entities)
        if anchor:
            source = refs[anchor]
            base_time = source.get("time_text")
            if base_time and base_time in source["quote"]:
                fact["time_anchor"] = dict(id=anchor, time=base_time, quote=source["quote"])
            if "time_anchor" not in fact or not _anchored_time(fact["time"], fact["time_anchor"]):
                answer["pending"].append(f"{anchor} 无法确定「{fact['time']}」的年份，请复核")
        rows.append(fact)
        covered.update(statement["evidence_ids"])
    if covered.intersection(answer["deferred"]) or (covered.intersection(ids) | set(answer["deferred"])) != set(ids):
        raise ValueError("每条分配的摘录需要事实或暂缓原因")
    return dict(facts=rows, deferred=answer["deferred"], pending=answer["pending"])


def first_stage(entry, job):
    eid = entry["id"]
    read = job(f"read_{eid}", lambda ask: read_entry(entry, ask))
    local = job(f"local_{eid}", lambda ask: identify_local(entry, read, ask))
    pending = read["pending"] + local["pending"]
    if read["empty_reason"]:
        pending.append(read["empty_reason"])
    facts = []
    for topic in TOPICS:
        ids = [r["id"] for r in local["routing"] if topic in r["topics"]]
        if not ids:
            continue
        part = job(f"facts_{eid}_{topic}", lambda ask: organize(entry, read, local, topic, ids, ask))
        facts.extend(part["facts"])
        pending.extend(part["pending"])
        pending.extend(f"{k} {v}" for k, v in part["deferred"].items())
    table = {k: (dict(v, type=v["member_type"], collective=True)
                 if v["type"] == "合称" and v.get("member_type") else v)
             for k, v in local["entities"].items()}
    return dict(entities=table, facts=facts, pending=pending)


def plan(entries, references, new_folder, factory, model_id, workers=6):
    """仅在明确调用时工作。使用全新目录，禁止读旧缓存或改正式库。"""
    if not entries or len({e["id"] for e in entries}) != len(entries):
        raise ValueError("请提供非空且编号互异的主词条")
    root = Path(new_folder)
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    start = time.monotonic()
    stats = {}
    save(root / "sources.json", entries)
    save(root / "manifest.json", dict(
        ids=[e["id"] for e in entries], model=model_id, workers=workers, cache=False,
        sources=sha256(dump(entries).encode()).hexdigest(),
        references=sha256(dump(references).encode()).hexdigest(),
        draft=sha256(Path(__file__).read_bytes()).hexdigest(),
        prompts={p.name: sha256(p.read_bytes()).hexdigest()
                 for p in (HERE / "prompts").glob("*.txt")}))

    def job(name, fn):
        folder = root / "tasks" / name
        folder.mkdir(parents=True)
        task = Task(name, entries, references, factory(), folder)
        if name == "identity":
            task.labels = [k for k, v in local.items() if v.get("collective")]
        result = task.run(fn)
        save(folder / "result.json", result)
        stats[name] = {k: v for k, v in result.items() if k != "result"}
        return result["result"]

    with ThreadPoolExecutor(max_workers=workers) as pool:
        parts = dict(pool.map(lambda e: (e["id"], first_stage(e, job)), entries))
        save(root / "parts.json", parts)
        local, candidates = collect(parts)
        graph = (job("identity", lambda ask: resolve(local, candidates, ask)) if candidates
                 else dict(entities={}, mapping={}, facts=[], pending=[]))
        entities = graph["entities"].copy()
        facts = dict(enumerate(graph["facts"]))
        local_questions = {str(k): p["pending"] for k, p in parts.items() if p["pending"]}
        pending = list(graph["pending"]) + [f"{k} {v}" for k, items in local_questions.items() for v in items]
        save(root / "local_questions.json", local_questions)
        history = []
        next_id = len(facts)

        def combine(groups, stage, notes=()):
            nonlocal next_id

            def work(ids):
                name = f"{stage}_{ids[0]}"
                result = job(name, lambda ask: decide(ids, facts, entities, ask, notes))
                return name, ids, result

            # Workers see the same snapshot. Only the coordinator allocates IDs.
            results = list(pool.map(work, groups))
            for name, ids, result in results:
                for i in ids:
                    del facts[i]
                facts.update({int(k): v for k, v in result["rows"].items()})
                entities.update(result["created"])
                for edit in result["edits"]:
                    if edit["operation"]["tool"] == "add":
                        edit["new_id"] = next_id
                        facts[next_id] = edit["after"]
                        next_id += 1
                pending.extend(result["pending"])
                history.extend(dict(job=name, **edit) for edit in result["edits"])

        cross = [ids for ids in owners(facts).values()
                 if len({e["id"] for i in ids for e in facts[i]["evidence"]}) > 1]
        combine(cross, "synthesis")
        for iteration in range(3):
            ordered = [facts[i] for i in sorted(facts)]
            save(root / f"graph_{iteration}.json",
                 dict(entities=entities, facts=ordered, ids=sorted(facts), pending=pending))
            db = root / f"graph_{iteration}.db"
            if not db.exists():
                tmp = root / f"graph_{iteration}_{time.time_ns()}.db"
                errors = materialize(tmp, entries, entities, ordered)
                if any(errors.values()):
                    raise ValueError(errors)
                tmp.rename(db)
            issues = list(conflicts(facts, before_grouping=True))
            if not (issues or pending) or iteration == 2 or not facts:
                break
            # Resolve cross-owner decisions on the joined batch after the parallel phase.
            notes = dict(pending=pending, conflicts=issues)
            pending = []
            before = facts.copy()
            combine([sorted(facts)], f"review{iteration + 1}", notes)
            if before == facts:
                save(root / f"graph_{iteration}.json",
                     dict(entities=entities, facts=ordered, ids=sorted(facts), pending=pending))
                break
        event_edits = []
        if facts:
            result = job("events", lambda ask: reconcile(facts, entities, ask, pending))
            entities.update(result["created"])
            facts = {int(k): v for k, v in result["rows"].items()}
            pending = result["pending"]
            event_edits = result["edits"]
        used = {f[k] for f in facts.values() for k in ("a", "b") if k in f}
        entities = {k: v for k, v in entities.items() if k in used}
        history.extend(dict(job="events", **edit) for edit in event_edits)
        issues = list(conflicts(facts))
        ordered = [facts[i] for i in sorted(facts)]
        save(root / "final.json", dict(entities=entities, facts=ordered, ids=sorted(facts), pending=pending))
        db = root / "final.db"
        if not db.exists():
            tmp = root / f"final_{time.time_ns()}.db"
            materialize(tmp, entries, entities, ordered)
            tmp.rename(db)
    save(root / "edits.json", history)
    summary = dict(database=db.name, candidates=len(candidates), final=len(facts),
                   unresolved=issues, pending=pending, jobs=stats,
                   elapsed=round(time.monotonic() - start, 2))
    save(root / "summary.json", summary)
    return summary
