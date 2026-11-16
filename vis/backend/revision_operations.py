#!/usr/bin/env python3
"""修订存储的草稿物化、变基合并、手工操作展开及实体删除/合并构造混入类。"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
import uuid
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from revision_schema import (  # noqa: E402
    EDITABLE_FIELDS,
    EVENT_TYPES,
    INSERTABLE_ENTITY_TYPES,
    INSERTABLE_RELATION_TYPES,
    LIFECYCLE_EFFECTS,
    ROW_KEYS,
    SUPPORTED_TABLES,
    RevisionError,
    canonical_json,
    check_relation_subtype,
    editable_relation_kind,
    is_temp,
    token,
    validate_event,
)


class RevisionOperationsMixin:
    """封装草稿状态物化、更新变基、手工变更展开以及实体删除与合并级联操作构造。"""

    def _materialize(self, draft_connection: sqlite3.Connection, operations: list[dict] | None = None) -> dict:
        """将正式结果库受支持表加载至内存并顺序重放草稿操作，生成一致的内存态快照。

        Args:
            draft_connection: 旁路修订库连接。
            operations: 可选显式操作列表；为 None 时自动读取当前生效草稿操作。

        Returns:
            以表名为外层键、字符串化主键为内层键的内存记录状态字典。
        """
        state = {table: {} for table in SUPPORTED_TABLES}
        with self._entries_connection() as entries:
            for table in SUPPORTED_TABLES:
                if not self._table_exists(entries, table):
                    continue
                key_name = ROW_KEYS[table]
                projection = 'rowid AS rowid, *' if table == 'MergeSources' else '*'
                for row in entries.execute(f'SELECT {projection} FROM "{table}"'):
                    item = dict(row)
                    state[table][token(item[key_name])] = item
        for operation in operations if operations is not None else self._draft_operations(draft_connection):
            table_state = state[operation["target_table"]]
            key = token(operation["target_id"])
            if operation["action"] == "delete":
                table_state.pop(key, None)
            elif operation["action"] == "update":
                current = table_state.get(key)
                if current is not None:
                    table_state[key] = self._rebase_update(current, operation)
            else:
                table_state[key] = dict(operation["after"])
        return state

    @staticmethod
    def _json_object(value) -> dict:
        """将字典或 JSON 字符串安全解析为浅拷贝字典，格式非法时返回空字典。

        Args:
            value: 字典、JSON 字符串或空值。

        Returns:
            解析得到的字典对象。
        """
        if isinstance(value, dict):
            return dict(value)
        if isinstance(value, str):
            try:
                decoded = json.loads(value or "{}")
                return dict(decoded) if isinstance(decoded, dict) else {}
            except (TypeError, ValueError, json.JSONDecodeError):
                return {}
        return {}

    def _rebase_update(self, current: dict, operation: dict) -> dict:
        """仅将单条更新操作实际改动的字段增量重放到当前内存行上，避免前序操作组移除后带回旧整行快照。

        Args:
            current: 当前内存态中的目标记录字典。
            operation: 含 `before` 与 `after` 快照的更新操作字典。

        Returns:
            重放增量字段变更后的新记录字典。
        """
        before = operation.get("before") or {}
        after = operation.get("after") or {}
        result = dict(current)
        key_name = ROW_KEYS[operation["target_table"]]
        missing = object()
        for field in set(before) | set(after):
            if field == key_name:
                continue
            if field == "field_overrides" and operation["target_table"] == "TimelineEvents":
                before_overrides = self._json_object(before.get(field))
                after_overrides = self._json_object(after.get(field))
                current_overrides = self._json_object(result.get(field))
                for override_key in set(before_overrides) | set(after_overrides):
                    if before_overrides.get(override_key, missing) == after_overrides.get(override_key, missing):
                        continue
                    if override_key in after_overrides:
                        current_overrides[override_key] = after_overrides[override_key]
                    else:
                        current_overrides.pop(override_key, None)
                result[field] = canonical_json(current_overrides)
                continue
            if before.get(field, missing) == after.get(field, missing):
                continue
            if field in after:
                result[field] = after[field]
            else:
                result.pop(field, None)
        return result

    def _ensure_editable(self, table: str, action: str, after: dict | None) -> None:
        """校验目标表、动作类型及提交字段是否落在当前人工修订允许的白名单边界内。

        Args:
            table: 目标表名称。
            action: 操作动作（`'insert'`、`'update'`、`'delete'` 等）。
            after: 插入或更新时的新字段字典。
        """
        if table not in EDITABLE_FIELDS:
            raise RevisionError("第一阶段只能修改时间点和前后演变关系", code="TABLE_NOT_EDITABLE")
        if table == "Entities":
            if action == "insert":
                if not isinstance(after, dict):
                    raise RevisionError("新增实体缺少 after 字段", code="MISSING_AFTER")
                if not str(after.get("title") or "").strip():
                    raise RevisionError("新增实体必须填写名称", code="MISSING_TITLE")
                if after.get("type") not in INSERTABLE_ENTITY_TYPES:
                    raise RevisionError(
                        f"目前只能新增{'、'.join(INSERTABLE_ENTITY_TYPES)}实体", code="ENTITY_TYPE_NOT_INSERTABLE"
                    )
                invalid = set(after) - {"title", "type", "quotation"}
                if invalid:
                    raise RevisionError(
                        f"新增实体不可填写字段：{', '.join(sorted(invalid))}", code="FIELD_NOT_EDITABLE"
                    )
                return
            if action == "delete":
                return
            if action != "merge":
                raise RevisionError("实体只支持合并、删除与新增官职", code="INVALID_ACTION")
            if not isinstance(after, dict) or after.get("into") is None:
                raise RevisionError("合并操作须在 after.into 指定并入的实体", code="MISSING_AFTER")
            return
        if action not in {"insert", "update", "delete"}:
            raise RevisionError("操作类型必须是 insert、update 或 delete", code="INVALID_ACTION")
        if action != "delete" and not isinstance(after, dict):
            raise RevisionError("新增或修改操作缺少 after 字段", code="MISSING_AFTER")
        if action == "update":
            invalid = set(after) - EDITABLE_FIELDS[table]
            if invalid:
                raise RevisionError(
                    f"不可直接修改字段：{', '.join(sorted(invalid))}", code="FIELD_NOT_EDITABLE"
                )

    def _new_operation(
        self,
        state: dict,
        *,
        group_id: str,
        action: str,
        table: str,
        target_id,
        after: dict | None,
        automatic: bool,
        reason: str,
    ) -> dict:
        """在内存状态字典上校验并应用单条增删改操作，同时生成带完整前后快照的草稿操作记录。

        Args:
            state: 当前内存态全表记录字典（会被原地同步更新）。
            group_id: 所属草稿操作组 ID。
            action: 原子动作（`'insert'`、`'update'` 或 `'delete'`）。
            table: 目标数据表名。
            target_id: 目标记录主键或临时 ID。
            after: 插入或更新的目标字段字典。
            automatic: 是否为系统派生的联动维护操作。
            reason: 修改理由文本。

        Returns:
            包含 `before` 与 `after` 完整行快照的原子操作字典。
        """
        key = token(target_id)
        before = state[table].get(key)
        if action == "insert":
            if before is not None:
                raise RevisionError(f"{table} {target_id} 已存在", code="ROW_ALREADY_EXISTS")
            result = dict(after or {})
            result[ROW_KEYS[table]] = target_id
        elif action == "update":
            if before is None:
                raise RevisionError(f"{table} {target_id} 不存在", code="ROW_NOT_FOUND", status=404)
            result = {**before, **(after or {})}
            result[ROW_KEYS[table]] = before[ROW_KEYS[table]]
        else:
            if before is None:
                raise RevisionError(f"{table} {target_id} 不存在", code="ROW_NOT_FOUND", status=404)
            result = None
        operation = {
            "group_id": group_id,
            "operation_order": 0,
            "action": action,
            "target_table": table,
            "target_id": target_id,
            "before": dict(before) if before is not None else None,
            "after": result,
            "automatic": automatic,
            "reason": reason,
        }
        if action == "delete":
            state[table].pop(key, None)
        else:
            state[table][key] = dict(result)
        return operation

    def _normalized_row(self, timepoint_id, raw_time: str) -> dict:
        """调用时间规范化回调生成单条 `NormalizedTimes` 表所需的完整行字典。

        Args:
            timepoint_id: 时间点主键或临时 ID。
            raw_time: 时间点原始纪年字符串。

        Returns:
            可直接写入 `NormalizedTimes` 的字段字典。
        """
        payload = dict(self.normalizer(raw_time or ""))
        payload["timepoint_id"] = timepoint_id
        payload["raw_time"] = raw_time or ""
        return payload

    @staticmethod
    def _citation_target(table: str) -> str:
        """返回给定业务表在 `Citations.target_table` 中对应的目标表名。

        Args:
            table: 业务表名。

        Returns:
            对应的 `Citations.target_table` 字符串。
        """
        return table

    def _expand_manual_operation(
        self,
        state: dict,
        group_id: str,
        request: dict,
        reason: str,
        evidence: list[dict],
    ) -> list[dict]:
        """将前端提交的一条高层编辑请求（含实体删除／合并、时间点链表维护、规范化时间同步与证据附着）展开为可逆原子操作序列。

        Args:
            state: 当前内存态全表记录字典。
            group_id: 当前草稿操作组 ID。
            request: 单条前端编辑请求字典。
            reason: 操作组修改理由。
            evidence: 经校验规范化后的证据条目列表。

        Returns:
            展开后的原子操作字典列表。
        """
        action = request.get("action")
        table = request.get("target_table")
        target_id = request.get("target_id")
        after_input = request.get("after")
        self._ensure_editable(table, action, after_input)
        if action != "insert" and target_id is None:
            raise RevisionError("操作缺少 target_id", code="MISSING_TARGET_ID")
        if action == "insert" and target_id is None:
            target_id = f"tmp:{uuid.uuid4().hex}"

        operations: list[dict] = []
        if table == "Entities" and action == "insert":
            after = {
                "title": str(after_input["title"]).strip(),
                "type": after_input["type"],
                "quotation": str(after_input.get("quotation") or (evidence[0]["quotation"] if evidence else "")),
            }
            duplicate = next((
                row for row in state["Entities"].values()
                if row.get("type") == after["type"] and str(row.get("title") or "").strip() == after["title"]
            ), None)
            if duplicate is not None:
                raise RevisionError(
                    f"已有同名{after['type']}实体（{duplicate['id']}），请直接关联该实体", code="DUPLICATE_ENTITY"
                )
            operations.append(self._new_operation(
                state, group_id=group_id, action="insert", table=table,
                target_id=target_id, after=after, automatic=False, reason=reason,
            ))
        elif table == "Entities" and action == "delete":
            operations.extend(self._expand_entity_delete(state, group_id, target_id, reason))
        elif table == "Entities":
            operations.extend(self._expand_entity_merge(state, group_id, target_id, after_input["into"], reason))
        elif table == "TimelineEvents":
            if action != "update":
                raise RevisionError("统一事件目前通过字段校订更新，新增来自数据转换", code="INVALID_ACTION")
            current = state[table].get(token(target_id))
            if current is None:
                raise RevisionError("事件不存在", code="ROW_NOT_FOUND")
            after = dict(after_input)
            overrides = json.loads(current.get("field_overrides") or "{}")
            overrides.update(after)
            after["field_overrides"] = canonical_json(overrides)
            errors = validate_event({**current, **after}, set(state["Entities"]))
            if errors:
                raise RevisionError("；".join(errors), code="INVALID_TIMELINE_EVENT")
            operations.append(self._new_operation(state, group_id=group_id, action=action, table=table,
                target_id=target_id, after=after, automatic=False, reason=reason))
        elif table == "Timepoints":
            if action == "insert":
                after = dict(after_input)
                if after.get("entity_id") is None:
                    raise RevisionError("新增时间点必须指定所属实体", code="MISSING_ENTITY")
                if token(after["entity_id"]) not in state["Entities"]:
                    raise RevisionError("新增时间点所属实体不存在", code="INVALID_ENTITY")
                for field in (
                    "time", "event", "attr_category", "attr_officer_type", "attr_grade", "quotation",
                ):
                    after.setdefault(field, "")
                after.setdefault("event_type", "record")
                after.setdefault("lifecycle_effect", "preserve")
                after.setdefault("prev_id", None)
                after.setdefault("succ_id", None)
                if evidence and not after.get("quotation"):
                    after["quotation"] = evidence[0]["quotation"]
                operations.append(self._new_operation(
                    state, group_id=group_id, action="insert", table=table,
                    target_id=target_id, after=after, automatic=False, reason=reason,
                ))
                for neighbor_id, field, reverse_field in (
                    (after.get("prev_id"), "prev_id", "succ_id"),
                    (after.get("succ_id"), "succ_id", "prev_id"),
                ):
                    if neighbor_id is None:
                        continue
                    neighbor = state["Timepoints"].get(token(neighbor_id))
                    if not neighbor or token(neighbor["entity_id"]) != token(after["entity_id"]):
                        raise RevisionError("相邻时间点必须属于同一实体", code="INVALID_CHAIN_NEIGHBOR")
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="update", table="Timepoints",
                        target_id=neighbor_id, after={reverse_field: target_id}, automatic=True, reason=reason,
                    ))
                if self.has_normalized_times:
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="insert", table="NormalizedTimes",
                        target_id=target_id, after=self._normalized_row(target_id, after.get("time", "")),
                        automatic=True, reason=reason,
                    ))
            elif action == "update":
                current = state["Timepoints"].get(token(target_id))
                if not current:
                    raise RevisionError("时间点不存在", code="ROW_NOT_FOUND", status=404)
                after = dict(after_input)
                if evidence and evidence[0]["mode"] == "new" and evidence[0]["quotation"]:
                    after.setdefault("quotation", evidence[0]["quotation"])
                operations.append(self._new_operation(
                    state, group_id=group_id, action="update", table=table,
                    target_id=target_id, after=after, automatic=False, reason=reason,
                ))
                if "time" in after and self.has_normalized_times:
                    normalized = self._normalized_row(target_id, state["Timepoints"][token(target_id)].get("time", ""))
                    norm_action = "update" if token(target_id) in state["NormalizedTimes"] else "insert"
                    operations.append(self._new_operation(
                        state, group_id=group_id, action=norm_action, table="NormalizedTimes",
                        target_id=target_id, after=normalized, automatic=True, reason=reason,
                    ))
            else:
                current = state["Timepoints"].get(token(target_id))
                if not current:
                    raise RevisionError("时间点不存在", code="ROW_NOT_FOUND", status=404)
                related_relations = [
                    row for row in state["Relationships"].values()
                    if token(row.get("subject_id")) == token(target_id)
                    or token(row.get("object_id")) == token(target_id)
                ]
                relation_ids = {token(row["id"]) for row in related_relations}
                for citation_row in list(state["Citations"].values()):
                    if (
                        citation_row.get("target_table") == "Relationships"
                        and token(citation_row.get("target_id")) in relation_ids
                    ):
                        operations.append(self._new_operation(
                            state, group_id=group_id, action="delete", table="Citations",
                            target_id=citation_row["id"], after=None, automatic=True, reason=reason,
                        ))
                for relation in related_relations:
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="delete", table="Relationships",
                        target_id=relation["id"], after=None, automatic=True, reason=reason,
                    ))
                for citation_row in list(state["Citations"].values()):
                    if (
                        citation_row.get("target_table") == "Timepoints"
                        and token(citation_row.get("target_id")) == token(target_id)
                    ):
                        operations.append(self._new_operation(
                            state, group_id=group_id, action="delete", table="Citations",
                            target_id=citation_row["id"], after=None, automatic=True, reason=reason,
                        ))
                if token(target_id) in state["NormalizedTimes"]:
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="delete", table="NormalizedTimes",
                        target_id=target_id, after=None, automatic=True, reason=reason,
                    ))
                prev_id, succ_id = current.get("prev_id"), current.get("succ_id")
                if prev_id is not None and token(prev_id) in state["Timepoints"]:
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="update", table="Timepoints",
                        target_id=prev_id, after={"succ_id": succ_id}, automatic=True, reason=reason,
                    ))
                if succ_id is not None and token(succ_id) in state["Timepoints"]:
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="update", table="Timepoints",
                        target_id=succ_id, after={"prev_id": prev_id}, automatic=True, reason=reason,
                    ))
                operations.append(self._new_operation(
                    state, group_id=group_id, action="delete", table=table,
                    target_id=target_id, after=None, automatic=False, reason=reason,
                ))
        else:
            if action == "insert":
                after = dict(after_input)
                # 可新增前后演变与编制隶属；未指定类型时沿用原默认的前后演变。
                relation_type = str(after.get("relation_type") or "前后演变").strip()
                if relation_type not in INSERTABLE_RELATION_TYPES:
                    raise RevisionError(
                        f"不支持新增“{relation_type}”关系类型，目前只能新增：{'、'.join(INSERTABLE_RELATION_TYPES)}",
                        code="RELATION_TYPE_NOT_INSERTABLE",
                    )
                after["relation_type"] = relation_type
                check_relation_subtype(relation_type, after)
                after.setdefault("staff_quota", None)
                after.setdefault("staff_type", None)
                after.setdefault("quotation", evidence[0]["quotation"] if evidence else "")
            elif action == "update":
                after = dict(after_input)
                current = state["Relationships"].get(token(target_id))
                if not current or editable_relation_kind(current.get("relation_type")) is None:
                    raise RevisionError(
                        "当前仅支持修改上下级机构、前后演变、结构演变和编制隶属关系",
                        code="RELATION_NOT_EDITABLE",
                    )
                if "relation_subtype" in after:
                    check_relation_subtype(current.get("relation_type"), after)
                if evidence and evidence[0]["mode"] == "new" and evidence[0]["quotation"]:
                    after.setdefault("quotation", evidence[0]["quotation"])
            else:
                current = state["Relationships"].get(token(target_id))
                if not current or editable_relation_kind(current.get("relation_type")) is None:
                    raise RevisionError(
                        "当前仅支持删除上下级机构、前后演变、结构演变和编制隶属关系",
                        code="RELATION_NOT_EDITABLE",
                    )
                for citation_row in list(state["Citations"].values()):
                    if (
                        citation_row.get("target_table") == "Relationships"
                        and token(citation_row.get("target_id")) == token(target_id)
                    ):
                        operations.append(self._new_operation(
                            state, group_id=group_id, action="delete", table="Citations",
                            target_id=citation_row["id"], after=None, automatic=True, reason=reason,
                        ))
                after = None
            operations.append(self._new_operation(
                state, group_id=group_id, action=action, table=table,
                target_id=target_id, after=after, automatic=False, reason=reason,
            ))

        manual = next((operation for operation in operations if not operation["automatic"]), None)
        # 合并的人工操作是删除来源实体；证据挂到并入后的目标实体上，库中可查。
        merge_into = after_input.get("into") if table == "Entities" and action == "merge" else None
        if manual and (manual["action"] != "delete" or merge_into is not None):
            for item in evidence:
                if item["mode"] != "new":
                    continue
                citation_id = f"tmp:{uuid.uuid4().hex}"
                citation_after = {
                    "target_table": self._citation_target(table),
                    "target_id": merge_into if merge_into is not None else target_id,
                    "citation": item["citation"],
                    "quotation": item["quotation"],
                    "note": item["note"],
                    "conflict_flag": item["conflict_flag"],
                }
                operations.append(self._new_operation(
                    state, group_id=group_id, action="insert", table="Citations",
                    target_id=citation_id, after=citation_after, automatic=True, reason=reason,
                ))
        return operations

    def delete_entity_preview(self, entity_id) -> dict:
        """在不改动当前草稿的前提下预览删除指定实体将波及的各表记录计数与联动更新数。

        Args:
            entity_id: 待预览删除的实体 ID。

        Returns:
            含目标实体信息、各表删除计数、总删除数与联动更新数的预览字典。
        """
        with self._lock, self._revision_connection() as connection:
            self._assert_editable_state(connection)
            state = self._materialize(connection)
            entity = dict(state["Entities"].get(token(entity_id)) or {})
            operations = self._expand_entity_delete(state, "preview", entity_id, "")
            counts = {table: 0 for table in SUPPORTED_TABLES}
            for operation in operations:
                if operation["action"] == "delete":
                    counts[operation["target_table"]] += 1
            return {"entity": entity, "counts": counts,
                    "total": sum(counts.values()),
                    "updated_records": sum(op["action"] == "update" for op in operations)}

    def _expand_entity_delete(self, state: dict, group_id: str, entity_id, reason: str) -> list[dict]:
        """将删除单个实体的请求展开为包含该实体及其从属时间点、关系、引文与统一事件的原子操作序列。

        Args:
            state: 当前内存态全表记录字典。
            group_id: 草稿操作组 ID。
            entity_id: 待删除实体 ID。
            reason: 删除理由。

        Returns:
            保证外键安全与可逆性的原子操作列表。
        """
        if token(entity_id) not in state["Entities"]:
            raise RevisionError("实体不存在或已在草稿中删除", code="ROW_NOT_FOUND", status=404)
        deleted = {table: set() for table in SUPPORTED_TABLES}
        deleted["Entities"].add(token(entity_id))
        deleted["Timepoints"] = {key for key, row in state["Timepoints"].items()
                                  if token(row.get("entity_id")) == token(entity_id)}
        deleted["Relationships"] = {key for key, row in state["Relationships"].items()
                                    if any(token(row.get(field)) in deleted["Timepoints"]
                                           for field in ("subject_id", "object_id"))}
        deleted["NormalizedTimes"] = set(state["NormalizedTimes"]) & deleted["Timepoints"]
        for key, row in state["TimelineEvents"].items():
            records = json.loads(row.get("source_record_ids") or "[]")
            source_key = str(row.get("source_key") or "")
            if (any(token(row.get(field)) == token(entity_id)
                    for field in ("entity_id", "source_entity_id", "target_entity_id"))
                    or any(token(record.get("id")) in deleted.get(record.get("table"), set())
                           for record in records if isinstance(record, dict))
                    or (source_key.startswith("T") and source_key[1:] in deleted["Timepoints"])
                    or (source_key.startswith("R") and source_key[1:] in deleted["Relationships"])):
                deleted["TimelineEvents"].add(key)
        for key, row in state["Citations"].items():
            if token(row.get("target_id")) in deleted.get(row.get("target_table"), set()):
                deleted["Citations"].add(key)
        for table, field in (("BuildRecords", "target_id"), ("MergeSources", "merged_id")):
            for key, row in state[table].items():
                if token(row.get(field)) in deleted.get(row.get("target_table"), set()):
                    deleted[table].add(key)
        operations = []
        # Clear chain pointers before deleting points, so immediate SQLite FK checks
        # pass. Reversing the operation order restores rows before their links.
        for key, row in list(state["Timepoints"].items()):
            changes = {field: None for field in ("prev_id", "succ_id")
                       if row.get(field) is not None and
                       (key in deleted["Timepoints"] or token(row[field]) in deleted["Timepoints"])}
            if changes:
                operations.append(self._new_operation(state, group_id=group_id, action="update",
                    table="Timepoints", target_id=row["id"], after=changes, automatic=True, reason=reason))
        for key, row in list(state["TimelineEvents"].items()):
            if key in deleted["TimelineEvents"]:
                continue
            ids = json.loads(row.get("event_evidence_ids") or "[]")
            remaining = [value for value in ids if token(value) not in deleted["Citations"]]
            if remaining != ids:
                operations.append(self._new_operation(state, group_id=group_id, action="update",
                    table="TimelineEvents", target_id=row["id"],
                    after={"event_evidence_ids": canonical_json(remaining)}, automatic=True, reason=reason))
        for table in ("MergeSources", "BuildRecords", "Citations", "TimelineEvents",
                      "Relationships", "NormalizedTimes", "Timepoints", "Entities"):
            for key in sorted(deleted[table]):
                operations.append(self._new_operation(state, group_id=group_id, action="delete",
                    table=table, target_id=state[table][key][ROW_KEYS[table]], after=None,
                    automatic=table != "Entities", reason=reason))
        return operations

    def _expand_entity_merge(self, state: dict, group_id: str, source_id, into_id, reason: str) -> list[dict]:
        """将重复源实体 `source_id` 并入目标实体 `into_id`（迁移时间点链、引文、构建溯源与统一事件后删除源实体）。

        Args:
            state: 当前内存态全表记录字典。
            group_id: 草稿操作组 ID。
            source_id: 被合并并即将删除的源实体 ID。
            into_id: 保留并承接全部关联记录的目标实体 ID。
            reason: 合并理由。

        Returns:
            完成实体合并所需的有序原子操作列表。
        """
        source = state["Entities"].get(token(source_id))
        into = state["Entities"].get(token(into_id))
        if source is None or into is None:
            raise RevisionError("合并的实体不存在", code="ROW_NOT_FOUND", status=404)
        if token(source_id) == token(into_id):
            raise RevisionError("不能把实体合并到自身", code="INVALID_MERGE")
        if source.get("type") != into.get("type"):
            raise RevisionError("只能合并同类型的实体（机构并入机构、官职并入官职）", code="INVALID_MERGE")
        operations: list[dict] = []

        def auto(table, target, after):
            operations.append(self._new_operation(
                state, group_id=group_id, action="update", table=table,
                target_id=target, after=after, automatic=True, reason=reason,
            ))

        def points_of(entity_id):
            return [row for row in state["Timepoints"].values() if token(row.get("entity_id")) == token(entity_id)]

        moving = points_of(source_id)
        into_points = points_of(into_id)
        # 两条链首尾相接：into 链尾（取年份最晚者）→ source 链首，保持各自原有次序。
        into_tail = max(
            (row for row in into_points if row.get("succ_id") is None),
            key=lambda row: (self._point_year(state, row), row.get("id")),
            default=None,
        )
        source_head = min(
            (row for row in moving if row.get("prev_id") is None),
            key=lambda row: (self._point_year(state, row), row.get("id")),
            default=None,
        )
        for row in moving:
            auto("Timepoints", row["id"], {"entity_id": into["id"]})
        if into_tail is not None and source_head is not None:
            auto("Timepoints", into_tail["id"], {"succ_id": source_head["id"]})
            auto("Timepoints", source_head["id"], {"prev_id": into_tail["id"]})
        for row in list(state["Citations"].values()):
            if row.get("target_table") == "Entities" and token(row.get("target_id")) == token(source_id):
                auto("Citations", row["id"], {"target_id": into["id"]})
        for row in list(state.get("BuildRecords", {}).values()):
            if row.get("target_table") == "Entities" and token(row.get("target_id")) == token(source_id):
                auto("BuildRecords", row["id"], {"target_id": into["id"]})
        for row in list(state.get("TimelineEvents", {}).values()):
            changes = {
                field: into["id"]
                for field in ("entity_id", "source_entity_id", "target_entity_id")
                if token(row.get(field)) == token(source_id)
            }
            if changes:
                auto("TimelineEvents", row["id"], changes)
        operations.append(self._new_operation(
            state, group_id=group_id, action="delete", table="Entities",
            target_id=source_id, after=None, automatic=False, reason=reason,
        ))
        return operations

    def _orphan_relation_event_fixes(self, state: dict, group_id: str, reason: str) -> list[dict]:
        """扫描内存态中来源关系已被删除但仍处于激活状态的 `TimelineEvents`，生成将其置为 `active=0` 的联动操作。

        Args:
            state: 当前内存态全表记录字典。
            group_id: 草稿操作组 ID。
            reason: 修改理由文本。

        Returns:
            使孤儿关系派生事件失效的更新操作列表。
        """
        operations = []
        relation_ids = set(state["Relationships"])
        for row in list(state.get("TimelineEvents", {}).values()):
            key = str(row.get("source_key") or "")
            if not row.get("active") or not key.startswith("R") or not key[1:].isdigit():
                continue
            if key[1:] in relation_ids:
                continue
            operations.append(self._new_operation(
                state, group_id=group_id, action="update", table="TimelineEvents",
                target_id=row["id"], after={"active": 0}, automatic=True,
                reason=reason or "来源关系已删除，统一事件随之失效",
            ))
        return operations

    @staticmethod
    def _point_year(state: dict, row: dict) -> int:
        """读取时间点在 `NormalizedTimes` 中的起始公元年，供实体合并等场景排序时间点链使用。

        Args:
            state: 当前内存态全表记录字典。
            row: 时间点记录字典。

        Returns:
            整数起始年份；未定年时返回极小哨兵值 `-1000000`。
        """
        normalized = state.get("NormalizedTimes", {}).get(token(row.get("id"))) or {}
        year = normalized.get("year_start")
        return int(year) if isinstance(year, int) else -10**6

    def _normalize_evidence(self, state: dict, request: list, operation_request: dict) -> list[dict]:
        """校验并规范化前端随编辑请求提交的证据列表（支持复用已有 `Citations` 或新增出处／引文）。

        Args:
            state: 当前内存态全表记录字典。
            request: 前端传入的证据项列表。
            operation_request: 关联的主编辑请求字典。

        Returns:
            规范化后的证据字典列表。
        """
        target_table = operation_request.get("target_table")
        # 人工修改都不强制补证据：不附、只填出处或只填引文都可以；选了已有证据的照常核对归属
        if request is None or request == []:
            return []
        if not isinstance(request, list):
            raise RevisionError("证据格式不正确", code="INVALID_EVIDENCE")
        result = []
        target_id = operation_request.get("target_id")
        for item in request:
            if not isinstance(item, dict):
                raise RevisionError("证据格式不正确", code="INVALID_EVIDENCE")
            mode = item.get("mode", "new")
            if mode == "existing":
                citation_id = item.get("citation_id")
                row = state["Citations"].get(token(citation_id))
                if not row:
                    raise RevisionError("关联的已有证据不存在", code="EVIDENCE_NOT_FOUND")
                same_target = row.get("target_table") == target_table and token(row.get("target_id")) == token(target_id)
                if target_table == "TimelineEvents":
                    event = state["TimelineEvents"].get(token(target_id)) or {}
                    same_target = same_target or row["id"] in json.loads(event.get("event_evidence_ids") or "[]")
                if not same_target:
                    raise RevisionError("已有证据不属于当前事实", code="EVIDENCE_TARGET_MISMATCH")
                result.append({
                    "mode": "existing",
                    "citation_id": row["id"],
                    "citation": row.get("citation") or "",
                    "quotation": row.get("quotation") or "",
                    "note": row.get("note") or "",
                    "conflict_flag": int(row.get("conflict_flag") or 0),
                })
            elif mode == "new":
                citation = str(item.get("citation") or "").strip()
                quotation = str(item.get("quotation") or "").strip()
                if not citation and not quotation:
                    continue
                result.append({
                    "mode": "new",
                    "citation_id": None,
                    "citation": citation,
                    "quotation": quotation,
                    "note": str(item.get("note") or "").strip(),
                    "conflict_flag": int(bool(item.get("conflict_flag"))),
                })
            else:
                raise RevisionError("证据模式必须是 existing 或 new", code="INVALID_EVIDENCE_MODE")
        return result
