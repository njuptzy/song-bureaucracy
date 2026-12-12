#!/usr/bin/env python3
"""ScribeAgent 持久化会话与长期校订规范记忆存储（旁路 SQLite，绝不触碰正式史料库）。

职责边界：
1. `AgentSessions`：持久化多轮会话的 `messages`、`timeline`、`pending_writes` 与上下文元数据，
   支持浏览器刷新/服务重启后无缝恢复对话与审批状态。
2. `AgentMemories`：持久化用户沉淀的长期校订规范与史学口径偏好（可随时增删/启停），
   在每次新建或推进会话时动态注入系统提示词。
"""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


ADJUDICATION_STATUS_LABELS: dict[str, str] = {
    "unrecorded_in_sources": "史料未载",
    "intra_year_order_unrecorded": "同年先后·月日未载",
    "historical_ambiguity": "史料异说并存",
}


class AgentMemoryStore:
    """线程安全的旁路 SQLite 会话与长期记忆仓库。"""

    def __init__(self, db_path: Path, *, max_sessions: int = 80):
        self.db_path = Path(db_path)
        self.max_sessions = max(10, int(max_sessions))
        self._lock = threading.Lock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        return conn

    def _init_schema(self) -> None:
        with self._lock, closing(self._connect()) as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS AgentSessions (
                    session_id TEXT PRIMARY KEY,
                    title TEXT NOT NULL DEFAULT '',
                    entity_id INTEGER,
                    entity_title TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'idle',
                    model TEXT NOT NULL DEFAULT '',
                    last_goal TEXT NOT NULL DEFAULT '',
                    messages_json TEXT NOT NULL DEFAULT '[]',
                    timeline_json TEXT NOT NULL DEFAULT '[]',
                    pending_writes_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated
                    ON AgentSessions(updated_at DESC);

                CREATE TABLE IF NOT EXISTS AgentMemories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    content TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'curation_rule',
                    source TEXT NOT NULL DEFAULT 'user',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_memories_enabled
                    ON AgentMemories(enabled, updated_at DESC);

                CREATE TABLE IF NOT EXISTS CheckerAdjudications (
                    issue_id TEXT PRIMARY KEY,
                    entity_id INTEGER NOT NULL,
                    rule_code TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    title TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    checked_sources_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_checker_adj_entity
                    ON CheckerAdjudications(entity_id, updated_at DESC);
                """
            )
            conn.commit()

    # ---- 会话持久化 ----

    def save_session(self, record: dict[str, Any]) -> None:
        sid = str(record.get("session_id") or "").strip()
        if not sid:
            return
        now = _utc_now()
        title = str(record.get("title") or record.get("last_goal") or "未命名会话").strip()[:60]
        entity_id = record.get("entity_id")
        if entity_id is not None:
            try:
                entity_id = int(entity_id)
            except (TypeError, ValueError):
                entity_id = None
        entity_title = str(record.get("entity_title") or "").strip()[:48]
        status = str(record.get("status") or "idle")
        model = str(record.get("model") or "")
        last_goal = str(record.get("last_goal") or "")
        messages_json = json.dumps(record.get("messages") or [], ensure_ascii=False)
        timeline_json = json.dumps(record.get("timeline") or [], ensure_ascii=False)
        pending_json = json.dumps(record.get("pending_writes") or {}, ensure_ascii=False)

        with self._lock, closing(self._connect()) as conn:
            existing = conn.execute(
                "SELECT created_at FROM AgentSessions WHERE session_id = ?",
                (sid,),
            ).fetchone()
            created_at = existing["created_at"] if existing else now
            conn.execute(
                """
                INSERT INTO AgentSessions (
                    session_id, title, entity_id, entity_title, status, model, last_goal,
                    messages_json, timeline_json, pending_writes_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    title = excluded.title,
                    entity_id = COALESCE(excluded.entity_id, AgentSessions.entity_id),
                    entity_title = CASE WHEN excluded.entity_title != '' THEN excluded.entity_title ELSE AgentSessions.entity_title END,
                    status = excluded.status,
                    model = CASE WHEN excluded.model != '' THEN excluded.model ELSE AgentSessions.model END,
                    last_goal = excluded.last_goal,
                    messages_json = excluded.messages_json,
                    timeline_json = excluded.timeline_json,
                    pending_writes_json = excluded.pending_writes_json,
                    updated_at = excluded.updated_at
                """,
                (
                    sid, title, entity_id, entity_title, status, model, last_goal,
                    messages_json, timeline_json, pending_json, created_at, now,
                ),
            )
            # 清理超过上限的旧会话
            conn.execute(
                """
                DELETE FROM AgentSessions
                WHERE session_id NOT IN (
                    SELECT session_id FROM AgentSessions
                    ORDER BY updated_at DESC
                    LIMIT ?
                )
                """,
                (self.max_sessions,),
            )
            conn.commit()

    def load_session(self, session_id: str) -> dict[str, Any] | None:
        sid = str(session_id or "").strip()
        if not sid:
            return None
        with self._lock, closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT * FROM AgentSessions WHERE session_id = ?",
                (sid,),
            ).fetchone()
        if row is None:
            return None
        try:
            messages = json.loads(row["messages_json"] or "[]")
        except ValueError:
            messages = []
        try:
            timeline = json.loads(row["timeline_json"] or "[]")
        except ValueError:
            timeline = []
        try:
            pending_writes = json.loads(row["pending_writes_json"] or "{}")
        except ValueError:
            pending_writes = {}
        return {
            "session_id": row["session_id"],
            "title": row["title"],
            "entity_id": row["entity_id"],
            "entity_title": row["entity_title"],
            "status": row["status"],
            "model": row["model"],
            "last_goal": row["last_goal"],
            "messages": messages if isinstance(messages, list) else [],
            "timeline": timeline if isinstance(timeline, list) else [],
            "pending_writes": pending_writes if isinstance(pending_writes, dict) else {},
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def list_sessions(self, *, limit: int = 25) -> list[dict[str, Any]]:
        lim = max(1, min(100, int(limit or 25)))
        with self._lock, closing(self._connect()) as conn:
            rows = conn.execute(
                """
                SELECT session_id, title, entity_id, entity_title, status, model,
                       timeline_json, pending_writes_json, created_at, updated_at
                FROM AgentSessions
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (lim,),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            try:
                tl = json.loads(r["timeline_json"] or "[]")
            except ValueError:
                tl = []
            try:
                pw = json.loads(r["pending_writes_json"] or "{}")
            except ValueError:
                pw = {}
            user_turns = sum(1 for x in tl if isinstance(x, dict) and x.get("type") == "user")
            exec_writes = sum(1 for x in tl if isinstance(x, dict) and x.get("type") == "write_proposal" and x.get("status") == "executed")
            out.append({
                "session_id": r["session_id"],
                "title": r["title"] or "未命名会话",
                "entity_id": r["entity_id"],
                "entity_title": r["entity_title"] or "",
                "status": r["status"] or "idle",
                "model": r["model"] or "",
                "user_turns": user_turns,
                "executed_writes": exec_writes,
                "pending_count": len(pw) if isinstance(pw, dict) else 0,
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            })
        return out

    def delete_session(self, session_id: str) -> bool:
        sid = str(session_id or "").strip()
        if not sid:
            return False
        with self._lock, closing(self._connect()) as conn:
            cur = conn.execute("DELETE FROM AgentSessions WHERE session_id = ?", (sid,))
            conn.commit()
            return cur.rowcount > 0

    # ---- 长期校订规范记忆 ----

    def list_memories(self, *, only_enabled: bool = False) -> list[dict[str, Any]]:
        where = "WHERE enabled = 1" if only_enabled else ""
        with self._lock, closing(self._connect()) as conn:
            rows = conn.execute(
                f"SELECT * FROM AgentMemories {where} ORDER BY updated_at DESC, id DESC"
            ).fetchall()
        return [
            {
                "id": int(r["id"]),
                "content": r["content"],
                "category": r["category"],
                "source": r["source"],
                "enabled": bool(r["enabled"]),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def add_memory(
        self,
        content: str,
        *,
        category: str = "curation_rule",
        source: str = "user",
    ) -> dict[str, Any]:
        clean = str(content or "").strip()
        if not clean:
            raise ValueError("记忆内容不能为空")
        if len(clean) > 400:
            clean = clean[:400]
        cat = category if category in {"curation_rule", "domain_fact", "style_pref"} else "curation_rule"
        src = source if source in {"user", "agent"} else "user"
        now = _utc_now()
        with self._lock, closing(self._connect()) as conn:
            existing = conn.execute(
                "SELECT * FROM AgentMemories WHERE content = ? LIMIT 1",
                (clean,),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    "UPDATE AgentMemories SET enabled = 1, category = ?, updated_at = ? WHERE id = ?",
                    (cat, now, int(existing["id"])),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM AgentMemories WHERE id = ?", (int(existing["id"]),)).fetchone()
            else:
                cur = conn.execute(
                    """
                    INSERT INTO AgentMemories (content, category, source, enabled, created_at, updated_at)
                    VALUES (?, ?, ?, 1, ?, ?)
                    """,
                    (clean, cat, src, now, now),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM AgentMemories WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {
            "id": int(row["id"]),
            "content": row["content"],
            "category": row["category"],
            "source": row["source"],
            "enabled": bool(row["enabled"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def toggle_memory(self, memory_id: int, enabled: bool) -> dict[str, Any] | None:
        now = _utc_now()
        with self._lock, closing(self._connect()) as conn:
            cur = conn.execute(
                "UPDATE AgentMemories SET enabled = ?, updated_at = ? WHERE id = ?",
                (1 if enabled else 0, now, int(memory_id)),
            )
            conn.commit()
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM AgentMemories WHERE id = ?", (int(memory_id),)).fetchone()
        return {
            "id": int(row["id"]),
            "content": row["content"],
            "category": row["category"],
            "source": row["source"],
            "enabled": bool(row["enabled"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def delete_memory(self, memory_id: int) -> bool:
        with self._lock, closing(self._connect()) as conn:
            cur = conn.execute("DELETE FROM AgentMemories WHERE id = ?", (int(memory_id),))
            conn.commit()
            return cur.rowcount > 0

    def format_memories_for_prompt(self, *, max_items: int = 20) -> str:
        items = self.list_memories(only_enabled=True)[:max_items]
        if not items:
            return ""
        lines = [f"- {it['content']}" for it in items]
        return "\n\n【用户长期校订规范记忆（须持续遵守）】\n" + "\n".join(lines)

    # ---- 检核项「史料未载 / 粒度不足」旁路结案裁决 ----

    @staticmethod
    def _adjudication_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        try:
            sources = json.loads(row["checked_sources_json"] or "[]")
        except ValueError:
            sources = []
        status = str(row["status"] or "unrecorded_in_sources")
        return {
            "issue_id": str(row["issue_id"]),
            "entity_id": int(row["entity_id"]),
            "rule_code": str(row["rule_code"] or ""),
            "status": status,
            "status_label": ADJUDICATION_STATUS_LABELS.get(status, status),
            "title": str(row["title"] or ""),
            "reason": str(row["reason"] or ""),
            "checked_sources": [str(x) for x in sources if str(x).strip()] if isinstance(sources, list) else [],
            "created_at": str(row["created_at"]),
            "updated_at": str(row["updated_at"]),
        }

    def save_adjudication(self, record: dict[str, Any]) -> dict[str, Any]:
        issue_id = str(record.get("issue_id") or "").strip()
        if not issue_id:
            raise ValueError("检核项 issue_id 不能为空")
        try:
            entity_id = int(record["entity_id"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("检核裁决必须提供有效的整数 entity_id") from exc
        status = str(record.get("status") or "").strip()
        if status not in ADJUDICATION_STATUS_LABELS:
            raise ValueError(f"非法的结案状态：{status}（允许：{', '.join(ADJUDICATION_STATUS_LABELS)}）")
        title = str(record.get("title") or "").strip()[:80]
        reason = str(record.get("reason") or "").strip()[:600]
        if not title or not reason:
            raise ValueError("结案标题 title 与说明 reason 不能为空")
        rule_code = str(record.get("rule_code") or issue_id.split(":", 1)[0]).strip()[:24]
        raw_sources = record.get("checked_sources")
        sources = (
            [str(x).strip() for x in raw_sources if str(x).strip()]
            if isinstance(raw_sources, list)
            else []
        )
        now = _utc_now()
        sources_json = json.dumps(sources, ensure_ascii=False)
        with self._lock, closing(self._connect()) as conn:
            existing = conn.execute(
                "SELECT created_at FROM CheckerAdjudications WHERE issue_id = ?",
                (issue_id,),
            ).fetchone()
            created_at = existing["created_at"] if existing else now
            conn.execute(
                """
                INSERT INTO CheckerAdjudications (
                    issue_id, entity_id, rule_code, status, title, reason,
                    checked_sources_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(issue_id) DO UPDATE SET
                    entity_id = excluded.entity_id,
                    rule_code = excluded.rule_code,
                    status = excluded.status,
                    title = excluded.title,
                    reason = excluded.reason,
                    checked_sources_json = excluded.checked_sources_json,
                    updated_at = excluded.updated_at
                """,
                (issue_id, entity_id, rule_code, status, title, reason, sources_json, created_at, now),
            )
            conn.commit()
            row = conn.execute(
                "SELECT * FROM CheckerAdjudications WHERE issue_id = ?",
                (issue_id,),
            ).fetchone()
        return self._adjudication_row_to_dict(row)

    def list_adjudications(self, *, entity_id: int | None = None) -> list[dict[str, Any]]:
        with self._lock, closing(self._connect()) as conn:
            if entity_id is not None:
                rows = conn.execute(
                    "SELECT * FROM CheckerAdjudications WHERE entity_id = ? ORDER BY updated_at DESC",
                    (int(entity_id),),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM CheckerAdjudications ORDER BY updated_at DESC"
                ).fetchall()
        return [self._adjudication_row_to_dict(r) for r in rows]

    def get_adjudication_map(self) -> dict[str, dict[str, Any]]:
        return {item["issue_id"]: item for item in self.list_adjudications()}

    def delete_adjudication(self, issue_id: str) -> bool:
        clean = str(issue_id or "").strip()
        if not clean:
            return False
        with self._lock, closing(self._connect()) as conn:
            cur = conn.execute("DELETE FROM CheckerAdjudications WHERE issue_id = ?", (clean,))
            conn.commit()
            return cur.rowcount > 0
