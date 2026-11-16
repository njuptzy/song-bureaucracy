#!/usr/bin/env python3
"""修订存储的提交历史列表、提交详情查询、反向恢复操作生成与在线备份回滚混入类。

本模块负责维护正式库与修订库的 `latest-rollback` 在线备份检查点、持久化提交审计明细，
以及支撑历史版本恢复预览（`restore_preview`）、恢复提交（`restore`）与 HEAD 提交删除（`delete_commit`）。
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from revision_schema import (  # noqa: E402
    RevisionError,
    canonical_json,
    utc_now,
)

ORIGIN_DISPLAY_MAP = {
    "manual": ("人工提交", "修订界面"),
    "system": ("系统修复", "维护程序"),
    "unknown": ("来源未记录", "历史记录未保存操作来源"),
}

HISTORICAL_REPAIR_COMMIT_HASH = "f369d743b0a8f2ac93d19533121210b93e225500c1f2c75b4c9509a9337757d7"


def _invert_operation_rows(
    rows,
    *,
    group_id: str,
    reason: str,
    start_order: int = 1,
) -> list[dict]:
    """将按逆序排列的 `RevisionOperations` 行转换为交换了 `before`/`after` 的反向回退操作字典列表。

    Args:
        rows: 按 `operation_order DESC` 排列的 `RevisionOperations` 行序列。
        group_id: 生成的反向操作所属 `group_id`。
        reason: 反向操作说明文本。
        start_order: 起始 `operation_order` 序号（默认 1）。

    Returns:
        反向原子操作字典列表。
    """
    inverse = []
    action_map = {"insert": "delete", "delete": "insert", "update": "update"}
    for offset, row in enumerate(rows):
        before = json.loads(row["before_json"]) if row["before_json"] else None
        after = json.loads(row["after_json"]) if row["after_json"] else None
        inverse.append({
            "group_id": group_id,
            "operation_order": start_order + offset,
            "action": action_map[row["action"]],
            "target_table": row["target_table"],
            "target_id": row["target_id"],
            "before": after,
            "after": before,
            "automatic": True,
            "reason": reason,
        })
    return inverse


class RevisionHistoryMixin:
    """封装修订提交审计落库、历史列表与详情查询、祖先版本恢复及 HEAD 提交撤销删除。"""

    def _backup(self) -> None:
        """在改写正式结果库之前，使用 SQLite 在线备份接口刷新正式库与旁路修订库的 `latest-rollback` 检查点。"""
        with (
            closing(sqlite3.connect(f"file:{self.entries_db}?mode=ro", uri=True)) as source,
            closing(sqlite3.connect(self.rollback_db)) as target,
        ):
            source.backup(target)
        shutil.copy2(self.revisions_db, self.rollback_revisions_db)

    def _record_commit_audit(
        self,
        connection: sqlite3.Connection,
        *,
        commit_hash: str,
        parent: str | None,
        summary: str,
        reverts_hash: str | None,
        realized: list[dict],
        result_fingerprint: str,
        origin: str,
        workspace_cursor: int | None,
    ) -> None:
        """将已通过校验的提交头信息、原子操作明细及草稿附着证据持久化写入旁路修订库审计表。

        Args:
            connection: 旁路修订库连接。
            commit_hash: 新计算的提交哈希。
            parent: 父提交哈希。
            summary: 提交说明。
            reverts_hash: 若为恢复提交则为目标版本哈希，否则为 None。
            realized: 已实化真实主键的操作字典列表。
            result_fingerprint: 提交后正式库内容指纹。
            origin: 提交来源标识。
            workspace_cursor: 若来自工作区草稿则传入当前 `cursor` 以归档 `DraftEvidence`，否则传 None。
        """
        connection.execute(
            """
            INSERT INTO RevisionCommits(
                hash,parent_hash,summary,created_at,reverts_hash,
                operation_count,result_fingerprint,is_baseline
            ) VALUES (?,?,?,?,?,?,?,0)
            """,
            (
                commit_hash, parent, summary, utc_now(), reverts_hash,
                len(realized), result_fingerprint,
            ),
        )
        self._set_meta(connection, f"commit_origin:{commit_hash}", origin)
        for order, operation in enumerate(realized, start=1):
            connection.execute(
                """
                INSERT INTO RevisionOperations(
                    commit_hash,operation_order,group_id,action,target_table,target_id,
                    before_json,after_json,reason,automatic
                ) VALUES (?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    commit_hash, order, operation["group_id"], operation["action"],
                    operation["target_table"], operation["target_id"],
                    canonical_json(operation["before"]) if operation["before"] is not None else None,
                    canonical_json(operation["after"]) if operation["after"] is not None else None,
                    operation.get("reason", ""), int(operation["automatic"]),
                ),
            )
        if workspace_cursor is not None:
            evidence_rows = list(connection.execute(
                """
                SELECT e.*,g.position FROM DraftEvidence e
                JOIN DraftGroups g ON g.group_id=e.group_id
                WHERE g.position <= ? ORDER BY g.position,e.evidence_order
                """,
                (workspace_cursor,),
            ))
            for evidence_order, evidence in enumerate(evidence_rows, start=1):
                connection.execute(
                    """
                    INSERT INTO RevisionEvidence(
                        commit_hash,evidence_order,group_id,mode,citation_id,
                        citation,quotation,note,conflict_flag
                    ) VALUES (?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        commit_hash, evidence_order, evidence["group_id"], evidence["mode"],
                        evidence["citation_id"], evidence["citation"], evidence["quotation"],
                        evidence["note"], evidence["conflict_flag"],
                    ),
                )
                for operation_order, operation in enumerate(realized, start=1):
                    if operation["group_id"] == evidence["group_id"] and not operation["automatic"]:
                        connection.execute(
                            "INSERT INTO RevisionOperationEvidence VALUES (?,?,?)",
                            (commit_hash, operation_order, evidence_order),
                        )

    def list_commits(self, limit: int = 50) -> dict:
        """按时间倒序列出旁路修订库中的提交历史，并标注初始基线、系统修复与人工提交来源。

        Args:
            limit: 最多返回的提交条数（1–200，默认 50）。

        Returns:
            含 `commits` 列表与 `head` 哈希的响应字典。
        """
        with self._revision_connection() as connection:
            rows = connection.execute(
                """
                SELECT hash,parent_hash,summary,created_at,reverts_hash,operation_count,is_baseline
                FROM RevisionCommits ORDER BY rowid DESC LIMIT ?
                """,
                (max(1, min(int(limit), 200)),),
            )
            commits = []
            for row in rows:
                item = dict(row)
                if item["is_baseline"]:
                    origin, label, source = "baseline", "初始基线", "系统初始化或字段迁移"
                elif item["hash"] == HISTORICAL_REPAIR_COMMIT_HASH:
                    origin, label, source = "system", "系统修复", "Codex · 关系证据范围修复"
                else:
                    origin = self._meta(connection, f"commit_origin:{item['hash']}") or "unknown"
                    label, source = ORIGIN_DISPLAY_MAP[origin]
                item.update(origin=origin, origin_label=label, origin_source=source)
                commits.append(item)
            return {"commits": commits, "head": self._meta(connection, "head")}

    def delete_commit(self, commit_hash: str) -> dict:
        """在工作区为空且目标恰为当前 HEAD 非基线提交时，逆向回滚正式库并永久移除该条 HEAD 提交记录。

        Args:
            commit_hash: 待撤销并删除的当前 HEAD 提交哈希。

        Returns:
            含已删除提交哈希、新 HEAD 哈希及最新工作区状态的字典。

        Raises:
            RevisionError: 当工作区非空、目标非 HEAD、目标为基线或回滚后指纹不匹配父版本时抛出。
        """
        with self._lock, self._revision_connection() as connection:
            self._assert_editable_state(connection)
            connection.commit()
            workspace = connection.execute(
                "SELECT cursor FROM RevisionWorkspace WHERE id=1"
            ).fetchone()
            draft_count = connection.execute("SELECT COUNT(*) FROM DraftGroups").fetchone()[0]
            if draft_count or workspace["cursor"]:
                raise RevisionError(
                    "工作区非空，不能删除提交历史",
                    code="DRAFT_NOT_EMPTY",
                    status=409,
                )
            commit_row = connection.execute(
                "SELECT * FROM RevisionCommits WHERE hash=?", (commit_hash,)
            ).fetchone()
            if not commit_row:
                raise RevisionError("提交不存在", code="COMMIT_NOT_FOUND", status=404)
            if commit_row["is_baseline"]:
                raise RevisionError("初始基线不能删除", code="BASELINE_DELETE_FORBIDDEN", status=409)
            if commit_hash != self._meta(connection, "head"):
                raise RevisionError(
                    "只能删除当前最新提交；中间提交仍被后续历史依赖",
                    code="NOT_HEAD_COMMIT",
                    status=409,
                )
            parent_hash = commit_row["parent_hash"]
            parent_row = connection.execute(
                "SELECT result_fingerprint FROM RevisionCommits WHERE hash=?", (parent_hash,)
            ).fetchone()
            if not parent_row:
                raise RevisionError("父提交不存在，不能删除", code="PARENT_COMMIT_NOT_FOUND", status=409)

            rows = connection.execute(
                "SELECT * FROM RevisionOperations WHERE commit_hash=? ORDER BY operation_order DESC",
                (commit_hash,),
            )
            inverse = _invert_operation_rows(
                rows,
                group_id=f"delete:{commit_hash[:12]}",
                reason=f"删除提交 {commit_hash[:12]}",
            )
            if not inverse:
                raise RevisionError("空提交不能删除", code="EMPTY_COMMIT", status=409)

            self._backup()
            connection.execute("ATTACH DATABASE ? AS data", (str(self.entries_db),))
            try:
                connection.execute("PRAGMA data.journal_mode = DELETE")
                connection.execute("BEGIN IMMEDIATE")
                realized = self._apply_operations(connection, inverse)
                self._database_checks(connection, realized)
                result_fingerprint = self._content_fingerprint(connection, "data")
                if result_fingerprint != parent_row["result_fingerprint"]:
                    raise RevisionError(
                        "撤销后的数据库与父版本不一致，删除已取消",
                        code="DELETE_RESULT_MISMATCH",
                        status=409,
                    )
                connection.execute(
                    "DELETE FROM RevisionOperationEvidence WHERE commit_hash=?", (commit_hash,)
                )
                connection.execute("DELETE FROM RevisionEvidence WHERE commit_hash=?", (commit_hash,))
                connection.execute("DELETE FROM RevisionOperations WHERE commit_hash=?", (commit_hash,))
                connection.execute("DELETE FROM RevisionCommits WHERE hash=?", (commit_hash,))
                self._set_meta(connection, "head", parent_hash)
                self._set_meta(connection, "expected_fingerprint", result_fingerprint)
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
            return {
                "deleted_hash": commit_hash,
                "head": parent_hash,
                "state": self.state(),
            }

    def get_commit(self, commit_hash: str) -> dict:
        """查询单次修订提交的元信息、完整原子操作明细与附着证据记录。

        Args:
            commit_hash: 目标提交哈希字符串。

        Returns:
            含提交头信息、`operations` 与 `evidence` 列表的详情字典。

        Raises:
            RevisionError: 当提交哈希不存在时抛出。
        """
        with self._revision_connection() as connection:
            commit = connection.execute(
                "SELECT * FROM RevisionCommits WHERE hash=?", (commit_hash,)
            ).fetchone()
            if not commit:
                raise RevisionError("提交不存在", code="COMMIT_NOT_FOUND", status=404)
            operations = [
                {
                    "operation_order": row["operation_order"],
                    "group_id": row["group_id"],
                    "action": row["action"],
                    "target_table": row["target_table"],
                    "target_id": row["target_id"],
                    "before": json.loads(row["before_json"]) if row["before_json"] else None,
                    "after": json.loads(row["after_json"]) if row["after_json"] else None,
                    "reason": row["reason"],
                    "automatic": bool(row["automatic"]),
                }
                for row in connection.execute(
                    "SELECT * FROM RevisionOperations WHERE commit_hash=? ORDER BY operation_order",
                    (commit_hash,),
                )
            ]
            evidence = [
                dict(row)
                for row in connection.execute(
                    "SELECT * FROM RevisionEvidence WHERE commit_hash=? ORDER BY evidence_order",
                    (commit_hash,),
                )
            ]
            return {**dict(commit), "operations": operations, "evidence": evidence}

    def _restore_operations(self, target_hash: str) -> list[dict]:
        """沿提交父链从当前 HEAD 回溯至祖先版本 `target_hash`，构造逆向回退所需的原子操作序列。

        Args:
            target_hash: 目标祖先提交哈希。

        Returns:
            按逆序排列、交换了 `before`/`after` 的回退原子操作列表。

        Raises:
            RevisionError: 当目标版本不存在或不在当前 HEAD 的线性祖先链上时抛出。
        """
        with self._revision_connection() as connection:
            if not connection.execute(
                "SELECT 1 FROM RevisionCommits WHERE hash=?", (target_hash,)
            ).fetchone():
                raise RevisionError("目标版本不存在", code="COMMIT_NOT_FOUND", status=404)
            head = self._meta(connection, "head")
            commits = []
            cursor = head
            while cursor and cursor != target_hash:
                row = connection.execute(
                    "SELECT parent_hash FROM RevisionCommits WHERE hash=?", (cursor,)
                ).fetchone()
                if not row:
                    break
                commits.append(cursor)
                cursor = row["parent_hash"]
            if cursor != target_hash:
                raise RevisionError("目标版本不在当前线性历史中", code="NOT_ANCESTOR")
            inverse: list[dict] = []
            for commit_hash in commits:
                rows = list(connection.execute(
                    "SELECT * FROM RevisionOperations WHERE commit_hash=? ORDER BY operation_order DESC",
                    (commit_hash,),
                ))
                inverse.extend(
                    _invert_operation_rows(
                        rows,
                        group_id=f"restore:{target_hash[:12]}",
                        reason=f"恢复至版本 {target_hash[:12]}",
                        start_order=len(inverse) + 1,
                    )
                )
            return inverse

    def restore_preview(self, target_hash: str) -> dict:
        """预览从当前 HEAD 恢复到指定历史版本所需的逆向操作数量与明细，不改动任何数据库。

        Args:
            target_hash: 目标历史提交哈希。

        Returns:
            含 `target_hash`、`operation_count` 与 `operations` 的预览字典。
        """
        operations = self._restore_operations(target_hash)
        return {
            "target_hash": target_hash,
            "operation_count": len(operations),
            "operations": operations,
        }

    def restore(self, target_hash: str, summary: str | None = None) -> dict:
        """在草稿工作区为空的前提下，生成一次将正式库状态恢复至指定历史版本的显式回退提交。

        Args:
            target_hash: 目标历史提交哈希。
            summary: 可选提交说明；省略时自动生成默认恢复说明。

        Returns:
            新生成的恢复提交结果字典。

        Raises:
            RevisionError: 当工作区非空或当前 HEAD 已处于目标版本时抛出。
        """
        state = self.state()
        if state["draft"]["group_count"] or state["draft"]["total_group_count"]:
            raise RevisionError("工作区非空，不能恢复历史版本", code="DRAFT_NOT_EMPTY", status=409)
        operations = self._restore_operations(target_hash)
        if not operations:
            raise RevisionError("当前已经是目标版本", code="ALREADY_AT_TARGET")
        return self.commit(
            summary or f"恢复至版本 {target_hash[:12]}",
            reverts_hash=target_hash,
            operations=operations,
            origin="manual",
        )
