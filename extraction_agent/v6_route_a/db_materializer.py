"""Route A strict V2 10-table SQLite materializer and per-batch validator (zero silent fallbacks)."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
from typing import Any

from extraction_agent.v5.runtime.dict_ref import DictionaryIndex
from vis.backend.institution_categories import classify_institution
from vis.backend.normalize_times import normalize_time

DICT_DB_PATH = Path("/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db")

V2_DDL = """
PRAGMA foreign_keys = ON;

CREATE TABLE Entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('机构', '官职')),
    canonical_entity_id INTEGER REFERENCES Entities(id),
    inst_category TEXT CHECK(inst_category IS NULL OR inst_category IN (
        '中央机构', '内廷机构', '地方监司机构', '州县机构', '军事机构'
    )),
    identity_note TEXT,
    source_entry_id INTEGER,
    identity_status TEXT NOT NULL DEFAULT 'confirmed' CHECK(identity_status IN (
        'confirmed', 'ambiguous', 'merged_alias'
    ))
);

CREATE TABLE EntityAliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    alias TEXT NOT NULL,
    alias_kind TEXT NOT NULL DEFAULT '别称' CHECK(alias_kind IN (
        '简称', '别称', '全称', '旧称', '误称'
    )),
    period_note TEXT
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
        'Entities', 'EntityAliases', 'Events', 'Timepoints', 'Relationships',
        'DutyAssignments', 'DutyEvolutions', 'AtomicOperations', 'DataConflicts'
    )),
    target_id INTEGER NOT NULL,
    dict_entry_id INTEGER,
    citation TEXT,
    quotation TEXT NOT NULL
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

CREATE INDEX idx_entities_type ON Entities(type);
CREATE INDEX idx_entities_canonical ON Entities(canonical_entity_id);
CREATE INDEX idx_entities_source_entry ON Entities(source_entry_id);
CREATE INDEX idx_aliases_entity ON EntityAliases(entity_id);
CREATE INDEX idx_timepoints_entity ON Timepoints(entity_id);
CREATE INDEX idx_timepoints_event ON Timepoints(event_id);
CREATE INDEX idx_relationships_subject ON Relationships(subject_tp_id);
CREATE INDEX idx_relationships_object ON Relationships(object_tp_id);
CREATE INDEX idx_relationships_type ON Relationships(relation_type);
CREATE INDEX idx_relationships_event ON Relationships(event_id);
CREATE INDEX idx_duty_assign_entity ON DutyAssignments(entity_id);
CREATE INDEX idx_duty_assign_duty ON DutyAssignments(duty_id);
CREATE INDEX idx_ao_event ON AtomicOperations(event_id);
CREATE INDEX idx_ao_relation ON AtomicOperations(relation_id);
CREATE INDEX idx_ao_timepoint ON AtomicOperations(timepoint_id);
CREATE INDEX idx_citations_target ON Citations(target_table, target_id);
CREATE INDEX idx_citations_entry ON Citations(dict_entry_id);
"""

# General Song calendar expression overrides (not single-entry specific)
TIME_OVERRIDES: dict[str, tuple[str, int | None, int | None, int | None, int | None, int, int | None, int | None, int, str]] = {
    "宋初": ("bounded", 960, 976, None, None, 0, None, None, 0, "宋初（太祖朝，960—976）"),
    "北宋初": ("bounded", 960, 976, None, None, 0, None, None, 0, "北宋初（太祖朝，960—976）"),
    "国初": ("bounded", 960, 976, None, None, 0, None, None, 0, "国初（太祖朝，960—976）"),
    "宋初至太平兴国八年（960—983）三月": ("range", 960, 983, None, None, 0, 3, None, 0, "宋初(960)至太平兴国八年(983)三月"),
    "宋初至太平兴国八年三月": ("range", 960, 983, None, None, 0, 3, None, 0, "宋初(960)至太平兴国八年(983)三月"),
    "宋初至太平兴国八年": ("range", 960, 983, None, None, 0, None, None, 0, "宋初(960)至太平兴国八年(983)"),
    "太宗淳化、至道年间": ("bounded", 990, 997, None, None, 0, None, None, 0, "太宗淳化至至道年间(990—997)"),
    "淳化、至道年间": ("bounded", 990, 997, None, None, 0, None, None, 0, "淳化至至道年间(990—997)"),
    "仁宗皇祐三年前": ("bounded", 960, 1051, None, None, 0, None, None, 0, "皇祐三年(1051)以前"),
    "皇祐三年前": ("bounded", 960, 1051, None, None, 0, None, None, 0, "皇祐三年(1051)以前"),
    "真宗亲征辽军赴澶渊时": ("bounded", 1004, 1005, None, None, 0, None, None, 0, "景德元年澶渊之役"),
    "宋前期": ("bounded", 960, 1081, None, None, 0, None, None, 0, "宋前期（元丰改制前）"),
    "北宋前期": ("bounded", 960, 1081, None, None, 0, None, None, 0, "北宋前期（元丰改制前）"),
    "北宋": ("bounded", 960, 1127, None, None, 0, None, None, 0, "北宋时期(960—1127)"),
    "南宋": ("bounded", 1127, 1279, None, None, 0, None, None, 0, "南宋时期(1127—1279)"),
    "南宋初": ("bounded", 1127, 1131, None, None, 0, None, None, 0, "南宋初期"),
    "南宋建炎以后": ("bounded", 1127, 1279, None, None, 0, None, None, 0, "南宋建炎以后"),
    "建炎以后": ("bounded", 1127, 1279, None, None, 0, None, None, 0, "建炎以后"),
    "元丰新制": ("exact", 1082, 1082, 5, None, 0, 5, None, 0, "元丰新制按元丰五年五月锚定"),
    "元丰新制后": ("exact", 1082, 1082, 5, None, 0, 5, None, 0, "元丰新制按元丰五年五月锚定"),
    "元丰改制": ("exact", 1082, 1082, 5, None, 0, 5, None, 0, "元丰改制按元丰五年五月锚定"),
    "元丰改制后": ("exact", 1082, 1082, 5, None, 0, 5, None, 0, "元丰改制按元丰五年五月锚定"),
    "元丰正名后": ("exact", 1082, 1082, 5, None, 0, 5, None, 0, "元丰正名按元丰五年五月锚定"),
    "元丰后": ("exact", 1082, 1082, 5, None, 0, 5, None, 0, "元丰改制后按元丰五年五月锚定"),
    "至道二年闰七月": ("exact", 996, 996, 7, None, 1, 7, None, 1, "至道二年闰七月（闰月）"),
    "北宋太宗至道二年闰七月": ("exact", 996, 996, 7, None, 1, 7, None, 1, "至道二年闰七月（闰月）"),
    "晋": ("pre_song", 265, 420, None, None, 0, None, None, 0, "宋前源流：晋"),
    "东汉": ("pre_song", 25, 220, None, None, 0, None, None, 0, "宋前源流：东汉"),
    "三国魏": ("pre_song", 220, 265, None, None, 0, None, None, 0, "宋前源流：三国魏"),
    "隋": ("pre_song", 581, 618, None, None, 0, None, None, 0, "宋前源流：隋"),
    "隋文帝三年": ("pre_song", 583, 583, None, None, 0, None, None, 0, "宋前源流：隋开皇三年"),
    "隋开皇三年": ("pre_song", 583, 583, None, None, 0, None, None, 0, "宋前源流：隋开皇三年"),
    "唐": ("pre_song", 618, 907, None, None, 0, None, None, 0, "宋前源流：唐"),
    "唐代": ("pre_song", 618, 907, None, None, 0, None, None, 0, "宋前源流：唐"),
    "唐贞观二十三年": ("pre_song", 649, 649, None, None, 0, None, None, 0, "宋前源流：唐贞观二十三年"),
    "贞观二十三年": ("pre_song", 649, 649, None, None, 0, None, None, 0, "宋前源流：唐贞观二十三年"),
    "唐德宗贞元年间": ("pre_song", 785, 805, None, None, 0, None, None, 0, "宋前源流：唐德宗贞元年间"),
    "唐贞元四年（788）": ("pre_song", 788, 788, None, None, 0, None, None, 0, "宋前源流：唐贞元四年"),
    "唐贞元四年": ("pre_song", 788, 788, None, None, 0, None, None, 0, "宋前源流：唐贞元四年"),
    "唐天祐三年(906)三月": ("pre_song", 906, 906, 3, None, 0, 3, None, 0, "宋前源流：唐天祐三年三月"),
    "唐天祐三年三月": ("pre_song", 906, 906, 3, None, 0, 3, None, 0, "宋前源流：唐天祐三年三月"),
    "五代": ("pre_song", 907, 960, None, None, 0, None, None, 0, "宋前源流：五代"),
    "后周": ("pre_song", 951, 960, None, None, 0, None, None, 0, "宋前源流：后周"),
    "后唐": ("pre_song", 923, 936, None, None, 0, None, None, 0, "宋前源流：后唐"),
}

VALID_INST_CATS = {"中央机构", "内廷机构", "地方监司机构", "州县机构", "军事机构"}
VALID_DUTY_CATS = {"财赋", "综合政务", "军政", "礼乐", "文书机要", "宫禁供奉", "司法监察", "铨选", "营造"}
VALID_ALIAS_KINDS = {"简称", "别称", "全称", "旧称", "误称"}
VALID_STAFF_ROLES = {"长官", "副贰", "属官", "吏人", "兵匠"}
VALID_OFFICE_ROLES = {"职事官", "差遣", "寄禄官", "职名", "勋爵", "吏役"}
VALID_TRACKS = {"文官", "武官", "内侍", "吏人", "技术官", "女官", "宗室", "僧道"}
VALID_QUOTA_SCOPES = {"per_office", "institution_total", "per_sub_unit", "indeterminate", "unrecorded"}
VALID_CONTROL_MODES = {"actual", "nominal", "dual"}
VALID_CONFLICT_TYPES = {"date_conflict", "lifecycle_conflict", "fact_conflict"}
SUBTYPE_LABEL_BY_CODE = {
    3: "机构改置",
    4: "分出独立机构",
    5: "整体拆分为新机构",
    7: "并入既有机构",
    8: "合成新机构",
}

QuotePair = tuple[int, str]


def load_dict_blobs(dict_db: Path = DICT_DB_PATH) -> tuple[dict[int, dict[str, Any]], dict[int, str]]:
    entries, _ = DictionaryIndex.load_from_sqlite(dict_db)
    by_id: dict[int, dict[str, Any]] = {int(e["id"]): e for e in entries}
    blobs: dict[int, str] = {}
    for eid, e in by_id.items():
        parts = [str(e.get("title") or ""), str(e.get("text") or "")]
        for k, v in (e.get("fields") or {}).items():
            parts.append(f"{k}{v}")
        blobs[eid] = "\n".join(parts)
    return by_id, blobs


def parse_raw_time(raw_time: str) -> tuple[str, int | None, int | None, int | None, int | None, int, int | None, int | None, int, int | None, str | None]:
    rt = (raw_time or "").strip() or "原文未载"
    if rt in ("原文未载", "未载", "无", "不详"):
        return ("undated", None, None, None, None, 0, None, None, 0, None, None)
    if rt in TIME_OVERRIDES:
        tt, ys, ye, mo, dy, lp, emo, edy, elp, note = TIME_OVERRIDES[rt]
        sort_order = None
        if ys is not None:
            m_slot = (mo or 0) * 2 + (1 if lp else 0)
            sort_order = ys * 10000 + m_slot * 100 + (dy or 0)
        return (tt, ys, ye, mo, dy, lp, emo, edy, elp, sort_order, note)
    # Pre-Song dynasty prefix check
    for pre in ("东汉", "西汉", "三国", "魏晋", "晋代", "南北朝", "隋代", "隋文帝", "隋炀帝", "唐初", "唐高宗", "唐玄宗", "唐德宗", "唐末", "晚唐", "五代", "后梁", "后唐", "后晋", "后汉", "后周"):
        if rt.startswith(pre):
            nt = normalize_time(rt)
            return ("pre_song", nt.year_start, nt.year_end, nt.month, nt.day, int(bool(nt.is_leap_month)),
                    nt.end_month, nt.end_day, int(bool(nt.end_is_leap_month)), nt.sort_order, f"宋前源流：{rt}")
    nt = normalize_time(rt)
    return (
        nt.time_type, nt.year_start, nt.year_end, nt.month, nt.day,
        int(bool(nt.is_leap_month)), nt.end_month, nt.end_day,
        int(bool(nt.end_is_leap_month)), nt.sort_order, nt.parse_note,
    )


def validate_quotes(
    raw_quotes: Any,
    entry_blobs: dict[int, str],
    dict_entries: dict[int, dict[str, Any]],
    *,
    op_desc: str,
) -> list[QuotePair]:
    if not isinstance(raw_quotes, list) or not raw_quotes:
        raise ValueError(f"{op_desc}: 缺少 quotes（至少提供 1 条逐字引文）")
    out: list[QuotePair] = []
    for item in raw_quotes:
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise ValueError(f"{op_desc}: quotes 元素必须是 [dict_entry_id, quote_text]，实际为 {item!r}")
        try:
            did = int(item[0])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{op_desc}: dict_entry_id 必须是整数，实际为 {item[0]!r}") from exc
        q = str(item[1] or "").strip()
        if did not in entry_blobs:
            raise ValueError(f"{op_desc}: dict_entry_id={did} 不存在于辞典库")
        if not q:
            raise ValueError(f"{op_desc}: 引文为空 (dict_entry_id={did})")
        if q not in entry_blobs[did]:
            title = dict_entries[did]["title"]
            raise ValueError(f"{op_desc}: 引文不是词条 #{did}({title}) 原文的逐字连续子串: {q!r}")
        out.append((did, q))
    return out


class RouteAMaterializer:
    """Executes skeleton entities + batch JSON ops into a strict V2 10-table SQLite database."""

    def __init__(self, out_db: Path, dict_entries: dict[int, dict[str, Any]], entry_blobs: dict[int, str]):
        self.out_db = Path(out_db)
        self.out_db.parent.mkdir(parents=True, exist_ok=True)
        for p in (self.out_db, Path(str(self.out_db) + "-wal"), Path(str(self.out_db) + "-shm")):
            if p.exists():
                p.unlink()
        self.dict_entries = dict_entries
        self.entry_blobs = entry_blobs
        self.conn = sqlite3.connect(str(self.out_db))
        self.conn.executescript(V2_DDL)

        self.entities: dict[str, int] = {}
        self.entity_meta: dict[str, dict[str, Any]] = {}
        self.title_type_to_key: dict[tuple[str, str], str] = {}
        self.duties: dict[str, int] = {}
        self.pending_canon: list[tuple[str, str]] = []

    def _cite(self, table: str, target_id: int, quotes: list[QuotePair]) -> None:
        seen: set[QuotePair] = set()
        for did, q in quotes:
            if (did, q) in seen:
                continue
            seen.add((did, q))
            e = self.dict_entries[did]
            cit = f"《中国历代官制大辞典·宋代卷》#{did}《{e['title']}》(p.{e.get('page') or '?'})"
            self.conn.execute(
                "INSERT INTO Citations(target_table, target_id, dict_entry_id, citation, quotation) VALUES (?, ?, ?, ?, ?)",
                (table, target_id, did, cit, q),
            )

    def register_entity(
        self,
        key: str,
        title: str,
        entity_type: str = "机构",
        *,
        dict_id: int | None = None,
        inst_category: str | None = None,
        canonical_of: str | None = None,
        note: str | None = None,
        quotes: list[QuotePair] | None = None,
    ) -> int:
        key = str(key).strip()
        title = str(title).strip()
        entity_type = "官职" if entity_type == "官职" else "机构"
        if not key or not title:
            raise ValueError(f"entity 缺少 key 或 title: key={key!r}, title={title!r}")

        if key in self.entities:
            eid = self.entities[key]
            if quotes:
                self._cite("Entities", eid, quotes)
            return eid

        # Prevent duplicate (title, type) across batches: alias key onto existing entity
        if (title, entity_type) in self.title_type_to_key:
            existing_key = self.title_type_to_key[(title, entity_type)]
            eid = self.entities[existing_key]
            self.entities[key] = eid
            self.entity_meta[key] = self.entity_meta[existing_key]
            if quotes:
                self._cite("Entities", eid, quotes)
            return eid

        cat: str | None = None
        if entity_type == "机构":
            if inst_category in VALID_INST_CATS:
                cat = inst_category
            else:
                e = self.dict_entries.get(int(dict_id)) if dict_id is not None else None
                catalogs = [str(e["catalog"])] if (e and e.get("catalog")) else []
                cat, _ = classify_institution([], catalogs, title=title)
                if cat not in VALID_INST_CATS:
                    cat = "中央机构"

        cur = self.conn.execute(
            """INSERT INTO Entities(title, type, canonical_entity_id, inst_category, identity_note, source_entry_id, identity_status)
               VALUES (?, ?, NULL, ?, ?, ?, 'confirmed')""",
            (title, entity_type, cat, note, int(dict_id) if dict_id is not None else None),
        )
        eid = int(cur.lastrowid)
        self.entities[key] = eid
        self.entity_meta[key] = {"id": eid, "title": title, "type": entity_type}
        self.title_type_to_key[(title, entity_type)] = key
        if canonical_of:
            self.pending_canon.append((key, str(canonical_of)))
        if quotes:
            self._cite("Entities", eid, quotes)
        return eid

    def _require(self, key: str, role: str) -> int:
        if key in self.entities:
            return self.entities[key]
        # Safe fallback: if the model wrote an exact unique registered Chinese title instead of its key
        prefer_office = "office" in role.lower()
        candidates: list[str] = []
        if prefer_office and (key, "官职") in self.title_type_to_key:
            candidates = [self.title_type_to_key[(key, "官职")]]
        elif not prefer_office and (key, "机构") in self.title_type_to_key:
            candidates = [self.title_type_to_key[(key, "机构")]]
        else:
            candidates = [k for (t, _), k in self.title_type_to_key.items() if t == key]
        if len(candidates) == 1:
            canon_k = candidates[0]
            eid = self.entities[canon_k]
            self.entities[key] = eid
            self.entity_meta[key] = self.entity_meta[canon_k]
            return eid
        raise ValueError(f"未知实体 key={key!r}（作为 {role} 引用，请先在全局名录或本批 entity 中声明）")

    def _event(self, raw_time: str, summary: str, parts: list[dict[str, Any]], quotes: list[QuotePair]) -> int:
        cur = self.conn.execute(
            "INSERT INTO Events(raw_time, summary, participants_json) VALUES (?, ?, ?)",
            (raw_time, summary, json.dumps(parts, ensure_ascii=False)),
        )
        ev_id = int(cur.lastrowid)
        self._cite("Events", ev_id, quotes)
        return ev_id

    def _tp(
        self,
        ekey: str,
        raw_time: str,
        summary: str,
        lifecycle_effect: str,
        *,
        event_id: int | None = None,
        duty_state: str | None = None,
        office_role: str | None = None,
        personnel_track: str | None = None,
        grade: str | None = None,
        appointment_note: str | None = None,
        quotes: list[QuotePair] | None = None,
    ) -> int:
        eid = self._require(ekey, "timepoint")
        rt = (raw_time or "").strip() or "原文未载"
        tt, ys, ye, mo, dy, lp, emo, edy, elp, sort_order, note = parse_raw_time(rt)
        if tt == "unresolved":
            raise ValueError(f"无法解析时间表达 raw_time={rt!r}（请改用原文标准年号/时期或 '原文未载'）")
        ds = duty_state if duty_state in {"full", "residual", "none", "added"} else None
        orole = office_role if office_role in VALID_OFFICE_ROLES else None
        track = personnel_track if personnel_track in VALID_TRACKS else None
        cur = self.conn.execute(
            """INSERT INTO Timepoints(entity_id, event_id, raw_time, summary, lifecycle_effect, duty_state, office_role, personnel_track, grade, appointment_note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (eid, event_id, rt, summary, lifecycle_effect, ds, orole, track, grade, appointment_note),
        )
        tp_id = int(cur.lastrowid)
        self.conn.execute(
            """INSERT INTO NormalizedTimes(
                timepoint_id, time_type, year_start, year_end, month, day, is_leap_month,
                end_month, end_day, end_is_leap_month, sort_order, parse_note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (tp_id, tt, ys, ye, mo, dy, lp, emo, edy, elp, sort_order, note),
        )
        if quotes:
            self._cite("Timepoints", tp_id, quotes)
        return tp_id

    def _rel(
        self,
        sub_tp: int,
        obj_tp: int,
        rel_type: str,
        edge_action: str,
        *,
        event_id: int | None = None,
        control_mode: str | None = None,
        staff_role: str | None = None,
        quota_min: int | None = None,
        quota_max: int | None = None,
        quota_text: str | None = None,
        quota_scope: str | None = None,
        quotes: list[QuotePair] | None = None,
    ) -> int:
        cm = control_mode if control_mode in VALID_CONTROL_MODES else None
        sr = staff_role if staff_role in VALID_STAFF_ROLES else None
        qs = quota_scope if quota_scope in VALID_QUOTA_SCOPES else None
        qmin = int(quota_min) if quota_min is not None and int(quota_min) >= 0 else None
        qmax = int(quota_max) if quota_max is not None and int(quota_max) >= 0 else None
        cur = self.conn.execute(
            """INSERT INTO Relationships(
                event_id, subject_tp_id, object_tp_id, relation_type, edge_action,
                control_mode, staff_role, quota_min, quota_max, quota_text, quota_scope
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (event_id, sub_tp, obj_tp, rel_type, edge_action, cm, sr, qmin, qmax, quota_text, qs),
        )
        rid = int(cur.lastrowid)
        if quotes:
            self._cite("Relationships", rid, quotes)
        return rid

    def _ao(
        self,
        event_id: int,
        axis: str,
        op: str,
        edge_kind: str | None,
        subtype_code: int | None,
        subtype_label: str | None,
        *,
        timepoint_id: int | None = None,
        relation_id: int | None = None,
        source_ids: list[int] | None = None,
        target_ids: list[int] | None = None,
        payload: dict[str, Any] | None = None,
        quotes: list[QuotePair] | None = None,
    ) -> int:
        cur = self.conn.execute(
            """INSERT INTO AtomicOperations(
                event_id, timepoint_id, relation_id, axis, op, edge_kind,
                subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                event_id, timepoint_id, relation_id, axis, op, edge_kind, subtype_code, subtype_label,
                json.dumps(source_ids or [], ensure_ascii=False),
                json.dumps(target_ids or [], ensure_ascii=False),
                json.dumps(payload or {}, ensure_ascii=False),
            ),
        )
        aid = int(cur.lastrowid)
        if quotes:
            self._cite("AtomicOperations", aid, quotes)
        return aid

    def _ensure_duty(self, name: str, category: str, description: str | None = None) -> int:
        name = str(name).strip()
        if not name:
            raise ValueError("duty_name 不能为空")
        cat = category if category in VALID_DUTY_CATS else "综合政务"
        if name in self.duties:
            return self.duties[name]
        cur = self.conn.execute(
            "INSERT INTO Duties(canonical_name, category, description, parent_duty_id) VALUES (?, ?, ?, NULL)",
            (name, cat, description),
        )
        did = int(cur.lastrowid)
        self.duties[name] = did
        return did

    def apply_skeleton(self, skeleton: dict[str, Any]) -> None:
        for ent in skeleton.get("entities") or []:
            self.register_entity(
                ent["key"],
                ent["title"],
                "机构",
                dict_id=ent.get("dict_id"),
                inst_category=ent.get("inst_category"),
                canonical_of=ent.get("canonical_of"),
                note=ent.get("note"),
            )

    def apply_op(self, item: dict[str, Any], *, op_label: str = "op") -> None:
        if not isinstance(item, dict) or "op" not in item:
            raise ValueError(f"{op_label}: 必须是含 'op' 字段的对象")
        op = str(item["op"]).strip()
        quotes = validate_quotes(item.get("quotes"), self.entry_blobs, self.dict_entries, op_desc=f"{op_label}({op})")

        if op == "entity":
            raw_key = item.get("key")
            raw_title = item.get("title") or item.get("name")
            if not raw_key or not raw_title:
                raise ValueError(f"{op_label}(entity): 必须提供非空 'key' 与 'title'，实际 keys={sorted(item.keys())}")
            raw_type = str(item.get("entity_type") or item.get("kind") or "机构").strip().lower()
            etype = "官职" if raw_type in {"官职", "office", "职官", "吏人", "吏役", "兵匠", "官员"} else "机构"
            self.register_entity(
                str(raw_key),
                str(raw_title),
                etype,
                dict_id=item.get("dict_id"),
                inst_category=item.get("inst_category"),
                canonical_of=item.get("canonical_of"),
                note=item.get("note") or item.get("summary"),
                quotes=quotes,
            )
            return

        if op == "alias":
            if "key" not in item:
                raise ValueError(f"{op_label}(alias): 缺少必填字段 'key'")
            eid = self._require(item["key"], f"{op_label}(alias).key")
            al = str(item.get("alias") or "").strip()
            if not al:
                raise ValueError(f"{op_label}(alias): alias 不能为空")
            kind = item.get("kind") if item.get("kind") in VALID_ALIAS_KINDS else "别称"
            cur = self.conn.execute(
                "INSERT INTO EntityAliases(entity_id, alias, alias_kind, period_note) VALUES (?, ?, ?, ?)",
                (eid, al, kind, item.get("period")),
            )
            self._cite("EntityAliases", int(cur.lastrowid), quotes)
            return

        if op == "attest":
            if "key" not in item:
                raise ValueError(f"{op_label}(attest): 缺少必填字段 'key'")
            self._tp(
                item["key"], item.get("raw_time") or "原文未载", str(item.get("summary") or "见存"),
                "attest", duty_state=item.get("duty_state"), quotes=quotes,
            )
            return

        if op == "hierarchy":
            if "parent" not in item or "child" not in item:
                raise ValueError(f"{op_label}(hierarchy): 必须提供 'parent' 与 'child'")
            if item["parent"] == item["child"]:
                raise ValueError(f"{op_label}(hierarchy): 不允许自环 ({item['parent']})")
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "上下级隶属")
            tp_p = self._tp(item["parent"], rt, sm, "attest", quotes=quotes)
            tp_c = self._tp(item["child"], rt, sm, "attest", quotes=quotes)
            self._rel(tp_p, tp_c, "上下级机构", "attest", control_mode=item.get("control_mode") or "actual", quotes=quotes)
            return

        if op == "collective":
            if item["coll"] == item["member"]:
                raise ValueError(f"{op_label}: collective 不允许自环 ({item['coll']})")
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "统称与实例")
            tp_p = self._tp(item["coll"], rt, sm, "attest", quotes=quotes)
            tp_c = self._tp(item["member"], rt, sm, "attest", quotes=quotes)
            self._rel(tp_p, tp_c, "统称与实例", "attest", quotes=quotes)
            return

        if op == "staff":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "编制隶属")
            tp_o = self._tp(item["org"], rt, sm, "attest", quotes=quotes)
            tp_off = self._tp(
                item["office"], rt, sm, "attest",
                office_role=item.get("office_role"), personnel_track=item.get("personnel_track"),
                grade=item.get("grade"), appointment_note=item.get("appointment_note"), quotes=quotes,
            )
            self._rel(
                tp_o, tp_off, "编制隶属", "attest",
                staff_role=item.get("staff_role"), quota_min=item.get("quota_min"),
                quota_max=item.get("quota_max"), quota_text=item.get("quota_text"),
                quota_scope=item.get("quota_scope"), quotes=quotes,
            )
            return

        if op == "concurrent":
            if item["holder"] == item["target"]:
                raise ValueError(f"{op_label}: concurrent 不允许自环")
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "兼管/兼领")
            tp_h = self._tp(item["holder"], rt, sm, "attest", quotes=quotes)
            tp_t = self._tp(item["target"], rt, sm, "attest", quotes=quotes)
            self._rel(tp_h, tp_t, "兼管", "attest", quotes=quotes)
            return

        if op == "duty":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or item.get("duty_name") or "职掌")
            did = self._ensure_duty(item["duty_name"], item.get("category") or "综合政务", sm)
            tp_id = self._tp(item["key"], rt, sm, "attest", quotes=quotes)
            cur = self.conn.execute(
                "INSERT INTO DutyAssignments(event_id, duty_id, timepoint_id, entity_id, action, is_shared) VALUES (NULL, ?, ?, ?, 'attest', ?)",
                (did, tp_id, self._require(item["key"], "duty.key"), int(bool(item.get("is_shared")))),
            )
            self._cite("DutyAssignments", int(cur.lastrowid), quotes)
            return

        if op == "ev_add":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "设置")
            eid = self._require(item["key"], "ev_add.key")
            parent_key = item.get("parent")
            if parent_key and parent_key == item["key"]:
                raise ValueError(f"{op_label}: ev_add parent 不允许自环")
            parts = [{"entity_id": eid, "role": "added"}]
            if parent_key:
                parts.append({"entity_id": self._require(parent_key, "ev_add.parent"), "role": "parent"})
            ev_id = self._event(rt, sm, parts, quotes)
            tp_e = self._tp(item["key"], rt, sm, "activate", event_id=ev_id, quotes=quotes)
            self._ao(ev_id, "A", "Add", None, 1, "设置", timepoint_id=tp_e, target_ids=[eid], quotes=quotes)
            if parent_key:
                pid = self._require(parent_key, "ev_add.parent")
                tp_p = self._tp(parent_key, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                rid = self._rel(tp_p, tp_e, "上下级机构", "attach", event_id=ev_id, control_mode=item.get("control_mode") or "actual", quotes=quotes)
                self._ao(ev_id, "B", "Attach", "E_H", 10, "划为下属", relation_id=rid, source_ids=[pid], target_ids=[eid], quotes=quotes)
            return

        if op == "ev_remove":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "罢废")
            eid = self._require(item["key"], "ev_remove.key")
            dp = item.get("detach_parent")
            if dp and dp == item["key"]:
                raise ValueError(f"{op_label}: ev_remove detach_parent 不允许自环")
            parts = [{"entity_id": eid, "role": "removed"}]
            if dp:
                parts.append({"entity_id": self._require(dp, "ev_remove.detach_parent"), "role": "former_parent"})
            ev_id = self._event(rt, sm, parts, quotes)
            tp_e = self._tp(item["key"], rt, sm, "deactivate", event_id=ev_id, quotes=quotes)
            self._ao(ev_id, "A", "Remove", None, 2, "罢废", timepoint_id=tp_e, source_ids=[eid], quotes=quotes)
            if dp:
                pid = self._require(dp, "ev_remove.detach_parent")
                tp_p = self._tp(dp, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                rid = self._rel(tp_p, tp_e, "上下级机构", "detach", event_id=ev_id, quotes=quotes)
                self._ao(ev_id, "B", "Detach", "E_H", 11, "转为独立", relation_id=rid, source_ids=[pid], target_ids=[eid], payload={"reason": "entity_abolished"}, quotes=quotes)
            return

        if op == "ev_rename":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "机构改名")
            ok, nk = item["old_key"], item["new_key"]
            if ok == nk:
                raise ValueError(f"{op_label}: ev_rename old_key 与 new_key 相同 ({ok})")
            oid, nid = self._require(ok, "ev_rename.old_key"), self._require(nk, "ev_rename.new_key")
            ev_id = self._event(rt, sm, [{"entity_id": oid, "role": "renamed_from"}, {"entity_id": nid, "role": "renamed_to"}], quotes)
            tp_o = self._tp(ok, rt, sm, "deactivate", event_id=ev_id, quotes=quotes)
            tp_n = self._tp(nk, rt, sm, "activate", event_id=ev_id, quotes=quotes)
            rid = self._rel(tp_o, tp_n, "前后演变", "evolve", event_id=ev_id, quotes=quotes)
            self._ao(ev_id, "D", "UpdateAttr", "E_T", 22, "机构改名", relation_id=rid, source_ids=[oid], target_ids=[nid],
                     payload={"old_title": self.entity_meta[ok]["title"], "new_title": self.entity_meta[nk]["title"]}, quotes=quotes)
            dop = item.get("detach_old_parent")
            anp = item.get("attach_new_parent")
            if dop:
                pid = self._require(dop, "ev_rename.detach_old_parent")
                tp_p = self._tp(dop, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                r1 = self._rel(tp_p, tp_o, "上下级机构", "detach", event_id=ev_id, quotes=quotes)
                self._ao(ev_id, "B", "Detach", "E_H", 12, "改隶", relation_id=r1, source_ids=[pid], target_ids=[oid], quotes=quotes)
            if anp:
                pid = self._require(anp, "ev_rename.attach_new_parent")
                tp_p = self._tp(anp, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                r2 = self._rel(tp_p, tp_n, "上下级机构", "attach", event_id=ev_id, control_mode="actual", quotes=quotes)
                code, label = (12, "改隶") if dop else (10, "划为下属")
                self._ao(ev_id, "B", "Attach", "E_H", code, label, relation_id=r2, source_ids=[pid], target_ids=[nid], quotes=quotes)
            return

        if op == "ev_transform":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "机构演变")
            srcs = list(item.get("sources") or [])
            tgts = list(item.get("targets") or [])
            if not srcs or not tgts:
                raise ValueError(f"{op_label}: ev_transform 必须提供非空 sources 与 targets")
            code = int(item.get("subtype_code") or 3)
            if code not in SUBTYPE_LABEL_BY_CODE:
                raise ValueError(f"{op_label}: ev_transform subtype_code 必须为 3/4/5/7/8，实际为 {code}")
            label = SUBTYPE_LABEL_BY_CODE[code]
            source_survives = bool(item.get("source_survives", code == 4))
            target_preexists = bool(item.get("target_preexists", code == 7))
            parts = [{"entity_id": self._require(k, "ev_transform.source"), "role": "source"} for k in srcs] + [
                {"entity_id": self._require(k, "ev_transform.target"), "role": "target"} for k in tgts
            ]
            ev_id = self._event(rt, sm, parts, quotes)
            s_tps = {k: self._tp(k, rt, sm, "preserve" if source_survives else "deactivate", event_id=ev_id, quotes=quotes) for k in srcs}
            t_tps = {k: self._tp(k, rt, sm, "preserve" if target_preexists else "activate", event_id=ev_id, quotes=quotes) for k in tgts}
            for sk in srcs:
                for tk in tgts:
                    if sk == tk:
                        continue
                    rid = self._rel(s_tps[sk], t_tps[tk], "前后演变", "evolve", event_id=ev_id, quotes=quotes)
                    self._ao(ev_id, "A", "Transform", "E_T", code, label, relation_id=rid,
                             source_ids=[self.entities[sk]], target_ids=[self.entities[tk]],
                             payload={"source_survives": source_survives, "target_preexists": target_preexists}, quotes=quotes)
            parent_tps: dict[str, int] = {}
            for ck, pk in (item.get("detach_parents") or {}).items():
                if not pk or ck == pk:
                    continue
                target_tp = s_tps.get(ck) or t_tps.get(ck)
                if target_tp is None:
                    continue
                parent_tps.setdefault(pk, self._tp(pk, rt, sm, "preserve", event_id=ev_id, quotes=quotes))
                rid = self._rel(parent_tps[pk], target_tp, "上下级机构", "detach", event_id=ev_id, quotes=quotes)
                self._ao(ev_id, "B", "Detach", "E_H", 11, "转为独立", relation_id=rid, source_ids=[self.entities[pk]], target_ids=[self.entities[ck]], quotes=quotes)
            for ck, pk in (item.get("attach_parents") or {}).items():
                if not pk or ck == pk:
                    continue
                target_tp = t_tps.get(ck) or s_tps.get(ck)
                if target_tp is None:
                    continue
                parent_tps.setdefault(pk, self._tp(pk, rt, sm, "preserve", event_id=ev_id, quotes=quotes))
                rid = self._rel(parent_tps[pk], target_tp, "上下级机构", "attach", event_id=ev_id, control_mode="actual", quotes=quotes)
                self._ao(ev_id, "B", "Attach", "E_H", 10, "划为下属", relation_id=rid, source_ids=[self.entities[pk]], target_ids=[self.entities[ck]], quotes=quotes)
            return

        if op == "ev_hierarchy":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "隶属变动")
            children = list(item.get("children") or [])
            if not children:
                raise ValueError(f"{op_label}: ev_hierarchy children 不能为空")
            old_p = item.get("old_parent")
            new_p = item.get("new_parent")
            if not old_p and not new_p:
                raise ValueError(f"{op_label}: ev_hierarchy 必须提供 old_parent 或 new_parent")
            cm = item.get("control_mode") or "actual"
            parts = [{"entity_id": self._require(ck, "ev_hierarchy.child"), "role": "child"} for ck in children]
            if old_p:
                parts.append({"entity_id": self._require(old_p, "ev_hierarchy.old_parent"), "role": "old_parent"})
            if new_p:
                parts.append({"entity_id": self._require(new_p, "ev_hierarchy.new_parent"), "role": "new_parent"})
            ev_id = self._event(rt, sm, parts, quotes)
            c_tps = {ck: self._tp(ck, rt, sm, "preserve", event_id=ev_id, quotes=quotes) for ck in children}
            if old_p and new_p:
                tp_o = self._tp(old_p, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                tp_n = self._tp(new_p, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                for ck in children:
                    if ck != old_p:
                        r1 = self._rel(tp_o, c_tps[ck], "上下级机构", "detach", event_id=ev_id, quotes=quotes)
                        self._ao(ev_id, "B", "Detach", "E_H", 12, "改隶", relation_id=r1, source_ids=[self.entities[old_p]], target_ids=[self.entities[ck]], quotes=quotes)
                    if ck != new_p:
                        r2 = self._rel(tp_n, c_tps[ck], "上下级机构", "attach", event_id=ev_id, control_mode=cm, quotes=quotes)
                        self._ao(ev_id, "B", "Attach", "E_H", 12, "改隶", relation_id=r2, source_ids=[self.entities[new_p]], target_ids=[self.entities[ck]], quotes=quotes)
            elif old_p:
                tp_o = self._tp(old_p, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                for ck in children:
                    if ck == old_p:
                        continue
                    r1 = self._rel(tp_o, c_tps[ck], "上下级机构", "detach", event_id=ev_id, quotes=quotes)
                    self._ao(ev_id, "B", "Detach", "E_H", 11, "转为独立", relation_id=r1, source_ids=[self.entities[old_p]], target_ids=[self.entities[ck]], quotes=quotes)
            elif new_p:
                tp_n = self._tp(new_p, rt, sm, "preserve", event_id=ev_id, quotes=quotes)
                code, label = (13, "多头统属") if cm == "dual" else (10, "划为下属")
                for ck in children:
                    if ck == new_p:
                        continue
                    r2 = self._rel(tp_n, c_tps[ck], "上下级机构", "attach", event_id=ev_id, control_mode=cm, quotes=quotes)
                    self._ao(ev_id, "B", "Attach", "E_H", code, label, relation_id=r2, source_ids=[self.entities[new_p]], target_ids=[self.entities[ck]], quotes=quotes)
            return

        if op == "ev_staff":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "编制变动")
            oid = self._require(item["org"], "ev_staff.org")
            off_id = self._require(item["office"], "ev_staff.office")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            is_q = bool(item.get("is_quota_update"))
            ev_id = self._event(rt, sm, [{"entity_id": oid, "role": "org"}, {"entity_id": off_id, "role": "office"}], quotes)
            tp_o = self._tp(item["org"], rt, sm, "preserve", event_id=ev_id, quotes=quotes)
            off_eff = "preserve" if is_q else ("activate" if act == "assign" else "deactivate")
            tp_off = self._tp(
                item["office"], rt, sm, off_eff, event_id=ev_id,
                office_role=item.get("office_role"), personnel_track=item.get("personnel_track"),
                grade=item.get("grade"), appointment_note=item.get("appointment_note"), quotes=quotes,
            )
            rid = self._rel(
                tp_o, tp_off, "编制隶属", act, event_id=ev_id,
                staff_role=item.get("staff_role"), quota_min=item.get("quota_min"),
                quota_max=item.get("quota_max"), quota_text=item.get("quota_text"),
                quota_scope=item.get("quota_scope"), quotes=quotes,
            )
            if is_q:
                self._ao(ev_id, "D", "UpdateAttr", "E_S", 24, "员额增减", relation_id=rid, source_ids=[oid], target_ids=[off_id],
                         payload={"quota_min": item.get("quota_min"), "quota_max": item.get("quota_max"), "quota_text": item.get("quota_text")}, quotes=quotes)
            elif act == "assign":
                self._ao(ev_id, "C", "Assign", "E_S", 18, "增置职位", relation_id=rid, source_ids=[oid], target_ids=[off_id], quotes=quotes)
            else:
                self._ao(ev_id, "C", "Revoke", "E_S", 19, "省罢职位", relation_id=rid, source_ids=[oid], target_ids=[off_id], quotes=quotes)
            return

        if op == "ev_concurrent":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or "兼领/兼管")
            if item["holder"] == item["target"]:
                raise ValueError(f"{op_label}: ev_concurrent 不允许自环")
            hid, tid = self._require(item["holder"], "ev_concurrent.holder"), self._require(item["target"], "ev_concurrent.target")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            htype = self.entity_meta[item["holder"]]["type"]
            ev_id = self._event(rt, sm, [{"entity_id": hid, "role": "holder"}, {"entity_id": tid, "role": "target"}], quotes)
            tp_h = self._tp(item["holder"], rt, sm, "preserve", event_id=ev_id, quotes=quotes)
            tp_t = self._tp(item["target"], rt, sm, "preserve", event_id=ev_id, quotes=quotes)
            edge_act = "attach" if (htype == "机构" and act == "assign") else ("detach" if htype == "机构" else act)
            rid = self._rel(tp_h, tp_t, "兼管", edge_act, event_id=ev_id, quotes=quotes)
            if htype == "机构":
                self._ao(ev_id, "B", "Attach" if act == "assign" else "Detach", "E_H", 13, "机构兼管", relation_id=rid, source_ids=[hid], target_ids=[tid], quotes=quotes)
            else:
                self._ao(ev_id, "C", "Assign" if act == "assign" else "Revoke", "E_S", 20, "官职兼领与复专", relation_id=rid, source_ids=[hid], target_ids=[tid], quotes=quotes)
            return

        if op == "ev_duty_assign":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or item.get("duty_name") or "职事增减")
            eid = self._require(item["key"], "ev_duty_assign.key")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            did = self._ensure_duty(item["duty_name"], item.get("category") or "综合政务", sm)
            ev_id = self._event(rt, sm, [{"entity_id": eid, "role": "holder"}], quotes)
            tp_id = self._tp(item["key"], rt, sm, "preserve", event_id=ev_id, quotes=quotes)
            cur = self.conn.execute(
                "INSERT INTO DutyAssignments(event_id, duty_id, timepoint_id, entity_id, action, is_shared) VALUES (?, ?, ?, ?, ?, 0)",
                (ev_id, did, tp_id, eid, act),
            )
            self._cite("DutyAssignments", int(cur.lastrowid), quotes)
            self._ao(ev_id, "C", "Assign" if act == "assign" else "Revoke", "E_D", 14, "机构职事增减",
                     timepoint_id=tp_id, target_ids=[eid], payload={"duty_id": did, "duty_name": item["duty_name"]}, quotes=quotes)
            return

        if op == "ev_duty_transfer":
            rt = item.get("raw_time") or "原文未载"
            sm = str(item.get("summary") or item.get("duty_name") or "职事移交")
            fkeys = list(item.get("from_keys") or [])
            tkeys = list(item.get("to_keys") or [])
            if not fkeys or not tkeys:
                raise ValueError(f"{op_label}: ev_duty_transfer 必须提供非空 from_keys 与 to_keys")
            did = self._ensure_duty(item["duty_name"], item.get("category") or "综合政务", sm)
            f_ids = [self._require(k, "ev_duty_transfer.from") for k in fkeys]
            t_ids = [self._require(k, "ev_duty_transfer.to") for k in tkeys]
            parts = [{"entity_id": i, "role": "duty_giver"} for i in f_ids] + [{"entity_id": i, "role": "duty_receiver"} for i in t_ids]
            ev_id = self._event(rt, sm, parts, quotes)
            f_eff = item.get("from_effect") if item.get("from_effect") in {"preserve", "deactivate"} else "preserve"
            t_eff = item.get("to_effect") if item.get("to_effect") in {"preserve", "activate"} else "preserve"
            for fk in fkeys:
                tp_f = self._tp(fk, rt, sm, f_eff, event_id=ev_id, quotes=quotes)
                cur = self.conn.execute(
                    "INSERT INTO DutyAssignments(event_id, duty_id, timepoint_id, entity_id, action, is_shared) VALUES (?, ?, ?, ?, 'revoke', 0)",
                    (ev_id, did, tp_f, self.entities[fk]),
                )
                self._cite("DutyAssignments", int(cur.lastrowid), quotes)
                self._ao(ev_id, "C", "Revoke", "E_D", 15, "机构职事移交", timepoint_id=tp_f, source_ids=[self.entities[fk]], target_ids=t_ids,
                         payload={"duty_id": did, "duty_name": item["duty_name"]}, quotes=quotes)
            for tk in tkeys:
                tp_t = self._tp(tk, rt, sm, t_eff, event_id=ev_id, quotes=quotes)
                cur = self.conn.execute(
                    "INSERT INTO DutyAssignments(event_id, duty_id, timepoint_id, entity_id, action, is_shared) VALUES (?, ?, ?, ?, 'assign', 0)",
                    (ev_id, did, tp_t, self.entities[tk]),
                )
                self._cite("DutyAssignments", int(cur.lastrowid), quotes)
                self._ao(ev_id, "C", "Assign", "E_D", 15, "机构职事移交", timepoint_id=tp_t, source_ids=f_ids, target_ids=[self.entities[tk]],
                         payload={"duty_id": did, "duty_name": item["duty_name"]}, quotes=quotes)
            return

        if op == "conflict":
            ctype = item.get("conflict_type") if item.get("conflict_type") in VALID_CONFLICT_TYPES else "fact_conflict"
            ek = item.get("entity_key")
            eid = self.entities.get(ek) if ek else None
            sm = str(item.get("summary") or "史料异说")
            srcs = [{"dict_entry_id": did, "quotation": q} for did, q in quotes]
            cur = self.conn.execute(
                "INSERT INTO DataConflicts(entity_id, conflict_type, summary, sources_json, resolution_status) VALUES (?, ?, ?, ?, 'coexist')",
                (eid, ctype, sm, json.dumps(srcs, ensure_ascii=False)),
            )
            self._cite("DataConflicts", int(cur.lastrowid), quotes)
            return

        raise ValueError(f"{op_label}: 不支持的 op 类型 {op!r}")

    def finalize(self) -> dict[str, Any]:
        for ck, canon_k in self.pending_canon:
            if ck in self.entities and canon_k in self.entities and self.entities[ck] != self.entities[canon_k]:
                self.conn.execute("UPDATE Entities SET canonical_entity_id = ? WHERE id = ?", (self.entities[canon_k], self.entities[ck]))
        self.conn.execute("INSERT OR REPLACE INTO SchemaMeta(key, value) VALUES ('schema_version', '2')")
        self.conn.execute("INSERT OR REPLACE INTO SchemaMeta(key, value) VALUES ('pipeline', 'v6_route_a')")
        self.conn.commit()
        fk = self.conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk:
            raise RuntimeError(f"Foreign key violation: {fk[:5]}")
        stats: dict[str, Any] = {}
        for tbl in (
            "Entities", "EntityAliases", "Events", "Timepoints", "NormalizedTimes",
            "Relationships", "Duties", "DutyAssignments", "DutyEvolutions",
            "AtomicOperations", "Citations", "DataConflicts",
        ):
            stats[tbl] = int(self.conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
        stats["covered_dict_entries"] = int(
            self.conn.execute("SELECT COUNT(DISTINCT dict_entry_id) FROM Citations WHERE dict_entry_id IS NOT NULL").fetchone()[0]
        )
        stats["duplicate_titles"] = self.conn.execute(
            "SELECT title, type, COUNT(*) c FROM Entities GROUP BY 1,2 HAVING c > 1"
        ).fetchall()
        self.conn.close()
        return stats


def validate_batch_ops(
    skeleton: dict[str, Any],
    batch_ops: list[dict[str, Any]],
    dict_entries: dict[int, dict[str, Any]],
    entry_blobs: dict[int, str],
    tmp_db: Path,
) -> list[str]:
    """Dry-run one batch against the global skeleton in a scratch DB, returning all exact errors."""
    errors: list[str] = []
    mat = RouteAMaterializer(tmp_db, dict_entries, entry_blobs)
    try:
        mat.apply_skeleton(skeleton)
        # Register any batch-local entity ops first (preserving original indices for error reporting)
        for idx, item in enumerate(batch_ops):
            if isinstance(item, dict) and str(item.get("op") or "").strip() == "entity":
                try:
                    mat.apply_op(item, op_label=f"ops[{idx}]")
                except Exception as exc:
                    msg = str(exc)
                    if not msg.startswith("ops["):
                        msg = f"ops[{idx}](entity): {type(exc).__name__}: {msg}"
                    errors.append(msg)
        for idx, item in enumerate(batch_ops):
            if isinstance(item, dict) and str(item.get("op") or "").strip() == "entity":
                continue
            try:
                mat.apply_op(item, op_label=f"ops[{idx}]")
            except Exception as exc:
                msg = str(exc)
                if not msg.startswith("ops["):
                    op_name = item.get("op") if isinstance(item, dict) else "?"
                    msg = f"ops[{idx}]({op_name}): {type(exc).__name__}: {msg}"
                errors.append(msg)
        if not errors:
            mat.finalize()
    finally:
        try:
            mat.conn.close()
        except Exception:
            pass
        for p in (tmp_db, Path(str(tmp_db) + "-wal"), Path(str(tmp_db) + "-shm")):
            if p.exists():
                p.unlink()
    return errors
