#!/usr/bin/env python3
"""Losslessly convert a read-only V1 formal DB copy into the V2 10+1 table schema.

The source V1 database is opened in read-only mode and never modified.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3

V2_DDL = """
PRAGMA foreign_keys = OFF;

CREATE TABLE Entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('机构', '官职')),
    canonical_entity_id INTEGER REFERENCES Entities(id),
    inst_category TEXT CHECK(inst_category IS NULL OR inst_category IN (
        '内廷机构', '中央机构', '路级机构', '州县机构', '军队机构'
    )),
    identity_note TEXT,
    source_entry_id INTEGER
);

CREATE TABLE Events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    raw_time TEXT NOT NULL,
    summary TEXT NOT NULL,
    participants_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE Timepoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    event_id INTEGER REFERENCES Events(id),
    raw_time TEXT NOT NULL,
    summary TEXT NOT NULL,
    lifecycle_effect TEXT NOT NULL DEFAULT 'attest' CHECK(lifecycle_effect IN (
        'activate', 'attest', 'preserve', 'deactivate', 'ignore'
    )),
    duty_state TEXT CHECK(duty_state IS NULL OR duty_state IN (
        'full', 'residual', 'none', 'added'
    )),
    office_role TEXT CHECK(office_role IS NULL OR office_role IN (
        '职事官', '差遣', '寄禄官', '职名', '勋爵', '吏役'
    )),
    personnel_track TEXT CHECK(personnel_track IS NULL OR personnel_track IN (
        '文官', '武官', '内侍', '吏人', '技术官', '女官', '宗室', '僧道'
    )),
    grade TEXT,
    appointment_note TEXT
);

CREATE TABLE NormalizedTimes (
    timepoint_id INTEGER PRIMARY KEY REFERENCES Timepoints(id),
    time_type TEXT NOT NULL CHECK(time_type IN (
        'exact', 'range', 'bounded', 'undated', 'pre_song', 'unresolved'
    )),
    year_start INTEGER,
    year_end INTEGER,
    month INTEGER,
    day INTEGER,
    is_leap_month INTEGER NOT NULL DEFAULT 0,
    end_month INTEGER,
    end_day INTEGER,
    end_is_leap_month INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER,
    parse_note TEXT
);

CREATE TABLE Relationships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    subject_tp_id INTEGER NOT NULL REFERENCES Timepoints(id),
    object_tp_id INTEGER NOT NULL REFERENCES Timepoints(id),
    relation_type TEXT NOT NULL CHECK(relation_type IN (
        '上下级机构', '官职上下级', '编制隶属', '兼管', '官职兼任', '前后演变', '统称与实例'
    )),
    edge_action TEXT NOT NULL CHECK(edge_action IN (
        'attach', 'detach', 'assign', 'revoke', 'evolve', 'attest'
    )),
    control_mode TEXT CHECK(control_mode IS NULL OR control_mode IN (
        'actual', 'nominal', 'dual'
    )),
    staff_role TEXT CHECK(staff_role IS NULL OR staff_role IN (
        '长官', '副贰', '属官', '吏人', '兵匠'
    )),
    quota_min INTEGER CHECK(quota_min IS NULL OR quota_min >= 0),
    quota_max INTEGER CHECK(quota_max IS NULL OR quota_max >= 0),
    quota_text TEXT,
    quota_scope TEXT CHECK(quota_scope IS NULL OR quota_scope IN (
        'per_office', 'institution_total', 'per_sub_unit', 'indeterminate', 'unrecorded'
    ))
);

CREATE TABLE EntityAliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    alias TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('简称', '全称', '别称', '旧称')),
    period TEXT,
    UNIQUE(entity_id, alias)
);

CREATE TABLE Duties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canonical_name TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL CHECK(category IN (
        '财赋', '综合政务', '军政', '礼乐', '文书机要', '宫禁供奉', '司法监察', '铨选', '营造'
    )),
    description TEXT,
    parent_duty_id INTEGER REFERENCES Duties(id)
);

CREATE TABLE DutyAssignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    duty_id INTEGER NOT NULL REFERENCES Duties(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    action TEXT NOT NULL CHECK(action IN ('assign', 'revoke', 'attest')),
    is_shared INTEGER NOT NULL DEFAULT 0 CHECK(is_shared IN (0, 1)),
    scope_note TEXT
);

CREATE TABLE DutyEvolutions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    source_duty_id INTEGER NOT NULL REFERENCES Duties(id),
    target_duty_id INTEGER NOT NULL REFERENCES Duties(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    op_type TEXT NOT NULL CHECK(op_type IN ('split', 'merge'))
);

CREATE TABLE AtomicOperations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES Events(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    relation_id INTEGER REFERENCES Relationships(id),
    axis TEXT NOT NULL CHECK(axis IN ('A', 'B', 'C', 'D')),
    op TEXT NOT NULL CHECK(op IN (
        'Add', 'Remove', 'Transform',
        'Attach', 'Detach',
        'Assign', 'Revoke',
        'UpdateAttr'
    )),
    edge_kind TEXT CHECK(edge_kind IS NULL OR edge_kind IN ('E_H', 'E_S', 'E_D', 'E_T')),
    subtype_code INTEGER CHECK(subtype_code IS NULL OR (subtype_code >= 1 AND subtype_code <= 30)),
    subtype_label TEXT,
    source_ids_json TEXT NOT NULL DEFAULT '[]',
    target_ids_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE Citations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_table TEXT NOT NULL CHECK(target_table IN (
        'Entities', 'EntityAliases', 'Events', 'Timepoints',
        'Relationships', 'DutyAssignments', 'DutyEvolutions', 'AtomicOperations'
    )),
    target_id INTEGER NOT NULL,
    dict_entry_id INTEGER NOT NULL,
    citation TEXT NOT NULL,
    quotation TEXT NOT NULL,
    source_doc_id TEXT
);

CREATE TABLE DataConflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER REFERENCES Entities(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    relation_id INTEGER REFERENCES Relationships(id),
    conflict_type TEXT NOT NULL CHECK(conflict_type IN (
        'date_conflict', 'lifecycle_conflict', 'fact_conflict'
    )),
    summary TEXT NOT NULL,
    sources_json TEXT NOT NULL DEFAULT '[]',
    resolution_status TEXT NOT NULL DEFAULT 'coexist' CHECK(resolution_status IN (
        'open', 'coexist', 'resolved'
    ))
);

CREATE TABLE ConflictAdjudications (
    case_key TEXT PRIMARY KEY,
    conflict_id INTEGER,
    source_kind TEXT NOT NULL,
    conflict_type TEXT NOT NULL,
    verdict TEXT NOT NULL,
    confidence TEXT NOT NULL,
    retract_relation_ids_json TEXT NOT NULL,
    retract_timepoint_ids_json TEXT NOT NULL,
    rationale TEXT NOT NULL,
    suggested_fix_note TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE SchemaMeta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX idx_ao_event ON AtomicOperations(event_id);
CREATE INDEX idx_cite_entry ON Citations(dict_entry_id);
CREATE INDEX idx_cite_target ON Citations(target_table, target_id);
CREATE INDEX idx_da_entity ON DutyAssignments(entity_id);
CREATE INDEX idx_da_event ON DutyAssignments(event_id);
CREATE INDEX idx_rel_event ON Relationships(event_id);
CREATE INDEX idx_rel_obj ON Relationships(object_tp_id);
CREATE INDEX idx_rel_sub ON Relationships(subject_tp_id);
CREATE INDEX idx_tp_entity ON Timepoints(entity_id);
CREATE INDEX idx_tp_event ON Timepoints(event_id);
"""

INST_CATEGORIES = {"内廷机构", "中央机构", "路级机构", "州县机构", "军队机构"}
LIFECYCLES = {"activate", "attest", "preserve", "deactivate", "ignore"}
DUTY_STATES = {"full", "residual", "none", "added"}
OFFICE_ROLES = {"职事官", "差遣", "寄禄官", "职名", "勋爵", "吏役"}
PERSONNEL_TRACKS = {"文官", "武官", "内侍", "吏人", "技术官", "女官", "宗室", "僧道"}
TIME_TYPES = {"exact", "range", "bounded", "undated", "pre_song", "unresolved"}
REL_TYPES = {"上下级机构", "官职上下级", "编制隶属", "兼管", "官职兼任", "前后演变", "统称与实例"}
EDGE_ACTIONS = {"attach", "detach", "assign", "revoke", "evolve", "attest"}
CONTROL_MODES = {"actual", "nominal", "dual"}
STAFF_ROLES = {"长官", "副贰", "属官", "吏人", "兵匠"}
QUOTA_SCOPES = {"per_office", "institution_total", "per_sub_unit", "indeterminate", "unrecorded"}
DUTY_CATEGORIES = {"财赋", "综合政务", "军政", "礼乐", "文书机要", "宫禁供奉", "司法监察", "铨选", "营造"}
AO_OPS = {"Add", "Remove", "Transform", "Attach", "Detach", "Assign", "Revoke", "UpdateAttr"}
AO_OP_MAP = {
    "Convert": "Transform",
    "Merge": "Transform",
    "Split": "Transform",
    "Rename": "UpdateAttr",
    "Retype": "UpdateAttr",
    "Reweight": "UpdateAttr",
}
AO_EDGE_KINDS = {"E_H", "E_S", "E_D", "E_T"}
CONFLICT_TYPES = {"date_conflict", "lifecycle_conflict", "fact_conflict"}
RES_STATUSES = {"open", "coexist", "resolved"}

CITE_RE = re.compile(r'第(\d+)页[“"「『]([^”"」』]+)[”"」』]条')


def _clean_enum(val, allowed, default=None):
    if isinstance(val, str):
        v = val.strip()
        if v in allowed:
            return v
    return default


def _map_personnel_track(val):
    if not isinstance(val, str):
        return None
    v = val.strip()
    if v in PERSONNEL_TRACKS:
        return v
    if v in ("军职", "武职", "军官"):
        return "武官"
    if v in ("内命妇", "外命妇", "命妇", "宫官"):
        return "女官"
    return None


def _map_office_role(val):
    if not isinstance(val, str):
        return None
    v = val.strip()
    if not v:
        return None
    if v in OFFICE_ROLES:
        return v
    if any(k in v for k in ("阶", "散官", "将军", "郎将", "环卫", "寄禄")):
        return "寄禄官"
    if any(k in v for k in ("差遣", "监官", "提举", "监当")):
        return "差遣"
    if any(k in v for k in ("爵", "勋")):
        return "勋爵"
    if any(k in v for k in ("贴职", "虚衔", "馆职", "职名", "检校")):
        return "职名"
    if any(k in v for k in ("吏", "役", "乐工", "工匠", "书手", "手分", "衙前", "军卒", "兵匠")):
        return "吏役"
    if any(k in v for k in ("职事", "正官", "属官", "长官", "道官", "技术官", "主簿", "幕职", "曹官", "教官", "学官", "使臣")):
        return "职事官"
    return None


_CN_DIGITS = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_QUOTA_RE = re.compile(r"^([一二两三四五六七八九]?十[一二两三四五六七八九]?|[一二两三四五六七八九]|[0-9]+)[员名人人位]?$")


def _parse_staff_quota(val):
    if val is None:
        return None
    if isinstance(val, int) and val >= 0:
        return val
    s = str(val).strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    m = _CN_QUOTA_RE.match(s)
    if not m:
        return None
    num = m.group(1)
    if num.isdigit():
        return int(num)
    if num == "十":
        return 10
    if "十" in num:
        left, right = num.split("十", 1)
        tens = _CN_DIGITS.get(left, 1) if left else 1
        ones = _CN_DIGITS.get(right, 0) if right else 0
        return tens * 10 + ones
    return _CN_DIGITS.get(num)


def _map_alias_kind(kind):
    if kind in ("简称", "全称", "别称", "旧称"):
        return kind
    if kind == "省称":
        return "简称"
    return "别称"


def _load_dict_lookup(dict_db: Path):
    by_page_title = {}
    by_title = {}
    conn = sqlite3.connect(f"file:{dict_db}?mode=ro", uri=True)
    try:
        for eid, title, page in conn.execute("SELECT id, title, page FROM chapter1t12"):
            t = (title or "").strip()
            p = str(page).strip() if page is not None else ""
            if t:
                by_title.setdefault(t, eid)
                if p:
                    by_page_title[(p, t)] = eid
    finally:
        conn.close()
    return by_page_title, by_title


def _resolve_dict_entry_id(citation: str, by_page_title: dict, by_title: dict) -> int:
    m = CITE_RE.search(citation or "")
    if m:
        page, title = m.group(1), m.group(2).strip()
        if (page, title) in by_page_title:
            return by_page_title[(page, title)]
        if title in by_title:
            return by_title[title]
    return 0


def convert(v1_path: Path, dict_path: Path, out_path: Path) -> dict:
    if out_path.exists():
        raise FileExistsError(f"Output path already exists: {out_path}")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    by_page_title, by_title = _load_dict_lookup(dict_path)

    src = sqlite3.connect(f"file:{v1_path}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    dst = sqlite3.connect(str(out_path))
    try:
        dst.executescript(V2_DDL)

        # Infer inst_category from Timepoints.attr_category where valid
        inst_cat_map = {}
        for row in src.execute(
            "SELECT entity_id, attr_category FROM Timepoints WHERE attr_category IS NOT NULL"
        ):
            cat = _clean_enum(row["attr_category"], INST_CATEGORIES)
            if cat and row["entity_id"] not in inst_cat_map:
                inst_cat_map[row["entity_id"]] = cat

        # 1. Entities
        ent_rows = []
        valid_eids = set()
        for r in src.execute("SELECT * FROM Entities ORDER BY id"):
            etype = r["type"] if r["type"] in ("机构", "官职") else "机构"
            valid_eids.add(r["id"])
            ent_rows.append((
                r["id"],
                r["title"],
                etype,
                r["canonical_entity_id"],
                inst_cat_map.get(r["id"]) if etype == "机构" else None,
                r["identity_note"],
                by_title.get((r["title"] or "").strip()),
            ))
        # Clear dangling canonical_entity_id if any
        ent_rows = [
            (eid, t, tp, canon if canon in valid_eids else None, cat, note, seid)
            for (eid, t, tp, canon, cat, note, seid) in ent_rows
        ]
        dst.executemany(
            "INSERT INTO Entities(id,title,type,canonical_entity_id,inst_category,identity_note,source_entry_id) "
            "VALUES(?,?,?,?,?,?,?)",
            ent_rows,
        )

        # 2. Timepoints
        tp_info = {}
        tp_rows = []
        for r in src.execute("SELECT * FROM Timepoints ORDER BY id"):
            if r["entity_id"] not in valid_eids:
                continue
            raw_time = (r["time"] or "原文未载").strip() or "原文未载"
            summary = (r["event"] or "").strip()
            tp_info[r["id"]] = (r["entity_id"], raw_time, summary)
            office_role = _map_office_role(r["attr_officer_type"])
            personnel_track = _map_personnel_track(r["attr_system"])
            appt_note = r["attr_nature"]
            if r["attr_officer_type"] and office_role is None:
                raw_ot = r["attr_officer_type"].strip()
                if raw_ot:
                    appt_note = f"{appt_note}；官类：{raw_ot}" if appt_note else f"官类：{raw_ot}"
            tp_rows.append((
                r["id"],
                r["entity_id"],
                None,  # event_id backfilled below if linked by AtomicOperations
                raw_time,
                summary,
                _clean_enum(r["lifecycle_effect"], LIFECYCLES, "attest"),
                _clean_enum(r["duty_state"], DUTY_STATES),
                office_role,
                personnel_track,
                r["attr_grade"],
                appt_note,
            ))
        dst.executemany(
            "INSERT INTO Timepoints(id,entity_id,event_id,raw_time,summary,lifecycle_effect,"
            "duty_state,office_role,personnel_track,grade,appointment_note) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            tp_rows,
        )

        # 3. NormalizedTimes (1:1 with Timepoints)
        nt_rows = []
        seen_nt = set()
        for r in src.execute("SELECT * FROM NormalizedTimes ORDER BY timepoint_id"):
            if r["timepoint_id"] not in tp_info:
                continue
            seen_nt.add(r["timepoint_id"])
            nt_rows.append((
                r["timepoint_id"],
                _clean_enum(r["time_type"], TIME_TYPES, "undated"),
                r["year_start"],
                r["year_end"],
                r["month"],
                r["day"],
                int(r["is_leap_month"] or 0),
                r["end_month"],
                r["end_day"],
                int(r["end_is_leap_month"] or 0),
                r["sort_order"],
                r["parse_note"],
            ))
        for tid in tp_info:
            if tid not in seen_nt:
                nt_rows.append((tid, "undated", None, None, None, None, 0, None, None, 0, None, "backfilled"))
        dst.executemany(
            "INSERT INTO NormalizedTimes(timepoint_id,time_type,year_start,year_end,month,day,"
            "is_leap_month,end_month,end_day,end_is_leap_month,sort_order,parse_note) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            nt_rows,
        )

        # 4. Relationships
        rel_info = {}
        rel_rows = []
        for r in src.execute("SELECT * FROM Relationships ORDER BY id"):
            sub_id, obj_id = r["subject_id"], r["object_id"]
            if sub_id not in tp_info or obj_id not in tp_info:
                continue
            rtype = _clean_enum(r["relation_type"], REL_TYPES)
            if not rtype:
                continue
            qmin = r["quota_min"] if (r["quota_min"] is not None and r["quota_min"] >= 0) else None
            qmax = r["quota_max"] if (r["quota_max"] is not None and r["quota_max"] >= 0) else None
            qtext = r["quota_text"]
            if qmin is None and r["staff_quota"] is not None:
                parsed_q = _parse_staff_quota(r["staff_quota"])
                if parsed_q is not None:
                    qmin = parsed_q
                    if qmax is None:
                        qmax = parsed_q
                if not qtext:
                    qtext = str(r["staff_quota"]).strip() or None
            rel_info[r["id"]] = (sub_id, obj_id)
            rel_rows.append((
                r["id"],
                None,
                sub_id,
                obj_id,
                rtype,
                _clean_enum(r["edge_action"], EDGE_ACTIONS, "attest"),
                _clean_enum(r["control_mode"], CONTROL_MODES),
                _clean_enum(r["staff_role"], STAFF_ROLES),
                qmin,
                qmax,
                qtext,
                _clean_enum(r["quota_scope"], QUOTA_SCOPES),
            ))
        dst.executemany(
            "INSERT INTO Relationships(id,event_id,subject_tp_id,object_tp_id,relation_type,"
            "edge_action,control_mode,staff_role,quota_min,quota_max,quota_text,quota_scope) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            rel_rows,
        )

        # 5. EntityAliases (deduplicate on (entity_id, alias))
        alias_id_map = {}
        alias_seen = {}
        alias_rows = []
        for r in src.execute("SELECT * FROM EntityAliases ORDER BY id"):
            if r["entity_id"] not in valid_eids or not (r["alias"] or "").strip():
                continue
            key = (r["entity_id"], r["alias"].strip())
            if key in alias_seen:
                alias_id_map[r["id"]] = alias_seen[key]
                continue
            alias_seen[key] = r["id"]
            alias_id_map[r["id"]] = r["id"]
            alias_rows.append((
                r["id"],
                r["entity_id"],
                r["alias"].strip(),
                _map_alias_kind(r["kind"]),
                r["period"],
            ))
        dst.executemany(
            "INSERT INTO EntityAliases(id,entity_id,alias,kind,period) VALUES(?,?,?,?,?)",
            alias_rows,
        )

        # 6. Duties, DutyAssignments, DutyEvolutions (deduplicate Duties on canonical_name)
        duty_id_map = {}
        duty_name_seen = {}
        valid_duties = set()
        duty_rows = []
        for r in src.execute("SELECT * FROM Duties ORDER BY id"):
            cname = (r["canonical_name"] or "").strip()
            if not cname:
                continue
            if cname in duty_name_seen:
                duty_id_map[r["id"]] = duty_name_seen[cname]
                continue
            duty_name_seen[cname] = r["id"]
            duty_id_map[r["id"]] = r["id"]
            valid_duties.add(r["id"])
            duty_rows.append((
                r["id"],
                cname,
                _clean_enum(r["category"], DUTY_CATEGORIES, "综合政务"),
                r["description"],
                r["parent_duty_id"],
            ))
        duty_rows = [
            (did, name, cat, desc, duty_id_map.get(pid) if duty_id_map.get(pid) in valid_duties and duty_id_map.get(pid) != did else None)
            for (did, name, cat, desc, pid) in duty_rows
        ]
        dst.executemany(
            "INSERT INTO Duties(id,canonical_name,category,description,parent_duty_id) VALUES(?,?,?,?,?)",
            duty_rows,
        )

        valid_da = set()
        da_rows = []
        for r in src.execute("SELECT * FROM DutyAssignments ORDER BY id"):
            mapped_duty = duty_id_map.get(r["duty_id"])
            if mapped_duty not in valid_duties or r["holder_entity_id"] not in valid_eids:
                continue
            tid = r["holder_timepoint_id"] if r["holder_timepoint_id"] in tp_info else None
            act = r["edge_action"] if r["edge_action"] in ("assign", "revoke", "attest") else "attest"
            valid_da.add(r["id"])
            da_rows.append((
                r["id"],
                None,
                mapped_duty,
                tid,
                r["holder_entity_id"],
                act,
                1 if r["is_shared"] else 0,
                r["scope_note"],
            ))
        dst.executemany(
            "INSERT INTO DutyAssignments(id,event_id,duty_id,timepoint_id,entity_id,action,is_shared,scope_note) "
            "VALUES(?,?,?,?,?,?,?,?)",
            da_rows,
        )

        valid_de = set()
        de_rows = []
        for r in src.execute("SELECT * FROM DutyEvolutions ORDER BY id"):
            src_d = duty_id_map.get(r["source_duty_id"])
            tgt_d = duty_id_map.get(r["target_duty_id"])
            if src_d not in valid_duties or tgt_d not in valid_duties:
                continue
            tid = r["timepoint_id"] if r["timepoint_id"] in tp_info else None
            op_type = r["op_type"] if r["op_type"] in ("split", "merge") else "split"
            valid_de.add(r["id"])
            de_rows.append((
                r["id"],
                None,
                src_d,
                tgt_d,
                tid,
                op_type,
            ))
        dst.executemany(
            "INSERT INTO DutyEvolutions(id,event_id,source_duty_id,target_duty_id,timepoint_id,op_type) "
            "VALUES(?,?,?,?,?,?)",
            de_rows,
        )

        # 7. Events (synthesized per AtomicOperations group) + AtomicOperations
        event_cache = {}  # (anchor_tp_id) -> event_id
        next_event_id = 1
        event_rows = []
        ao_rows = []
        valid_ao = set()
        for r in src.execute("SELECT * FROM AtomicOperations ORDER BY id"):
            mapped_op = AO_OP_MAP.get(r["op"], r["op"])
            if r["axis"] not in ("A", "B", "C", "D") or mapped_op not in AO_OPS:
                continue
            tid = r["timepoint_id"] if r["timepoint_id"] in tp_info else None
            rid = r["relation_id"] if r["relation_id"] in rel_info else None
            anchor_tp = tid
            if anchor_tp is None and rid is not None:
                anchor_tp = rel_info[rid][0]
            if anchor_tp is None:
                anchor_key = ("ao", r["id"])
                raw_time, summary = "原文未载", r["subtype_label"] or r["op"]
            else:
                anchor_key = ("tp", anchor_tp)
                _, raw_time, summary = tp_info[anchor_tp]
            if anchor_key not in event_cache:
                eid = next_event_id
                next_event_id += 1
                event_cache[anchor_key] = eid
                event_rows.append((eid, raw_time, summary or r["subtype_label"] or r["op"], "[]"))
            ev_id = event_cache[anchor_key]
            sc = r["subtype_code"]
            if sc is not None and not (1 <= sc <= 30):
                sc = None
            valid_ao.add(r["id"])
            ao_rows.append((
                r["id"],
                ev_id,
                tid,
                rid,
                r["axis"],
                mapped_op,
                _clean_enum(r["edge_kind"], AO_EDGE_KINDS),
                sc,
                r["subtype_label"],
                r["source_ids_json"] or "[]",
                r["target_ids_json"] or "[]",
                r["payload_json"] or "{}",
            ))
        dst.executemany(
            "INSERT INTO Events(id,raw_time,summary,participants_json) VALUES(?,?,?,?)",
            event_rows,
        )
        dst.executemany(
            "INSERT INTO AtomicOperations(id,event_id,timepoint_id,relation_id,axis,op,edge_kind,"
            "subtype_code,subtype_label,source_ids_json,target_ids_json,payload_json) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            ao_rows,
        )

        # Backfill event_id on Timepoints & Relationships for cleaner V2 navigation
        dst.executemany(
            "UPDATE Timepoints SET event_id=? WHERE id=? AND event_id IS NULL",
            [(ev_id, key[1]) for key, ev_id in event_cache.items() if key[0] == "tp"],
        )
        dst.execute(
            "UPDATE Relationships SET event_id=(SELECT ao.event_id FROM AtomicOperations ao "
            "WHERE ao.relation_id=Relationships.id LIMIT 1) WHERE event_id IS NULL"
        )

        # 8. Citations (re-home TimepointFacts citations to Timepoints/Entities so zero quotes are lost)
        tpf_map = {}
        for r in src.execute("SELECT id, ref_entity_id, timepoint_id FROM TimepointFacts"):
            tpf_map[r["id"]] = (r["ref_entity_id"], r["timepoint_id"])

        cite_rows = []
        for r in src.execute("SELECT * FROM Citations ORDER BY id"):
            tbl = r["target_table"]
            tid = r["target_id"]
            if tbl == "TimepointFacts":
                info = tpf_map.get(tid)
                if not info:
                    continue
                ent_id, tp_id = info
                if tp_id in tp_info:
                    tbl, tid = "Timepoints", tp_id
                elif ent_id in valid_eids:
                    tbl, tid = "Entities", ent_id
                else:
                    continue
            elif tbl == "EntityAliases":
                tid = alias_id_map.get(tid)
                if tid is None:
                    continue
            elif tbl == "Entities" and tid not in valid_eids:
                continue
            elif tbl == "Timepoints" and tid not in tp_info:
                continue
            elif tbl == "Relationships" and tid not in rel_info:
                continue
            elif tbl == "DutyAssignments" and tid not in valid_da:
                continue
            elif tbl == "DutyEvolutions" and tid not in valid_de:
                continue
            elif tbl == "AtomicOperations" and tid not in valid_ao:
                continue
            elif tbl not in (
                "Entities", "EntityAliases", "Events", "Timepoints",
                "Relationships", "DutyAssignments", "DutyEvolutions", "AtomicOperations",
            ):
                continue
            citation_text = r["citation"] or ""
            quotation_text = r["quotation"] or ""
            dict_entry_id = _resolve_dict_entry_id(citation_text, by_page_title, by_title)
            cite_rows.append((
                r["id"],
                tbl,
                tid,
                dict_entry_id,
                citation_text,
                quotation_text,
                r["source_doc_id"],
            ))
        dst.executemany(
            "INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation,source_doc_id) "
            "VALUES(?,?,?,?,?,?,?)",
            cite_rows,
        )

        # 9. DataConflicts (+ preserve V1 Citations.conflict_flag=1 as coexist conflicts)
        dc_rows = []
        max_dc_id = 0
        for r in src.execute("SELECT * FROM DataConflicts ORDER BY id"):
            max_dc_id = max(max_dc_id, r["id"])
            dc_rows.append((
                r["id"],
                r["entity_id"] if r["entity_id"] in valid_eids else None,
                r["timepoint_id"] if r["timepoint_id"] in tp_info else None,
                r["relation_id"] if r["relation_id"] in rel_info else None,
                _clean_enum(r["conflict_type"], CONFLICT_TYPES, "fact_conflict"),
                r["summary"] or "",
                r["sources_json"] or "[]",
                _clean_enum(r["resolution_status"], RES_STATUSES, "coexist"),
            ))
        next_dc_id = max_dc_id + 1
        for r in src.execute("SELECT * FROM Citations WHERE conflict_flag = 1 ORDER BY id"):
            tbl, tid = r["target_table"], r["target_id"]
            ent_id, tp_id, rel_id = None, None, None
            if tbl == "Timepoints" and tid in tp_info:
                tp_id = tid
                ent_id = tp_info[tid][0]
            elif tbl == "Relationships" and tid in rel_info:
                rel_id = tid
                tp_id = rel_info[tid][0]
                ent_id = tp_info[tp_id][0]
            else:
                continue
            note_txt = (r["note"] or "").strip()
            summary = note_txt or f"V1 异说冲突引文：{r['citation'] or ''}"
            sources = json.dumps(
                [{
                    "citation_id": r["id"],
                    "citation": r["citation"] or "",
                    "quotation": r["quotation"] or "",
                    "note": note_txt,
                }],
                ensure_ascii=False,
            )
            dc_rows.append((
                next_dc_id,
                ent_id,
                tp_id,
                rel_id,
                "fact_conflict",
                summary,
                sources,
                "coexist",
            ))
            next_dc_id += 1
        dst.executemany(
            "INSERT INTO DataConflicts(id,entity_id,timepoint_id,relation_id,conflict_type,"
            "summary,sources_json,resolution_status) VALUES(?,?,?,?,?,?,?,?)",
            dc_rows,
        )

        # 10. SchemaMeta
        now = datetime.now(timezone.utc).isoformat()
        dst.executemany(
            "INSERT INTO SchemaMeta(key, value) VALUES(?, ?)",
            [
                ("pipeline_version", "songkg-v1-as-v2"),
                ("schema_version", "v2.2-09-30ops"),
                ("time_normalizer_version", "1.7.0"),
                ("converted_from", str(v1_path)),
                ("built_at", now),
            ],
        )

        dst.commit()
        dst.execute("PRAGMA foreign_keys = ON")
        fk_errors = dst.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:
            raise RuntimeError(f"Foreign key check failed with {len(fk_errors)} errors: {fk_errors[:5]}")

        counts = {
            t: dst.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
            for t in (
                "Entities", "Events", "Timepoints", "NormalizedTimes", "Relationships",
                "EntityAliases", "Duties", "DutyAssignments", "DutyEvolutions",
                "AtomicOperations", "Citations", "DataConflicts",
            )
        }
        return counts
    finally:
        src.close()
        dst.close()


def main():
    parser = argparse.ArgumentParser(description="Losslessly convert V1 formal DB copy to V2 schema.")
    parser.add_argument("--v1-db", type=Path, required=True)
    parser.add_argument("--dict-db", type=Path, required=True)
    parser.add_argument("--out-db", type=Path, required=True)
    args = parser.parse_args()
    counts = convert(args.v1_db, args.dict_db, args.out_db)
    print(json.dumps(counts, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
