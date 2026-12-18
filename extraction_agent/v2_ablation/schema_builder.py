#!/usr/bin/env python3
"""独立建库器：为消融实验各变体创建与正式 v1 schema 兼容的隔离 SQLite 数据库。

绝不写入正式结果库；复用 `vis/backend/normalize_times.py` 写入 `NormalizedTimes`。
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT / "vis" / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import normalize_times as NT  # noqa: E402


SCHEMA_SQL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS Entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT,
    quotation TEXT,
    canonical_entity_id INTEGER,
    identity_note TEXT
);

CREATE TABLE IF NOT EXISTS EntityAliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    alias TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('简称','省称','全称','旧称','别称','雅称','俗称','其他')),
    period TEXT,
    time_role TEXT,
    scope TEXT,
    quotation TEXT NOT NULL,
    UNIQUE(entity_id, alias)
);

CREATE TABLE IF NOT EXISTS Timepoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES Entities(id),
    time TEXT,
    event TEXT,
    prev_id INTEGER REFERENCES Timepoints(id),
    succ_id INTEGER REFERENCES Timepoints(id),
    attr_category TEXT,
    attr_officer_type TEXT,
    attr_grade TEXT,
    event_type TEXT NOT NULL DEFAULT 'record' CHECK(event_type IN (
        'establish','restore','abolish','rename','reorganize','merge','split',
        'incorporate','duty_transfer','affiliation_change','staffing_change','record'
    )),
    lifecycle_effect TEXT NOT NULL DEFAULT 'preserve' CHECK(lifecycle_effect IN (
        'activate','preserve','deactivate','ignore','attest'
    )),
    attr_nature TEXT,
    attr_system TEXT,
    duty_state TEXT CHECK(duty_state IS NULL OR duty_state IN ('none','full','residual','added')),
    change_group TEXT,
    change_type TEXT,
    change_review_status TEXT,
    attr_officer_class TEXT
);

CREATE TABLE IF NOT EXISTS NormalizedTimes (
    timepoint_id INTEGER PRIMARY KEY REFERENCES Timepoints(id),
    raw_time TEXT NOT NULL,
    year_start INTEGER,
    year_end INTEGER,
    month INTEGER,
    is_leap_month INTEGER NOT NULL DEFAULT 0,
    day INTEGER,
    end_month INTEGER,
    end_is_leap_month INTEGER NOT NULL DEFAULT 0,
    end_day INTEGER,
    month_text TEXT,
    day_text TEXT,
    end_month_text TEXT,
    end_day_text TEXT,
    sort_order INTEGER,
    time_type TEXT NOT NULL CHECK(time_type IN (
        'exact', 'range', 'bounded', 'undated', 'pre_song', 'unresolved'
    )),
    parse_note TEXT
);

CREATE TABLE IF NOT EXISTS Relationships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES Timepoints(id),
    object_id INTEGER NOT NULL REFERENCES Timepoints(id),
    relation_type TEXT,
    staff_quota INTEGER,
    staff_type TEXT,
    relation_subtype TEXT,
    staff_role TEXT,
    quota_text TEXT,
    quantity_kind TEXT,
    change_group TEXT,
    change_type TEXT,
    change_review_status TEXT,
    edge_action TEXT,
    control_mode TEXT,
    evidence_precision TEXT,
    staff_group TEXT,
    quota_min INTEGER,
    quota_max INTEGER,
    quota_scope TEXT
);

CREATE TABLE IF NOT EXISTS Duties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canonical_name TEXT NOT NULL,
    category TEXT,
    description TEXT,
    parent_duty_id INTEGER REFERENCES Duties(id),
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS DutyAssignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    duty_id INTEGER NOT NULL REFERENCES Duties(id),
    holder_timepoint_id INTEGER REFERENCES Timepoints(id),
    holder_entity_id INTEGER NOT NULL REFERENCES Entities(id),
    holder_type TEXT NOT NULL CHECK(holder_type IN ('institution', 'office')),
    edge_action TEXT NOT NULL CHECK(edge_action IN ('assign', 'revoke', 'attest')),
    is_shared INTEGER NOT NULL DEFAULT 0,
    scope_note TEXT,
    evidence_precision TEXT CHECK(evidence_precision IN ('exact', 'bounded', 'unknown')),
    citation_id INTEGER REFERENCES Citations(id),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Citations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_table TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    citation TEXT,
    quotation TEXT,
    note TEXT,
    conflict_flag INTEGER DEFAULT 0,
    source_tier TEXT,
    source_doc_id TEXT
);

CREATE TABLE IF NOT EXISTS DataConflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER REFERENCES Entities(id),
    timepoint_id INTEGER REFERENCES Timepoints(id),
    relation_id INTEGER REFERENCES Relationships(id),
    conflict_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    sources_json TEXT,
    resolution_status TEXT NOT NULL DEFAULT 'open' CHECK(resolution_status IN ('open', 'resolved', 'coexist')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS BuildRecords (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_table TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    source_entry TEXT NOT NULL,
    source_page TEXT,
    decision TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS TimepointFacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timepoint_id INTEGER NOT NULL REFERENCES Timepoints(id),
    fact_type TEXT NOT NULL CHECK(fact_type IN ('duty','appointment','duty_holder')),
    content TEXT NOT NULL,
    holder TEXT,
    held_office TEXT,
    ref_entity_id INTEGER REFERENCES Entities(id),
    raw_time TEXT,
    quotation TEXT NOT NULL
);
"""


def init_db(db_path: Path) -> sqlite3.Connection:
    """Create a fresh empty SQLite DB matching formal v1 schema."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    if db_path.exists():
        db_path.unlink()
    conn = sqlite3.connect(str(db_path))
    conn.executescript(SCHEMA_SQL)
    conn.commit()
    return conn


def populate_normalized_times(conn: sqlite3.Connection) -> int:
    """Compute and upsert NormalizedTimes for all Timepoints using vis/backend/normalize_times.py."""
    conn.execute("DELETE FROM NormalizedTimes")
    rows = conn.execute("SELECT id, time FROM Timepoints").fetchall()
    count = 0
    for tp_id, raw_time in rows:
        raw = (raw_time or "").strip()
        n = NT.normalize_time(raw)
        conn.execute(
            """
            INSERT INTO NormalizedTimes (
                timepoint_id, raw_time, year_start, year_end,
                month, is_leap_month, day,
                end_month, end_is_leap_month, end_day,
                month_text, day_text, end_month_text, end_day_text,
                sort_order, time_type, parse_note
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                tp_id,
                raw,
                n.year_start,
                n.year_end,
                n.month,
                int(bool(n.is_leap_month)),
                n.day,
                n.end_month,
                int(bool(n.end_is_leap_month)),
                n.end_day,
                n.month_text,
                n.day_text,
                n.end_month_text,
                n.end_day_text,
                n.sort_order,
                n.time_type,
                n.parse_note,
            ),
        )
        count += 1
    conn.commit()
    return count


def link_timepoint_chains(conn: sqlite3.Connection) -> None:
    """Rebuild prev_id / succ_id per entity ordered by NormalizedTimes.sort_order, id."""
    conn.execute("UPDATE Timepoints SET prev_id = NULL, succ_id = NULL")
    rows = conn.execute(
        """
        SELECT t.id, t.entity_id
        FROM Timepoints t
        LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
        ORDER BY t.entity_id,
                 CASE WHEN nt.sort_order IS NULL THEN 1 ELSE 0 END,
                 nt.sort_order,
                 t.id
        """
    ).fetchall()
    by_ent: dict[int, list[int]] = {}
    for tp_id, ent_id in rows:
        by_ent.setdefault(ent_id, []).append(tp_id)
    for ent_id, ids in by_ent.items():
        for i, tp_id in enumerate(ids):
            prev_id = ids[i - 1] if i > 0 else None
            succ_id = ids[i + 1] if i + 1 < len(ids) else None
            conn.execute(
                "UPDATE Timepoints SET prev_id = ?, succ_id = ? WHERE id = ?",
                (prev_id, succ_id, tp_id),
            )
    conn.commit()
