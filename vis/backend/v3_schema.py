"""Pure V3 decoupled temporal-graph SQLite schema, calendar helper, and deterministic 25-subtype compiler.

Architectural principles (zero V1/V2 legacy coupling):
1. `TimeExpressions` is a shared normalized temporal value table referenced by `Events`,
   `EntityStates`, `Relations`, `DutyAssignments`, and `DutyEvolutions`. Recording a relation
   or duty edge NEVER fabricates or mutates an entity's lifecycle table (`EntityStates`).
2. `EntityStates` stores ONLY an entity's own existence/lifecycle transitions (`activate`,
   `deactivate`, `attest`, `preserve`, `ignore`) and intrinsic attributes (`duty_state`,
   `office_role`, `personnel_track`, `grade`, `appointment_note`).
3. `Relations` links `(subject_entity_id, object_entity_id, time_id)` directly with explicit
   `edge_action` (`attach/detach/assign/revoke/evolve/attest`), `evolve_kind`, `control_mode`,
   and staffing quota columns — making self-loops (`CHECK`) and single-edge date skew (`R4`)
   impossible by construction.
4. `DutyAssignments` + `DutyEvolutions` are the SOLE relational source of truth for `E_D`.
5. `AtomicOperations` is 100% deterministically compiled from the strongly-typed base tables
   via `compile_atomic_operations(conn)` — never hand-written or drifted.
"""

from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sqlite3
from typing import Any

try:
    from vis.backend.normalize_times import normalize_time
except ImportError:
    from normalize_times import normalize_time

PRODUCTION_V3_DDL = """
PRAGMA foreign_keys = ON;

CREATE TABLE TimeExpressions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    raw_time TEXT NOT NULL UNIQUE,
    time_type TEXT NOT NULL CHECK(time_type IN (
        'exact', 'range', 'bounded', 'undated', 'pre_song', 'unresolved'
    )),
    year_start INTEGER,
    year_end INTEGER,
    month INTEGER,
    day INTEGER,
    is_leap_month INTEGER NOT NULL DEFAULT 0 CHECK(is_leap_month IN (0, 1)),
    end_month INTEGER,
    end_day INTEGER,
    end_is_leap_month INTEGER NOT NULL DEFAULT 0 CHECK(end_is_leap_month IN (0, 1)),
    sort_order INTEGER,
    parse_note TEXT
);

CREATE TABLE Entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('机构', '官职')),
    canonical_entity_id INTEGER REFERENCES Entities(id),
    inst_category TEXT CHECK(inst_category IS NULL OR inst_category IN (
        '内廷机构', '中央机构', '路级机构', '州县机构', '军队机构'
    )),
    identity_note TEXT,
    source_entry_id INTEGER,
    UNIQUE(title, type)
);

CREATE TABLE EntityAliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    alias TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('简称', '全称', '别称', '旧称')),
    period TEXT,
    UNIQUE(entity_id, alias)
);

CREATE TABLE Events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_id INTEGER NOT NULL REFERENCES TimeExpressions(id),
    summary TEXT NOT NULL,
    participants_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE EntityStates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    time_id INTEGER NOT NULL REFERENCES TimeExpressions(id),
    event_id INTEGER REFERENCES Events(id),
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
    appointment_note TEXT,
    attr_update_kind TEXT CHECK(attr_update_kind IS NULL OR attr_update_kind IN (
        'quota', 'grade', 'duty_state', 'office_role', 'personnel_track', 'nature'
    )),
    attr_payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE Relations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    time_id INTEGER NOT NULL REFERENCES TimeExpressions(id),
    subject_entity_id INTEGER NOT NULL REFERENCES Entities(id),
    object_entity_id INTEGER NOT NULL REFERENCES Entities(id),
    relation_type TEXT NOT NULL CHECK(relation_type IN (
        '上下级机构', '官职上下级', '编制隶属', '兼管', '官职兼任', '前后演变', '统称与实例'
    )),
    edge_action TEXT NOT NULL CHECK(edge_action IN (
        'attach', 'detach', 'assign', 'revoke', 'evolve', 'attest'
    )),
    evolve_kind TEXT CHECK(evolve_kind IS NULL OR evolve_kind IN (
        'rename', 'reorganize', 'split_sub', 'split_whole',
        'merge_into', 'merge_new', 'office_split', 'office_merge'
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
    )),
    is_quota_update INTEGER NOT NULL DEFAULT 0 CHECK(is_quota_update IN (0, 1)),
    summary TEXT NOT NULL DEFAULT '',
    CHECK(subject_entity_id != object_entity_id)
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
    time_id INTEGER NOT NULL REFERENCES TimeExpressions(id),
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    duty_id INTEGER NOT NULL REFERENCES Duties(id),
    action TEXT NOT NULL CHECK(action IN ('assign', 'revoke', 'attest')),
    is_shared INTEGER NOT NULL DEFAULT 0 CHECK(is_shared IN (0, 1)),
    scope_note TEXT,
    summary TEXT NOT NULL DEFAULT ''
);

CREATE TABLE DutyEvolutions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER REFERENCES Events(id),
    time_id INTEGER NOT NULL REFERENCES TimeExpressions(id),
    entity_id INTEGER REFERENCES Entities(id),
    source_duty_id INTEGER NOT NULL REFERENCES Duties(id),
    target_duty_id INTEGER NOT NULL REFERENCES Duties(id),
    op_type TEXT NOT NULL CHECK(op_type IN ('split', 'merge')),
    summary TEXT NOT NULL DEFAULT '',
    CHECK(source_duty_id != target_duty_id)
);

CREATE TABLE AtomicOperations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES Events(id),
    state_id INTEGER REFERENCES EntityStates(id),
    relation_id INTEGER REFERENCES Relations(id),
    duty_assignment_id INTEGER REFERENCES DutyAssignments(id),
    duty_evolution_id INTEGER REFERENCES DutyEvolutions(id),
    axis TEXT NOT NULL CHECK(axis IN ('A', 'B', 'C', 'D')),
    op TEXT NOT NULL CHECK(op IN (
        'Add', 'Remove', 'Transform',
        'Attach', 'Detach',
        'Assign', 'Revoke',
        'UpdateAttr'
    )),
    edge_kind TEXT CHECK(edge_kind IS NULL OR edge_kind IN ('E_H', 'E_S', 'E_D', 'E_T')),
    subtype_code INTEGER CHECK(subtype_code IS NULL OR (subtype_code >= 1 AND subtype_code <= 25)),
    subtype_label TEXT,
    source_ids_json TEXT NOT NULL DEFAULT '[]',
    target_ids_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE Citations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_table TEXT NOT NULL CHECK(target_table IN (
        'Entities', 'EntityAliases', 'Events', 'EntityStates',
        'Relations', 'DutyAssignments', 'DutyEvolutions'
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
    state_id INTEGER REFERENCES EntityStates(id),
    relation_id INTEGER REFERENCES Relations(id),
    conflict_type TEXT NOT NULL CHECK(conflict_type IN (
        'date_conflict', 'lifecycle_conflict', 'fact_conflict'
    )),
    summary TEXT NOT NULL,
    sources_json TEXT NOT NULL DEFAULT '[]',
    resolution_status TEXT NOT NULL DEFAULT 'coexist' CHECK(resolution_status IN (
        'open', 'coexist', 'resolved'
    ))
);

CREATE TABLE SchemaMeta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX idx_v3_entities_type ON Entities(type);
CREATE INDEX idx_v3_entities_canonical ON Entities(canonical_entity_id);
CREATE INDEX idx_v3_entities_source_entry ON Entities(source_entry_id);
CREATE INDEX idx_v3_aliases_entity ON EntityAliases(entity_id);
CREATE INDEX idx_v3_events_time ON Events(time_id);
CREATE INDEX idx_v3_states_entity ON EntityStates(entity_id);
CREATE INDEX idx_v3_states_time ON EntityStates(time_id);
CREATE INDEX idx_v3_states_event ON EntityStates(event_id);
CREATE INDEX idx_v3_relations_subject ON Relations(subject_entity_id);
CREATE INDEX idx_v3_relations_object ON Relations(object_entity_id);
CREATE INDEX idx_v3_relations_type ON Relations(relation_type);
CREATE INDEX idx_v3_relations_time ON Relations(time_id);
CREATE INDEX idx_v3_relations_event ON Relations(event_id);
CREATE INDEX idx_v3_duty_assign_entity ON DutyAssignments(entity_id);
CREATE INDEX idx_v3_duty_assign_duty ON DutyAssignments(duty_id);
CREATE INDEX idx_v3_duty_assign_event ON DutyAssignments(event_id);
CREATE INDEX idx_v3_duty_evo_event ON DutyEvolutions(event_id);
CREATE INDEX idx_v3_ao_event ON AtomicOperations(event_id);
CREATE INDEX idx_v3_ao_relation ON AtomicOperations(relation_id);
CREATE INDEX idx_v3_ao_state ON AtomicOperations(state_id);
CREATE INDEX idx_v3_ao_duty_assign ON AtomicOperations(duty_assignment_id);
CREATE INDEX idx_v3_citations_target ON Citations(target_table, target_id);
CREATE INDEX idx_v3_citations_entry ON Citations(dict_entry_id);
CREATE INDEX idx_v3_conflicts_entity ON DataConflicts(entity_id);
"""

# General Song historical period expressions (zero single-entry hardcoding)
TIME_OVERRIDES: dict[
    str,
    tuple[str, int | None, int | None, int | None, int | None, int, int | None, int | None, int, str],
] = {
    "宋初": ("bounded", 960, 976, None, None, 0, None, None, 0, "宋初（太祖朝，960—976）"),
    "北宋初": ("bounded", 960, 976, None, None, 0, None, None, 0, "北宋初（太祖朝，960—976）"),
    "国初": ("bounded", 960, 976, None, None, 0, None, None, 0, "国初（太祖朝，960—976）"),
    "宋前期": ("bounded", 960, 1081, None, None, 0, None, None, 0, "宋前期（元丰改制前）"),
    "北宋前期": ("bounded", 960, 1081, None, None, 0, None, None, 0, "北宋前期（元丰改制前）"),
    "北宋": ("bounded", 960, 1127, None, None, 0, None, None, 0, "北宋时期(960—1127)"),
    "南宋": ("bounded", 1127, 1279, None, None, 0, None, None, 0, "南宋时期(1127—1279)"),
    "南宋初": ("bounded", 1127, 1135, None, None, 0, None, None, 0, "南宋初（建炎至绍兴初，1127—1135）"),
    "南渡初": ("bounded", 1127, 1135, None, None, 0, None, None, 0, "南渡初（建炎至绍兴初，1127—1135）"),
    "南渡后": ("bounded", 1127, 1279, None, None, 0, None, None, 0, "南渡后(1127—1279)"),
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
    "唐": ("pre_song", 618, 907, None, None, 0, None, None, 0, "宋前源流：唐"),
    "唐代": ("pre_song", 618, 907, None, None, 0, None, None, 0, "宋前源流：唐"),
    "五代": ("pre_song", 907, 960, None, None, 0, None, None, 0, "宋前源流：五代"),
    "后周": ("pre_song", 951, 960, None, None, 0, None, None, 0, "宋前源流：后周"),
    "后唐": ("pre_song", 923, 936, None, None, 0, None, None, 0, "宋前源流：后唐"),
    "隋": ("pre_song", 581, 618, None, None, 0, None, None, 0, "宋前源流：隋"),
    "汉": ("pre_song", -202, 220, None, None, 0, None, None, 0, "宋前源流：汉"),
}

SUBTYPE_CODE_TO_EVOLVE_KIND: dict[int, str] = {
    3: "reorganize",
    4: "split_sub",
    5: "split_whole",
    6: "office_split",
    7: "merge_into",
    8: "merge_new",
    9: "office_merge",
    22: "rename",
    23: "rename",
}

EVOLVE_KIND_META: dict[str, tuple[str, str, int, str, bool, bool]] = {
    # evolve_kind -> (axis, op, subtype_code, subtype_label, source_survives, target_preexists)
    "reorganize": ("A", "Transform", 3, "机构改置", False, False),
    "split_sub": ("A", "Transform", 4, "分出独立机构", True, False),
    "split_whole": ("A", "Transform", 5, "整体拆分为新机构", False, False),
    "office_split": ("A", "Transform", 6, "职位分拆", False, False),
    "merge_into": ("A", "Transform", 7, "并入既有机构", False, True),
    "merge_new": ("A", "Transform", 8, "合成新机构", False, False),
    "office_merge": ("A", "Transform", 9, "职位合并", False, False),
}

V3_CORE_TABLES = (
    "TimeExpressions",
    "Entities",
    "EntityAliases",
    "Events",
    "EntityStates",
    "Relations",
    "Duties",
    "DutyAssignments",
    "DutyEvolutions",
    "AtomicOperations",
    "Citations",
    "DataConflicts",
)


def parse_raw_time(
    raw_time: str,
) -> tuple[
    str,
    int | None,
    int | None,
    int | None,
    int | None,
    int,
    int | None,
    int | None,
    int,
    int | None,
    str | None,
]:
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
    for pre in (
        "东汉", "西汉", "三国", "魏晋", "晋代", "南北朝", "隋代", "隋文帝", "隋炀帝",
        "唐初", "唐高宗", "唐玄宗", "唐德宗", "唐末", "晚唐", "五代", "后梁", "后唐", "后晋", "后汉", "后周",
    ):
        if rt.startswith(pre):
            nt = normalize_time(rt)
            return (
                "pre_song", nt.year_start, nt.year_end, nt.month, nt.day,
                int(bool(nt.is_leap_month)), nt.end_month, nt.end_day,
                int(bool(nt.end_is_leap_month)), nt.sort_order, f"宋前源流：{rt}",
            )
    nt = normalize_time(rt)
    return (
        nt.time_type, nt.year_start, nt.year_end, nt.month, nt.day,
        int(bool(nt.is_leap_month)), nt.end_month, nt.end_day,
        int(bool(nt.end_is_leap_month)), nt.sort_order, nt.parse_note,
    )


def ensure_time_expression(conn: sqlite3.Connection, raw_time: str, *, allow_unresolved: bool = False) -> tuple[int, str]:
    """Insert or return existing TimeExpressions.id for raw_time. Returns (time_id, time_type)."""
    rt = (raw_time or "").strip() or "原文未载"
    row = conn.execute("SELECT id, time_type FROM TimeExpressions WHERE raw_time = ?", (rt,)).fetchone()
    if row:
        return int(row[0]), str(row[1])
    tt, ys, ye, mo, dy, lp, emo, edy, elp, sort_order, note = parse_raw_time(rt)
    if tt == "unresolved" and not allow_unresolved:
        raise ValueError(f"无法解析时间表达 raw_time={rt!r}（请改用原文标准年号/时期或 '原文未载'）")
    cur = conn.execute(
        """INSERT INTO TimeExpressions(
            raw_time, time_type, year_start, year_end, month, day, is_leap_month,
            end_month, end_day, end_is_leap_month, sort_order, parse_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (rt, tt, ys, ye, mo, dy, lp, emo, edy, elp, sort_order, note),
    )
    return int(cur.lastrowid), tt


def detect_schema_version(conn: sqlite3.Connection) -> int:
    """Return 3 for decoupled V3 DBs, 2 for V2 DBs, 1 for legacy V1 DBs."""
    tables = {
        str(r[0])
        for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    }
    if {"TimeExpressions", "EntityStates", "Relations"}.issubset(tables):
        return 3
    if "SchemaMeta" in tables:
        row = conn.execute("SELECT value FROM SchemaMeta WHERE key='schema_version'").fetchone()
        if row:
            try:
                return int(str(row[0]).strip())
            except ValueError:
                pass
    if {"Timepoints", "Relationships", "AtomicOperations"}.issubset(tables):
        return 2
    return 1


def compile_atomic_operations(conn: sqlite3.Connection) -> int:
    """Deterministically compile `AtomicOperations` (4 axes, 25 subtypes) purely from V3 base tables.

    Clears and rebuilds `AtomicOperations` inside the current transaction so base tables remain
    the SOLE source of truth. Returns number of compiled AtomicOperations rows.
    """
    conn.execute("DELETE FROM AtomicOperations")

    entities = {
        int(r[0]): {"title": str(r[1]), "type": str(r[2])}
        for r in conn.execute("SELECT id, title, type FROM Entities").fetchall()
    }
    duties = {
        int(r[0]): {"name": str(r[1]), "category": str(r[2])}
        for r in conn.execute("SELECT id, canonical_name, category FROM Duties").fetchall()
    }

    inserted = 0

    def emit(
        event_id: int,
        axis: str,
        op: str,
        edge_kind: str | None,
        subtype_code: int,
        subtype_label: str,
        *,
        state_id: int | None = None,
        relation_id: int | None = None,
        duty_assignment_id: int | None = None,
        duty_evolution_id: int | None = None,
        source_ids: list[int] | None = None,
        target_ids: list[int] | None = None,
        payload: dict[str, Any] | None = None,
    ) -> None:
        nonlocal inserted
        conn.execute(
            """INSERT INTO AtomicOperations(
                event_id, state_id, relation_id, duty_assignment_id, duty_evolution_id,
                axis, op, edge_kind, subtype_code, subtype_label,
                source_ids_json, target_ids_json, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                event_id,
                state_id,
                relation_id,
                duty_assignment_id,
                duty_evolution_id,
                axis,
                op,
                edge_kind,
                subtype_code,
                subtype_label,
                json.dumps(source_ids or [], ensure_ascii=False),
                json.dumps(target_ids or [], ensure_ascii=False),
                json.dumps(payload or {}, ensure_ascii=False),
            ),
        )
        inserted += 1

    # Track (event_id, entity_id) consumed by E_T / E_S transitions so EntityStates doesn't double-emit #1/#2
    et_sources: set[tuple[int, int]] = set()
    et_targets: set[tuple[int, int]] = set()
    staff_office_consumed: set[tuple[int, int]] = set()

    # 1. Relations with event_id IS NOT NULL
    rel_rows = conn.execute(
        """SELECT id, event_id, subject_entity_id, object_entity_id, relation_type,
                  edge_action, evolve_kind, control_mode, staff_role,
                  quota_min, quota_max, quota_text, quota_scope, is_quota_update
           FROM Relations
           WHERE event_id IS NOT NULL
           ORDER BY id"""
    ).fetchall()

    # Pre-index hierarchy reparent pairs (event_id, child_id) & staff transfer pairs (event_id, office_id)
    hier_actions_by_ev_child: dict[tuple[int, int], set[str]] = defaultdict(set)
    staff_actions_by_ev_office: dict[tuple[int, int], set[str]] = defaultdict(set)
    for r in rel_rows:
        ev_id = int(r[1])
        obj_id = int(r[3])
        rtype = str(r[4])
        act = str(r[5])
        if rtype == "上下级机构" and act in ("attach", "detach"):
            hier_actions_by_ev_child[(ev_id, obj_id)].add(act)
        elif rtype == "编制隶属" and act in ("assign", "revoke") and not int(r[13] or 0):
            staff_actions_by_ev_office[(ev_id, obj_id)].add(act)

    # Also track which entities were deactivated in the same event (for detach reason annotation)
    deact_in_event = {
        (int(r[0]), int(r[1]))
        for r in conn.execute(
            "SELECT event_id, entity_id FROM EntityStates WHERE event_id IS NOT NULL AND lifecycle_effect = 'deactivate'"
        ).fetchall()
    }

    for r in rel_rows:
        rid, ev_id, sid, oid = int(r[0]), int(r[1]), int(r[2]), int(r[3])
        rtype, act, ekind, cmode = str(r[4]), str(r[5]), r[6], r[7]
        qmin, qmax, qtext, is_q = r[9], r[10], r[11], int(r[13] or 0)
        subj_meta = entities.get(sid, {"title": f"#{sid}", "type": "机构"})
        obj_meta = entities.get(oid, {"title": f"#{oid}", "type": "机构"})

        if rtype == "前后演变":
            et_sources.add((ev_id, sid))
            et_targets.add((ev_id, oid))
            if ekind == "rename":
                is_off = subj_meta["type"] == "官职"
                code, label = (23, "官职改称") if is_off else (22, "机构改名")
                emit(
                    ev_id, "D", "UpdateAttr", "E_T", code, label,
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                    payload={"old_title": subj_meta["title"], "new_title": obj_meta["title"]},
                )
            else:
                meta = EVOLVE_KIND_META.get(str(ekind or "reorganize"))
                if meta is None:
                    meta = EVOLVE_KIND_META["reorganize"]
                axis, op_name, code, label, src_surv, tgt_pre = meta
                emit(
                    ev_id, axis, op_name, "E_T", code, label,
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                    payload={"source_survives": src_surv, "target_preexists": tgt_pre, "evolve_kind": ekind},
                )

        elif rtype == "上下级机构" and act in ("attach", "detach"):
            acts = hier_actions_by_ev_child[(ev_id, oid)]
            if "attach" in acts and "detach" in acts:
                emit(
                    ev_id, "B", "Attach" if act == "attach" else "Detach", "E_H", 12, "改隶",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                )
            elif act == "attach":
                if cmode == "dual":
                    emit(
                        ev_id, "B", "Attach", "E_H", 13, "多头统属",
                        relation_id=rid, source_ids=[sid], target_ids=[oid],
                        payload={"sub_variant": "13a_dual"},
                    )
                else:
                    emit(
                        ev_id, "B", "Attach", "E_H", 10, "划为下属",
                        relation_id=rid, source_ids=[sid], target_ids=[oid],
                    )
            else:
                if cmode == "dual":
                    emit(
                        ev_id, "B", "Detach", "E_H", 13, "解除多头统属",
                        relation_id=rid, source_ids=[sid], target_ids=[oid],
                        payload={"sub_variant": "13a_dual"},
                    )
                else:
                    pl = {"reason": "entity_abolished"} if (ev_id, oid) in deact_in_event else {}
                    emit(
                        ev_id, "B", "Detach", "E_H", 11, "转为独立",
                        relation_id=rid, source_ids=[sid], target_ids=[oid],
                        payload=pl,
                    )

        elif rtype == "兼管" and act in ("attach", "detach", "assign", "revoke"):
            if subj_meta["type"] == "机构":
                is_add = act in ("attach", "assign")
                emit(
                    ev_id, "B", "Attach" if is_add else "Detach", "E_H", 13,
                    "机构兼管" if is_add else "解除机构兼管",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                    payload={"sub_variant": "13b_concurrent"},
                )
            else:
                is_add = act in ("assign", "attach")
                emit(
                    ev_id, "C", "Assign" if is_add else "Revoke", "E_S", 20, "官职兼领与复专",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                    payload={"sub_variant": "20a_concurrent"},
                )

        elif rtype == "官职兼任" and act in ("assign", "revoke"):
            emit(
                ev_id, "C", "Assign" if act == "assign" else "Revoke", "E_S", 20, "官职兼任变动",
                relation_id=rid, source_ids=[sid], target_ids=[oid],
                payload={"sub_variant": "20b_office_concurrent"},
            )

        elif rtype == "编制隶属" and act in ("assign", "revoke"):
            staff_office_consumed.add((ev_id, oid))
            acts = staff_actions_by_ev_office[(ev_id, oid)]
            if is_q:
                emit(
                    ev_id, "D", "UpdateAttr", "E_S", 24, "员额增减",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                    payload={"quota_min": qmin, "quota_max": qmax, "quota_text": qtext},
                )
            elif "assign" in acts and "revoke" in acts:
                emit(
                    ev_id, "C", "Assign" if act == "assign" else "Revoke", "E_S", 21, "官职归属变更",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                )
            elif act == "assign":
                emit(
                    ev_id, "C", "Assign", "E_S", 18, "增置职位",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                )
            else:
                emit(
                    ev_id, "C", "Revoke", "E_S", 19, "省罢职位",
                    relation_id=rid, source_ids=[sid], target_ids=[oid],
                )

    # 2. EntityStates with event_id IS NOT NULL (#1 Add, #2 Remove, #24/#25 UpdateAttr)
    state_rows = conn.execute(
        """SELECT id, entity_id, event_id, lifecycle_effect,
                  duty_state, office_role, personnel_track, grade,
                  attr_update_kind, attr_payload_json
           FROM EntityStates
           WHERE event_id IS NOT NULL
           ORDER BY id"""
    ).fetchall()
    for s in state_rows:
        st_id, eid, ev_id, eff = int(s[0]), int(s[1]), int(s[2]), str(s[3])
        attr_kind = s[8]
        attr_pl_raw = s[9]
        if eff == "activate" and (ev_id, eid) not in et_targets and (ev_id, eid) not in staff_office_consumed:
            emit(ev_id, "A", "Add", None, 1, "设置", state_id=st_id, target_ids=[eid])
        elif eff == "deactivate" and (ev_id, eid) not in et_sources and (ev_id, eid) not in staff_office_consumed:
            emit(ev_id, "A", "Remove", None, 2, "罢废", state_id=st_id, source_ids=[eid])
        if attr_kind:
            try:
                pl = json.loads(attr_pl_raw or "{}")
                if not isinstance(pl, dict):
                    pl = {}
            except Exception:
                pl = {}
            pl.setdefault("attr_kind", attr_kind)
            if s[4] is not None:
                pl.setdefault("duty_state", s[4])
            if s[5] is not None:
                pl.setdefault("office_role", s[5])
            if s[6] is not None:
                pl.setdefault("personnel_track", s[6])
            if s[7] is not None:
                pl.setdefault("grade", s[7])
            code, label = (24, "员额增减") if attr_kind == "quota" else (25, "品级与性质变更")
            emit(
                ev_id, "D", "UpdateAttr", None, code, label,
                state_id=st_id, source_ids=[eid], target_ids=[eid], payload=pl,
            )

    # 3. DutyAssignments with event_id IS NOT NULL (#14/#15/#16/#17)
    da_rows = conn.execute(
        """SELECT id, event_id, entity_id, duty_id, action, is_shared, scope_note
           FROM DutyAssignments
           WHERE event_id IS NOT NULL
           ORDER BY id"""
    ).fetchall()
    da_groups: dict[tuple[int, int], list[tuple[int, int, int, int, str, int, str | None]]] = defaultdict(list)
    for row in da_rows:
        da_groups[(int(row[1]), int(row[3]))].append(
            (int(row[0]), int(row[1]), int(row[2]), int(row[3]), str(row[4]), int(row[5] or 0), row[6])
        )
    for (ev_id, did), grp in da_groups.items():
        duty_meta = duties.get(did, {"name": f"#{did}", "category": "综合政务"})
        distinct_entities = {item[2] for item in grp}
        if len(distinct_entities) >= 2:
            first_ent = entities.get(grp[0][2], {"type": "机构"})
            is_off = first_ent["type"] == "官职"
            is_shared = any(item[5] == 1 for item in grp)
            code = 17 if is_off else 15
            label = (
                ("官职同期共掌" if is_shared else "官职职事移交")
                if is_off
                else ("机构同期共掌" if is_shared else "机构职事移交")
            )
            sub_var = ("17" if is_off else "15") + ("b_shared" if is_shared else "a_transfer")
            for da_id, _, eid, _, act, _, scope_note in grp:
                ent_meta = entities.get(eid, {"title": f"#{eid}", "type": "机构"})
                op_name = "Revoke" if act == "revoke" else "Assign"
                emit(
                    ev_id, "C", op_name, "E_D", code, label,
                    duty_assignment_id=da_id, source_ids=[eid], target_ids=[did],
                    payload={
                        "holder": ent_meta["title"],
                        "duty": duty_meta["name"],
                        "duty_id": did,
                        "duty_category": duty_meta["category"],
                        "is_shared": is_shared,
                        "sub_variant": sub_var,
                        "scope_note": scope_note or "",
                    },
                )
        else:
            for da_id, _, eid, _, act, is_sh, scope_note in grp:
                ent_meta = entities.get(eid, {"title": f"#{eid}", "type": "机构"})
                is_off = ent_meta["type"] == "官职"
                code, label = (16, "官职职事增减") if is_off else (14, "机构职事增减")
                op_name = "Revoke" if act == "revoke" else "Assign"
                emit(
                    ev_id, "C", op_name, "E_D", code, label,
                    duty_assignment_id=da_id, source_ids=[eid], target_ids=[did],
                    payload={
                        "holder": ent_meta["title"],
                        "duty": duty_meta["name"],
                        "duty_id": did,
                        "duty_category": duty_meta["category"],
                        "is_shared": bool(is_sh),
                        "scope_note": scope_note or "",
                    },
                )

    # 4. DutyEvolutions with event_id IS NOT NULL (#14 split/merge)
    de_rows = conn.execute(
        """SELECT id, event_id, entity_id, source_duty_id, target_duty_id, op_type
           FROM DutyEvolutions
           WHERE event_id IS NOT NULL
           ORDER BY id"""
    ).fetchall()
    de_groups: dict[tuple[int, str, int | None], list[tuple[int, int, int]]] = defaultdict(list)
    for row in de_rows:
        eid_opt = int(row[2]) if row[2] is not None else None
        de_groups[(int(row[1]), str(row[5]), eid_opt)].append((int(row[0]), int(row[3]), int(row[4])))
    for (ev_id, op_type, eid_opt), pairs in de_groups.items():
        first_de_id = pairs[0][0]
        s_dids = sorted({p[1] for p in pairs})
        t_dids = sorted({p[2] for p in pairs})
        holder_title = entities.get(eid_opt, {}).get("title", "") if eid_opt is not None else ""
        emit(
            ev_id, "C", "Transform", "E_D", 14,
            "职事分掌" if op_type == "split" else "职事合掌",
            duty_evolution_id=first_de_id, source_ids=s_dids, target_ids=t_dids,
            payload={
                "domain": "duty",
                "op_type": op_type,
                "holder": holder_title,
                "holder_entity_id": eid_opt,
                "source_duties": [duties.get(d, {}).get("name", f"#{d}") for d in s_dids],
                "target_duties": [duties.get(d, {}).get("name", f"#{d}") for d in t_dids],
            },
        )

    return inserted


def init_v3_db(out_db: Path, *, pipeline_tag: str = "song_bureaucracy_v3") -> sqlite3.Connection:
    """Create a fresh V3 SQLite database (removing any old file at out_db)."""
    out_db = Path(out_db)
    out_db.parent.mkdir(parents=True, exist_ok=True)
    for p in (out_db, Path(str(out_db) + "-wal"), Path(str(out_db) + "-shm")):
        if p.exists():
            p.unlink()
    conn = sqlite3.connect(str(out_db))
    conn.executescript(PRODUCTION_V3_DDL)
    conn.execute("INSERT OR REPLACE INTO SchemaMeta(key, value) VALUES ('schema_version', '3')")
    conn.execute("INSERT OR REPLACE INTO SchemaMeta(key, value) VALUES ('pipeline', ?)", (pipeline_tag,))
    return conn
