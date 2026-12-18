"""V1 工具接口，直接读写当前时序图。每次运行独占一个新库。"""
from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from extraction_agent.graph.citation_spans import spans
from extraction_agent.graph.contract import hard_errors, relation_endpoint_error
from extraction_agent.graph.schema import normalize_time, parse_quota
from extraction_agent.v2_clean.schema_v2 import init_v2_db


class Database:
    def __init__(self, dict_db_path, dict_table, entry_db_path):
        if not re.fullmatch(r"[a-zA-Z_]\w*", dict_table):
            raise ValueError("无效辞典表名")
        self.dict_table = dict_table
        uri = Path(dict_db_path).resolve().as_uri() + "?mode=ro"
        self._dictionary = sqlite3.connect(uri, uri=True)
        self._dictionary.row_factory = sqlite3.Row
        try:
            self.conn = init_v2_db(Path(entry_db_path), pipeline_version="V1.4")
        except BaseException:
            self._dictionary.close()
            raise
        self.conn.row_factory = sqlite3.Row
        self._depth = 0
        self._citation = None
        self._sources = {}
        # V1 工具使用的插入顺序和判断标签仅供本次会话回读，不增加表或列。
        self._points = {}
        self._relations = {}
        self._event_types = {}
        self._subtypes = {}

    def close(self):
        self.conn.close()
        self._dictionary.close()

    @contextmanager
    def entry_transaction(self, *, citation=None):
        """嵌套工具各自可回滚，最外层词条提交前一次性同步事件。"""
        from .events import finalize_entry

        savepoint = f"v14_{self._depth}"
        snapshot = {k: v.copy() for k, v in vars(self).items() if isinstance(v, dict)}
        self.conn.execute(f"SAVEPOINT {savepoint}")
        previous = self._citation
        self._citation = citation or previous
        self._depth += 1
        try:
            yield
            if self._depth == 1:
                finalize_entry(self.conn, self._event_types, self._subtypes)
                errors = {k: v for k, v in hard_errors(self.conn).items() if v}
                if errors:
                    raise ValueError(f"词条写入未通过检查 {errors}")
                self._event_types.clear()
                self._subtypes.clear()
                self._sources.clear()
            self.conn.execute(f"RELEASE {savepoint}")
        except BaseException:
            self.conn.execute(f"ROLLBACK TO {savepoint}")
            self.conn.execute(f"RELEASE {savepoint}")
            vars(self).update(snapshot)
            raise
        finally:
            self._citation = previous
            self._depth -= 1

    def get_dictionary_index(self):
        return [f"{title}-{page}" for title, page in self._dictionary.execute(
            f"SELECT title,page FROM {self.dict_table} ORDER BY id")]

    def _load(self, row):
        entry = dict(row)
        entry.update(id=str(row["id"]), fields=json.loads(row["fields"] or "{}"))
        self._sources[int(entry["id"])] = entry
        return entry

    def start_entry(self, entry_id):
        row = self._dictionary.execute(
            f"SELECT id,title,page,catalog,text,fields FROM {self.dict_table} WHERE id=?",
            (entry_id,)).fetchone()
        if row is None:
            raise ValueError(f"辞典中没有编号 {entry_id}")
        self._sources.clear()
        return self._load(row)

    def search_dictionary(self, title, page):
        rows = self._dictionary.execute(
            f"SELECT id,title,page,catalog,text,fields FROM {self.dict_table} WHERE title=? AND page=?",
            (title, str(page))).fetchall()
        if len(rows) != 1:
            return {"error": f"未找到唯一《辞典》条目 {title}-{page}"}
        return self._load(rows[0])

    def _source(self, quote, citation):
        citation = citation or self._citation
        if not isinstance(quote, str) or not quote.strip():
            raise ValueError("请提供逐字原文 quotation")
        matches = []
        for eid, entry in self._sources.items():
            text = (entry["text"] or "").strip()
            parts = [(text, 0)] if text else []
            for k, v in entry["fields"].items():
                if not k.startswith("_") and isinstance(v, str) and v.strip():
                    parts.append((f"[{k}] {v.strip()}", len(k) + 3))
            # Labels and metadata are not dictionary evidence; offsets refer to the
            # same section-prefixed full_text as the graph's source locator.
            positions = []
            offset = 0
            for part, prefix in parts:
                for pos in spans(part, quote):
                    if pos["start"] >= prefix:
                        positions.append(dict(pos, start=offset + pos["start"], end=offset + pos["end"]))
                offset += len(part) + 1
            if positions:
                matches.append((eid, entry, positions))
        if len(matches) > 1 and citation:
            matches = [m for m in matches if m[1]["title"] in citation
                       and re.search(rf"(?<!\d){re.escape(str(m[1]['page']))}(?!\d)", citation)]
        if len(matches) != 1:
            for entry in self._sources.values():
                for name, value in entry["fields"].items():
                    if isinstance(value, str) and quote.startswith((name, f"[{name}]")) and not name.startswith("_"):
                        raise ValueError(f"字段名与分隔符不是引文。请从「{name}」字段正文逐字引用：{value[:160]}")
            raise ValueError("引文未在已读词条中唯一定位，请核对原文、词条和页码")
        return matches[0]

    def insert_citation(self, target_table, target_id, citation=None, quotation=None,
                        note=None, conflict_flag=False):
        if target_table not in {"Entities", "Timepoints", "Relationships", "EntityAliases", "DutyAssignments"}:
            raise ValueError("无效引文目标")
        if not self.conn.execute(f"SELECT 1 FROM {target_table} WHERE id=?", (target_id,)).fetchone():
            raise ValueError("引文目标不存在")
        eid, entry, positions = self._source(quotation, citation)
        label = f"《宋代官制辞典》{entry['page']}页“{entry['title']}”词条“{positions[0]['field']}”标签"
        row = self.conn.execute(
            "SELECT id FROM Citations WHERE target_table=? AND target_id=? AND dict_entry_id=? AND quotation=?",
            (target_table, target_id, eid, quotation)).fetchone()
        if row:
            cid = row[0]
        else:
            cid = self.conn.execute(
                """INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_spans_json)
                   VALUES(?,?,?,?,?,?)""",
                (target_table, target_id, eid, label, quotation, json.dumps(positions, ensure_ascii=False))).lastrowid
        if conflict_flag:
            field = {"Timepoints": "timepoint_id", "Relationships": "relation_id"}[target_table]
            self.conn.execute(
                f"""INSERT INTO DataConflicts({field},conflict_type,summary,sources_json)
                    VALUES(?,'fact_conflict',?,?)""",
                (target_id, note or "引文有异，保留待核", json.dumps([{"citation_id": cid, "dict_entry_id": eid}])))
        return cid

    def get_citations_by_target(self, table, target_id):
        return [dict(r) for r in self.conn.execute(
            """SELECT c.*,d.summary AS note,d.id IS NOT NULL AS conflict_flag FROM Citations c
               LEFT JOIN DataConflicts d ON json_extract(d.sources_json,'$[0].citation_id')=c.id
               WHERE c.target_table=? AND c.target_id=? ORDER BY c.id""", (table, target_id))]

    def get_entities_index(self):
        return self.get_entities_index_filtered(None)

    def get_entities_index_filtered(self, ids):
        selected = None if ids is None else set(ids)
        return [f"ID={i} | title={title} | type={kind}" for i, title, kind in
                self.conn.execute("SELECT id,title,type FROM Entities ORDER BY id")
                if selected is None or i in selected]

    def get_entities_id_by_title_pattern(self, pattern, limit=8):
        return [r[0] for r in self.conn.execute(
            """SELECT DISTINCT e.id FROM Entities e LEFT JOIN EntityAliases a ON a.entity_id=e.id
               WHERE instr(e.title,?) OR instr(a.alias,?) ORDER BY e.title=? DESC,e.id LIMIT ?""",
            (pattern, pattern, pattern, limit))]

    def get_entity_by_id(self, entity_id):
        row = self.conn.execute("SELECT * FROM Entities WHERE id=?", (entity_id,)).fetchone()
        return dict(row) if row else None

    def get_entity_by_title(self, title):
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM Entities WHERE title=? ORDER BY id", (title,))]

    def insert_entity(self, title, type=None, quotation=None):
        eid = self._source(quotation, None)[0]
        key = self.conn.execute(
            "INSERT INTO Entities(title,type,source_entry_id) VALUES(?,?,?)", (title, type, eid)).lastrowid
        self.conn.execute("UPDATE Entities SET canonical_entity_id=id WHERE id=?", (key,))
        if quotation:
            self.insert_citation("Entities", key, quotation=quotation)
        return key

    def insert_timepoint(self, entity_id, time=None, event=None, **kwargs):
        key = self.conn.execute(
            """INSERT INTO Timepoints(entity_id,raw_time,summary,lifecycle_effect)
               VALUES(?,'原文未载','占位','ignore')""", (entity_id,)).lastrowid
        self._points[key] = dict(prev_id=None, succ_id=None, event_type=None, attr_officer_type=None)
        self._event_types[key] = None
        self.update_timepoint(key, time=time, event=event, **kwargs)
        return key

    def update_timepoint(self, timepoint_id, time=None, event=None, prev_id=None, succ_id=None,
                         attr_category=None, attr_officer_type=None, attr_grade=None,
                         attr_nature=None, attr_system=None, event_type=None,
                         lifecycle_effect=None, quotation=None):
        key = int(timepoint_id)
        extra = self._points[key].copy()
        if prev_id is not None:
            extra["prev_id"] = prev_id
        if succ_id is not None:
            extra["succ_id"] = succ_id
        if event_type is not None:
            extra["event_type"] = self._event_types[key] = event_type
        if attr_officer_type:
            extra["attr_officer_type"] = attr_officer_type
        self._points[key] = extra
        if time is not None:
            time = "原文未载" if time == "未知" else time
            n = normalize_time(time)
            self.conn.execute(
                """INSERT OR REPLACE INTO NormalizedTimes(
                    timepoint_id,time_type,year_start,year_end,month,day,is_leap_month,
                    end_month,end_day,end_is_leap_month,sort_order,parse_note)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (key, n.time_type, n.year_start, n.year_end, n.month, n.day, bool(n.is_leap_month),
                 n.end_month, n.end_day, bool(n.end_is_leap_month), n.sort_order, n.parse_note))
        if event and event != "占位" and lifecycle_effect is None:
            lifecycle_effect = "preserve"
        if attr_category:
            self.conn.execute(
                "UPDATE Entities SET inst_category=? WHERE id=(SELECT entity_id FROM Timepoints WHERE id=?)",
                (attr_category, key))
        self.conn.execute(
            """UPDATE Timepoints SET raw_time=coalesce(?,raw_time),summary=coalesce(?,summary),
               lifecycle_effect=coalesce(?,lifecycle_effect),office_role=coalesce(?,office_role),
               personnel_track=coalesce(?,personnel_track),grade=coalesce(?,grade),
               appointment_note=coalesce(?,appointment_note) WHERE id=?""",
            (time, event, lifecycle_effect, attr_nature, attr_system, attr_grade, attr_officer_type, key))
        if quotation:
            self.insert_citation("Timepoints", key, quotation=quotation)
        return True

    def get_timepoint_by_id(self, timepoint_id):
        row = self.conn.execute(
            """SELECT t.id,t.entity_id,t.raw_time AS time,t.summary AS event,t.lifecycle_effect,
               t.office_role AS attr_nature,t.personnel_track AS attr_system,t.grade AS attr_grade,
               e.inst_category AS attr_category FROM Timepoints t JOIN Entities e ON t.entity_id=e.id
               WHERE t.id=?""", (timepoint_id,)).fetchone()
        if row is None:
            return None
        item = dict(row, **self._points[row["id"]])
        if item["event"] == "占位":
            item["time"] = "未知"
        return item

    def get_timepoints_by_entity_id(self, entity_id):
        return [self.get_timepoint_by_id(r[0]) for r in self.conn.execute(
            "SELECT id FROM Timepoints WHERE entity_id=? ORDER BY id", (entity_id,))]

    def get_relationship_by_id(self, relationship_id):
        row = self.conn.execute(
            """SELECT id,subject_tp_id AS subject_id,object_tp_id AS object_id,
               relation_type,staff_role,quota_text FROM Relationships WHERE id=?""",
            (relationship_id,)).fetchone()
        return dict(row, **self._relations[row["id"]]) if row else None

    def get_relationships_by_timepoint_id(self, timepoint_id):
        return [self.get_relationship_by_id(r[0]) for r in self.conn.execute(
            "SELECT id FROM Relationships WHERE subject_tp_id=? OR object_tp_id=? ORDER BY id",
            (timepoint_id, timepoint_id))]

    def find_relationship(self, subject_id, object_id, relation_type, staff_quota=None, staff_type=None,
                          staff_role=None, quota_text=None, relation_subtype=None, quotation=None):
        for row in self.conn.execute(
                """SELECT id FROM Relationships WHERE subject_tp_id=? AND object_tp_id=?
                   AND relation_type=? AND staff_role IS ? AND quota_text IS ?""",
                (subject_id, object_id, relation_type, staff_role, quota_text)):
            item = self.get_relationship_by_id(row[0])
            if (item["relation_subtype"], item["staff_quota"], item["staff_type"]) == (
                    relation_subtype, staff_quota, staff_type):
                return item
        return None

    def insert_relationship(self, subject_id, object_id, relation_type, staff_quota=None, staff_type=None,
                            staff_role=None, quota_text=None, relation_subtype=None, quotation=None):
        if not quotation:
            raise ValueError("关系必须有自己的逐字引文")
        old = self.find_relationship(subject_id, object_id, relation_type, staff_quota, staff_type,
                                     staff_role, quota_text, relation_subtype)
        if old:
            return old["id"]
        ends = [self.get_entity_by_id(self.get_timepoint_by_id(key)["entity_id"])
                for key in (subject_id, object_id)]
        error = relation_endpoint_error(relation_type, ends[0]["type"], ends[1]["type"],
                                        same_entity=ends[0]["id"] == ends[1]["id"])
        if error:
            raise ValueError(error)
        low = high = scope = None
        if relation_type == "编制隶属":
            low, high, scope = parse_quota(quota_text if quota_text else
                                           str(staff_quota) if staff_quota is not None else None)
        action = "evolve" if relation_type == "前后演变" else "attest"
        if relation_subtype in {"attach", "detach", "assign", "revoke"}:
            expected = ({"上下级机构", "兼管"} if relation_subtype in {"attach", "detach"}
                        else {"编制隶属", "官职兼任"})
            if relation_type not in expected:
                raise ValueError("关系动作与关系类型不匹配")
            action = relation_subtype
        if action != "attest":
            points = [self.get_timepoint_by_id(i) for i in (subject_id, object_id)]
            if points[0]["time"] != points[1]["time"]:
                raise ValueError("动态关系须使用同一变动纪年的两端时间点，请核对原文后另建对应时间点")
            events = self.conn.execute("""
                WITH RECURSIVE connected(id) AS (
                    VALUES (?), (?)
                    UNION
                    SELECT CASE WHEN r.subject_tp_id=c.id THEN r.object_tp_id ELSE r.subject_tp_id END
                    FROM connected c JOIN Relationships r ON c.id IN (r.subject_tp_id,r.object_tp_id)
                    WHERE r.edge_action <> 'attest' AND r.event_id IS NULL
                )
                SELECT DISTINCT event_id FROM Timepoints JOIN connected USING(id)
                WHERE event_id IS NOT NULL""", (subject_id, object_id)).fetchall()
            if len(events) > 1:
                raise ValueError("两端已归入不同事件，请按原文用 create_timepoint 为本次变动另建对应端点后再连接")
        key = self.conn.execute(
            """INSERT INTO Relationships(subject_tp_id,object_tp_id,relation_type,edge_action,
               staff_role,quota_min,quota_max,quota_text,quota_scope) VALUES(?,?,?,?,?,?,?,?,?)""",
            (subject_id, object_id, relation_type, action, staff_role, low, high, quota_text, scope)).lastrowid
        self._relations[key] = dict(staff_type=staff_type, staff_quota=staff_quota,
                                    relation_subtype=relation_subtype)
        self._subtypes[key] = relation_subtype
        return key

    def get_aliases_by_entity_id(self, entity_id):
        return [dict(row) for row in self.conn.execute(
            "SELECT id,alias,kind AS alias_kind,period FROM EntityAliases WHERE entity_id=?", (entity_id,))]

    def create_fact(self, entity_id, fact_type, content, quotation, timepoint_id=None, context_org=None,
                    raw_time=None, citation=None, note=None, **_):
        if timepoint_id is not None:
            tp = self.get_timepoint_by_id(timepoint_id)
            if not tp or tp["entity_id"] != int(entity_id):
                raise ValueError("事实时间点不属于指定实体")
        if fact_type == "duty":
            scope = f"entity:{entity_id}"
            self.conn.execute(
                """INSERT INTO Duties(canonical_name,identity_scope) SELECT ?,? WHERE NOT EXISTS
                   (SELECT 1 FROM Duties WHERE canonical_name=? AND identity_scope=?)""",
                (content, scope, content, scope))
            duty = self.conn.execute("SELECT id FROM Duties WHERE canonical_name=? AND identity_scope=?",
                                     (content, scope)).fetchone()[0]
            qualifier = "，".join(filter(None, (raw_time, context_org, note))) or None
            old = self.conn.execute(
                """SELECT id FROM DutyAssignments WHERE duty_id=? AND entity_id=? AND timepoint_id IS ?
                   AND scope_note IS ?""", (duty, entity_id, timepoint_id, qualifier)).fetchone()
            key = old[0] if old else self.conn.execute(
                """INSERT INTO DutyAssignments(duty_id,entity_id,timepoint_id,action,scope_note)
                   VALUES(?,?,?,'attest',?)""", (duty, entity_id, timepoint_id, qualifier)).lastrowid
            self.insert_citation("DutyAssignments", key, citation, quotation)
            return key
        if fact_type not in {"appointment", "staffing_total"}:
            raise ValueError("无效的补充事实类型")
        label = "任职" if fact_type == "appointment" else "总员额"
        summary = label + "：" + "，".join(filter(None, (context_org, content)))
        time = raw_time or (tp["time"] if timepoint_id is not None else "原文未载")
        old = self.conn.execute(
            "SELECT id FROM Timepoints WHERE entity_id=? AND raw_time=? AND summary=?",
            (entity_id, time, summary)).fetchone()
        key = old[0] if old else self.insert_timepoint(entity_id, time, summary, lifecycle_effect="preserve")
        if fact_type == "appointment":
            self.conn.execute("UPDATE Timepoints SET appointment_note=? WHERE id=?", (content, key))
        self.insert_citation("Timepoints", key, citation, quotation, note)
        return key

    def get_facts_by_entity_id(self, entity_id):
        return [dict(row) for row in self.conn.execute(
            """SELECT a.id,a.timepoint_id,'duty' AS fact_type,d.canonical_name AS content,a.scope_note
               FROM DutyAssignments a JOIN Duties d ON a.duty_id=d.id WHERE a.entity_id=?""", (entity_id,))]
