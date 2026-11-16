#!/usr/bin/env python3
"""修订存储的字段白名单、错误类型、表结构 SQL 与纯辅助函数。"""

from __future__ import annotations

import json
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from timeline_contract import EDIT_FIELDS as TIMELINE_FIELDS, validate_event  # noqa: E402

EDITABLE_FIELDS = {
    # 实体本身不直接改字段，支持合并重复实体（merge）、可恢复删除（delete），
    # 以及新增官职实体（action=insert），用于补原文明载而库中缺失的官职（如
    # 只写“某司吏额若干人”而未抽出官职的整体吏额）。
    "Entities": set(),
    "TimelineEvents": TIMELINE_FIELDS,
    "Timepoints": {
        "time", "event", "event_type", "lifecycle_effect", "attr_category",
        "attr_officer_type", "attr_grade", "quotation",
    },
    "Relationships": {
        "subject_id", "object_id", "staff_quota", "staff_type", "quotation", "relation_subtype",
    },
}
EVENT_TYPES = {
    "establish", "restore", "abolish", "rename", "reorganize", "merge", "split",
    "incorporate", "duty_transfer", "affiliation_change", "staffing_change",
    "record",
}
LIFECYCLE_EFFECTS = {"activate", "preserve", "deactivate", "ignore"}
SUPPORTED_TABLES = (
    "Entities", "Timepoints", "Relationships", "Citations", "NormalizedTimes", "TimelineEvents", "BuildRecords", "MergeSources",
)
ROW_KEYS = {
    "MergeSources": "rowid",
    "TimelineEvents": "id",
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
# 可新增的实体类型：目前只开放官职。机构的新增牵涉层级、分类与辞典条目序，
# 仍须经抽取管线。
INSERTABLE_ENTITY_TYPES = ("官职",)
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
