#!/usr/bin/env python3
"""人工修订工作区存储、结构不变量校验、预览副本生成与历史回滚模块。"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import sys
import threading
import uuid
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from timeline_contract import EDIT_FIELDS as TIMELINE_FIELDS, validate_event  # noqa: E402


EDITABLE_FIELDS = {
    # 实体本身不直接改字段，支持合并重复实体（merge）、可恢复删除（delete），
    # 以及新增官职、机构实体（action=insert），用于补原文明载而库中缺失的官职（如
    # 只写“某司吏额若干人”而未抽出官职的整体吏额）或机构（如“刑部司分左、右曹”的两曹）。
    "Entities": set(),
    "TimelineEvents": TIMELINE_FIELDS,
    "Timepoints": {
        "time", "event", "event_type", "lifecycle_effect", "duty_state",
        "attr_category", "attr_officer_type", "attr_grade",
    },
    "Relationships": {
        "subject_id", "object_id", "staff_quota", "staff_type", "relation_subtype",
    },
    "TimepointFacts": {
        "fact_type", "content", "holder", "ref_entity_id", "raw_time", "quotation",
    },
}
EVENT_TYPES = {
    "establish", "restore", "abolish", "rename", "reorganize", "merge", "split",
    "incorporate", "duty_transfer", "affiliation_change", "staffing_change",
    "record",
}
# attest（见存）：此时间或区间内实体存在，但不表示从此开始或到此结束。
LIFECYCLE_EFFECTS = {"activate", "preserve", "deactivate", "ignore", "attest"}
# 职事状态：NULL=未载，none=无职事，full=全部，residual=残余，added=新增。
DUTY_STATES = {None, "none", "full", "residual", "added"}
FACT_TYPES = {"duty", "appointment", "duty_holder"}
SUPPORTED_TABLES = (
    "Entities", "Timepoints", "Relationships", "Citations", "NormalizedTimes",
    "TimelineEvents", "TimepointFacts", "BuildRecords", "MergeSources",
)
ROW_KEYS = {
    "MergeSources": "rowid",
    "TimelineEvents": "id",
    "TimepointFacts": "id",
    "BuildRecords": "id",
    "Entities": "id",
    "Timepoints": "id",
    "Relationships": "id",
    "Citations": "id",
    "NormalizedTimes": "timepoint_id",
}


def utc_now() -> str:
    """返回当前 UTC 时间的秒级 ISO-8601 字符串。

    Returns:
        秒级精度的 UTC ISO-8601 时间戳字符串。
    """
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def canonical_json(value) -> str:
    """将任意可序列化值编码为键排序、紧凑分隔的规范化 JSON 字符串，用于稳定指纹计算。

    Args:
        value: 待序列化的 Python 值。

    Returns:
        规范化后的 JSON 字符串。
    """
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def token(value) -> str:
    """将主键或临时 ID 统一转换为字符串键。

    Args:
        value: 整数主键或临时字符串 ID。

    Returns:
        字符串形式的记录键值。
    """
    return str(value)


def is_temp(value) -> bool:
    """判断给定标识符是否为尚未落库的草稿临时 ID（以 `'tmp:'` 开头）。

    Args:
        value: 待检查的目标标识符。

    Returns:
        为草稿临时 ID 时返回 True，否则返回 False。
    """
    return isinstance(value, str) and value.startswith("tmp:")


# 上下级机构可新增：用于补辞典明载而原抽取遗漏的隶属（如“分隶”机构在另一上级设立后
# 的并行隶属）；新增边与改挂一样经过端点类型、自指与时序环校验。
INSERTABLE_RELATION_TYPES = ("前后演变", "编制隶属", "上下级机构")
# 可新增的实体类型：官职与机构。新增机构没有辞典条目序，分类由其时间点的类别（attr_category）
# 与上下级关系决定，须随同补上时间点与上下级关系，否则层级图无处安放。
INSERTABLE_ENTITY_TYPES = ("官职", "机构")
# 前后演变的变化类型（Relationships.relation_subtype）：沿用原有“演变·…”“职掌·移交”写法。
# 选填：写明的，沿革图据此画分合；不填的仍按引文措辞推断。
RELATION_SUBTYPES = ("演变·改称", "演变·改置", "演变·分拆", "演变·合并", "演变·并入", "职掌·移交")


def check_relation_subtype(relation_type: str | None, after: dict) -> None:
    """校验并原地规范化关系更新载荷中的 `relation_subtype`（变化子类型）字段。

    仅允许前后演变关系填写合法的变化子类型，其他关系类型若携带非空值则抛出 `RevisionError`。

    Args:
        relation_type: 关系类型名称。
        after: 待校验并规范化的关系字段字典。
    """
    subtype = after.get("relation_subtype")
    if editable_relation_kind(relation_type) != "evolution":
        if subtype not in (None, ""):
            raise RevisionError("只有前后演变关系可填写变化类型", code="FIELD_NOT_EDITABLE")
        after.pop("relation_subtype", None)
        return
    if subtype in (None, ""):
        after["relation_subtype"] = None
        return
    if subtype not in RELATION_SUBTYPES:
        raise RevisionError(f"变化类型须为：{'、'.join(RELATION_SUBTYPES)}", code="INVALID_RELATION_SUBTYPE")


def editable_relation_kind(relation_type: str | None) -> str | None:
    """在不改变底层关系语义的前提下返回编辑器支持的关系大类标识。

    Args:
        relation_type: 数据库中的 `relation_type` 字符串。

    Returns:
        `'hierarchy'`、`'staff'`、`'evolution'` 之一；不支持编辑时返回 None。
    """
    if relation_type == "上下级机构":
        return "hierarchy"
    if relation_type == "编制隶属":
        return "staff"
    if relation_type == "前后演变" or str(relation_type or "").startswith("演变·"):
        return "evolution"
    return None


class RevisionError(RuntimeError):
    """人工修订与版本库操作失败时抛出的结构化业务异常（携带错误码与 HTTP 状态码）。"""
    def __init__(self, message: str, *, code: str = "REVISION_ERROR", status: int = 400):
        """初始化修订异常。

        Args:
            message: 面向用户与日志的中文错误说明。
            code: 机器可读错误码（默认 `'REVISION_ERROR'`）。
            status: 对应的 HTTP 响应状态码（默认 400）。
        """
        super().__init__(message)
        self.code = code
        self.status = status

    def payload(self) -> dict:
        """构造用于 HTTP JSON 响应的错误载荷字典。

        Returns:
            含 `error` 与 `code` 字段的字典。
        """
        return {"error": str(self), "code": self.code}


REVISION_SCHEMA_SQL = """
                CREATE TABLE IF NOT EXISTS RevisionMeta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS RevisionCommits (
                    hash TEXT PRIMARY KEY,
                    parent_hash TEXT,
                    summary TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    reverts_hash TEXT,
                    operation_count INTEGER NOT NULL,
                    result_fingerprint TEXT NOT NULL,
                    is_baseline INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY(parent_hash) REFERENCES RevisionCommits(hash)
                );
                CREATE TABLE IF NOT EXISTS RevisionOperations (
                    commit_hash TEXT NOT NULL,
                    operation_order INTEGER NOT NULL,
                    group_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    target_table TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    before_json TEXT,
                    after_json TEXT,
                    reason TEXT NOT NULL,
                    automatic INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(commit_hash, operation_order),
                    FOREIGN KEY(commit_hash) REFERENCES RevisionCommits(hash)
                );
                CREATE TABLE IF NOT EXISTS RevisionEvidence (
                    commit_hash TEXT NOT NULL,
                    evidence_order INTEGER NOT NULL,
                    group_id TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    citation_id INTEGER,
                    citation TEXT NOT NULL,
                    quotation TEXT NOT NULL,
                    note TEXT NOT NULL,
                    conflict_flag INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(commit_hash, evidence_order),
                    FOREIGN KEY(commit_hash) REFERENCES RevisionCommits(hash)
                );
                CREATE TABLE IF NOT EXISTS RevisionOperationEvidence (
                    commit_hash TEXT NOT NULL,
                    operation_order INTEGER NOT NULL,
                    evidence_order INTEGER NOT NULL,
                    PRIMARY KEY(commit_hash, operation_order, evidence_order),
                    FOREIGN KEY(commit_hash, operation_order)
                        REFERENCES RevisionOperations(commit_hash, operation_order),
                    FOREIGN KEY(commit_hash, evidence_order)
                        REFERENCES RevisionEvidence(commit_hash, evidence_order)
                );
                CREATE TABLE IF NOT EXISTS RevisionWorkspace (
                    id INTEGER PRIMARY KEY CHECK(id = 1),
                    base_head TEXT,
                    base_fingerprint TEXT,
                    base_marker TEXT,
                    cursor INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS DraftGroups (
                    group_id TEXT PRIMARY KEY,
                    position INTEGER NOT NULL UNIQUE,
                    label TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS DraftOperations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    group_id TEXT NOT NULL,
                    operation_order INTEGER NOT NULL,
                    action TEXT NOT NULL,
                    target_table TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    before_json TEXT,
                    after_json TEXT,
                    automatic INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(group_id, operation_order),
                    FOREIGN KEY(group_id) REFERENCES DraftGroups(group_id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS DraftEvidence (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    group_id TEXT NOT NULL,
                    evidence_order INTEGER NOT NULL,
                    mode TEXT NOT NULL,
                    citation_id INTEGER,
                    citation TEXT NOT NULL,
                    quotation TEXT NOT NULL,
                    note TEXT NOT NULL,
                    conflict_flag INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(group_id, evidence_order),
                    FOREIGN KEY(group_id) REFERENCES DraftGroups(group_id) ON DELETE CASCADE
                );
"""

__all__ = [
    "EDITABLE_FIELDS",
    "EVENT_TYPES",
    "INSERTABLE_ENTITY_TYPES",
    "INSERTABLE_RELATION_TYPES",
    "LIFECYCLE_EFFECTS",
    "RELATION_SUBTYPES",
    "REVISION_SCHEMA_SQL",
    "ROW_KEYS",
    "SUPPORTED_TABLES",
    "TIMELINE_FIELDS",
    "RevisionError",
    "canonical_json",
    "check_relation_subtype",
    "editable_relation_kind",
    "is_temp",
    "token",
    "utc_now",
    "validate_event",
]


class RevisionValidationMixin:
    """封装机构层级环路与自指检查、草稿变更后跨表不变量校验及提交前后 SQLite 完整性核验。"""

    def _hierarchy_errors(self, state: dict, changed_ids: set[str]) -> list[str]:
        """按年份有向图校验本次编辑涉及的上下级机构关系是否引入同代循环隶属或悬空端点。

        仅阻止由本次编辑边参与构成的环路或含未定年边的潜在环路，忽略无关历史旧数据。

        Args:
            state: 重放草稿后的内存态全表字典。
            changed_ids: 本次变更涉及的关系 ID 字符串集合。

        Returns:
            检测到的层级校验错误消息列表；全部合法时返回空列表。
        """
        changed = {key: state["Relationships"][key] for key in changed_ids
                   if key in state["Relationships"]
                   and state["Relationships"][key].get("relation_type") == "上下级机构"}
        if not changed:
            return []
        errors = []
        for key, row in changed.items():
            points = [state["Timepoints"].get(token(row.get(field))) for field in ("subject_id", "object_id")]
            if not all(points):
                errors.append(f"上下级关系 {key} 的端点不存在")
                continue
            entities = [state["Entities"].get(token(point.get("entity_id"))) for point in points]
            if not all(entity and entity.get("type") == "机构" for entity in entities):
                errors.append(f"上下级关系 {key} 两端必须都是机构")
            elif token(points[0]["entity_id"]) == token(points[1]["entity_id"]):
                errors.append(f"上下级关系 {key} 不能将机构设为自己的上级")
        if errors:
            return errors
        moments, normalized_cache, normalized_points = {}, {}, {}
        for key, point in state["Timepoints"].items():
            raw_time = point.get("time") or ""
            if raw_time not in normalized_cache:
                normalized_cache[raw_time] = self.normalizer(raw_time)
            normalized = normalized_cache[raw_time]
            normalized_points[key] = normalized
            year = normalized.get("year_start")
            if year is not None and normalized.get("time_type") in {"exact", "range", "bounded"}:
                if normalized.get("time_type") == "bounded":
                    moments[key] = (normalized.get("year_end") or year, 0, 0, 0)
                else:
                    month = normalized.get("month") or 0
                    moments[key] = (year, month, (normalized.get("is_leap_month") or 0) if month else 0,
                                    (normalized.get("day") or 0) if month else 0)
        edges, possible_graph, unknown_edges = [], {}, set()
        for key, row in state["Relationships"].items():
            if row.get("relation_type") != "上下级机构":
                continue
            s, o = token(row.get("subject_id")), token(row.get("object_id"))
            if s not in state["Timepoints"] or o not in state["Timepoints"]:
                continue
            parent = token(state["Timepoints"][s]["entity_id"])
            child = token(state["Timepoints"][o]["entity_id"])
            # snapshot.relationEffectiveYear uses whichever endpoints are dated;
            # a single dated endpoint already supplies the relationship moment.
            endpoint_moments = [moments[key] for key in (s, o) if key in moments]
            unknown = not endpoint_moments
            possible_graph.setdefault(parent, []).append((child, unknown))
            if unknown:
                unknown_edges.add(key)
            if unknown:
                continue
            child_event = state["Timepoints"][o].get("event") or ""
            additive = "附属机构" in child_event and not re.search(r"改隶|转隶|改归", child_event)
            group = (child, parent if additive else None)
            edges.append((key, parent, child, max(endpoint_moments), group))
        if unknown_edges:
            for key, row in changed.items():
                parent = token(state["Timepoints"][token(row["subject_id"])]["entity_id"])
                child = token(state["Timepoints"][token(row["object_id"])]["entity_id"])
                pending, seen = [(child, key in unknown_edges)], set()
                while pending:
                    node, unknown = pending.pop()
                    if node == parent and unknown:
                        return [f"上下级关系 {key} 可能形成循环，相关关系时间未明，请先核定时间"]
                    if (node, unknown) not in seen:
                        seen.add((node, unknown))
                        pending.extend((target, unknown or undated) for target, undated in possible_graph.get(node, ()))
        edited_edges = [edge for edge in edges if edge[0] in changed]
        if not edited_edges:
            return []
        earliest = min(edge[3] for edge in edited_edges)
        # Entity deactivation can end a path before a later reverse affiliation.
        lifecycle = {}
        def chain_depth(key):
            depth, seen = 0, set()
            point = state["Timepoints"][key]
            entity = point.get("entity_id")
            while point.get("prev_id") is not None:
                previous = token(point["prev_id"])
                if previous in seen:
                    break
                seen.add(previous)
                point = state["Timepoints"].get(previous)
                if not point or point.get("entity_id") != entity:
                    break
                depth += 1
            return depth
        for key, point in state["Timepoints"].items():
            effect = point.get("lifecycle_effect")
            if key in moments and effect in {"activate", "deactivate"}:
                normalized = normalized_points[key]
                point_id = point.get("id")
                order = int(point_id) if str(point_id).isdigit() else 0
                lifecycle.setdefault(token(point["entity_id"]), []).append((moments[key],
                    normalized.get("year_end") or normalized.get("year_start"), chain_depth(key), order, effect))
        boundaries = sorted({edge[3] for edge in edges if edge[3] >= earliest}
                            | {event[0] for events in lifecycle.values() for event in events if event[0] >= earliest})
        for cutoff in boundaries:
            inactive = set()
            for entity, events in lifecycle.items():
                past = [event for event in events if event[0] <= cutoff]
                if past and max(past)[-1] == "deactivate":
                    inactive.add(entity)
            latest = {}
            for _, parent, child, moment, group in edges:
                if moment <= cutoff:
                    latest[group] = max(latest.get(group, moment), moment)
            graph = {}
            active = []
            for edge in edges:
                key, parent, child, moment, group = edge
                if moment == latest.get(group) and parent not in inactive and child not in inactive:
                    graph.setdefault(parent, set()).add(child)
                    if key in changed:
                        active.append(edge)
            for key, parent, child, _, _ in active:
                pending, seen = [child], set()
                while pending:
                    node = pending.pop()
                    if node == parent:
                        return [f"上下级关系 {key} 在 {cutoff[0]} 年形成层级循环"]
                    if node not in seen:
                        seen.add(node)
                        pending.extend(graph.get(node, ()))
        return []

    def _validate_changed_state(self, state: dict, operations: list[dict]) -> list[str]:
        """对草稿重放后的变更记录执行时间点链表、关系端点类型匹配、上下级无环及统一事件契约校验。

        Args:
            state: 重放草稿后的内存态全表字典。
            operations: 待校验的原子操作列表。

        Returns:
            校验错误说明字符串列表；无错误时返回空列表。
        """
        errors = []
        for operation in operations:
            if operation['target_table'] == 'TimelineEvents' and operation['action'] != 'delete':
                errors.extend(validate_event(state['TimelineEvents'][token(operation['target_id'])], set(state['Entities'])))
        changed_timepoints = {
            token(operation["target_id"])
            for operation in operations
            if operation["target_table"] == "Timepoints"
        }
        changed_relations = {
            token(operation["target_id"])
            for operation in operations
            if operation["target_table"] == "Relationships" and operation["action"] != "delete"
        }
        for point_id in changed_timepoints:
            row = state["Timepoints"].get(point_id)
            if not row:
                continue
            if row.get("event_type") not in EVENT_TYPES:
                errors.append(f"时间点 {point_id} 的事件类型无效")
            if row.get("lifecycle_effect") not in LIFECYCLE_EFFECTS:
                errors.append(f"时间点 {point_id} 的存废影响无效")
            if row.get("duty_state") not in DUTY_STATES:
                errors.append(f"时间点 {point_id} 的职事状态无效")
            for field, reverse in (("prev_id", "succ_id"), ("succ_id", "prev_id")):
                neighbor_id = row.get(field)
                if neighbor_id is None:
                    continue
                neighbor = state["Timepoints"].get(token(neighbor_id))
                if not neighbor:
                    errors.append(f"时间点 {point_id} 的 {field} 指向不存在记录")
                elif token(neighbor.get("entity_id")) != token(row.get("entity_id")):
                    errors.append(f"时间点 {point_id} 的链指针跨越了实体")
                elif token(neighbor.get(reverse)) != point_id:
                    errors.append(f"时间点 {point_id} 与 {neighbor_id} 的链指针不互反")
        for relation_id in changed_relations:
            row = state["Relationships"].get(relation_id)
            if not row:
                continue
            relation_kind = editable_relation_kind(row.get("relation_type"))
            if relation_kind is None:
                errors.append(f"关系 {relation_id} 不属于可校订的层级、演变或编制关系")
                continue
            source = state["Timepoints"].get(token(row.get("subject_id")))
            target = state["Timepoints"].get(token(row.get("object_id")))
            if not source or not target:
                errors.append(f"关系 {relation_id} 的端点不存在")
                continue
            source_entity = state["Entities"].get(token(source.get("entity_id")))
            target_entity = state["Entities"].get(token(target.get("entity_id")))
            if relation_kind == "staff":
                if not source_entity or source_entity.get("type") != "机构":
                    errors.append(f"编制关系 {relation_id} 的来源必须是机构")
                if not target_entity or target_entity.get("type") != "官职":
                    errors.append(f"编制关系 {relation_id} 的目标必须是官职")
            elif source_entity and target_entity and source_entity.get("type") != target_entity.get("type"):
                errors.append(f"关系 {relation_id} 两端实体类型不一致")
        errors.extend(self._hierarchy_errors(state, changed_relations))
        changed_facts = {
            token(operation["target_id"])
            for operation in operations
            if operation["target_table"] == "TimepointFacts" and operation["action"] != "delete"
        }
        for fact_id in changed_facts:
            row = state["TimepointFacts"].get(fact_id)
            if not row:
                continue
            if row.get("fact_type") not in FACT_TYPES:
                errors.append(f"职掌/任职事实 {fact_id} 的类型无效")
            if token(row.get("timepoint_id")) not in state["Timepoints"]:
                errors.append(f"职掌/任职事实 {fact_id} 指向的时间点不存在")
            if not str(row.get("content") or "").strip():
                errors.append(f"职掌/任职事实 {fact_id} 的内容不能为空")
            if not str(row.get("quotation") or "").strip():
                errors.append(f"职掌/任职事实 {fact_id} 的原文引文不能为空")
            if row.get("ref_entity_id") is not None and token(row["ref_entity_id"]) not in state["Entities"]:
                errors.append(f"职掌/任职事实 {fact_id} 指向的相关实体不存在")
        return errors

    def _database_checks(self, connection: sqlite3.Connection, realized: list[dict]) -> None:
        """在正式提交落盘前对 `data` 库执行外键约束检查、SQLite 完整性检查、孤儿引文／时间点链表及非变更表零改动核验。

        Args:
            connection: 已附加目标库为 `data` 的 SQLite 连接。
            realized: 本次事务已实化执行的原子操作列表。
        """
        fk_rows = list(connection.execute("PRAGMA data.foreign_key_check"))
        if fk_rows:
            raise RevisionError(f"外键检查失败：{fk_rows[:3]}", code="FOREIGN_KEY_CHECK_FAILED")
        integrity = connection.execute("PRAGMA data.integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RevisionError(f"数据库完整性检查失败：{integrity}", code="INTEGRITY_CHECK_FAILED")
        orphan_citations = connection.execute(
            """
            SELECT COUNT(*) FROM data.Citations c
            WHERE (c.target_table='Entities' AND NOT EXISTS(
                    SELECT 1 FROM data.Entities e WHERE e.id=c.target_id))
               OR (c.target_table='Timepoints' AND NOT EXISTS(
                    SELECT 1 FROM data.Timepoints t WHERE t.id=c.target_id))
               OR (c.target_table='Relationships' AND NOT EXISTS(
                    SELECT 1 FROM data.Relationships r WHERE r.id=c.target_id))
               OR c.target_table NOT IN ('Entities','Timepoints','Relationships',
                                         'TimelineEvents','EntityAliases','TimepointFacts')
            """
        ).fetchone()[0]
        # 可选表：时间线事件，以及补抽新增的别称、职掌任职（tools/post_extraction/migrate_supplement_schema.py）。
        # 表存在时核对引用目标；表不存在时，指向它的引用一律算孤儿。
        for optional_table in ("TimelineEvents", "EntityAliases", "TimepointFacts"):
            if self._table_exists(connection, optional_table, 'data'):
                orphan_citations += connection.execute(
                    f"SELECT count(*) FROM data.Citations c WHERE c.target_table=? "
                    f"AND NOT EXISTS (SELECT 1 FROM data.{optional_table} e WHERE e.id=c.target_id)",
                    (optional_table,),
                ).fetchone()[0]
            else:
                orphan_citations += connection.execute(
                    "SELECT count(*) FROM data.Citations WHERE target_table=?", (optional_table,)
                ).fetchone()[0]
        if orphan_citations:
            raise RevisionError("引用孤儿检查失败", code="ORPHAN_CITATION_CHECK_FAILED")
        chain_error = connection.execute(
            """
            SELECT COUNT(*) FROM data.Timepoints t
            LEFT JOIN data.Timepoints p ON p.id=t.prev_id
            LEFT JOIN data.Timepoints s ON s.id=t.succ_id
            WHERE (t.prev_id IS NOT NULL AND (p.id IS NULL OR p.succ_id IS NOT t.id))
               OR (t.succ_id IS NOT NULL AND (s.id IS NULL OR s.prev_id IS NOT t.id))
            """
        ).fetchone()[0]
        if chain_error:
            raise RevisionError("时间点链指针检查失败", code="CHAIN_CHECK_FAILED")
        changed_relation_ids = [
            int(operation["target_id"])
            for operation in realized
            if operation["target_table"] == "Relationships"
            and operation["action"] != "delete"
            and not operation["automatic"]
        ]
        # 与草稿校验同一规则：编制为机构→官职，层级为机构→机构且无同时段循环。
        changed_hierarchy_ids = set()
        for relation_id in changed_relation_ids:
            row = connection.execute(
                """
                SELECT r.relation_type, es.type, eo.type
                FROM data.Relationships r
                JOIN data.Timepoints s ON s.id=r.subject_id
                JOIN data.Timepoints o ON o.id=r.object_id
                JOIN data.Entities es ON es.id=s.entity_id
                JOIN data.Entities eo ON eo.id=o.entity_id
                WHERE r.id=?
                """,
                (relation_id,),
            ).fetchone()
            kind = editable_relation_kind(row[0]) if row else None
            if kind == "staff":
                if row[1] != "机构" or row[2] != "官职":
                    raise RevisionError("编制隶属关系必须由机构指向官职", code="INVALID_RELATION_ENDPOINTS")
            elif kind == "hierarchy":
                changed_hierarchy_ids.add(token(relation_id))
                if row[1] != "机构" or row[2] != "机构":
                    raise RevisionError("上下级关系两端必须都是机构", code="INVALID_RELATION_ENDPOINTS")
            elif kind != "evolution" or row[0] != "前后演变" or row[1] != row[2]:
                raise RevisionError("前后演变关系端点类型或方向非法", code="INVALID_RELATION_ENDPOINTS")
        hierarchy_state = {table: {} for table in SUPPORTED_TABLES}
        if changed_hierarchy_ids:
            for table in ("Entities", "Timepoints", "Relationships"):
                hierarchy_state[table] = {token(row["id"]): dict(row)
                    for row in connection.execute(f'SELECT * FROM data."{table}"')}
            errors = self._hierarchy_errors(hierarchy_state, changed_hierarchy_ids)
            if errors:
                raise RevisionError(errors[0], code="INVALID_HIERARCHY")
        if self._table_exists(connection, "NormalizedTimes", "data"):
            mismatch = connection.execute(
                """
                SELECT COUNT(*) FROM data.Timepoints t
                LEFT JOIN data.NormalizedTimes n ON n.timepoint_id=t.id
                WHERE n.timepoint_id IS NULL OR n.raw_time IS NOT t.time
                """
            ).fetchone()[0]
            orphan = connection.execute(
                """
                SELECT COUNT(*) FROM data.NormalizedTimes n
                LEFT JOIN data.Timepoints t ON t.id=n.timepoint_id WHERE t.id IS NULL
                """
            ).fetchone()[0]
            if mismatch or orphan:
                raise RevisionError("标准化时间与时间点不一致", code="NORMALIZED_TIME_MISMATCH")


PREVIEW_PATCH_TABLES = (
    ("Entities", "entities"),
    ("Timepoints", "timepoints"),
    ("Relationships", "relationships"),
    ("Citations", "citations"),
    ("NormalizedTimes", "normalized_times"),
    ("TimelineEvents", "timeline_events"),
    ("TimepointFacts", "timepoint_facts"),
)

TEMP_ID_REF_COLUMNS = {
    "id", "timepoint_id", "entity_id", "ref_entity_id", "prev_id",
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
        for operation in operations:
            if operation["target_table"] != "TimepointFacts":
                continue
            for row in (operation.get("before"), operation.get("after")):
                if not row:
                    continue
                point = all_timepoints.get(token(row.get("timepoint_id")))
                if point:
                    affected_entities.add(point.get("entity_id"))
                if row.get("ref_entity_id") is not None:
                    affected_entities.add(row.get("ref_entity_id"))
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
                raise RevisionError("实体只支持合并、删除与新增官职、机构", code="INVALID_ACTION")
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
                    "time", "event", "attr_category", "attr_officer_type", "attr_grade",
                ):
                    after.setdefault(field, "")
                after.setdefault("event_type", "record")
                after.setdefault("lifecycle_effect", "preserve")
                if "duty_state" in after and after["duty_state"] == "":
                    after["duty_state"] = None
                after.setdefault("prev_id", None)
                after.setdefault("succ_id", None)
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
                if "duty_state" in after and after["duty_state"] == "":
                    after["duty_state"] = None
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
                related_facts = [
                    row for row in state["TimepointFacts"].values()
                    if token(row.get("timepoint_id")) == token(target_id)
                ]
                fact_ids = {token(row["id"]) for row in related_facts}
                for citation_row in list(state["Citations"].values()):
                    if (
                        citation_row.get("target_table") == "TimepointFacts"
                        and token(citation_row.get("target_id")) in fact_ids
                    ):
                        operations.append(self._new_operation(
                            state, group_id=group_id, action="delete", table="Citations",
                            target_id=citation_row["id"], after=None, automatic=True, reason=reason,
                        ))
                for fact_row in related_facts:
                    operations.append(self._new_operation(
                        state, group_id=group_id, action="delete", table="TimepointFacts",
                        target_id=fact_row["id"], after=None, automatic=True, reason=reason,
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
        elif table == "TimepointFacts":
            if action == "insert":
                after = dict(after_input)
                if after.get("timepoint_id") is None or token(after["timepoint_id"]) not in state["Timepoints"]:
                    raise RevisionError("新增职掌/任职事实必须指向有效时间点", code="INVALID_TIMEPOINT")
                fact_type = str(after.get("fact_type") or "").strip()
                if fact_type not in FACT_TYPES:
                    raise RevisionError(f"无效的事实类型：{fact_type}", code="INVALID_FACT_TYPE")
                after["fact_type"] = fact_type
                after["content"] = str(after.get("content") or "").strip()
                after["quotation"] = str(after.get("quotation") or "").strip()
                if not after["content"]:
                    raise RevisionError("职掌/任职事实的内容不能为空", code="MISSING_CONTENT")
                if not after["quotation"]:
                    raise RevisionError("职掌/任职事实的原文引文不能为空", code="MISSING_QUOTATION")
                if after.get("ref_entity_id") == "":
                    after["ref_entity_id"] = None
                if after.get("ref_entity_id") is not None and token(after["ref_entity_id"]) not in state["Entities"]:
                    raise RevisionError("相关实体不存在", code="INVALID_ENTITY")
                after.setdefault("holder", None)
                after.setdefault("raw_time", None)
                after.setdefault("ref_entity_id", None)
                operations.append(self._new_operation(
                    state, group_id=group_id, action="insert", table=table,
                    target_id=target_id, after=after, automatic=False, reason=reason,
                ))
            elif action == "update":
                current = state["TimepointFacts"].get(token(target_id))
                if not current:
                    raise RevisionError("职掌/任职事实不存在", code="ROW_NOT_FOUND", status=404)
                after = dict(after_input)
                if "ref_entity_id" in after and after["ref_entity_id"] == "":
                    after["ref_entity_id"] = None
                operations.append(self._new_operation(
                    state, group_id=group_id, action="update", table=table,
                    target_id=target_id, after=after, automatic=False, reason=reason,
                ))
            else:
                current = state["TimepointFacts"].get(token(target_id))
                if not current:
                    raise RevisionError("职掌/任职事实不存在", code="ROW_NOT_FOUND", status=404)
                for citation_row in list(state["Citations"].values()):
                    if (
                        citation_row.get("target_table") == "TimepointFacts"
                        and token(citation_row.get("target_id")) == token(target_id)
                    ):
                        operations.append(self._new_operation(
                            state, group_id=group_id, action="delete", table="Citations",
                            target_id=citation_row["id"], after=None, automatic=True, reason=reason,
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
        deleted["TimepointFacts"] = {key for key, row in state["TimepointFacts"].items()
                                     if token(row.get("timepoint_id")) in deleted["Timepoints"]}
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
        for key, row in list(state["TimepointFacts"].items()):
            if key not in deleted["TimepointFacts"] and row.get("ref_entity_id") is not None and token(row["ref_entity_id"]) == token(entity_id):
                operations.append(self._new_operation(state, group_id=group_id, action="update",
                    table="TimepointFacts", target_id=row["id"], after={"ref_entity_id": None},
                    automatic=True, reason=reason))
        for table in ("MergeSources", "BuildRecords", "Citations", "TimelineEvents",
                      "TimepointFacts", "Relationships", "NormalizedTimes", "Timepoints", "Entities"):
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
