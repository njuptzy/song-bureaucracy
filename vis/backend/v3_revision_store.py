#!/usr/bin/env python3
"""Pure V3 decoupled revision workspace, sandbox preview, commit, and rollback store.

Clean, zero-V2-legacy implementation built directly on SQLite online backup + ACID replay:
- Editable V3 base tables: `Entities`, `EntityStates`, `Relations`, `DutyAssignments`,
  `DataConflicts`, `Citations` (supporting `tmp:<name>` cross-step references in one atomic group).
- Automatically maintains `TimeExpressions`, `Events`, `Duties`, and deterministically
  recompiles `AtomicOperations` (4 axes, 25 subtypes) on every sandbox replay & commit.
- Enforces zero-silent-provenance-loss (`PROVENANCE_REMAINING`), `PRAGMA foreign_key_check`,
  entity-type purity, hierarchy acyclicity, zero orphan citations, and SQLite online backup
  (`*.latest-rollback.db`) prior to every formal commit or restore.
"""

from __future__ import annotations

from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import threading
import uuid
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from revision_store import RevisionError  # noqa: E402
from v3_schema import (  # noqa: E402
    compile_atomic_operations,
    detect_schema_version,
    ensure_time_expression,
)

V3_EDITABLE_TABLES = (
    "Entities",
    "EntityStates",
    "Relations",
    "DutyAssignments",
    "DataConflicts",
    "Citations",
)

V3_ALLOWED_FIELDS: dict[str, set[str]] = {
    "Entities": {
        "title", "type", "canonical_entity_id", "inst_category", "identity_note", "source_entry_id",
    },
    "EntityStates": {
        "entity_id", "raw_time", "time", "event_id", "summary", "lifecycle_effect",
        "duty_state", "office_role", "personnel_track", "grade", "appointment_note",
        "attr_update_kind", "attr_payload_json",
    },
    "Relations": {
        "event_id", "raw_time", "time", "subject_entity_id", "object_entity_id",
        "relation_type", "edge_action", "evolve_kind", "control_mode",
        "staff_role", "quota_min", "quota_max", "quota_text", "quota_scope",
        "is_quota_update", "summary",
    },
    "DutyAssignments": {
        "event_id", "raw_time", "time", "entity_id", "duty_id",
        "duty_name", "duty_category", "action", "is_shared", "scope_note", "summary",
    },
    "DataConflicts": {
        "entity_id", "state_id", "relation_id", "conflict_type", "summary",
        "sources_json", "resolution_status",
    },
    "Citations": {
        "target_table", "target_id", "dict_entry_id", "citation", "quotation", "source_doc_id",
    },
}

SIDECAR_V3_DDL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS RevisionMeta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS RevisionWorkspace (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    cursor INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS DraftGroups (
    group_id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    evidence_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS DraftOperations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL REFERENCES DraftGroups(group_id) ON DELETE CASCADE,
    operation_order INTEGER NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('insert', 'update', 'delete')),
    target_table TEXT NOT NULL,
    target_id TEXT NOT NULL,
    after_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS RevisionCommits (
    hash TEXT PRIMARY KEY,
    parent_hash TEXT,
    is_baseline INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    operations_json TEXT NOT NULL DEFAULT '[]',
    snapshot_path TEXT
);
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _online_backup(src_path: Path, dst_path: Path) -> None:
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_dst = dst_path.with_suffix(dst_path.suffix + ".tmp")
    if tmp_dst.exists():
        tmp_dst.unlink()
    with closing(sqlite3.connect(f"file:{src_path.resolve()}?mode=ro", uri=True)) as src, closing(
        sqlite3.connect(str(tmp_dst))
    ) as dst:
        src.backup(dst)
    tmp_dst.replace(dst_path)


def _clone_to_memory(src_path: Path) -> sqlite3.Connection:
    mem = sqlite3.connect(":memory:")
    with closing(sqlite3.connect(f"file:{src_path.resolve()}?mode=ro", uri=True)) as src:
        src.backup(mem)
    mem.row_factory = sqlite3.Row
    mem.execute("PRAGMA foreign_keys = ON")
    return mem


def _db_fingerprint(conn: sqlite3.Connection) -> str:
    h = hashlib.sha256()
    for tbl in (
        "Entities", "EntityStates", "Relations", "DutyAssignments",
        "DataConflicts", "Citations", "TimeExpressions",
    ):
        cnt, max_id = conn.execute(f"SELECT COUNT(*), COALESCE(MAX(id), 0) FROM {tbl}").fetchone()
        h.update(f"{tbl}:{cnt}:{max_id}|".encode("utf-8"))
    return h.hexdigest()[:16]


def _resolve_id(val: Any, tmp_map: dict[str, int], *, field_name: str, allow_none: bool = False) -> int | None:
    if val is None or val == "":
        if allow_none:
            return None
        raise RevisionError(f"缺少必填主键字段 {field_name}", code="MISSING_ID")
    if isinstance(val, int):
        return val
    s = str(val).strip()
    if s.startswith("tmp:"):
        if s not in tmp_map:
            raise RevisionError(f"引用了尚未创建的临时标识 {s}（字段 {field_name}）", code="UNKNOWN_TEMP_ID")
        return tmp_map[s]
    try:
        return int(s)
    except ValueError as exc:
        raise RevisionError(f"字段 {field_name} 须为整数或 tmp:<name>，实际为 {val!r}", code="INVALID_ID") from exc


def _snapshot_rows(conn: sqlite3.Connection, table: str) -> dict[int, dict[str, Any]]:
    rows: dict[int, dict[str, Any]] = {}
    for r in conn.execute(f"SELECT * FROM {table} ORDER BY id"):
        rows[int(r["id"])] = dict(r)
    return rows


class V3RevisionStore:
    """Pure V3 draft workspace, sandbox materializer, and ACID commit/rollback manager."""

    schema_version = 3

    def __init__(
        self,
        entries_db: Path,
        revisions_db: Path | None = None,
        *,
        dict_db: Path | None = None,
        dict_table: str = "chapter1t12",
    ):
        self.entries_db = Path(entries_db).expanduser().resolve()
        if not self.entries_db.is_file():
            raise FileNotFoundError(f"V3 结果库不存在: {self.entries_db}")
        with closing(sqlite3.connect(f"file:{self.entries_db}?mode=ro", uri=True)) as probe:
            ver = detect_schema_version(probe)
            if ver != 3:
                raise RevisionError(f"V3RevisionStore 仅支持纯 V3 数据库（当前 schema_version={ver}）", code="SCHEMA_MISMATCH")

        self.revisions_db = (
            Path(revisions_db).expanduser().resolve()
            if revisions_db is not None
            else self.entries_db.with_name(f"{self.entries_db.stem}.revisions.db")
        )
        self.snapshots_dir = self.entries_db.with_name(f"{self.entries_db.stem}.v3-snapshots")
        self.rollback_backup_path = self.entries_db.with_name(f"{self.entries_db.stem}.latest-rollback.db")
        self.dict_db = Path(dict_db).expanduser().resolve() if dict_db else None
        self.dict_table = dict_table
        self._lock = threading.RLock()
        self._init_sidecar()

    def _rconn(self) -> sqlite3.Connection:
        self.revisions_db.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.revisions_db), timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_sidecar(self) -> None:
        with self._lock, closing(self._rconn()) as conn:
            conn.executescript(SIDECAR_V3_DDL)
            now = _utc_now()
            conn.execute(
                "INSERT OR IGNORE INTO RevisionWorkspace(id, cursor, updated_at) VALUES (1, 0, ?)",
                (now,),
            )
            has_base = conn.execute("SELECT hash FROM RevisionCommits WHERE is_baseline=1 LIMIT 1").fetchone()
            if not has_base:
                with closing(sqlite3.connect(f"file:{self.entries_db}?mode=ro", uri=True)) as econn:
                    fp = _db_fingerprint(econn)
                base_hash = f"v3base-{fp}"
                snap_path = self.snapshots_dir / f"{base_hash}.db"
                _online_backup(self.entries_db, snap_path)
                conn.execute(
                    """INSERT INTO RevisionCommits(hash, parent_hash, is_baseline, summary, origin, created_at, operations_json, snapshot_path)
                       VALUES (?, NULL, 1, 'V3 初始基线', 'system', ?, '[]', ?)""",
                    (base_hash, now, str(snap_path)),
                )
                conn.execute("INSERT OR REPLACE INTO RevisionMeta(key, value) VALUES ('head', ?)", (base_hash,))
                conn.execute("INSERT OR REPLACE INTO RevisionMeta(key, value) VALUES ('baseline', ?)", (base_hash,))
                conn.execute("INSERT OR REPLACE INTO RevisionMeta(key, value) VALUES ('schema_version', '3')")
            conn.commit()

    def _meta(self, conn: sqlite3.Connection, key: str) -> str:
        row = conn.execute("SELECT value FROM RevisionMeta WHERE key=?", (key,)).fetchone()
        return str(row["value"]) if row else ""

    def _active_operations(self, conn: sqlite3.Connection) -> list[dict[str, Any]]:
        cursor = int(conn.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()["cursor"])
        rows = conn.execute(
            """SELECT o.id, o.group_id, o.operation_order, o.action, o.target_table, o.target_id, o.after_json,
                      g.label AS group_label, g.reason AS group_reason
               FROM DraftOperations o
               JOIN DraftGroups g ON g.group_id = o.group_id
               WHERE g.position <= ?
               ORDER BY g.position ASC, o.operation_order ASC, o.id ASC""",
            (cursor,),
        ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            out.append({
                "id": int(r["id"]),
                "group_id": r["group_id"],
                "action": r["action"],
                "target_table": r["target_table"],
                "target_id": r["target_id"],
                "after": json.loads(r["after_json"] or "{}"),
                "label": r["group_label"],
                "reason": r["group_reason"],
            })
        return out

    def draft_key(self) -> str | None:
        with self._lock, closing(self._rconn()) as conn:
            cursor = int(conn.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()["cursor"])
            if cursor <= 0:
                return None
            head = self._meta(conn, "head")
            rows = conn.execute(
                "SELECT group_id, position FROM DraftGroups WHERE position <= ? ORDER BY position",
                (cursor,),
            ).fetchall()
            raw = f"{head}:{cursor}:" + ",".join(f"{r['position']}:{r['group_id']}" for r in rows)
            return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]

    def preview_version(self) -> str:
        with self._lock, closing(self._rconn()) as conn:
            head = self._meta(conn, "head")
            dkey = self.draft_key() or "clean"
            return f"{head}:{dkey}"

    def _validate_op_spec(self, op: dict[str, Any], idx: int) -> dict[str, Any]:
        action = str(op.get("action") or "").strip().lower()
        table = str(op.get("target_table") or "").strip()
        if action not in ("insert", "update", "delete"):
            raise RevisionError(f"第 {idx} 步 action 非法：{action!r}", code="INVALID_ACTION")
        if table not in V3_EDITABLE_TABLES:
            raise RevisionError(
                f"第 {idx} 步 target_table 非法：{table!r}（纯 V3 允许编辑：{', '.join(V3_EDITABLE_TABLES)}）",
                code="UNEDITABLE_TABLE",
            )
        after = op.get("after") if isinstance(op.get("after"), dict) else {}
        if action in ("insert", "update"):
            unknown = set(after.keys()) - V3_ALLOWED_FIELDS[table]
            if unknown:
                raise RevisionError(
                    f"第 {idx} 步 {table}.{action} 包含非法字段：{sorted(unknown)}",
                    code="UNKNOWN_FIELD",
                )
        tid = op.get("target_id")
        if action == "insert":
            tid_str = str(tid or f"tmp:{table.lower()}_{idx}_{uuid.uuid4().hex[:6]}").strip()
            if not tid_str.startswith("tmp:"):
                tid_str = f"tmp:{tid_str}"
        else:
            if tid is None or str(tid).strip() == "":
                raise RevisionError(f"第 {idx} 步 {table}.{action} 必须提供 target_id", code="MISSING_TARGET_ID")
            tid_str = str(tid).strip()
        return {
            "action": action,
            "target_table": table,
            "target_id": tid_str,
            "after": dict(after),
        }

    def _replay_on_sqlite(self, conn: sqlite3.Connection, operations: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Apply pure-V3 operations onto an open SQLite connection (inside active transaction) and compile AtomicOperations."""
        tmp_map: dict[str, int] = {}
        realized: list[dict[str, Any]] = []
        # Auto-event grouping per (group_id, time_id) for dynamic ops lacking explicit event_id
        group_event_cache: dict[tuple[str, int], int] = {}

        def _ensure_event(group_key: str, time_id: int, summary: str) -> int:
            ck = (group_key, time_id)
            if ck in group_event_cache:
                return group_event_cache[ck]
            cur = conn.execute(
                "INSERT INTO Events(time_id, summary, participants_json) VALUES (?, ?, '[]')",
                (time_id, summary or "修订事件"),
            )
            ev_id = int(cur.lastrowid)
            group_event_cache[ck] = ev_id
            return ev_id

        def _check_zero_provenance_loss(table: str, row_id: int) -> None:
            cite_cnt = int(
                conn.execute(
                    "SELECT COUNT(*) FROM Citations WHERE target_table = ? AND target_id = ?",
                    (table, row_id),
                ).fetchone()[0]
            )
            if cite_cnt > 0:
                raise RevisionError(
                    f"禁止静默丢证：{table}#{row_id} 仍挂载 {cite_cnt} 条引文（Citations），请先在同事务中迁移或显式删除其引文",
                    code="PROVENANCE_REMAINING",
                )
            if table == "Entities":
                st_cnt = int(conn.execute("SELECT COUNT(*) FROM EntityStates WHERE entity_id = ?", (row_id,)).fetchone()[0])
                rel_cnt = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM Relations WHERE subject_entity_id = ? OR object_entity_id = ?",
                        (row_id, row_id),
                    ).fetchone()[0]
                )
                da_cnt = int(conn.execute("SELECT COUNT(*) FROM DutyAssignments WHERE entity_id = ?", (row_id,)).fetchone()[0])
                if st_cnt or rel_cnt or da_cnt:
                    raise RevisionError(
                        f"禁止静默丢证：Entities#{row_id} 仍关联 EntityStates={st_cnt}、Relations={rel_cnt}、DutyAssignments={da_cnt}，请先迁移或显式删除",
                        code="PROVENANCE_REMAINING",
                    )

        for idx, raw_op in enumerate(operations, start=1):
            op = self._validate_op_spec(raw_op, idx)
            action, table, tid_str, after = op["action"], op["target_table"], op["target_id"], op["after"]
            gkey = str(raw_op.get("group_id") or "_extra")

            try:
                if table == "Entities":
                    if action == "insert":
                        title = str(after.get("title") or "").strip()
                        etype = str(after.get("type") or "机构").strip()
                        if not title:
                            raise RevisionError(f"第 {idx} 步 Entities.insert 必须提供 title", code="VALIDATION_ERROR")
                        canon = _resolve_id(after.get("canonical_entity_id"), tmp_map, field_name="canonical_entity_id", allow_none=True)
                        inst_cat = after.get("inst_category") if etype == "机构" else None
                        if etype == "官职" and after.get("inst_category") is not None:
                            raise RevisionError(f"第 {idx} 步官职实体 inst_category 必须为 null", code="TYPE_PURITY_ERROR")
                        cur = conn.execute(
                            """INSERT INTO Entities(title, type, canonical_entity_id, inst_category, identity_note, source_entry_id)
                               VALUES (?, ?, ?, ?, ?, ?)""",
                            (title, etype, canon, inst_cat, after.get("identity_note"), after.get("source_entry_id")),
                        )
                        new_id = int(cur.lastrowid)
                        tmp_map[tid_str] = new_id
                        realized.append({**op, "realized_id": new_id})
                    elif action == "update":
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        existing = conn.execute("SELECT * FROM Entities WHERE id=?", (rid,)).fetchone()
                        if not existing:
                            raise RevisionError(f"Entities#{rid} 不存在", code="NOT_FOUND", status=404)
                        cols, vals = [], []
                        for k, v in after.items():
                            if k == "canonical_entity_id":
                                v = _resolve_id(v, tmp_map, field_name=k, allow_none=True)
                            cols.append(f"{k}=?")
                            vals.append(v)
                        if cols:
                            vals.append(rid)
                            conn.execute(f"UPDATE Entities SET {', '.join(cols)} WHERE id=?", vals)
                        realized.append({**op, "realized_id": rid})
                    else:
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        _check_zero_provenance_loss("Entities", rid)
                        dc_row = conn.execute(
                            "SELECT id FROM DataConflicts WHERE entity_id = ? LIMIT 1",
                            (rid,),
                        ).fetchone()
                        if dc_row:
                            raise RevisionError(
                                f"Entities#{rid} 仍关联未处理的冲突台账 DataConflicts#{dc_row[0]}，请先显式迁出或处置后再删除",
                                code="PROVENANCE_REMAINING",
                            )
                        conn.execute("DELETE FROM EntityAliases WHERE entity_id=?", (rid,))
                        conn.execute("DELETE FROM Entities WHERE id=?", (rid,))
                        realized.append({**op, "realized_id": rid})

                elif table == "EntityStates":
                    if action == "insert":
                        eid = _resolve_id(after.get("entity_id"), tmp_map, field_name="entity_id")
                        rt = str(after.get("raw_time") or after.get("time") or "原文未载")
                        time_id, _ = ensure_time_expression(conn, rt)
                        eff = str(after.get("lifecycle_effect") or "attest").strip()
                        summary = str(after.get("summary") or "").strip() or eff
                        ev_id = _resolve_id(after.get("event_id"), tmp_map, field_name="event_id", allow_none=True)
                        if ev_id is None and (eff in ("activate", "deactivate") or after.get("attr_update_kind")):
                            ev_id = _ensure_event(gkey, time_id, summary)
                        ap_json = after.get("attr_payload_json")
                        if isinstance(ap_json, dict):
                            ap_json = json.dumps(ap_json, ensure_ascii=False)
                        cur = conn.execute(
                            """INSERT INTO EntityStates(
                                entity_id, time_id, event_id, summary, lifecycle_effect,
                                duty_state, office_role, personnel_track, grade, appointment_note,
                                attr_update_kind, attr_payload_json
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (
                                eid, time_id, ev_id, summary, eff,
                                after.get("duty_state"), after.get("office_role"),
                                after.get("personnel_track"), after.get("grade"),
                                after.get("appointment_note"), after.get("attr_update_kind"),
                                ap_json or "{}",
                            ),
                        )
                        new_id = int(cur.lastrowid)
                        tmp_map[tid_str] = new_id
                        realized.append({**op, "realized_id": new_id})
                    elif action == "update":
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        existing = conn.execute("SELECT * FROM EntityStates WHERE id=?", (rid,)).fetchone()
                        if not existing:
                            raise RevisionError(f"EntityStates#{rid} 不存在", code="NOT_FOUND", status=404)
                        cols, vals = [], []
                        for k, v in after.items():
                            if k in ("raw_time", "time"):
                                t_id, _ = ensure_time_expression(conn, str(v or "原文未载"))
                                cols.append("time_id=?")
                                vals.append(t_id)
                            elif k in ("entity_id", "event_id"):
                                cols.append(f"{k}=?")
                                vals.append(_resolve_id(v, tmp_map, field_name=k, allow_none=(k == "event_id")))
                            elif k == "attr_payload_json" and isinstance(v, dict):
                                cols.append("attr_payload_json=?")
                                vals.append(json.dumps(v, ensure_ascii=False))
                            else:
                                cols.append(f"{k}=?")
                                vals.append(v)
                        if cols:
                            vals.append(rid)
                            conn.execute(f"UPDATE EntityStates SET {', '.join(cols)} WHERE id=?", vals)
                        realized.append({**op, "realized_id": rid})
                    else:
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        _check_zero_provenance_loss("EntityStates", rid)
                        conn.execute("DELETE FROM AtomicOperations WHERE state_id=?", (rid,))
                        conn.execute("UPDATE DataConflicts SET state_id=NULL WHERE state_id=?", (rid,))
                        conn.execute("DELETE FROM EntityStates WHERE id=?", (rid,))
                        realized.append({**op, "realized_id": rid})

                elif table == "Relations":
                    if action == "insert":
                        sid = _resolve_id(after.get("subject_entity_id"), tmp_map, field_name="subject_entity_id")
                        oid = _resolve_id(after.get("object_entity_id"), tmp_map, field_name="object_entity_id")
                        rt = str(after.get("raw_time") or after.get("time") or "原文未载")
                        time_id, _ = ensure_time_expression(conn, rt)
                        rtype = str(after.get("relation_type") or "").strip()
                        eact = str(after.get("edge_action") or "attest").strip()
                        summary = str(after.get("summary") or "")
                        self._check_relation_type_purity(conn, sid, oid, rtype)
                        ev_id = _resolve_id(after.get("event_id"), tmp_map, field_name="event_id", allow_none=True)
                        if ev_id is None and eact != "attest":
                            ev_id = _ensure_event(gkey, time_id, summary or f"{rtype}:{eact}")
                        cur = conn.execute(
                            """INSERT INTO Relations(
                                event_id, time_id, subject_entity_id, object_entity_id,
                                relation_type, edge_action, evolve_kind, control_mode,
                                staff_role, quota_min, quota_max, quota_text, quota_scope,
                                is_quota_update, summary
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (
                                ev_id, time_id, sid, oid, rtype, eact,
                                after.get("evolve_kind"), after.get("control_mode"),
                                after.get("staff_role"), after.get("quota_min"), after.get("quota_max"),
                                after.get("quota_text"), after.get("quota_scope"),
                                int(bool(after.get("is_quota_update"))), summary,
                            ),
                        )
                        new_id = int(cur.lastrowid)
                        tmp_map[tid_str] = new_id
                        realized.append({**op, "realized_id": new_id})
                    elif action == "update":
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        existing = conn.execute("SELECT * FROM Relations WHERE id=?", (rid,)).fetchone()
                        if not existing:
                            raise RevisionError(f"Relations#{rid} 不存在", code="NOT_FOUND", status=404)
                        new_s = _resolve_id(after["subject_entity_id"], tmp_map, field_name="subject_entity_id") if "subject_entity_id" in after else int(existing["subject_entity_id"])
                        new_o = _resolve_id(after["object_entity_id"], tmp_map, field_name="object_entity_id") if "object_entity_id" in after else int(existing["object_entity_id"])
                        new_rt = str(after.get("relation_type") or existing["relation_type"])
                        self._check_relation_type_purity(conn, new_s, new_o, new_rt)
                        cols, vals = [], []
                        for k, v in after.items():
                            if k in ("raw_time", "time"):
                                t_id, _ = ensure_time_expression(conn, str(v or "原文未载"))
                                cols.append("time_id=?")
                                vals.append(t_id)
                            elif k in ("subject_entity_id", "object_entity_id", "event_id"):
                                cols.append(f"{k}=?")
                                vals.append(_resolve_id(v, tmp_map, field_name=k, allow_none=(k == "event_id")))
                            elif k == "is_quota_update":
                                cols.append("is_quota_update=?")
                                vals.append(int(bool(v)))
                            else:
                                cols.append(f"{k}=?")
                                vals.append(v)
                        if cols:
                            vals.append(rid)
                            conn.execute(f"UPDATE Relations SET {', '.join(cols)} WHERE id=?", vals)
                        realized.append({**op, "realized_id": rid})
                    else:
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        _check_zero_provenance_loss("Relations", rid)
                        conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
                        conn.execute("UPDATE DataConflicts SET relation_id=NULL WHERE relation_id=?", (rid,))
                        conn.execute("DELETE FROM Relations WHERE id=?", (rid,))
                        realized.append({**op, "realized_id": rid})

                elif table == "DutyAssignments":
                    if action == "insert":
                        eid = _resolve_id(after.get("entity_id"), tmp_map, field_name="entity_id")
                        rt = str(after.get("raw_time") or after.get("time") or "原文未载")
                        time_id, _ = ensure_time_expression(conn, rt)
                        did = after.get("duty_id")
                        if did is None:
                            dname = str(after.get("duty_name") or "").strip()
                            dcat = str(after.get("duty_category") or "综合政务").strip()
                            if not dname:
                                raise RevisionError(f"第 {idx} 步 DutyAssignments.insert 须提供 duty_id 或 duty_name", code="VALIDATION_ERROR")
                            ex_d = conn.execute("SELECT id FROM Duties WHERE canonical_name=?", (dname,)).fetchone()
                            if ex_d:
                                did = int(ex_d["id"])
                            else:
                                did = int(conn.execute("INSERT INTO Duties(canonical_name, category) VALUES (?, ?)", (dname, dcat)).lastrowid)
                        else:
                            did = _resolve_id(did, tmp_map, field_name="duty_id")
                        d_act = str(after.get("action") or "attest").strip()
                        summary = str(after.get("summary") or "")
                        ev_id = _resolve_id(after.get("event_id"), tmp_map, field_name="event_id", allow_none=True)
                        if ev_id is None and d_act != "attest":
                            ev_id = _ensure_event(gkey, time_id, summary or f"职事:{d_act}")
                        cur = conn.execute(
                            """INSERT INTO DutyAssignments(event_id, time_id, entity_id, duty_id, action, is_shared, scope_note, summary)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                            (ev_id, time_id, eid, did, d_act, int(bool(after.get("is_shared"))), after.get("scope_note"), summary),
                        )
                        new_id = int(cur.lastrowid)
                        tmp_map[tid_str] = new_id
                        realized.append({**op, "realized_id": new_id})
                    elif action == "update":
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        if not conn.execute("SELECT 1 FROM DutyAssignments WHERE id=?", (rid,)).fetchone():
                            raise RevisionError(f"DutyAssignments#{rid} 不存在", code="NOT_FOUND", status=404)
                        cols, vals = [], []
                        for k, v in after.items():
                            if k in ("raw_time", "time"):
                                t_id, _ = ensure_time_expression(conn, str(v or "原文未载"))
                                cols.append("time_id=?")
                                vals.append(t_id)
                            elif k in ("entity_id", "duty_id", "event_id"):
                                cols.append(f"{k}=?")
                                vals.append(_resolve_id(v, tmp_map, field_name=k, allow_none=(k == "event_id")))
                            elif k == "is_shared":
                                cols.append("is_shared=?")
                                vals.append(int(bool(v)))
                            elif k in ("duty_name", "duty_category"):
                                continue
                            else:
                                cols.append(f"{k}=?")
                                vals.append(v)
                        if cols:
                            vals.append(rid)
                            conn.execute(f"UPDATE DutyAssignments SET {', '.join(cols)} WHERE id=?", vals)
                        realized.append({**op, "realized_id": rid})
                    else:
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        _check_zero_provenance_loss("DutyAssignments", rid)
                        conn.execute("DELETE FROM AtomicOperations WHERE duty_assignment_id=?", (rid,))
                        conn.execute("DELETE FROM DutyAssignments WHERE id=?", (rid,))
                        realized.append({**op, "realized_id": rid})

                elif table == "DataConflicts":
                    if action == "insert":
                        eid = _resolve_id(after.get("entity_id"), tmp_map, field_name="entity_id", allow_none=True)
                        sid = _resolve_id(after.get("state_id"), tmp_map, field_name="state_id", allow_none=True)
                        rel_id = _resolve_id(after.get("relation_id"), tmp_map, field_name="relation_id", allow_none=True)
                        srcs = after.get("sources_json")
                        if isinstance(srcs, (list, dict)):
                            srcs = json.dumps(srcs, ensure_ascii=False)
                        cur = conn.execute(
                            """INSERT INTO DataConflicts(entity_id, state_id, relation_id, conflict_type, summary, sources_json, resolution_status)
                               VALUES (?, ?, ?, ?, ?, ?, ?)""",
                            (
                                eid, sid, rel_id,
                                str(after.get("conflict_type") or "fact_conflict"),
                                str(after.get("summary") or "史料异说"),
                                srcs or "[]",
                                str(after.get("resolution_status") or "coexist"),
                            ),
                        )
                        new_id = int(cur.lastrowid)
                        tmp_map[tid_str] = new_id
                        realized.append({**op, "realized_id": new_id})
                    elif action == "update":
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        cols, vals = [], []
                        for k, v in after.items():
                            if k in ("entity_id", "state_id", "relation_id"):
                                cols.append(f"{k}=?")
                                vals.append(_resolve_id(v, tmp_map, field_name=k, allow_none=True))
                            elif k == "sources_json" and isinstance(v, (list, dict)):
                                cols.append("sources_json=?")
                                vals.append(json.dumps(v, ensure_ascii=False))
                            else:
                                cols.append(f"{k}=?")
                                vals.append(v)
                        if cols:
                            vals.append(rid)
                            conn.execute(f"UPDATE DataConflicts SET {', '.join(cols)} WHERE id=?", vals)
                        realized.append({**op, "realized_id": rid})
                    else:
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        conn.execute("DELETE FROM DataConflicts WHERE id=?", (rid,))
                        realized.append({**op, "realized_id": rid})

                elif table == "Citations":
                    if action == "insert":
                        t_tbl = str(after.get("target_table") or "").strip()
                        t_id = _resolve_id(after.get("target_id"), tmp_map, field_name="target_id")
                        if not conn.execute(f"SELECT 1 FROM {t_tbl} WHERE id=?", (t_id,)).fetchone():
                            raise RevisionError(f"引文目标 {t_tbl}#{t_id} 不存在", code="ORPHAN_CITATION")
                        cur = conn.execute(
                            """INSERT INTO Citations(target_table, target_id, dict_entry_id, citation, quotation, source_doc_id)
                               VALUES (?, ?, ?, ?, ?, ?)""",
                            (
                                t_tbl, t_id,
                                int(after.get("dict_entry_id") or 0),
                                str(after.get("citation") or ""),
                                str(after.get("quotation") or ""),
                                after.get("source_doc_id"),
                            ),
                        )
                        new_id = int(cur.lastrowid)
                        tmp_map[tid_str] = new_id
                        realized.append({**op, "realized_id": new_id})
                    elif action == "update":
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        existing = conn.execute("SELECT * FROM Citations WHERE id=?", (rid,)).fetchone()
                        if not existing:
                            raise RevisionError(f"Citations#{rid} 不存在", code="NOT_FOUND", status=404)
                        new_tbl = str(after.get("target_table") or existing["target_table"])
                        new_tid = _resolve_id(after["target_id"], tmp_map, field_name="target_id") if "target_id" in after else int(existing["target_id"])
                        if not conn.execute(f"SELECT 1 FROM {new_tbl} WHERE id=?", (new_tid,)).fetchone():
                            raise RevisionError(f"引文迁移目标 {new_tbl}#{new_tid} 不存在", code="ORPHAN_CITATION")
                        cols, vals = [], []
                        for k, v in after.items():
                            if k == "target_id":
                                cols.append("target_id=?")
                                vals.append(new_tid)
                            else:
                                cols.append(f"{k}=?")
                                vals.append(v)
                        if cols:
                            vals.append(rid)
                            conn.execute(f"UPDATE Citations SET {', '.join(cols)} WHERE id=?", vals)
                        realized.append({**op, "realized_id": rid})
                    else:
                        rid = _resolve_id(tid_str, tmp_map, field_name="target_id")
                        conn.execute("DELETE FROM Citations WHERE id=?", (rid,))
                        realized.append({**op, "realized_id": rid})
            except sqlite3.IntegrityError as exc:
                raise RevisionError(f"第 {idx} 步 {table}.{action} 违反 V3 数据库约束：{exc}", code="INTEGRITY_ERROR") from exc
            except ValueError as exc:
                raise RevisionError(f"第 {idx} 步 {table}.{action} 参数校验失败：{exc}", code="VALIDATION_ERROR") from exc

        # Deterministically recompile AtomicOperations from the modified V3 base tables!
        compile_atomic_operations(conn)
        self._verify_v3_invariants(conn)
        return realized

    def _check_relation_type_purity(self, conn: sqlite3.Connection, sid: int, oid: int, rtype: str) -> None:
        s_row = conn.execute("SELECT title, type FROM Entities WHERE id=?", (sid,)).fetchone()
        o_row = conn.execute("SELECT title, type FROM Entities WHERE id=?", (oid,)).fetchone()
        if not s_row or not o_row:
            raise RevisionError(f"关系端点实体不存在 ({sid}, {oid})", code="ENTITY_NOT_FOUND")
        st, ot = str(s_row["type"]), str(o_row["type"])
        if rtype == "上下级机构" and (st != "机构" or ot != "机构"):
            raise RevisionError(f"上下级机构须为 机构→机构，实际为 {s_row['title']}({st}) → {o_row['title']}({ot})", code="TYPE_PURITY_ERROR")
        if rtype == "编制隶属" and (st != "机构" or ot != "官职"):
            raise RevisionError(f"编制隶属须为 机构→官职，实际为 {s_row['title']}({st}) → {o_row['title']}({ot})", code="TYPE_PURITY_ERROR")
        if rtype in ("官职上下级", "官职兼任") and (st != "官职" or ot != "官职"):
            raise RevisionError(f"{rtype} 须为 官职→官职，实际为 {s_row['title']}({st}) → {o_row['title']}({ot})", code="TYPE_PURITY_ERROR")

    def _verify_v3_invariants(self, conn: sqlite3.Connection) -> None:
        fk = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk:
            raise RevisionError(f"外键校验失败：{fk[:3]}", code="FK_VIOLATION")
        # Hierarchy cycle check on positive edges (3-color DFS detects cycles of any length >= 2)
        adj: dict[int, list[int]] = defaultdict(list)
        nodes: set[int] = set()
        for a, b in conn.execute(
            "SELECT DISTINCT subject_entity_id, object_entity_id FROM Relations "
            "WHERE relation_type='上下级机构' AND edge_action IN ('attach','attest')"
        ).fetchall():
            u, v = int(a), int(b)
            adj[u].append(v)
            nodes.add(u)
            nodes.add(v)
        # 0 = unvisited, 1 = visiting (on stack), 2 = visited
        color: dict[int, int] = {}
        stack: list[int] = []
        for start in sorted(nodes):
            if color.get(start, 0) != 0:
                continue
            call_stack: list[tuple[int, int]] = [(start, 0)]
            color[start] = 1
            stack.append(start)
            while call_stack:
                node, idx = call_stack[-1]
                nbrs = adj.get(node, ())
                if idx < len(nbrs):
                    call_stack[-1] = (node, idx + 1)
                    nxt = nbrs[idx]
                    c = color.get(nxt, 0)
                    if c == 1:
                        cyc_start = stack.index(nxt) if nxt in stack else 0
                        cyc = " → ".join(f"#{x}" for x in [*stack[cyc_start:], nxt])
                        raise RevisionError(f"上下级机构循环套框：{cyc}", code="HIERARCHY_CYCLE")
                    if c == 0:
                        color[nxt] = 1
                        stack.append(nxt)
                        call_stack.append((nxt, 0))
                else:
                    color[node] = 2
                    stack.pop()
                    call_stack.pop()
        # Zero orphan Citations across all 7 base fact tables
        for tbl in ("Entities", "EntityAliases", "Events", "EntityStates", "Relations", "DutyAssignments", "DutyEvolutions"):
            orph = conn.execute(
                f"SELECT c.id, c.target_id FROM Citations c LEFT JOIN {tbl} t ON t.id = c.target_id WHERE c.target_table = ? AND t.id IS NULL LIMIT 1",
                (tbl,),
            ).fetchone()
            if orph:
                raise RevisionError(f"孤儿引文 Citations#{orph[0]} 指向不存在的 {tbl}#{orph[1]}", code="ORPHAN_CITATION")

    def write_draft_database(self, target: Path) -> bool:
        with self._lock, closing(self._rconn()) as rconn:
            ops = self._active_operations(rconn)
            if not ops:
                return False
            _online_backup(self.entries_db, target)
            with closing(sqlite3.connect(str(target))) as tconn:
                tconn.row_factory = sqlite3.Row
                tconn.execute("PRAGMA foreign_keys = ON")
                tconn.execute("BEGIN IMMEDIATE")
                self._replay_on_sqlite(tconn, ops)
                tconn.commit()
            return True

    def write_preview_database_with_extra_ops(self, target: Path, extra_operations: list[dict[str, Any]]) -> list[dict[str, Any]]:
        with self._lock, closing(self._rconn()) as rconn:
            ops = self._active_operations(rconn)
            combined = [*ops, *extra_operations]
            _online_backup(self.entries_db, target)
            with closing(sqlite3.connect(str(target))) as tconn:
                tconn.row_factory = sqlite3.Row
                tconn.execute("PRAGMA foreign_keys = ON")
                tconn.execute("BEGIN IMMEDIATE")
                realized = self._replay_on_sqlite(tconn, combined)
                tconn.commit()
            return realized[len(ops):]

    def state(self) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as conn:
            cursor = int(conn.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()["cursor"])
            groups = conn.execute("SELECT * FROM DraftGroups ORDER BY position ASC").fetchall()
            group_list = []
            for g in groups:
                g_ops = [
                    {
                        "id": int(o["id"]),
                        "action": o["action"],
                        "target_table": o["target_table"],
                        "target_id": o["target_id"],
                        "after": json.loads(o["after_json"] or "{}"),
                    }
                    for o in conn.execute(
                        "SELECT * FROM DraftOperations WHERE group_id=? ORDER BY operation_order ASC, id ASC",
                        (g["group_id"],),
                    )
                ]
                group_list.append({
                    "group_id": g["group_id"],
                    "position": int(g["position"]),
                    "label": g["label"],
                    "reason": g["reason"],
                    "created_at": g["created_at"],
                    "operations": g_ops,
                    "evidence": json.loads(g["evidence_json"] or "[]"),
                })
            return {
                "schema_version": 3,
                "head": self._meta(conn, "head"),
                "baseline": self._meta(conn, "baseline"),
                "draft": {
                    "group_count": cursor,
                    "total_group_count": len(groups),
                    "cursor": cursor,
                    "can_undo": cursor > 0,
                    "can_redo": cursor < len(groups),
                    "groups": group_list,
                },
                "edit_locked": False,
                "lock_reason": "",
            }

    def add_group(self, payload: dict[str, Any], *, expected_version: str | None = None) -> dict[str, Any]:
        if expected_version and expected_version != self.preview_version():
            raise RevisionError("草稿版本已变化，请刷新后重试", code="VERSION_CONFLICT", status=409)
        raw_ops = payload.get("operations")
        if not isinstance(raw_ops, list) or not raw_ops:
            raise RevisionError("operations 不能为空", code="EMPTY_OPERATIONS")
        label = str(payload.get("label") or "V3 校订操作组").strip()
        reason = str(payload.get("reason") or "").strip()
        evidence = payload.get("evidence") if isinstance(payload.get("evidence"), list) else []

        with self._lock, closing(self._rconn()) as conn:
            cursor = int(conn.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()["cursor"])
            existing_ops = self._active_operations(conn)
            group_id = f"v3grp-{uuid.uuid4().hex[:10]}"
            normalized_new = [{**self._validate_op_spec(o, i), "group_id": group_id} for i, o in enumerate(raw_ops, start=1)]

            # Sandbox dry-run BEFORE writing to DraftGroups (fail-fast!)
            with closing(_clone_to_memory(self.entries_db)) as mem:
                mem.execute("BEGIN IMMEDIATE")
                self._replay_on_sqlite(mem, [*existing_ops, *normalized_new])
                mem.rollback()

            # Drop any redo tail past current cursor, then append new group
            conn.execute("DELETE FROM DraftGroups WHERE position > ?", (cursor,))
            new_pos = cursor + 1
            now = _utc_now()
            conn.execute(
                "INSERT INTO DraftGroups(group_id, position, label, reason, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (group_id, new_pos, label, reason, json.dumps(evidence, ensure_ascii=False), now),
            )
            for idx, op in enumerate(normalized_new, start=1):
                conn.execute(
                    "INSERT INTO DraftOperations(group_id, operation_order, action, target_table, target_id, after_json) VALUES (?, ?, ?, ?, ?, ?)",
                    (group_id, idx, op["action"], op["target_table"], op["target_id"], json.dumps(op["after"], ensure_ascii=False)),
                )
            conn.execute("UPDATE RevisionWorkspace SET cursor=?, updated_at=? WHERE id=1", (new_pos, now))
            conn.commit()
        return {"group_id": group_id, "state": self.state(), "preview": self.preview()}

    def _workspace_action(self, action: str) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as conn:
            cursor = int(conn.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()["cursor"])
            total = int(conn.execute("SELECT COUNT(*) FROM DraftGroups").fetchone()[0])
            if action == "undo":
                cursor = max(0, cursor - 1)
            elif action == "redo":
                cursor = min(total, cursor + 1)
            elif action == "discard":
                conn.execute("DELETE FROM DraftGroups")
                cursor = 0
            conn.execute("UPDATE RevisionWorkspace SET cursor=?, updated_at=? WHERE id=1", (cursor, _utc_now()))
            conn.commit()
        return self.state()

    def undo(self) -> dict[str, Any]:
        return self._workspace_action("undo")

    def redo(self) -> dict[str, Any]:
        return self._workspace_action("redo")

    def discard(self) -> dict[str, Any]:
        return self._workspace_action("discard")

    def remove_group(self, group_id: str) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as conn:
            row = conn.execute("SELECT position FROM DraftGroups WHERE group_id=?", (group_id,)).fetchone()
            if not row:
                raise RevisionError("草稿操作组不存在", code="GROUP_NOT_FOUND", status=404)
            pos = int(row["position"])
            cursor = int(conn.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()["cursor"])
            conn.execute("DELETE FROM DraftGroups WHERE group_id=?", (group_id,))
            conn.execute("UPDATE DraftGroups SET position = position - 1 WHERE position > ?", (pos,))
            if pos <= cursor:
                cursor -= 1
            conn.execute("UPDATE RevisionWorkspace SET cursor=?, updated_at=? WHERE id=1", (cursor, _utc_now()))
            conn.commit()
        return self.state()

    def preview(self) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as rconn:
            ops = self._active_operations(rconn)
        if not ops:
            return {
                "schema_version": 3,
                "patch": {t: {"upsert": [], "delete": []} for t in V3_EDITABLE_TABLES},
                "differences": [],
                "affected_entity_ids": [],
                "affected_years": [],
                "validation": {"valid": True, "errors": []},
                "state": self.state(),
            }
        with closing(_clone_to_memory(self.entries_db)) as base_mem, closing(_clone_to_memory(self.entries_db)) as next_mem:
            base_snaps = {t: _snapshot_rows(base_mem, t) for t in V3_EDITABLE_TABLES}
            next_mem.execute("BEGIN IMMEDIATE")
            self._replay_on_sqlite(next_mem, ops)
            next_mem.commit()
            next_snaps = {t: _snapshot_rows(next_mem, t) for t in V3_EDITABLE_TABLES}

            patch: dict[str, dict[str, list[Any]]] = {}
            diffs: list[dict[str, Any]] = []
            affected_eids: set[int] = set()
            affected_years: set[int] = set()
            t_years = {
                int(r["id"]): r["year_start"]
                for r in next_mem.execute("SELECT id, year_start FROM TimeExpressions").fetchall()
                if r["year_start"] is not None
            }

            for t in V3_EDITABLE_TABLES:
                b, n = base_snaps[t], next_snaps[t]
                upserts = [row for k, row in n.items() if b.get(k) != row]
                deletes = [k for k in b.keys() - n.keys()]
                patch[t] = {"upsert": upserts, "delete": deletes}
                for row in upserts:
                    kind = "insert" if row["id"] not in b else "update"
                    diffs.append({"table": t, "action": kind, "id": row["id"], "before": b.get(row["id"]), "after": row})
                    for ek in ("entity_id", "subject_entity_id", "object_entity_id"):
                        if row.get(ek) is not None:
                            affected_eids.add(int(row[ek]))
                    if t == "Entities":
                        affected_eids.add(int(row["id"]))
                    if row.get("time_id") in t_years:
                        affected_years.add(int(t_years[row["time_id"]]))
                for k in deletes:
                    old = b[k]
                    diffs.append({"table": t, "action": "delete", "id": k, "before": old, "after": None})
                    for ek in ("entity_id", "subject_entity_id", "object_entity_id"):
                        if old.get(ek) is not None:
                            affected_eids.add(int(old[ek]))
                    if t == "Entities":
                        affected_eids.add(int(k))

        return {
            "schema_version": 3,
            "patch": patch,
            "differences": diffs,
            "affected_entity_ids": sorted(affected_eids),
            "affected_years": sorted(affected_years),
            "validation": {"valid": True, "errors": []},
            "state": self.state(),
        }

    def delete_entity_preview(self, entity_id: int) -> dict[str, Any]:
        with closing(sqlite3.connect(f"file:{self.entries_db}?mode=ro", uri=True)) as conn:
            conn.row_factory = sqlite3.Row
            ent = conn.execute("SELECT id, title, type FROM Entities WHERE id=?", (entity_id,)).fetchone()
            if not ent:
                raise RevisionError(f"实体不存在: {entity_id}", code="NOT_FOUND", status=404)
            states = [int(r[0]) for r in conn.execute("SELECT id FROM EntityStates WHERE entity_id=?", (entity_id,))]
            rels = [int(r[0]) for r in conn.execute("SELECT id FROM Relations WHERE subject_entity_id=? OR object_entity_id=?", (entity_id, entity_id))]
            duties = [int(r[0]) for r in conn.execute("SELECT id FROM DutyAssignments WHERE entity_id=?", (entity_id,))]
            cites = [int(r[0]) for r in conn.execute("SELECT id FROM Citations WHERE target_table='Entities' AND target_id=?", (entity_id,))]
        return {
            "entity_id": int(ent["id"]),
            "title": ent["title"],
            "type": ent["type"],
            "dependent_counts": {
                "EntityStates": len(states),
                "Relations": len(rels),
                "DutyAssignments": len(duties),
                "Citations": len(cites),
            },
            "can_delete_directly": not (states or rels or duties or cites),
        }

    def commit(self, summary: str, *, origin: str = "manual") -> dict[str, Any]:
        summary = str(summary or "").strip()
        if not summary:
            raise RevisionError("提交说明不能为空", code="SUMMARY_REQUIRED")
        with self._lock, closing(self._rconn()) as rconn:
            ops = self._active_operations(rconn)
            if not ops:
                raise RevisionError("当前工作区没有可提交的修改", code="EMPTY_DRAFT")

            # 1. Mandatory SQLite online backup BEFORE mutating main V3 DB!
            _online_backup(self.entries_db, self.rollback_backup_path)

            # 2. ACID replay directly onto self.entries_db with invariant gate inside transaction
            with closing(sqlite3.connect(str(self.entries_db), timeout=30)) as econn:
                econn.row_factory = sqlite3.Row
                econn.execute("PRAGMA foreign_keys = ON")
                econn.execute("BEGIN IMMEDIATE")
                try:
                    realized = self._replay_on_sqlite(econn, ops)
                    self._verify_v3_invariants(econn)
                    econn.commit()
                except Exception:
                    econn.rollback()
                    raise
                fp = _db_fingerprint(econn)

            # 3. Save post-commit snapshot for deterministic restore()
            parent = self._meta(rconn, "head")
            now = _utc_now()
            commit_hash = f"v3rev-{hashlib.sha256(f'{parent}:{fp}:{now}:{summary}'.encode('utf-8')).hexdigest()[:12]}"
            snap_path = self.snapshots_dir / f"{commit_hash}.db"
            _online_backup(self.entries_db, snap_path)

            rconn.execute(
                """INSERT INTO RevisionCommits(hash, parent_hash, is_baseline, summary, origin, created_at, operations_json, snapshot_path)
                   VALUES (?, ?, 0, ?, ?, ?, ?, ?)""",
                (commit_hash, parent, summary, origin, now, json.dumps(realized, ensure_ascii=False), str(snap_path)),
            )
            rconn.execute("INSERT OR REPLACE INTO RevisionMeta(key, value) VALUES ('head', ?)", (commit_hash,))
            rconn.execute("DELETE FROM DraftGroups")
            rconn.execute("UPDATE RevisionWorkspace SET cursor=0, updated_at=? WHERE id=1", (now,))
            rconn.commit()
        return {"commit": self.get_commit(commit_hash), "state": self.state()}

    def list_commits(self, limit: int = 50) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as conn:
            rows = conn.execute(
                "SELECT hash, parent_hash, is_baseline, summary, origin, created_at FROM RevisionCommits ORDER BY created_at DESC LIMIT ?",
                (int(limit),),
            ).fetchall()
            return {
                "head": self._meta(conn, "head"),
                "baseline": self._meta(conn, "baseline"),
                "commits": [dict(r) for r in rows],
            }

    def get_commit(self, commit_hash: str) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as conn:
            row = conn.execute("SELECT * FROM RevisionCommits WHERE hash=?", (commit_hash,)).fetchone()
            if not row:
                raise RevisionError(f"提交不存在: {commit_hash}", code="COMMIT_NOT_FOUND", status=404)
            return {
                "hash": row["hash"],
                "parent_hash": row["parent_hash"],
                "is_baseline": bool(row["is_baseline"]),
                "summary": row["summary"],
                "origin": row["origin"],
                "created_at": row["created_at"],
                "operations": json.loads(row["operations_json"] or "[]"),
            }

    def restore_preview(self, target_hash: str) -> dict[str, Any]:
        commit = self.get_commit(target_hash)
        return {"target": commit, "can_restore": True}

    def restore(self, target_hash: str, summary: str | None = None) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as rconn:
            row = rconn.execute("SELECT * FROM RevisionCommits WHERE hash=?", (target_hash,)).fetchone()
            if not row or not row["snapshot_path"] or not Path(row["snapshot_path"]).is_file():
                raise RevisionError(f"无法恢复目标快照：{target_hash}", code="SNAPSHOT_MISSING", status=404)
            _online_backup(self.entries_db, self.rollback_backup_path)
            _online_backup(Path(row["snapshot_path"]), self.entries_db)
            parent = self._meta(rconn, "head")
            now = _utc_now()
            msg = str(summary or f"回滚至 {target_hash}").strip()
            new_hash = f"v3rst-{hashlib.sha256(f'{parent}:{target_hash}:{now}'.encode('utf-8')).hexdigest()[:12]}"
            snap_path = self.snapshots_dir / f"{new_hash}.db"
            _online_backup(self.entries_db, snap_path)
            rconn.execute(
                """INSERT INTO RevisionCommits(hash, parent_hash, is_baseline, summary, origin, created_at, operations_json, snapshot_path)
                   VALUES (?, ?, 0, ?, 'manual', ?, '[]', ?)""",
                (new_hash, parent, msg, now, str(snap_path)),
            )
            rconn.execute("INSERT OR REPLACE INTO RevisionMeta(key, value) VALUES ('head', ?)", (new_hash,))
            rconn.execute("DELETE FROM DraftGroups")
            rconn.execute("UPDATE RevisionWorkspace SET cursor=0, updated_at=? WHERE id=1", (now,))
            rconn.commit()
        return {"commit": self.get_commit(new_hash), "state": self.state()}

    def delete_commit(self, commit_hash: str) -> dict[str, Any]:
        with self._lock, closing(self._rconn()) as conn:
            row = conn.execute("SELECT is_baseline, snapshot_path FROM RevisionCommits WHERE hash=?", (commit_hash,)).fetchone()
            if not row:
                raise RevisionError(f"提交不存在: {commit_hash}", code="COMMIT_NOT_FOUND", status=404)
            if row["is_baseline"] or self._meta(conn, "head") == commit_hash:
                raise RevisionError("禁止删除基线或当前 HEAD 提交", code="PROTECTED_COMMIT")
            conn.execute("DELETE FROM RevisionCommits WHERE hash=?", (commit_hash,))
            conn.commit()
            if row["snapshot_path"] and Path(row["snapshot_path"]).is_file():
                Path(row["snapshot_path"]).unlink()
        return self.list_commits()
