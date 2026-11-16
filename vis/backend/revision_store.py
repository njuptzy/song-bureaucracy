#!/usr/bin/env python3
"""可视化数据库的持久化修订草稿、工作区撤销重做与线性提交历史存储主入口。

本模块定义 `RevisionStore` 核心工作区编排类，并组合四个职责混入：
- `revision_operations.py`：草稿物化、更新变基、手工变更展开及实体删除/合并构造；
- `revision_validation.py`：机构层级环路检查、跨表不变量校验与提交前后完整性检查；
- `revision_preview.py`：草稿预览副本库生成、临时 ID 落库重放与增量补丁差异计算；
- `revision_history.py`：在线回滚备份、提交历史详情与祖先版本恢复。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import sys
import threading
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Callable

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from revision_history import RevisionHistoryMixin  # noqa: E402
from revision_operations import RevisionOperationsMixin  # noqa: E402
from revision_preview import RevisionPreviewMixin  # noqa: E402
from revision_schema import (  # noqa: E402
    EDITABLE_FIELDS,
    EVENT_TYPES,
    INSERTABLE_ENTITY_TYPES,
    INSERTABLE_RELATION_TYPES,
    LIFECYCLE_EFFECTS,
    RELATION_SUBTYPES,
    REVISION_SCHEMA_SQL,
    ROW_KEYS,
    SUPPORTED_TABLES,
    TIMELINE_FIELDS,
    RevisionError,
    canonical_json,
    check_relation_subtype,
    editable_relation_kind,
    is_temp,
    token,
    utc_now,
    validate_event,
)
from revision_validation import RevisionValidationMixin  # noqa: E402


class RevisionStore(
    RevisionOperationsMixin,
    RevisionValidationMixin,
    RevisionPreviewMixin,
    RevisionHistoryMixin,
):
    """与单一正式结果库配对的旁路修订工作区存储，支持草稿叠加、撤销重做、冲突检测与原子提交。"""

    def __init__(
        self,
        entries_db: Path,
        normalizer: Callable[[str], dict],
        revisions_db: Path | None = None,
    ):
        """初始化与指定正式结果库配对的旁路修订存储，确保修订表结构与初始基线就绪。

        Args:
            entries_db: 正式结果库 SQLite 路径。
            normalizer: 将原始纪年字符串转换为 `NormalizedTimes` 字段字典的回调。
            revisions_db: 可选旁路修订库路径；省略时默认使用 `<entries_db>.revisions.db`。
        """
        self.entries_db = Path(entries_db).resolve()
        self.revisions_db = Path(revisions_db or self.entries_db.with_suffix(".revisions.db")).resolve()
        self.normalizer = normalizer
        self._lock = threading.RLock()
        with self._entries_connection() as entries:
            self.has_normalized_times = self._table_exists(entries, "NormalizedTimes")
        self.revisions_db.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    @property
    def rollback_db(self) -> Path:
        """返回最近一次正式提交或删除提交前生成的正式库在线备份路径（`*.latest-rollback.db`）。

        Returns:
            正式库回滚检查点文件路径。
        """
        return self.entries_db.with_name(f"{self.entries_db.stem}.latest-rollback{self.entries_db.suffix}")

    @property
    def rollback_revisions_db(self) -> Path:
        """返回与 `rollback_db` 配对的旁路修订库备份文件路径。

        Returns:
            旁路修订库回滚检查点文件路径。
        """
        return self.revisions_db.with_name(
            f"{self.revisions_db.stem}.latest-rollback{self.revisions_db.suffix}"
        )

    @contextmanager
    def _revision_connection(self):
        """打开旁路修订库事务连接（启用外键与 DELETE 日志模式），退出时自动提交或回滚。

        Yields:
            配置好 `sqlite3.Row` 的旁路修订库连接。
        """
        connection = sqlite3.connect(self.revisions_db, timeout=20)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA journal_mode = DELETE")
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @contextmanager
    def _entries_connection(self, *, readonly: bool = True):
        """打开正式结果库连接（默认 URI 只读模式；显式写模式下自动管理提交与回滚）。

        Args:
            readonly: 是否以只读模式打开正式结果库（默认 True）。

        Yields:
            配置好 `sqlite3.Row` 与外键约束的结果库连接。
        """
        if readonly:
            connection = sqlite3.connect(f"file:{self.entries_db}?mode=ro", uri=True, timeout=20)
        else:
            connection = sqlite3.connect(self.entries_db, timeout=20)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            yield connection
            if not readonly:
                connection.commit()
        except Exception:
            if not readonly:
                connection.rollback()
            raise
        finally:
            connection.close()

    def _initialize(self) -> None:
        """幂等创建旁路修订库所需的全部元数据、提交历史与草稿工作区表，并在首次启动时登记结果库基线指纹。"""
        with self._lock, self._revision_connection() as connection:
            connection.executescript(REVISION_SCHEMA_SQL)
            connection.execute(
                "INSERT OR IGNORE INTO RevisionWorkspace(id, cursor, updated_at) VALUES (1, 0, ?)",
                (utc_now(),),
            )
            if self._meta(connection, "head") is None:
                with self._entries_connection() as entries:
                    fingerprint = self._content_fingerprint(entries)
                baseline_hash = hashlib.sha256(
                    f"song-bureaucracy-baseline\n{fingerprint}".encode("utf-8")
                ).hexdigest()
                connection.execute(
                    """
                    INSERT OR IGNORE INTO RevisionCommits(
                        hash, parent_hash, summary, created_at, reverts_hash,
                        operation_count, result_fingerprint, is_baseline
                    ) VALUES (?, NULL, ?, ?, NULL, 0, ?, 1)
                    """,
                    (baseline_hash, "初始数据库基线", utc_now(), fingerprint),
                )
                self._set_meta(connection, "head", baseline_hash)
                self._set_meta(connection, "expected_fingerprint", fingerprint)
                self._set_meta(connection, "expected_marker", self._file_marker())

    def register_schema_baseline(self, summary: str) -> dict:
        """在工作区无未处理草稿的前提下显式登记结构迁移后的新结果库基线（绝不用于绕过编辑期冲突）。

        Args:
            summary: 基线迁移说明文本。

        Returns:
            更新后的修订工作区状态字典。

        Raises:
            RevisionError: 当工作区存在未处理草稿时抛出。
        """
        with self._lock, self._revision_connection() as connection:
            if connection.execute("SELECT count(*) FROM DraftGroups").fetchone()[0]:
                raise RevisionError("存在未处理草稿，不能迁移字段基线", code="DRAFT_NOT_EMPTY")
            with self._entries_connection() as entries:
                fingerprint = self._content_fingerprint(entries)
            if fingerprint != self._meta(connection, "expected_fingerprint"):
                baseline_hash = hashlib.sha256(
                    f"timeline-schema-baseline\n{fingerprint}".encode()
                ).hexdigest()
                connection.execute(
                    """
                    INSERT OR IGNORE INTO RevisionCommits(
                        hash,parent_hash,summary,created_at,reverts_hash,
                        operation_count,result_fingerprint,is_baseline
                    ) VALUES (?,NULL,?,?,NULL,0,?,1)
                    """,
                    (baseline_hash, summary, utc_now(), fingerprint),
                )
                self._set_meta(connection, "head", baseline_hash)
                self._set_meta(connection, "expected_fingerprint", fingerprint)
            self._set_meta(connection, "expected_marker", self._file_marker())
        return self.state()

    @staticmethod
    def _meta(connection: sqlite3.Connection, key: str) -> str | None:
        """读取 `RevisionMeta` 表中指定键的字符串值。

        Args:
            connection: 旁路修订库连接。
            key: 元数据键名。

        Returns:
            对应的元数据字符串值；不存在时返回 None。
        """
        row = connection.execute("SELECT value FROM RevisionMeta WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None

    @staticmethod
    def _set_meta(connection: sqlite3.Connection, key: str, value: str) -> None:
        """写入或更新 `RevisionMeta` 表中指定键的字符串值。

        Args:
            connection: 旁路修订库连接。
            key: 元数据键名。
            value: 待保存的字符串值。
        """
        connection.execute(
            "INSERT INTO RevisionMeta(key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    def _file_marker(self) -> str:
        """采集正式结果库主文件及其 WAL 文件的 inode、大小与纳秒级时间戳，拼装快速变更标记。

        Returns:
            用于快速短路内容指纹重算的文件状态标记字符串。
        """
        parts = []
        for path in (self.entries_db, Path(f"{self.entries_db}-wal")):
            try:
                stat = path.stat()
                parts.append(f"{path.name}:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}:{stat.st_ctime_ns}")
            except FileNotFoundError:
                parts.append(f"{path.name}:missing")
        return "|".join(parts)

    @staticmethod
    def _content_fingerprint(connection: sqlite3.Connection, schema: str = "main") -> str:
        """对指定数据库 schema 下全部业务表的列名与有序行内容计算确定性 SHA-256 指纹。

        Args:
            connection: SQLite 数据库连接。
            schema: 目标数据库库名（默认 `'main'`，附加库可传 `'data'`）。

        Returns:
            64 位十六进制 SHA-256 内容指纹字符串。
        """
        digest = hashlib.sha256()
        tables = [
            row[0]
            for row in connection.execute(
                f"SELECT name FROM {schema}.sqlite_master "
                "WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )
        ]
        for table in tables:
            columns = [row[1] for row in connection.execute(f'PRAGMA {schema}.table_info("{table}")')]
            digest.update(canonical_json([table, columns]).encode("utf-8"))
            order = ""
            if columns:
                order = " ORDER BY " + ",".join(f'"{column}"' for column in columns)
            for row in connection.execute(f'SELECT * FROM {schema}."{table}"{order}'):
                digest.update(canonical_json(list(row)).encode("utf-8"))
        return digest.hexdigest()

    def _table_exists(self, connection: sqlite3.Connection, table: str, schema: str = "main") -> bool:
        """检查指定 schema 中是否存在给定名称的数据表。

        Args:
            connection: SQLite 数据库连接。
            table: 数据表名称。
            schema: 数据库 schema 名称（默认 `'main'`）。

        Returns:
            表存在时返回 True，否则返回 False。
        """
        return connection.execute(
            f"SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone() is not None

    @staticmethod
    def _columns(connection: sqlite3.Connection, table: str, schema: str = "main") -> list[str]:
        """读取指定数据表的全部列名列表。

        Args:
            connection: SQLite 数据库连接。
            table: 数据表名称。
            schema: 数据库 schema 名称（默认 `'main'`）。

        Returns:
            按表定义顺序排列的列名字符串列表。
        """
        return [row[1] for row in connection.execute(f'PRAGMA {schema}.table_info("{table}")')]

    def _active_groups(self, connection: sqlite3.Connection) -> list[sqlite3.Row]:
        """读取当前撤回／重做游标（`cursor`）位置及之前的有效草稿操作组行。

        Args:
            connection: 旁路修订库连接。

        Returns:
            按 `position` 升序排列的有效 `DraftGroups` 行列表。
        """
        cursor = connection.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()[0]
        return list(
            connection.execute(
                "SELECT * FROM DraftGroups WHERE position <= ? ORDER BY position", (cursor,)
            )
        )

    def _draft_operations(self, connection: sqlite3.Connection) -> list[dict]:
        """按操作组顺序与组内序号展开当前游标生效的全部草稿原子操作。

        Args:
            connection: 旁路修订库连接。

        Returns:
            反序列化后的草稿原子操作字典列表。
        """
        groups = self._active_groups(connection)
        if not groups:
            return []
        group_ids = [group["group_id"] for group in groups]
        placeholders = ",".join("?" for _ in group_ids)
        rows = connection.execute(
            f"SELECT o.*, g.position, g.reason FROM DraftOperations o "
            f"JOIN DraftGroups g ON g.group_id=o.group_id "
            f"WHERE o.group_id IN ({placeholders}) ORDER BY g.position,o.operation_order",
            group_ids,
        )
        return [self._operation_payload(row) for row in rows]

    @staticmethod
    def _operation_payload(row: sqlite3.Row | dict) -> dict:
        """将 `DraftOperations` 数据库行字典化并反序列化 `before_json` 与 `after_json` 快照。

        Args:
            row: 来自 `DraftOperations` 查询的数据库行或字典。

        Returns:
            标准化后的原子操作载荷字典。
        """
        value = dict(row)
        return {
            "group_id": value["group_id"],
            "operation_order": value["operation_order"],
            "action": value["action"],
            "target_table": value["target_table"],
            "target_id": value["target_id"],
            "before": json.loads(value["before_json"]) if value.get("before_json") else None,
            "after": json.loads(value["after_json"]) if value.get("after_json") else None,
            "automatic": bool(value["automatic"]),
            "reason": value.get("reason", ""),
        }

    def add_group(self, payload: dict) -> dict:
        """校验并向草稿工作区追加一组新的修订操作（自动截断撤回游标之后的旧重做分支并做全图合法性校验）。

        Args:
            payload: 含 `reason`、`operations` 等字段的前端请求字典。

        Returns:
            含最新修订工作区状态与本次新增操作组详情的字典。

        Raises:
            RevisionError: 当操作组为空、外部数据库锁定或变更后不变量校验失败时抛出。
        """
        reason = str(payload.get("reason") or "").strip()
        requests = payload.get("operations")
        if not isinstance(requests, list) or not requests:
            raise RevisionError("操作组不能为空", code="OPERATIONS_REQUIRED")
        with self._lock, self._revision_connection() as connection:
            self._assert_editable_state(connection)
            connection.commit()
            connection.execute("BEGIN IMMEDIATE")
            workspace = connection.execute("SELECT * FROM RevisionWorkspace WHERE id=1").fetchone()
            connection.execute("DELETE FROM DraftGroups WHERE position > ?", (workspace["cursor"],))
            position = workspace["cursor"] + 1
            if position == 1:
                with self._entries_connection() as entries:
                    base_fingerprint = self._content_fingerprint(entries)
                base_head = self._meta(connection, "head")
                connection.execute(
                    "UPDATE RevisionWorkspace SET base_head=?,base_fingerprint=?,base_marker=? WHERE id=1",
                    (base_head, base_fingerprint, self._file_marker()),
                )
            state = self._materialize(connection)
            group_id = str(payload.get("group_id") or uuid.uuid4().hex)
            label = str(payload.get("label") or "人工校订").strip() or "人工校订"
            connection.execute(
                "INSERT INTO DraftGroups(group_id,position,label,reason,created_at) VALUES (?,?,?,?,?)",
                (group_id, position, label, reason, utc_now()),
            )
            all_operations = []
            all_evidence = []
            for request in requests:
                self._ensure_editable(request.get("target_table"), request.get("action"), request.get("after"))
                evidence = self._normalize_evidence(state, request.get("evidence", payload.get("evidence")), request)
                all_evidence.extend(evidence)
                all_operations.extend(
                    self._expand_manual_operation(state, group_id, request, reason, evidence)
                )
            all_operations.extend(self._orphan_relation_event_fixes(state, group_id, reason))
            errors = self._validate_changed_state(state, all_operations)
            if errors:
                raise RevisionError(errors[0], code="DRAFT_VALIDATION_FAILED")
            for order, operation in enumerate(all_operations, start=1):
                operation["operation_order"] = order
                connection.execute(
                    """
                    INSERT INTO DraftOperations(
                        group_id,operation_order,action,target_table,target_id,
                        before_json,after_json,automatic
                    ) VALUES (?,?,?,?,?,?,?,?)
                    """,
                    (
                        group_id, order, operation["action"], operation["target_table"],
                        token(operation["target_id"]),
                        canonical_json(operation["before"]) if operation["before"] is not None else None,
                        canonical_json(operation["after"]) if operation["after"] is not None else None,
                        int(operation["automatic"]),
                    ),
                )
            for order, item in enumerate(all_evidence, start=1):
                connection.execute(
                    """
                    INSERT INTO DraftEvidence(
                        group_id,evidence_order,mode,citation_id,citation,quotation,note,conflict_flag
                    ) VALUES (?,?,?,?,?,?,?,?)
                    """,
                    (
                        group_id, order, item["mode"], item["citation_id"], item["citation"],
                        item["quotation"], item["note"], item["conflict_flag"],
                    ),
                )
            connection.execute(
                "UPDATE RevisionWorkspace SET cursor=?,updated_at=? WHERE id=1",
                (position, utc_now()),
            )
            connection.commit()
            return {"group_id": group_id, "preview": self.preview()}

    def _assert_editable_state(self, connection: sqlite3.Connection) -> None:
        """检查正式结果库文件标记与内容指纹是否与修订工作区预期一致；若被外部脚本改动则抛出 409 锁定异常。

        Args:
            connection: 旁路修订库连接。

        Raises:
            RevisionError: 当正式数据库已被外部进程修改时抛出。
        """
        expected = self._meta(connection, "expected_fingerprint")
        expected_marker = self._meta(connection, "expected_marker")
        marker = self._file_marker()
        if marker == expected_marker:
            return
        with self._entries_connection() as entries:
            current = self._content_fingerprint(entries)
        if expected and current != expected:
            raise RevisionError(
                "正式数据库已被外部脚本修改，版本工作区已锁定",
                code="EXTERNAL_DATABASE_CHANGE",
                status=409,
            )
        self._set_meta(connection, "expected_marker", marker)

    def state(self) -> dict:
        """读取修订工作区当前完整状态（含 HEAD、基线哈希、草稿游标、各操作组详情及锁定状态）。

        Returns:
            供前端修订面板渲染的工作区状态字典。
        """
        with self._lock, self._revision_connection() as connection:
            workspace = connection.execute("SELECT * FROM RevisionWorkspace WHERE id=1").fetchone()
            groups = list(connection.execute("SELECT * FROM DraftGroups ORDER BY position"))
            locked_reason = ""
            try:
                self._assert_editable_state(connection)
            except RevisionError as exc:
                locked_reason = str(exc)
            return {
                "head": self._meta(connection, "head"),
                "baseline": connection.execute(
                    "SELECT hash FROM RevisionCommits WHERE is_baseline=1 ORDER BY created_at LIMIT 1"
                ).fetchone()[0],
                "draft": {
                    "group_count": workspace["cursor"],
                    "total_group_count": len(groups),
                    "cursor": workspace["cursor"],
                    "can_undo": workspace["cursor"] > 0,
                    "can_redo": workspace["cursor"] < len(groups),
                    "groups": [self._group_payload(connection, group) for group in groups],
                },
                "edit_locked": bool(locked_reason),
                "lock_reason": locked_reason,
            }

    def _group_payload(self, connection: sqlite3.Connection, group: sqlite3.Row) -> dict:
        """组装单个草稿操作组的序列化响应字典（含组内原子操作与附着证据）。

        Args:
            connection: 旁路修订库连接。
            group: `DraftGroups` 表行记录。

        Returns:
            单个草稿操作组的完整字典表示。
        """
        operations = [
            self._operation_payload({**dict(row), "reason": group["reason"]})
            for row in connection.execute(
                "SELECT * FROM DraftOperations WHERE group_id=? ORDER BY operation_order",
                (group["group_id"],),
            )
        ]
        evidence = [
            dict(row)
            for row in connection.execute(
                "SELECT mode,citation_id,citation,quotation,note,conflict_flag "
                "FROM DraftEvidence WHERE group_id=? ORDER BY evidence_order",
                (group["group_id"],),
            )
        ]
        return {
            "group_id": group["group_id"],
            "position": group["position"],
            "label": group["label"],
            "reason": group["reason"],
            "created_at": group["created_at"],
            "operations": operations,
            "evidence": evidence,
        }

    def _workspace_action(self, action: str) -> dict:
        """执行草稿工作区游标动作（撤回 `undo`、重做 `redo` 或清空全部草稿 `discard`）。

        Args:
            action: 工作区动作名称（`'undo'`、`'redo'` 或 `'discard'`）。

        Returns:
            更新后的工作区状态字典。
        """
        with self._lock, self._revision_connection() as connection:
            workspace = connection.execute("SELECT * FROM RevisionWorkspace WHERE id=1").fetchone()
            total = connection.execute("SELECT COUNT(*) FROM DraftGroups").fetchone()[0]
            cursor = workspace["cursor"]
            if action == "undo":
                cursor = max(0, cursor - 1)
            elif action == "redo":
                cursor = min(total, cursor + 1)
            elif action == "discard":
                connection.execute("DELETE FROM DraftGroups")
                cursor = 0
                connection.execute(
                    "UPDATE RevisionWorkspace SET base_head=NULL,base_fingerprint=NULL,base_marker=NULL WHERE id=1"
                )
            connection.execute(
                "UPDATE RevisionWorkspace SET cursor=?,updated_at=? WHERE id=1", (cursor, utc_now())
            )
            connection.commit()
        return self.state()

    def undo(self) -> dict:
        """将草稿工作区游标向后撤回一步。

        Returns:
            撤回后的工作区状态字典。
        """
        return self._workspace_action("undo")

    def redo(self) -> dict:
        """将草稿工作区游标向前重做一步。

        Returns:
            重做后的工作区状态字典。
        """
        return self._workspace_action("redo")

    def discard(self) -> dict:
        """清空工作区中的所有未提交草稿操作组并重置基线游标。

        Returns:
            清空后的工作区状态字典。
        """
        return self._workspace_action("discard")

    def remove_group(self, group_id: str) -> dict:
        """从草稿栈中定点移除指定操作组，并更新游标与序号。

        Args:
            group_id: 待移除的草稿操作组 ID。

        Returns:
            移除成功后的工作区状态字典。

        Raises:
            RevisionError: 当指定的草稿操作组不存在时抛出。
        """
        with self._lock, self._revision_connection() as connection:
            row = connection.execute(
                "SELECT position FROM DraftGroups WHERE group_id=?", (group_id,)
            ).fetchone()
            if not row:
                raise RevisionError("草稿操作组不存在", code="GROUP_NOT_FOUND", status=404)
            cursor = connection.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()[0]
            position = row["position"]
            connection.execute("DELETE FROM DraftGroups WHERE group_id=?", (group_id,))
            connection.execute(
                "UPDATE DraftGroups SET position=position-1 WHERE position>?", (position,)
            )
            if position <= cursor:
                cursor -= 1
            connection.execute(
                "UPDATE RevisionWorkspace SET cursor=?,updated_at=? WHERE id=1", (cursor, utc_now())
            )
            connection.commit()
        return self.state()

    def commit(
        self,
        summary: str,
        *,
        reverts_hash: str | None = None,
        operations: list[dict] | None = None,
        origin: str = "unknown",
    ) -> dict:
        """在校验基线指纹、在线备份正式库并通过完整性检查后，将操作集原子写入正式结果库并登记修订提交记录。

        Args:
            summary: 必填的修订提交说明。
            reverts_hash: 若为历史版本恢复提交，记录目标版本哈希；普通提交为 None。
            operations: 可选显式操作列表（用于恢复提交）；为 None 时提交当前工作区草稿。
            origin: 提交来源标识（`'manual'`、`'system'` 或 `'unknown'`）。

        Returns:
            含新提交详情与更新后工作区状态的字典。

        Raises:
            RevisionError: 当提交说明缺失、草稿为空、基线冲突或完整性检查失败时抛出。
        """
        if origin not in {"manual", "system", "unknown"}:
            raise RevisionError("无效的提交来源", code="INVALID_ORIGIN")
        summary = str(summary or "").strip()
        if not summary:
            raise RevisionError("提交说明不能为空", code="SUMMARY_REQUIRED")
        with self._lock, self._revision_connection() as connection:
            self._assert_editable_state(connection)
            connection.commit()
            workspace = connection.execute("SELECT * FROM RevisionWorkspace WHERE id=1").fetchone()
            draft_operations = operations if operations is not None else self._draft_operations(connection)
            if not draft_operations:
                raise RevisionError("当前工作区没有可提交的修改", code="EMPTY_DRAFT")
            with self._entries_connection() as entries:
                current_fingerprint = self._content_fingerprint(entries)
            expected_base = (
                workspace["base_fingerprint"]
                if operations is None
                else self._meta(connection, "expected_fingerprint")
            )
            if current_fingerprint != expected_base:
                raise RevisionError("正式数据库已变化，提交被拒绝", code="BASE_VERSION_CONFLICT", status=409)
            self._backup()
            connection.execute("ATTACH DATABASE ? AS data", (str(self.entries_db),))
            try:
                connection.execute("PRAGMA data.journal_mode = DELETE")
                connection.execute("BEGIN IMMEDIATE")
                locked_fingerprint = self._content_fingerprint(connection, "data")
                if locked_fingerprint != expected_base:
                    raise RevisionError(
                        "正式数据库已变化，提交被拒绝",
                        code="BASE_VERSION_CONFLICT",
                        status=409,
                    )
                realized = self._apply_operations(connection, draft_operations)
                self._database_checks(connection, realized)
                parent = self._meta(connection, "head")
                operation_content = [
                    {
                        "group_id": operation["group_id"],
                        "action": operation["action"],
                        "target_table": operation["target_table"],
                        "target_id": operation["target_id"],
                        "before": operation["before"],
                        "after": operation["after"],
                        "automatic": operation["automatic"],
                    }
                    for operation in realized
                ]
                commit_hash = hashlib.sha256(
                    f"{parent}\n{canonical_json(operation_content)}".encode("utf-8")
                ).hexdigest()
                result_fingerprint = self._content_fingerprint(connection, "data")
                self._record_commit_audit(
                    connection,
                    commit_hash=commit_hash,
                    parent=parent,
                    summary=summary,
                    reverts_hash=reverts_hash,
                    realized=realized,
                    result_fingerprint=result_fingerprint,
                    origin=origin,
                    workspace_cursor=workspace["cursor"] if operations is None else None,
                )
                self._set_meta(connection, "head", commit_hash)
                self._set_meta(connection, "expected_fingerprint", result_fingerprint)
                connection.execute("DELETE FROM DraftGroups")
                connection.execute(
                    """
                    UPDATE RevisionWorkspace SET base_head=NULL,base_fingerprint=NULL,
                        base_marker=NULL,cursor=0,updated_at=? WHERE id=1
                    """,
                    (utc_now(),),
                )
                connection.commit()
            except Exception:
                connection.rollback()
                raise
            finally:
                connection.execute("DETACH DATABASE data")
            marker = self._file_marker()
            self._set_meta(connection, "expected_marker", marker)
            connection.commit()
            return {"commit": self.get_commit(commit_hash), "state": self.state()}


__all__ = [
    "EDITABLE_FIELDS",
    "EVENT_TYPES",
    "INSERTABLE_ENTITY_TYPES",
    "INSERTABLE_RELATION_TYPES",
    "LIFECYCLE_EFFECTS",
    "RELATION_SUBTYPES",
    "ROW_KEYS",
    "SUPPORTED_TABLES",
    "RevisionError",
    "RevisionStore",
    "canonical_json",
    "check_relation_subtype",
    "editable_relation_kind",
    "is_temp",
    "token",
    "utc_now",
]
