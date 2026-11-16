#!/usr/bin/env python3
"""修订存储的草稿指纹、预览副本库生成、增量补丁差异计算与临时 ID 落库重放混入类。

本模块负责将旁路草稿操作重放到临时预览数据库或附加的 `data` schema 中，
并构建供前端实时叠加层与审查面板消费的 `preview()` 补丁、字段差异与受影响范围。
"""

from __future__ import annotations

import hashlib
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from revision_schema import (  # noqa: E402
    ROW_KEYS,
    RevisionError,
    canonical_json,
    is_temp,
    token,
)

PREVIEW_PATCH_TABLES = (
    ("Entities", "entities"),
    ("Timepoints", "timepoints"),
    ("Relationships", "relationships"),
    ("Citations", "citations"),
    ("NormalizedTimes", "normalized_times"),
    ("TimelineEvents", "timeline_events"),
)

TEMP_ID_REF_COLUMNS = {
    "id", "timepoint_id", "entity_id", "prev_id",
    "succ_id", "subject_id", "object_id", "target_id",
}


class RevisionPreviewMixin:
    """封装草稿指纹生成、预览副本库写出、临时 ID 解析落库与差异补丁预览计算。"""

    def draft_key(self) -> str | None:
        """计算当前生效草稿操作序列（含撤回／重做游标位置）的短指纹；无生效草稿时返回 None。

        Returns:
            16 位十六进制草稿指纹字符串，或无草稿时为 None。
        """
        with self._lock, self._revision_connection() as connection:
            operations = self._draft_operations(connection)
        if not operations:
            return None
        return hashlib.sha256(canonical_json(operations).encode("utf-8")).hexdigest()[:16]

    def write_draft_database(self, target: Path) -> bool:
        """通过在线备份加内存重放，将当前草稿写入目标预览副本库（供沿革图等草稿态读取，绝不修改正式库）。

        Args:
            target: 草稿预览 SQLite 副本输出路径。

        Returns:
            存在生效草稿且成功生成预览库时返回 True；无草稿时返回 False。
        """
        with self._lock, self._revision_connection() as connection:
            operations = self._draft_operations(connection)
        if not operations:
            return False
        target = Path(target)
        target.unlink(missing_ok=True)
        with self._entries_connection() as entries, closing(sqlite3.connect(target)) as copy:
            entries.backup(copy)
        with closing(sqlite3.connect(":memory:")) as connection:
            connection.row_factory = sqlite3.Row
            connection.execute("ATTACH DATABASE ? AS data", (str(target),))
            connection.execute("BEGIN")
            self._apply_operations(connection, operations)
            connection.commit()
        return True

    def _collect_affected_scope(
        self,
        state: dict,
        patch: dict,
        operations: list[dict],
    ) -> tuple[list, list[int]]:
        """汇总当前草稿变更波及的实体 ID 列表（含 `tmp:*` 临时实体）与涉及的公元年份列表。

        Args:
            state: 重放草稿后的内存全表快照。
            patch: 计算出的各表 `upsert`/`delete` 补丁字典。
            operations: 当前生效草稿原子操作列表。

        Returns:
            二元组 `(affected_entity_ids, affected_years)`。
        """
        affected_entities = set()
        affected_years = set()
        for operation in operations:
            if operation["target_table"] != "TimelineEvents":
                continue
            for row in (operation.get("before"), operation.get("after")):
                if not row:
                    continue
                affected_entities.update(
                    row.get(key) for key in ("entity_id", "source_entity_id", "target_entity_id")
                )
                if row.get("time_type") == "exact" and row.get("event_time") is not None:
                    affected_years.add(int(row["event_time"]))
        for row in patch["timepoints"]["upsert"]:
            affected_entities.add(row.get("entity_id"))
            for key in ("year_start", "year_end"):
                if isinstance(row.get(key), int):
                    affected_years.add(row[key])
        for operation in operations:
            if operation["target_table"] != "Timepoints":
                continue
            for row in (operation.get("before"), operation.get("after")):
                if not row:
                    continue
                affected_entities.add(row.get("entity_id"))
                normalized_row = self.normalizer(row.get("time") or "")
                for key in ("year_start", "year_end"):
                    if isinstance(normalized_row.get(key), int):
                        affected_years.add(normalized_row[key])
        all_timepoints = state["Timepoints"]
        relation_rows = list(patch["relationships"]["upsert"])
        for operation in operations:
            if operation["target_table"] == "Relationships":
                for row in (operation.get("before"), operation.get("after")):
                    if row:
                        relation_rows.append(row)
        for row in relation_rows:
            for field in ("subject_id", "object_id"):
                point = all_timepoints.get(token(row.get(field)))
                if not point:
                    continue
                affected_entities.add(point.get("entity_id"))
                normalized_row = state["NormalizedTimes"].get(token(point.get("id"))) or {}
                for key in ("year_start", "year_end"):
                    if isinstance(normalized_row.get(key), int):
                        affected_years.add(normalized_row[key])
        sorted_entities = sorted(
            (value for value in affected_entities if value is not None),
            key=lambda value: (isinstance(value, str), str(value) if isinstance(value, str) else value),
        )
        return sorted_entities, sorted(affected_years)

    def preview(self) -> dict:
        """计算当前生效草稿相对于正式结果库的增量补丁、字段级差异列表、受影响实体与年份集合及校验结果。

        Returns:
            供前端渲染实时草稿叠加层与差异审查面板的预览字典。
        """
        with self._lock, self._revision_connection() as connection:
            operations = self._draft_operations(connection)
            if not operations:
                return {
                    "patch": {
                        public_name: {"upsert": [], "delete": []}
                        for _, public_name in PREVIEW_PATCH_TABLES
                    },
                    "differences": [],
                    "affected_entity_ids": [],
                    "affected_years": [],
                    "validation": {"valid": True, "errors": []},
                    "state": self.state(),
                }
            state = self._materialize(connection, operations)
            errors = self._validate_changed_state(state, operations)
            base_state = self._materialize(connection, [])
            patch = {}
            for table, public_name in PREVIEW_PATCH_TABLES:
                base_rows = base_state[table]
                final_rows = state[table]
                upsert = [row for key, row in final_rows.items() if base_rows.get(key) != row]
                deleted = [base_rows[key][ROW_KEYS[table]] for key in base_rows.keys() - final_rows.keys()]
                patch[public_name] = {"upsert": upsert, "delete": deleted}
            # 插入相邻时间点只改写邻居的链指针，邻居的标准化时间并未变化、不在
            # normalized_times 补丁里；前端按整行替换时间点，所以每个补丁行都要带上
            # 最终状态里的标准化时间，否则邻居丢失年份，存废判定随之出错。
            for row in patch["timepoints"]["upsert"]:
                row.update(state["NormalizedTimes"].get(token(row["id"]), {}))
            affected_entity_ids, affected_years = self._collect_affected_scope(state, patch, operations)
            differences = [
                {
                    "group_id": operation["group_id"],
                    "action": operation["action"],
                    "target_table": operation["target_table"],
                    "target_id": operation["target_id"],
                    "before": operation["before"],
                    "after": operation["after"],
                    "automatic": operation["automatic"],
                }
                for operation in operations
            ]
            return {
                "patch": patch,
                "differences": differences,
                "affected_entity_ids": affected_entity_ids,
                "affected_years": affected_years,
                "validation": {"valid": not errors, "errors": errors},
                "state": self.state(),
            }

    @staticmethod
    def _resolve_temp(value, temp_ids: dict[str, int]):
        """将可能是 `'tmp:*'` 的草稿临时 ID 解析为已分配的真实数据库整数主键。

        Args:
            value: 原始字段值或临时 ID。
            temp_ids: `临时 ID -> 真实整数主键` 映射表。

        Returns:
            解析后的真实主键或原值。

        Raises:
            RevisionError: 当临时 ID 尚未分配真实主键时抛出。
        """
        if is_temp(value):
            if value not in temp_ids:
                raise RevisionError(f"临时 ID 尚未解析：{value}", code="UNRESOLVED_TEMP_ID")
            return temp_ids[value]
        return value

    def _resolve_row(self, row: dict | None, temp_ids: dict[str, int]) -> dict | None:
        """将记录字典中的所有主键／外键字段中的草稿临时 ID 替换为真实分配的数据库整数 ID。

        Args:
            row: 待解析的记录字段字典或 None。
            temp_ids: `临时 ID -> 真实整数主键` 映射表。

        Returns:
            完成外键临时 ID 替换后的新字典；输入为 None 时返回 None。
        """
        if row is None:
            return None
        result = {}
        for key, value in row.items():
            if key in TEMP_ID_REF_COLUMNS:
                result[key] = self._resolve_temp(value, temp_ids) if value is not None else None
            else:
                result[key] = value
        return result

    def _apply_operations(
        self,
        connection: sqlite3.Connection,
        operations: list[dict],
    ) -> list[dict]:
        """在已附加为 `data` schema 的目标数据库事务中顺序执行原子操作列表，分配真实自增 ID 并比对基线行快照。

        Args:
            connection: 已 `ATTACH DATABASE ... AS data` 的 SQLite 控制连接。
            operations: 待执行的原子操作字典列表。

        Returns:
            已完成临时 ID 替换的实化操作记录列表。

        Raises:
            RevisionError: 当更新或删除的目标行不存在时抛出。
        """
        temp_ids: dict[str, int] = {}
        realized = []
        for operation in operations:
            table = operation["target_table"]
            key_name = ROW_KEYS[table]
            target_id = operation["target_id"]
            recorded_before = self._resolve_row(operation["before"], temp_ids)
            if operation["action"] == "insert" and is_temp(target_id) and target_id not in temp_ids:
                unresolved_after = dict(operation["after"] or {})
                unresolved_after.pop(key_name, None)
                after = self._resolve_row(unresolved_after, temp_ids)
            else:
                after = self._resolve_row(operation["after"], temp_ids)
            current = None
            if operation["action"] in {"update", "delete"}:
                resolved_id = self._resolve_temp(target_id, temp_ids)
                projection = "rowid AS rowid, *" if table == "MergeSources" else "*"
                current_row = connection.execute(
                    f'SELECT {projection} FROM data."{table}" WHERE "{key_name}"=?', (resolved_id,)
                ).fetchone()
                current = dict(current_row) if current_row else None
                if current is None:
                    raise RevisionError(
                        f"{table} {resolved_id} 不存在", code="ROW_NOT_FOUND", status=404
                    )
            if operation["action"] == "insert":
                insert_row = dict(after or {})
                preserve_id = not is_temp(target_id) or target_id in temp_ids
                if is_temp(target_id) and target_id not in temp_ids:
                    insert_row.pop(key_name, None)
                elif is_temp(target_id):
                    insert_row[key_name] = temp_ids[target_id]
                columns = [column for column in self._columns(connection, table, "data") if column in insert_row]
                if table == "MergeSources" and "rowid" in insert_row:
                    columns.insert(0, "rowid")
                placeholders = ",".join("?" for _ in columns)
                quoted_cols = ",".join(f'"{column}"' for column in columns)
                cursor = connection.execute(
                    f'INSERT INTO data."{table}" ({quoted_cols}) VALUES ({placeholders})',
                    [insert_row[column] for column in columns],
                )
                actual_id = insert_row.get(key_name) if preserve_id else cursor.lastrowid
                if is_temp(target_id) and target_id not in temp_ids:
                    temp_ids[target_id] = actual_id
                after = dict(after or {})
                after[key_name] = actual_id
                after = self._resolve_row(after, temp_ids)
                resolved_id = actual_id
            elif operation["action"] == "update":
                resolved_id = self._resolve_temp(target_id, temp_ids)
                after = self._resolve_row(self._rebase_update(current, operation), temp_ids)
                columns = [
                    column for column in self._columns(connection, table, "data")
                    if column != key_name and current.get(column) != after.get(column)
                ]
                if columns:
                    connection.execute(
                        f'UPDATE data."{table}" SET '
                        + ",".join(f'"{column}"=?' for column in columns)
                        + f' WHERE "{key_name}"=?',
                        [after.get(column) for column in columns] + [resolved_id],
                    )
            else:
                resolved_id = self._resolve_temp(target_id, temp_ids)
                connection.execute(
                    f'DELETE FROM data."{table}" WHERE "{key_name}"=?', (resolved_id,)
                )
                after = None
            realized.append({
                **operation,
                "target_id": token(resolved_id),
                "before": current if operation["action"] in {"update", "delete"} else recorded_before,
                "after": after,
            })
        return realized
