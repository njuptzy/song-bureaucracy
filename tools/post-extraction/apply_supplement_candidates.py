#!/usr/bin/env python3
"""把全库补抽候选（tools/post-extraction/supplement.py 的 candidates.db）写入结果库。

用法：
    python3 tools/post-extraction/apply_supplement_candidates.py \
        --candidates <candidates.db> --dictionary <辞典库> --target <结果库副本> --report-dir <报告目录>
写主库必须另加 --allow-master，并且应先在副本上试写、审过报告。

只写 section=items 且 status=candidate 的候选。写入原则：
- 只加不改：品级、任用性质、人员系统已有不同值时不覆盖，记入审阅清单；
- 不自动新建实体：主体、机构、官职在库中找不到的，记入审阅清单；
- 每条写入都带辞典逐字引文（Citations）和追溯记录（BuildRecords），引用记到引文实际所在的词条；
- 规则清理（在写库阶段统一处理，见 clean_item）：
  · 时间点：库中已有（structure_only）、原文无时间、“沿置/不置/处所”类非事件、班位位次，不建；
  · 品级：取值不像品级（如“位比皇后”）的不写，入审阅；
  · 人员系统“女官”用于内命妇（引文称内命妇或主体是妃嫔位号）的，改记“内命妇”；
  · 任用性质“职名”用于后宫内职名的，不写，入审阅；
  · 任职形态里的迁转（迁补、升迁）不写；
  · 员额整数在引文中找不到对应数字的，只保留员额原文，不写整数；
  · 冲突（conflict）候选一律不写，入审阅。
- 时间点对应：先用候选给出的已有时间点引用，再按时间写法归一匹配；原文无时间的挂首个时间点；
  有时间而库中没有的才新建时间点，新建后按标准化纪年插入时间链，不打乱已有顺序。
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(REPO / "vis" / "backend"))
from entry_writer import EntryWriter  # noqa: E402
from migrate_supplement_schema import migrate as migrate_schema  # noqa: E402
from normalize_times import normalize_time, refresh_normalized_times  # noqa: E402

MASTER = REPO / "data/database/song_bureaucracy_entries_ch1t12.db"
LABEL = {"attribute": "官职类别与品级", "staffing": "编制", "duty": "职掌", "appointment": "任职形态",
         "alias": "别称", "timepoint": "时间点"}
ATTR_COLUMN = {"grade": "attr_grade", "nature": "attr_nature", "system": "attr_system"}
NATURE_VALUES = {"寄禄官", "职事官", "差遣", "职名", "加衔", "吏职"}
SYSTEM_VALUES = {"文官", "武官", "内侍", "女官", "内命妇", "吏人", "军职", "技术官", "宗室", "僧道"}
ROLE_VALUES = {"长官", "副贰", "属官", "吏人", "兵匠"}
ALIAS_KINDS = {"简称", "省称", "全称", "旧称", "别称", "雅称", "俗称", "其他"}
CN_DIGITS = "零〇一二两三四五六七八九十百千"
NON_EVENT = re.compile(r"沿置|不置|仍置|仍为|所在地|^在|位(次|于|在)|班位|序位|次于|居于[^，。]*之(上|下|首)")
GRADE_LIKE = re.compile(r"品|流外|无品|不入品")
NEI_MING_FU_SUBJECT = re.compile(r"(妃|嫔|婕妤|美人|才人|贵人|昭仪|昭容|昭媛|修仪|修容|修媛|充仪|充容|充媛|婉仪|婉容|婉媛|内命妇)$")
TRANSFER = re.compile(r"迁补|升迁|递迁|迁为|转迁")


GENERIC_PERIOD = {"初", "前期", "中期", "后期", "末", "末年", "时", "时期", "中叶", "之初", "初年", "以后", "后", "代"}
RELATIVE_TIME = {"初", "后", "寻", "旋", "既而", "其后", "是年", "是时", "当时", "其时", "后来", "未几", "不久", "嗣后"}


def time_key(text: str | None) -> str:
    """时间写法归一：去括号注；剩余部分带年号或帝号时，才去掉开头的朝代与帝号。
    “北宋初”“南宋初”只剩“初”，不能互相匹配，所以笼统时期保留朝代。"""
    t = re.sub(r"[（(][^）)]*[）)]", "", text or "").strip()
    rest = re.sub(r"^(北宋|南宋|宋朝|宋代|宋)", "", t)
    rest = re.sub(r"(太祖|太宗|真宗|仁宗|英宗|神宗|哲宗|徽宗|钦宗|高宗|孝宗|光宗|宁宗|理宗|度宗)(朝)?", "", rest).strip()
    if not rest or rest in GENERIC_PERIOD:
        # “宋初”“宋前期”在辞典里指北宋初期，与“北宋初”“北宋前期”同指
        if re.match(r"^(宋朝|宋代|宋)", t) and rest in {"初", "前期", "初年", "之初"}:
            return "北宋" + rest
        return t or (text or "")
    return rest


def is_relative_time(text: str | None) -> bool:
    """“初”“寻”“既而”之类只相对上下文成立，不能单独定时间。"""
    return (text or "").strip() in RELATIVE_TIME


def chinese_numeral(n: int) -> set[str]:
    """整数的常见汉字写法：12→十二，20→二十，100→一百/百，2→二/两，70000→七万。"""
    digits = "零一二三四五六七八九"
    if n >= 10000:
        high, low = divmod(n, 10000)
        heads = chinese_numeral(high)
        tails = {""} if low == 0 else {("零" if low < 1000 else "") + t for t in chinese_numeral(low)}
        return {h + "万" + t for h in heads for t in tails}
    if n < 10:
        return {digits[n]} | ({"两"} if n == 2 else set())
    out, units = "", [(1000, "千"), (100, "百"), (10, "十")]
    rest, zero = n, False
    for value, unit in units:
        q, rest = divmod(rest, value)
        if q:
            out += ("零" if zero else "") + digits[q] + unit
            zero = False
        elif out:
            zero = True
    if rest:
        out += ("零" if zero else "") + digits[rest]
    forms = {out}
    if out.startswith("一十"):
        forms.add(out[1:])
    if out.startswith("一百") or out.startswith("一千"):
        forms.add(out[1:])
    return forms


def quota_in_evidence(quota: int, quotation: str) -> bool:
    """引文里有没有这个整数员额的阿拉伯数字或汉字写法。"""
    # 数字须带员额语境：后接“人员名”，或前有“额置设定各”，避免把“一级”“二十四司”当员额
    for form in {str(quota)} | chinese_numeral(quota):
        if re.search(rf"(?<![一二三四五六七八九十百千万两]){re.escape(form)}[人员名]", quotation) or re.search(rf"[额置设定各员]{re.escape(form)}(?![一二三四五六七八九十百千万])", quotation):
            return True
    return False


def event_text(item: dict) -> str:
    """补抽新建时间点的事件名：写明是什么信息，不用笼统的“某类记载”。"""
    kind, c = item.get("kind"), item.get("content") or {}
    if kind == "timepoint":
        return c.get("event") or "补抽时间点"
    if kind == "attribute":
        name = {"grade": "品级", "nature": "任用性质", "system": "人员系统"}.get(c.get("attribute"), "属性")
        return f"{name}：{c.get('value')}"
    if kind == "duty":
        return f"职掌：{(c.get('text') or '')[:40]}"
    if kind == "appointment":
        return f"任职：{(c.get('form_text') or c.get('holder') or '')[:40]}"
    if kind == "staffing":
        return f"编制：{c.get('official') or ''}{c.get('quota_text') or ''}"[:50]
    if kind == "alias":
        return f"称“{c.get('alias')}”"
    return "补抽记载"


ORG_HEAD = re.compile(r"官司名|官署名|官府名|机构|部门|案名|局名|所名|院名|司名|库名|监当|仓名|场名|务名|学名")
OFFICE_HEAD = re.compile(r"官名|职名|阶名|阶官|吏名|吏职|差遣|乐工名|宦官名|女官名|军职|将名|兵名|官称|之称|爵名|封号")


def headword_type(first_sentence: str) -> str | None:
    """按辞典词条首句定实体类型；两类都像或都不像时返回 None（留待审）。"""
    org, office = bool(ORG_HEAD.search(first_sentence)), bool(OFFICE_HEAD.search(first_sentence))
    if org and not office:
        return "机构"
    if office and not org:
        return "官职"
    return None


def clean_item(item: dict) -> tuple[str, str]:
    """返回 (处理, 原因)：处理为 write / drop / review。"""
    kind, content, action = item.get("kind"), item.get("content") or {}, item.get("action")
    quotes = "".join(ev.get("quotation", "") for ev in item.get("evidence") or [])
    if action == "conflict":
        return "review", "与库中现值冲突"
    if kind == "timepoint":
        if action == "structure_only":
            return "drop", "库中已有此时间点"
        if not item.get("raw_time") or is_relative_time(item.get("raw_time")):
            return "drop", "原文无确定时间，不建时间点"
        if NON_EVENT.search(str(content.get("event") or "")):
            return "drop", "沿置、不置、处所或班位，不是制度事件"
    if kind == "attribute":
        attr, value = content.get("attribute"), content.get("value")
        if attr not in ATTR_COLUMN or not value:
            return "drop", "属性名或取值缺失"
        if attr == "grade" and not GRADE_LIKE.search(str(value)):
            return "review", "品级取值不像品级"
        if attr == "nature" and value not in NATURE_VALUES:
            return "review", "任用性质不在规定取值"
        if attr == "system" and value not in SYSTEM_VALUES:
            return "review", "人员系统不在规定取值"
        if attr == "system" and value == "女官" and ("内命妇" in quotes or NEI_MING_FU_SUBJECT.search(str(item.get("subject") or ""))):
            # 2026-11-08 定：妃嫔等内命妇单列为“内命妇”，不与宫官女官混同
            content["value"] = "内命妇"
        if attr == "nature" and value == "职名" and "内职" in quotes:
            return "review", "后宫内职名不是贴职类职名"
    if kind == "appointment" and TRANSFER.search(str(content.get("form_text") or "")):
        return "drop", "迁转不属于任职形态"
    if kind == "staffing" and not isinstance(content.get("official"), str):
        return "review", "官职栏不是单个名称"
    return "write", ""


class Writer:
    def __init__(self, target: Path, dictionary: Path):
        self.target = target
        self.conn = sqlite3.connect(target)
        self.conn.row_factory = sqlite3.Row
        d = sqlite3.connect(dictionary)
        self.entries = {row[0]: (row[1], str(row[2] or "")) for row in d.execute("SELECT id, title, page FROM chapter1t12")}
        self.headwords = {title for title, _ in self.entries.values()}
        # 词目首句（逐字，作新建实体的依据）与页码
        self.head_first = {}
        for title, page, text, fields in d.execute("SELECT title, page, text, fields FROM chapter1t12"):
            if title in self.head_first:
                continue
            body = (text or "").strip()
            if not body:
                try:
                    body = next((str(v) for k, v in json.loads(fields or "{}").items() if not k.startswith("_") and v), "")
                except json.JSONDecodeError:
                    body = ""
            first = re.split(r"[。；]", body.strip(), maxsplit=1)[0].strip()
            self.head_first[title] = (first, str(page or ""))
        d.close()
        self.by_title = defaultdict(list)
        for row in self.conn.execute("SELECT id, title, type FROM Entities"):
            self.by_title[row["title"]].append((row["id"], row["type"]))
        self.counts = Counter()
        self.review: list[dict] = []
        self.dropped: list[dict] = []
        self.new_timepoints: set[int] = set()

    # ── 查找 ──
    def entity(self, name, type_=None, source_title=None, org_name=None):
        """名称→实体：先同名；再“机构名+官名”拼全称；再按别称表唯一反查。不自动新建。"""
        if not isinstance(name, str) or not name.strip():
            return None, "缺名称"
        name = name.strip()
        cands = self.by_title.get(name, [])
        if not cands and org_name:
            cands = self.by_title.get(org_name.strip() + name, [])
        if not cands:
            alias_ids = {r[0] for r in self.conn.execute("SELECT entity_id FROM EntityAliases WHERE alias=?", (name,))}
            if len(alias_ids) == 1:
                cands = [(alias_ids.pop(), None)]
        if type_:
            typed = [c for c in cands if c[1] == type_]
            cands = typed or cands
        if not cands:
            return None, f"库中无“{name}”" + ("（辞典有此词目）" if name in self.headwords else "")
        if len(cands) > 1 and source_title:
            linked = [c for c in cands if self.conn.execute(
                "SELECT 1 FROM BuildRecords b JOIN Timepoints t ON b.target_table='Timepoints' AND t.id=b.target_id"
                " WHERE t.entity_id=? AND b.source_entry=? LIMIT 1", (c[0], source_title)).fetchone()]
            if len(linked) == 1:
                return linked[0][0], ""
        return cands[0][0], ("" if len(cands) == 1 else f"“{name}”同名 {len(cands)} 个实体，取首个")

    def create_headword_entities(self, items) -> None:
        """候选里找不到、但名称正是辞典词目的实体，按词目新建（不含合称）。"""
        names = {}
        for item, _ in items:
            if clean_item(item)[0] != "write":
                continue
            c = item.get("content") or {}
            for name, type_ in ((item.get("subject"), None), (c.get("official"), "官职"), (c.get("org"), "机构"),
                                (c.get("superior_official"), "官职"), (c.get("concurrent_target"), "机构")):
                if isinstance(name, str) and name.strip():
                    names.setdefault(name.strip(), type_)
        conn = sqlite3.connect(self.target)
        for name in sorted(names):
            if name not in self.headwords or self.entity(name)[0]:
                continue
            first, page = self.head_first.get(name, ("", ""))
            if "、" in name or "（" in name or "(" in name or not first:
                self.counts[("新建实体", "合称或无首句，未建")] += 1
                continue
            type_ = headword_type(first) or names[name]
            if not type_:
                self.counts[("新建实体", "类型定不了，未建")] += 1
                continue
            rid = conn.execute("INSERT INTO Entities (title, type, quotation) VALUES (?,?,?)", (name, type_, first)).lastrowid
            conn.execute("INSERT INTO BuildRecords (target_table, target_id, source_entry, source_page, decision) VALUES (?,?,?,?,?)",
                         ("Entities", rid, name, page, f"补抽：库中缺此辞典词目，按词目新建为{type_}；依据首句“{first}”"))
            self.by_title[name].append((rid, type_))
            self.counts[("新建实体", f"新建{type_}")] += 1
        conn.commit()
        conn.close()

    def locate_timepoint(self, w: EntryWriter, eid: int, item: dict, why: str) -> int:
        for ref in item.get("existing_record_refs") or []:
            if ref.startswith("timepoint:"):
                tid = int(ref.split(":")[1])
                if self.conn.execute("SELECT 1 FROM Timepoints WHERE id=? AND entity_id=?", (tid, eid)).fetchone():
                    return tid
        raw = item.get("raw_time")
        if not raw or is_relative_time(raw):
            before = w.conn.execute("SELECT max(id) FROM Timepoints").fetchone()[0] or 0
            tid = w.ensure_placeholder(eid, f"补抽：原文无确定时间，挂首个时间点；{why}")
            if tid > before:  # 新建实体还没有时间点时会新建占位点，同样挂上引用
                self.cite(w, "Timepoints", tid, item, why)
            return tid
        rows = list(w.conn.execute(
            "SELECT t.id, t.time, n.year_start, n.year_end, n.time_type FROM Timepoints t"
            " LEFT JOIN NormalizedTimes n ON n.timepoint_id=t.id WHERE t.entity_id=? ORDER BY t.id", (eid,)))
        key = time_key(raw)
        for tid, time, *_ in rows:
            if time_key(time) == key:
                return tid
        norm = normalize_time(raw)
        if norm.time_type == "exact" and norm.year_start is not None:
            for tid, time, ys, ye, tt in rows:
                if tt == "exact" and (ys, ye) == (norm.year_start, norm.year_end or norm.year_start):
                    return tid
        # 先不接链，统一由 rechain 按纪年插入，避免接到孤立旧节点后面
        before = w.conn.execute("SELECT max(id) FROM Timepoints").fetchone()[0] or 0
        tid = w.timepoint(eid, raw, event_text(item), why, item["evidence"][0]["quotation"], chain="none")
        if tid > before:
            self.new_timepoints.add(tid)
            self.cite(w, "Timepoints", tid, item, why)
        return tid

    # ── 写入 ──
    def cite(self, w: EntryWriter, table: str, rid: int, item: dict, why: str):
        for ev in item["evidence"]:
            title, page = self.entries.get(ev["source_entry_id"], (w.source_entry, w.source_page))
            field = ev.get("field") or "text"
            citation = f'《宋代官制辞典》第{page}页"{title}"条' + ("" if field in ("text", "正文") else f"（{field}字段）")
            w.citation(table, rid, citation, ev["quotation"], f"补抽引用：{why}")

    def set_attr(self, w, tid, column, value, item, why):
        old = w.conn.execute(f"SELECT {column} FROM Timepoints WHERE id=?", (tid,)).fetchone()[0]
        if old == value:
            self.cite(w, "Timepoints", tid, item, why)
            return "已有相同值，追加引用"
        if old:
            self.review.append(self.row(item, "review", f"库中{column}为“{old}”，补抽为“{value}”，未覆盖"))
            return "冲突未写"
        w.conn.execute(f"UPDATE Timepoints SET {column}=? WHERE id=?", (value, tid))
        w._br("Timepoints", tid, f"补抽写入 {column}={value}：{why}")
        self.cite(w, "Timepoints", tid, item, why)
        return "写入"

    def relation(self, w, s, o, rtype, item, why, **extra):
        row = w.conn.execute("SELECT id FROM Relationships WHERE subject_id=? AND object_id=? AND relation_type=?", (s, o, rtype)).fetchone()
        if row is None and rtype in ("编制隶属", "官职上下级"):
            # 同一对实体已有这种关系（挂在别的时间点上）就补充它，不另建
            row = w.conn.execute(
                "SELECT r.id FROM Relationships r JOIN Timepoints a ON a.id=r.subject_id JOIN Timepoints b ON b.id=r.object_id"
                " WHERE r.relation_type=? AND a.entity_id=(SELECT entity_id FROM Timepoints WHERE id=?)"
                " AND b.entity_id=(SELECT entity_id FROM Timepoints WHERE id=?) ORDER BY r.id LIMIT 1", (rtype, s, o)).fetchone()
        if row:
            rid, status = row[0], "补充已有关系"
        else:
            rid = w.relationship(s, o, rtype, why, item["evidence"][0]["quotation"],
                                 staff_quota=extra.get("staff_quota"), staff_type=extra.get("staff_type"))
            status = "新建关系"
        for column in ("staff_quota", "staff_role", "quota_text", "quantity_kind"):
            value = extra.get(column)
            if value in (None, ""):
                continue
            old = w.conn.execute(f"SELECT {column} FROM Relationships WHERE id=?", (rid,)).fetchone()[0]
            if old in (None, ""):
                w.conn.execute(f"UPDATE Relationships SET {column}=? WHERE id=?", (value, rid))
                w._br("Relationships", rid, f"补抽写入 {column}={value}：{why}")
        self.cite(w, "Relationships", rid, item, why)
        return status

    def row(self, item, decision, reason, entry=None):
        return {"处理": decision, "原因": reason, "类别": LABEL.get(item.get("kind"), item.get("kind")),
                "词条": entry or "", "主体": item.get("subject"), "时间": item.get("raw_time"),
                "内容": json.dumps(item.get("content"), ensure_ascii=False),
                "引文": "｜".join(ev.get("quotation", "") for ev in item.get("evidence") or [])}

    def apply_item(self, item: dict, entry_id: int):
        main_title = self.entries.get(entry_id, ("", ""))[0]
        decision, reason = clean_item(item)
        if decision != "write":
            (self.review if decision == "review" else self.dropped).append(self.row(item, decision, reason, main_title))
            self.counts[(item["kind"], decision)] += 1
            return
        src_title, src_page = self.entries.get(item["evidence"][0]["source_entry_id"], self.entries.get(entry_id, ("", "")))
        kind, content = item["kind"], item.get("content") or {}
        why = f"补抽（{LABEL[kind]}）：依据“{item['evidence'][0]['quotation'][:60]}”"
        eid, note = self.entity(item.get("subject"), None, src_title)
        if not eid:
            self.review.append(self.row(item, "review", note, main_title)); self.counts[(kind, "review")] += 1
            return
        w = EntryWriter(str(self.target), src_title, src_page)
        w.conn.row_factory = None
        try:
            status = getattr(self, "write_" + kind)(w, eid, item, content, why)
            w.commit()
        except Exception as error:  # 单条失败不影响其他条
            w.conn.rollback(); w.conn.close(); w._done = True
            self.review.append(self.row(item, "review", f"写入出错：{error!r}", main_title))
            status = "出错"
        self.counts[(kind, status)] += 1

    def write_attribute(self, w, eid, item, content, why):
        tid = self.locate_timepoint(w, eid, item, why)
        return self.set_attr(w, tid, ATTR_COLUMN[content["attribute"]], content["value"], item, why)

    def write_alias(self, w, eid, item, content, why):
        alias = (content.get("alias") or "").strip()
        title = w.conn.execute("SELECT title FROM Entities WHERE id=?", (eid,)).fetchone()[0]
        if not alias or alias == title:
            return "与正式名相同，跳过"
        if w.conn.execute("SELECT 1 FROM EntityAliases WHERE entity_id=? AND alias=?", (eid, alias)).fetchone():
            return "已有"
        kind = content.get("alias_kind") if content.get("alias_kind") in ALIAS_KINDS else "其他"
        rid = w._insert("INSERT INTO EntityAliases (entity_id, alias, kind, period, time_role, scope, quotation) VALUES (?,?,?,?,?,?,?)",
                        (eid, alias, kind, item.get("raw_time"), content.get("time_role"), content.get("scope"), item["evidence"][0]["quotation"]),
                        "EntityAliases", why)
        self.cite(w, "EntityAliases", rid, item, why)
        return "写入"

    def write_fact(self, w, eid, item, why, fact_type, text, holder=None, held=None, ref=None):
        tid = self.locate_timepoint(w, eid, item, why)
        if w.conn.execute("SELECT 1 FROM TimepointFacts WHERE timepoint_id=? AND fact_type=? AND content=?", (tid, fact_type, text)).fetchone():
            return tid, "已有"
        rid = w._insert("INSERT INTO TimepointFacts (timepoint_id, fact_type, content, holder, held_office, ref_entity_id, raw_time, quotation)"
                        " VALUES (?,?,?,?,?,?,?,?)", (tid, fact_type, text, holder, held, ref, item.get("raw_time"), item["evidence"][0]["quotation"]),
                        "TimepointFacts", why)
        self.cite(w, "TimepointFacts", rid, item, why)
        return tid, "写入"

    def write_duty(self, w, eid, item, content, why):
        target = None
        if content.get("concurrent_target"):
            target, _ = self.entity(content["concurrent_target"], "机构")
            if target == eid:
                target = None
        tid, status = self.write_fact(w, eid, item, why, "duty", content.get("text") or "", ref=target)
        if target:
            first = w.ensure_placeholder(target, f"补抽兼管关系的承载节点：{why}")
            status += "；兼管" + self.relation(w, tid, first, "兼管", item, why)
        return status

    def write_appointment(self, w, eid, item, content, why):
        held = content.get("held_office")
        held = json.dumps(held, ensure_ascii=False) if isinstance(held, list) else held
        holder = content.get("holder")
        holder = json.dumps(holder, ensure_ascii=False) if isinstance(holder, list) else holder
        ref, _ = self.entity(holder) if isinstance(holder, str) else (None, "")
        return self.write_fact(w, eid, item, why, "appointment", content.get("form_text") or holder or "", holder=holder, held=held, ref=ref)[1]

    def write_staffing(self, w, eid, item, content, why):
        quotes = "".join(ev.get("quotation", "") for ev in item["evidence"])
        official, note = self.entity(content.get("official"), "官职", org_name=content.get("org"))
        if not official:
            self.review.append(self.row(item, "review", f"编制官职：{note}")); return "官职不在库中"
        quota = content.get("quota") if isinstance(content.get("quota"), int) and not isinstance(content.get("quota"), bool) else None
        if quota is not None and not quota_in_evidence(quota, quotes):
            quota = None
        role = content.get("staff_role") if content.get("staff_role") in ROLE_VALUES else None
        extra = {"staff_quota": quota, "staff_role": role, "quota_text": content.get("quota_text"), "quantity_kind": content.get("quantity_kind")}
        otp = self.locate_timepoint(w, official, item, why)
        out = []
        if content.get("org"):
            org, onote = self.entity(content["org"], "机构")
            if org and org != official:
                out.append("编制" + self.relation(w, self.locate_timepoint(w, org, item, why), otp, "编制隶属", item, why, **extra))
            elif not org:
                self.review.append(self.row(item, "review", f"编制机构：{onote}"))
        if not content.get("org") and not content.get("superior_official"):
            orgs = {r[0] for r in w.conn.execute(
                "SELECT a.entity_id FROM Relationships r JOIN Timepoints a ON a.id=r.subject_id JOIN Timepoints b ON b.id=r.object_id"
                " WHERE r.relation_type='编制隶属' AND b.entity_id=?", (official,))}
            if len(orgs) == 1:
                org = orgs.pop()
                out.append("编制（沿用唯一所属机构）" + self.relation(w, self.locate_timepoint(w, org, item, why), otp, "编制隶属", item, why, **extra))
        if content.get("superior_official"):
            sup, snote = self.entity(content["superior_official"], "官职")
            if sup and sup != official:
                out.append("官职上下级" + self.relation(w, self.locate_timepoint(w, sup, item, why), otp, "官职上下级", item, why,
                                                    staff_quota=quota, staff_role=role, quota_text=content.get("quota_text")))
            elif not sup:
                self.review.append(self.row(item, "review", f"上级官职：{snote}"))
        return "；".join(out) or "无可挂的机构或上级"

    def write_timepoint(self, w, eid, item, content, why):
        before = len(self.new_timepoints)
        tid = self.locate_timepoint(w, eid, item, why)
        if len(self.new_timepoints) == before:
            self.cite(w, "Timepoints", tid, item, why)
            return "时间点已有，追加引用"
        return "新建时间点"

    # ── 收尾 ──
    def rechain(self):
        """新建的时间点按标准化纪年插回所属实体的时间链；已有节点的相对顺序不变。"""
        refresh_normalized_times(self.target)
        conn = sqlite3.connect(self.target)
        sort = dict(conn.execute("SELECT timepoint_id, sort_order FROM NormalizedTimes"))
        owners = defaultdict(list)
        for tid in self.new_timepoints:
            row = conn.execute("SELECT entity_id FROM Timepoints WHERE id=?", (tid,)).fetchone()
            if row:
                owners[row[0]].append(tid)
        moved = 0
        for eid, new_ids in owners.items():
            rows = {r[0]: (r[1], r[2]) for r in conn.execute("SELECT id, prev_id, succ_id FROM Timepoints WHERE entity_id=?", (eid,))}
            def walk(start):
                out, seen = [], set()
                while start is not None and start not in seen and start in rows:
                    seen.add(start)
                    if start not in new_ids:
                        out.append(start)
                    start = rows[start][1]
                return out
            # 可能同时有主链和孤立旧节点：取最长的一条作为主链
            heads = [t for t, (p, _) in rows.items() if p is None and t not in new_ids]
            chain = max((walk(h) for h in heads), key=len, default=[])
            # 原本就断开、链头走不到的旧节点保持原样，不顺带改动
            for tid in sorted(new_ids, key=lambda t: (sort.get(t) is None, sort.get(t) or 0)):
                key = sort.get(tid)
                pos = len(chain)
                if key is not None:
                    pos = next((i for i, t in enumerate(chain) if sort.get(t) is not None and sort[t] > key), len(chain))
                chain.insert(pos, tid)
            for i, tid in enumerate(chain):
                prev_id = chain[i - 1] if i else None
                succ_id = chain[i + 1] if i + 1 < len(chain) else None
                if rows.get(tid) != (prev_id, succ_id):
                    conn.execute("UPDATE Timepoints SET prev_id=?, succ_id=? WHERE id=?", (prev_id, succ_id, tid))
                    moved += 1
        conn.commit()
        conn.close()
        self.counts[("收尾", "时间链调整节点")] = moved


def load_candidates(path: Path):
    conn = sqlite3.connect(path)
    rows = conn.execute("""SELECT c.payload, r.entry_id FROM Candidates c JOIN Requests r ON r.request_hash=c.request_hash
        WHERE c.section='items' AND c.status='candidate' ORDER BY r.entry_id, c.request_hash, c.item_index""").fetchall()
    conn.close()
    return [(json.loads(p), e) for p, e in rows]


def write_report(writer: Writer, report_dir: Path):
    report_dir.mkdir(parents=True, exist_ok=True)
    summary = defaultdict(dict)
    for (kind, status), n in sorted(writer.counts.items()):
        summary[LABEL.get(kind, kind)][status] = n
    (report_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    try:
        import openpyxl
        from openpyxl.styles import Alignment, Font, PatternFill
    except ImportError:
        (report_dir / "review.json").write_text(json.dumps(writer.review, ensure_ascii=False, indent=1), encoding="utf-8")
        return summary
    wb = openpyxl.Workbook()
    ws = wb.active; ws.title = "汇总"
    ws.append(["类别", "处理结果", "条数"])
    for kind, items in summary.items():
        for status, n in items.items():
            ws.append([kind, status, n])
    for name, rows in (("待审", writer.review), ("规则剔除", writer.dropped)):
        sheet = wb.create_sheet(name)
        headers = ["处理", "原因", "类别", "词条", "主体", "时间", "内容", "引文"]
        sheet.append(headers)
        for r in rows:
            sheet.append([r.get(h) for h in headers])
        for col, width in zip("ABCDEFGH", (6, 30, 12, 18, 18, 14, 50, 60)):
            sheet.column_dimensions[col].width = width
    for sheet in wb.worksheets:
        for c in sheet[1]:
            c.font = Font(name="Arial", bold=True, color="FFFFFF"); c.fill = PatternFill("solid", fgColor="756156")
        for row in sheet.iter_rows(min_row=2):
            for c in row:
                c.font = Font(name="Arial"); c.alignment = Alignment(wrap_text=True, vertical="top")
        sheet.freeze_panes = "A2"
    wb.save(report_dir / "补抽写库审阅清单.xlsx")
    return summary


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--candidates", required=True, type=Path)
    ap.add_argument("--dictionary", required=True, type=Path)
    ap.add_argument("--target", required=True, type=Path)
    ap.add_argument("--report-dir", required=True, type=Path)
    ap.add_argument("--allow-master", action="store_true", help="允许写入唯一主库")
    ap.add_argument("--limit-entries", type=int, default=None, help="只写前 N 个词条（调试用）")
    a = ap.parse_args()
    if a.target.resolve() == MASTER.resolve() and not a.allow_master:
        raise SystemExit("目标是主库：请先在副本上试写；确需写主库时加 --allow-master")
    conn = sqlite3.connect(a.target)
    conn.execute("BEGIN IMMEDIATE"); report = migrate_schema(conn); conn.commit(); conn.close()
    print("结构迁移：", report)
    writer = Writer(a.target, a.dictionary)
    items = load_candidates(a.candidates)
    if a.limit_entries:
        keep = sorted({e for _, e in items})[: a.limit_entries]
        items = [(d, e) for d, e in items if e in set(keep)]
    # 先写别称（后面按名称找实体时可用），再按词目补建缺失实体，最后写其余候选
    aliases = [pair for pair in items if pair[0].get("kind") == "alias"]
    others = [pair for pair in items if pair[0].get("kind") != "alias"]
    for item, entry_id in aliases:
        writer.apply_item(item, entry_id)
    writer.create_headword_entities(others)
    for i, (item, entry_id) in enumerate(others, 1):
        writer.apply_item(item, entry_id)
        if i % 4000 == 0:
            print(f"已处理 {i}/{len(others)}", flush=True)
    writer.rechain()
    import timeline_contract
    conn = sqlite3.connect(a.target)
    timeline_contract.migrate(conn); conn.commit(); conn.close()
    summary = write_report(writer, a.report_dir)
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    print("待审", len(writer.review), "规则剔除", len(writer.dropped))


if __name__ == "__main__":
    main()
