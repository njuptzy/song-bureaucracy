"""Source-scoped supplements. Never splice dictionary bodies or reassign an old quote."""
from collections import defaultdict
from contextlib import closing
import json

from extraction_agent.graph.citation_spans import spans
from extraction_agent.v1_2.writer import append_graph
from extraction_agent.v3 import entity_admission as admission
from .edit import _check_declarations, _exact, edit_bundle, ensure_local_ids
from .tools import number, query_text

HELP = """
本条 edit(changes) 仍只用本条原文。跨条调查必须先 read_entry(id)，在下一轮收到正文后才可引用。search_dictionary 的摘要不能作证。
① 专条能补足缺漏时，edit(source_entry_id,changes) 按专条单独补录。整批只用同一专条已读到的逐字片段，index=null。
沿用 compiled 已有 L 编号明确指定相同主体。新实体在该批用新的 L 编号声明。不得把近名、异说强行合一，禁止把设官当作设机构。
不要从改名或分合推导上下级。只有原文明示统属（例如“乙局为甲院的分部”）才补关系。缺少明确身份、变动性质或端点则 defer，不凑关系。
明确拆分和合并用 events，操作分别如 {"op":"Split","source":"L1","targets":["L2","L3"],"use_event_quote":true} 和 {"op":"Merge","sources":["L2","L3"],"target":"L1","use_event_quote":true}。仅分掌职事不能推定机构废止。
例 {"tool":"edit","args":{"source_entry_id":12,"changes":[{"group":"events","index":null,"reason":"专条明载改称","quote":"元丰元年甲院改称乙局。","row":{"raw_time":"元丰元年","summary":"甲院改称乙局","quote":"元丰元年甲院改称乙局。","atomic_ops":[{"op":"Rename","source":"L1","target":"L2","use_event_quote":true}]}}]}}。
② 已有事实可追加旁证：{"tool":"cite","args":{"table":"Events","id":1,"entry_id":12,"quote":"元丰元年置乙局。","reason":"该条明确记载设置时间"}}。
id 是当前局部图的整数编号。只给直接相关的目标追加，不拿整条代替关系证据。先完成结构编辑再追加旁证，cite 成功后禁止 edit。
如一个遗漏句含多次变动，请分别建有据的事件。合分身份不明时，可先补专条明载的统属、见存，未解决部分仍 defer。不可把职官、员额或推定年份移给近名实体。
"""

TABLES = {"Entities", "Events", "Timepoints", "Relationships", "EntityAliases",
          "DutyAssignments", "DutyEvolutions", "AtomicOperations"}
TARGETS = {"entities": "Entities", "events": "Events", "relations_attest": "Relationships",
           "entities_attest": "Timepoints", "duties_attest": "DutyAssignments", "aliases": "EntityAliases"}


class Evidence:
    def __init__(self, entry, dictionary):
        self.home = entry["entry_id"]
        self.dictionary = dictionary
        self.pages = defaultdict(set)
        self.supplements = []
        self.cited = False

    def delivered(self, observation):
        # Called only for observations included in an outgoing model message.
        args, result = observation["args"], observation["result"]
        offset = args.get("offset", 0)
        self.pages[args["id"]].add((offset, offset + len(result["text"])))

    def verify(self, eid, quote):
        entry = self.dictionary.get(number(eid))
        if not entry or not isinstance(quote, str) or not _exact(quote, entry["full_text"]):
            raise ValueError("引文必须是指定词条内连续逐字的原句")
        matches = spans(entry["full_text"], quote)
        if eid != self.home and not any(
                start <= hit["start"] and hit["end"] <= end
                for start, end in self.pages.get(eid, ()) for hit in matches):
            raise ValueError("该引文不在已送达的正文页内，先 read_entry 读取对应页，下一轮再引用")
        return entry, matches

    def read_sources(self, quote):
        return [eid for eid, pages in self.pages.items()
                if any(quote in self.dictionary[eid]["full_text"][start:end] for start, end in pages)]

    def source_feedback(self, args):
        """Report all mismatched quotes together without guessing a new source."""
        changes = args.get("changes")
        if not isinstance(changes, list):
            return []
        result = []
        for idx, item in enumerate(changes):
            if not isinstance(item, dict):
                continue
            quote = item.get("quote")
            if not isinstance(quote, str) or not quote:
                continue
            sources = set(self.read_sources(quote))
            if quote in self.dictionary[self.home]["full_text"]:
                sources.add(self.home)
            if args.get("source_entry_id", self.home) not in sorted(sources):
                result.append(dict(index=idx, quote=quote, matching_sources=sorted(sources)))
        return result

    def verify_piece(self, db):
        sources = []
        for eid, quote in db.execute(
                "SELECT DISTINCT dict_entry_id,quotation FROM Citations WHERE dict_entry_id<>? ORDER BY 1,2",
                (self.home,)):
            entry, positions = self.verify(eid, quote)
            sources.append(dict(entry_id=eid, title=entry["title"], page=entry["page"],
                                quote=quote, spans=positions))
        return sources

    def supplement(self, bundle, source, changes):
        if not isinstance(changes, list) or not changes or source == self.home:
            raise ValueError("跨条补录需指定另一词条和非空 changes")
        entry = self.dictionary.get(number(source))
        if not entry or not self.pages.get(source):
            raise ValueError("先查阅对应词条正文，收到反馈后再补录")
        current = ensure_local_ids(bundle["compiled"], bundle["entry"]["full_text"])
        existing = {e["local_id"]: e for e in current["entities"]}
        raw = dict(entities=[], events=[], aliases=[], static_attestations={})
        new_ids = set()
        for change in changes:
            if not isinstance(change, dict) or change.get("index") is not None:
                raise ValueError("跨条补录只允许新增，旧证据不可覆盖")
            group, row = change.get("group"), change.get("row")
            if not isinstance(group, str) or group not in TARGETS or not isinstance(row, dict):
                raise ValueError("补录分组或内容错误")
            self.verify(source, change.get("quote"))
            self.verify(source, row.get("quote"))
            ops = row.get("atomic_ops", [])
            if not isinstance(ops, list) or not all(isinstance(op, dict) for op in ops):
                raise ValueError("操作格式无效")
            for record in (row, *ops):
                if "quote" in record:
                    self.verify(source, record["quote"])
                support = record.get("supporting_quotes", [])
                if not isinstance(support, list):
                    raise ValueError("旁证应为逐字引文列表")
                for quote in support:
                    self.verify(source, quote)
            if group == "entities":
                key = query_text(row.get("local_id"))
                if key in existing or key in new_ids:
                    raise ValueError("不得重用已有实体编号")
                new_ids.add(key)
            (raw if group in raw else raw["static_attestations"]).setdefault(group, []).append(row)

        _check_declarations(current["entities"], changes)
        # Only import explicitly referenced L identifiers. No name search for other endpoints.
        used, groups = {}, []
        for fact in admission._facts(raw, entry["full_text"]):
            fields, _, error = admission._layout(fact)
            if error:
                raise ValueError(error)
            refs = set()
            for field in fields:
                for key in admission._values(fact.data, field):
                    refs.add(key)
                    if key in existing:
                        used.setdefault(key, fact.original.get("quote") or (fact.event or {}).get("quote"))
            groups.append(refs)
        linked = set(used)
        while True:
            before = len(linked)
            for refs in groups:
                if linked & refs:
                    linked.update(refs)
            if len(linked) == before:
                break
        if not new_ids <= linked or any(not (linked & refs) for refs in groups):
            raise ValueError("每条补录事实及新增实体都须关联当前词条")
        if not used:
            raise ValueError("补录事实必须明确关联当前词条的已有 L 编号")
        declarations = [dict(local_id=k, title=existing[k]["title"], type=existing[k]["type"], quote=q)
                        for k, q in used.items()]
        blank = dict(entry=entry, compiled=dict(entities=declarations, events=[], static_attestations={}))
        revised = edit_bundle(blank, changes)
        names = [(admission.clean_name(r["title"]), r["type"]) for r in revised["compiled"]["entities"]]
        if len(names) != len(set(names)):
            raise ValueError("跨条补录含同名同类的不同主体，需复核")
        return revised, names[:len(declarations)], [(TARGETS[c["group"]], c["row"]["quote"]) for c in changes]

    def restore(self, db, supplements, materialize, by_title):
        for extra, names, required in supplements:
            with closing(materialize(extra, by_title)) as part:
                mapping = {}
                for title, kind in names:
                    def lookup(conn):
                        ids = conn.execute("SELECT id FROM Entities WHERE title=? AND type=?", (title, kind)).fetchall()
                        if len(ids) != 1:
                            raise ValueError(f"{title} 对应多个主体或不在图中，无法安全补录")
                        return ids[0][0]
                    mapping[lookup(part)] = lookup(db)
                # Synthetic declarations bind existing endpoints only. Their source
                # supports the new fact, not a fresh definition of either endpoint.
                part.executemany("DELETE FROM Citations WHERE target_table='Entities' AND target_id=?",
                                 [(key,) for key in mapping])
                for table, quote in required:
                    if not part.execute("SELECT 1 FROM Citations WHERE target_table=? AND quotation=?",
                                        (table, quote)).fetchone():
                        raise ValueError(f"{table} 未生成对应引文，拒绝补录")
                append_graph(db, part, entity_links=mapping, event_links={}, pending={},
                             entry_id=extra["entry"]["entry_id"])
        self.verify_piece(db)

    def cite(self, db, args):
        if set(args) != {"entry_id", "quote", "table", "id", "reason"}:
            raise ValueError("cite 需要 entry_id、quote、table、id、reason")
        query_text(args["reason"])
        table, target = args["table"], number(args["id"])
        if not isinstance(table, str) or table not in TABLES:
            raise ValueError("不支持的引文目标")
        eid, quote = args["entry_id"], args["quote"]
        entry, positions = self.verify(eid, quote)
        row = db.execute(f"SELECT * FROM {table} WHERE id=?", (target,)).fetchone()
        if not row:
            raise ValueError("局部引文目标不存在或已改变，拒绝错挂")
        if db.execute("""SELECT 1 FROM Citations WHERE target_table=? AND target_id=?
                         AND dict_entry_id=? AND quotation=?""", (table, target, eid, quote)).fetchone():
            raise ValueError("该目标已有此引文")
        citation = f"《宋代官制辞典》第{entry['page']}页「{entry['title']}」条"
        db.execute("""INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_spans_json)
                      VALUES(?,?,?,?,?,?)""", (table, target, eid, citation, quote,
                                                json.dumps(positions, ensure_ascii=False)))
        self.cited = True
        return dict(table=table, id=target, citation=citation, quote=quote, spans=positions)
