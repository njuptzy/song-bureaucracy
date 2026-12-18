#!/usr/bin/env python3
"""人工修订工作区存储、结构不变量校验、预览副本生成与历史回滚模块（原生 V2 10 表架构）。"""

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
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
for _candidate_path in (HERE, REPO_ROOT, REPO_ROOT / "tools" / "post_extraction"):
    if str(_candidate_path) not in sys.path:
        sys.path.insert(0, str(_candidate_path))

import change_taxonomy as CT  # noqa: E402
from evolution_atomic import (  # noqa: E402
    EXPECTED_EDGE_KINDS,
    ao_participant_entity_ids,
    derive_relation_classification,
    derive_timepoint_classification,
    format_v2_quota,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
)
from extraction_agent.v2_clean.contract import atomic_spec_error, relation_endpoint_error, terminated_sources
from extraction_agent.v2_clean.schema_v2 import (  # noqa: E402
    UNDATED_RAW_TIMES,
    normalize_v2_time,
    parse_quota,
)
from payload_builder import build_preview_relationship_evidence  # noqa: E402

SUPPORTED_TABLES = (
    "Entities",
    "EntityAliases",
    "Events",
    "Timepoints",
    "NormalizedTimes",
    "Relationships",
    "Duties",
    "DutyAssignments",
    "DutyEvolutions",
    "AtomicOperations",
    "Citations",
    "DataConflicts",
    "SchemaMeta",
)

ROW_KEYS = {
    table: (
        "timepoint_id"
        if table == "NormalizedTimes"
        else "key"
        if table == "SchemaMeta"
        else "id"
    )
    for table in SUPPORTED_TABLES
}

CITATION_TARGET_TABLES = (
    "Entities",
    "EntityAliases",
    "Events",
    "Timepoints",
    "Relationships",
    "DutyAssignments",
    "DutyEvolutions",
    "AtomicOperations",
)

PREVIEW_PATCH_TABLES = (
    ("Entities", "entities"),
    ("Timepoints", "timepoints"),
    ("Relationships", "relationships"),
    ("Citations", "citations"),
    ("NormalizedTimes", "normalized_times"),
    ("AtomicOperations", "atomic_operations"),
    ("Events", "events"),
)

TEMP_ID_REF_COLUMNS = {
    "id",
    "timepoint_id",
    "entity_id",
    "canonical_entity_id",
    "event_id",
    "relation_id",
    "subject_tp_id",
    "object_tp_id",
    "subject_id",
    "object_id",
    "subject_entity_id",
    "object_entity_id",
    "target_id",
    "duty_id",
    "parent_duty_id",
    "source_duty_id",
    "target_duty_id",
}

TEMP_ID_JSON_COLUMNS = {
    "source_ids_json",
    "target_ids_json",
    "participants_json",
}

INST_CATEGORIES = {"内廷机构", "中央机构", "路级机构", "州县机构", "军队机构"}
OFFICE_ROLES = {"职事官", "差遣", "寄禄官", "职名", "勋爵", "吏役"}
PERSONNEL_TRACKS = {"文官", "武官", "内侍", "吏人", "技术官", "女官", "宗室", "僧道"}
STAFF_ROLES = {"长官", "副贰", "属官", "吏人", "兵匠"}
STAFF_ROLE_SHORTHAND = {
    "长官": "长官",
    "主官": "长官",
    "副贰": "副贰",
    "副官": "副贰",
    "贰": "副贰",
    "属官": "属官",
    "官": "属官",
    "官员": "属官",
    "文官": "属官",
    "武官": "属官",
    "命官": "属官",
    "吏人": "吏人",
    "吏": "吏人",
    "吏员": "吏人",
    "吏额": "吏人",
    "公人": "吏人",
    "兵匠": "兵匠",
    "兵": "兵匠",
    "工匠": "兵匠",
    "匠": "兵匠",
    "兵级": "兵匠",
}
EDGE_ACTIONS = {"attach", "detach", "assign", "revoke", "evolve", "attest"}
CONTROL_MODES = {None, "actual", "nominal", "dual"}
QUOTA_SCOPES = {None, "per_office", "institution_total", "per_sub_unit", "indeterminate", "unrecorded"}
NORMALIZED_TIME_TYPES = {"exact", "range", "bounded", "undated", "pre_song", "unresolved"}

EDITABLE_FIELDS = {
    "Entities": {"title", "inst_category", "identity_note", "canonical_entity_id"},
    "Timepoints": {
        "entity_id",
        "time",
        "event",
        "event_type",
        "lifecycle_effect",
        "duty_state",
        "change_group",
        "change_type",
        "change_review_status",
        "attr_category",
        "attr_officer_type",
        "attr_grade",
        "raw_time",
        "summary",
        "office_role",
        "personnel_track",
        "grade",
        "appointment_note",
    },
    "Relationships": {
        "relation_type",
        "subject_id",
        "object_id",
        "staff_quota",
        "staff_type",
        "relation_subtype",
        "change_group",
        "change_type",
        "change_review_status",
        "subject_tp_id",
        "object_tp_id",
        "edge_action",
        "control_mode",
        "staff_role",
        "quota_min",
        "quota_max",
        "quota_text",
        "quota_scope",
    },
    "Citations": {
        "target_table",
        "target_id",
        "dict_entry_id",
        "citation",
        "quotation",
        "source_doc_id",
    },
}

ATOMIC_CITATION_TARGET_TABLES = ("Entities", "Timepoints", "Relationships")

INSERTABLE_ENTITY_FIELDS = {
    "title",
    "type",
    "quotation",
    "inst_category",
    "identity_note",
    "source_entry_id",
}

EVENT_TYPES = {
    "establish",
    "restore",
    "abolish",
    "rename",
    "reorganize",
    "merge",
    "split",
    "incorporate",
    "duty_transfer",
    "affiliation_change",
    "staffing_change",
    "record",
}
LIFECYCLE_EFFECTS = {"activate", "preserve", "deactivate", "ignore", "attest"}
DUTY_STATES = {None, "none", "full", "residual", "added"}
CHANGE_REVIEW_STATUSES = {None, "auto_v2", *CT.REVIEW_STATUSES}

INSERTABLE_RELATION_TYPES = ("前后演变", "编制隶属", "上下级机构", "兼管")
INSERTABLE_ENTITY_TYPES = ("官职", "机构")
RELATION_SUBTYPES = (
    "演变·改称",
    "演变·改置",
    "演变·分拆",
    "演变·合并",
    "演变·并入",
    "职掌·移交",
)

V2_SUBTYPE_LABELS: dict[int, str] = {
    1: "设置",
    2: "罢废",
    3: "机构改置",
    4: "分出独立机构",
    5: "整体拆分为新机构",
    6: "职位分拆",
    7: "并入既有机构",
    8: "合成新机构",
    9: "职位合并",
    10: "划为下属",
    11: "转为独立",
    12: "改隶",
    13: "多头统属／兼管",
    14: "机构职事增减",
    15: "机构职事移交与共掌",
    16: "官职职事增减",
    17: "官职职事移交与共掌",
    18: "增置职位",
    19: "省罢职位",
    20: "官职兼领与复专",
    21: "官职归属变更",
    22: "机构改名",
    23: "官职改称",
    24: "员额增减",
    25: "官职品级与性质类别变更",
}


def _is_split_op(obj: dict[str, Any]) -> bool:
    code = obj.get("subtype_code")
    lbl = obj.get("subtype_label") or ""
    return obj.get("op") == "Transform" and (code in (4, 5, 6) or any(k in lbl for k in ("分出", "拆分", "分拆")))


def _is_merge_op(obj: dict[str, Any]) -> bool:
    code = obj.get("subtype_code")
    lbl = obj.get("subtype_label") or ""
    return obj.get("op") == "Transform" and (code in (7, 8, 9) or any(k in lbl for k in ("并入", "合并", "合成")))


def _is_reweight_op(obj: dict[str, Any]) -> bool:
    return obj.get("op") == "UpdateAttr" and (obj.get("subtype_code") == 24 or "员额" in (obj.get("subtype_label") or ""))


def _is_retype_op(obj: dict[str, Any]) -> bool:
    return obj.get("op") == "UpdateAttr" and (obj.get("subtype_code") == 25 or "品级" in (obj.get("subtype_label") or ""))


def utc_now() -> str:
    """返回当前 UTC 时间的秒级 ISO-8601 字符串。"""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def canonical_json(value: Any) -> str:
    """将任意可序列化值编码为键排序、紧凑分隔的规范化 JSON 字符串，用于稳定指纹计算。"""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def token(value: Any) -> str:
    """将主键或临时 ID 统一转换为字符串键。"""
    return str(value)


def is_temp(value: Any) -> bool:
    """判断给定标识符是否为尚未落库的草稿临时 ID（以 `'tmp:'` 开头）。"""
    return isinstance(value, str) and value.startswith("tmp:")


def _json_load(value: Any, default: Any) -> Any:
    if isinstance(value, type(default)):
        return value
    if isinstance(value, str):
        try:
            decoded = json.loads(value or "")
            if isinstance(decoded, type(default)):
                return decoded
        except (TypeError, ValueError, json.JSONDecodeError):
            pass
    return default


def _rel_tp_ids(row: dict) -> tuple[Any, Any]:
    s = row.get("subject_tp_id") if row.get("subject_tp_id") is not None else row.get("subject_id")
    o = row.get("object_tp_id") if row.get("object_tp_id") is not None else row.get("object_id")
    return s, o


def _tp_raw_time(point: dict) -> str:
    val = point.get("raw_time") if point.get("raw_time") is not None else point.get("time")
    return str(val or "")


def _tp_summary(point: dict) -> str:
    val = point.get("summary") if point.get("summary") is not None else point.get("event")
    return str(val or "")


def editable_relation_kind(relation_type: str | None) -> str | None:
    """在不改变底层关系语义的前提下返回编辑器支持的关系大类标识。"""
    if relation_type == "上下级机构":
        return "hierarchy"
    if relation_type == "编制隶属":
        return "staff"
    if relation_type == "兼管":
        return "concurrent"
    if relation_type == "前后演变" or str(relation_type or "").startswith("演变·"):
        return "evolution"
    return None


class RevisionError(RuntimeError):
    """人工修订与版本库操作失败时抛出的结构化业务异常（携带错误码与 HTTP 状态码）。"""

    def __init__(self, message: str, *, code: str = "REVISION_ERROR", status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status

    def payload(self) -> dict:
        return {"error": str(self), "code": self.code}


def check_relation_subtype(relation_type: str | None, after: dict) -> None:
    """校验并原地规范化关系更新载荷中的 `relation_subtype`（变化子类型）字段。"""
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


def normalize_change_fields(
    after: dict,
    *,
    table: str,
    relation_type: str | None = None,
    current: dict | None = None,
) -> None:
    """校验并规范化变化分类输入（change_type / change_group / change_review_status）。"""
    has_type = "change_type" in after
    has_group = "change_group" in after
    has_status = "change_review_status" in after
    if not (has_type or has_group or has_status):
        return

    if table == "Relationships":
        rel_kind = editable_relation_kind(relation_type)
        if rel_kind is None:
            non_empty = any(
                after.get(k) not in (None, "")
                for k in ("change_type", "change_group", "change_review_status")
            )
            if non_empty:
                raise RevisionError("仅前后演变、上下级机构、编制隶属与兼管关系可填写变化分类", code="FIELD_NOT_EDITABLE")
            for k in ("change_type", "change_group", "change_review_status"):
                if k in after:
                    after[k] = None
            return

    if has_status:
        raw_status = after.get("change_review_status")
        if raw_status in (None, ""):
            after["change_review_status"] = None
        elif raw_status not in CHANGE_REVIEW_STATUSES:
            raise RevisionError(
                f"核查状态须为：{'、'.join(CT.REVIEW_STATUSES)}",
                code="INVALID_CHANGE_REVIEW_STATUS",
            )

    if has_type:
        raw_type = after.get("change_type")
        if raw_type in (None, "") or not str(raw_type).strip():
            after["change_type"] = None
            after["change_group"] = None
            if not has_status:
                after["change_review_status"] = None
            if table == "Timepoints" and "event_type" not in after:
                after["event_type"] = "record"
            elif (
                table == "Relationships"
                and editable_relation_kind(relation_type) == "evolution"
                and "relation_subtype" not in after
            ):
                after["relation_subtype"] = None
        else:
            fallback_group = (
                after.get("change_group")
                if has_group
                else (current.get("change_group") if current else None)
            )
            v2_subvariant_compat = {
                "机构兼管": "多头统属／兼管",
                "设置": "始置",
                "机构职事移交": "机构职事移交与共掌",
                "官职职事移交": "官职职事移交与共掌",
                "机构同期共掌": "机构职事移交与共掌",
                "官职同期共掌": "官职职事移交与共掌",
            }
            compat_tokens = [
                v2_subvariant_compat.get(tok, tok)
                for tok in CT.split_change_tokens(str(raw_type))
            ]
            try:
                derived_group, norm_type, suggested_status = CT.parse_strict_change_types(
                    "、".join(compat_tokens),
                    fallback_group=fallback_group,
                )
            except ValueError as exc:
                raise RevisionError(str(exc), code="INVALID_CHANGE_TYPE") from exc
            after["change_group"] = derived_group
            after["change_type"] = norm_type
            if not has_status:
                after["change_review_status"] = suggested_status
            if table == "Timepoints" and "event_type" not in after:
                inferred_event_type = CT.infer_event_type_from_change_type(norm_type)
                if inferred_event_type is not None:
                    after["event_type"] = inferred_event_type
            elif (
                table == "Relationships"
                and editable_relation_kind(relation_type) == "evolution"
                and "relation_subtype" not in after
            ):
                inferred_subtype = CT.infer_relation_subtype_from_change_type(norm_type)
                if inferred_subtype is not None:
                    after["relation_subtype"] = inferred_subtype
                elif derived_group in ("非变化", "待核"):
                    after["relation_subtype"] = None
    elif has_group:
        raw_group = after.get("change_group")
        if raw_group in (None, "") or not str(raw_group).strip():
            after["change_group"] = None
        else:
            groups = CT.split_change_tokens(str(raw_group))
            invalid = [g for g in groups if g not in CT.ALLOWED_CHANGE_GROUPS]
            if invalid:
                raise RevisionError(f"无效的变化大类：{'、'.join(invalid)}", code="INVALID_CHANGE_GROUP")
            after["change_group"] = "、".join(groups)


def normalize_staff_role(raw_role: Any) -> str | None:
    """将前端人员类型（staff_type / staff_role）规范映射至 V2 STAFF_ROLES 枚举。"""
    if raw_role is None:
        return None
    text = str(raw_role).strip()
    if not text:
        return None
    if text in STAFF_ROLES:
        return text
    mapped = STAFF_ROLE_SHORTHAND.get(text)
    if mapped is not None:
        return mapped
    raise RevisionError(
        f"人员角色须为：{'、'.join(sorted(STAFF_ROLES))}",
        code="INVALID_STAFF_ROLE",
    )


def map_token_to_v2_atomic_spec(
    raw_token: str,
    *,
    is_office: bool = False,
    is_office_pair: bool = False,
    relation_type: str | None = None,
    edge_action: str | None = None,
) -> dict[str, Any] | None:
    """将单个变化细类（或兼容词元）确定性映射至 V2 1..32 AtomicOperations 规格字典。"""
    tok = (raw_token or "").strip()
    if not tok or tok in ("非变化", "类外", "record"):
        return None

    if tok in ("始置", "设置", "establish"):
        return {
            "axis": "A",
            "op": "Add",
            "edge_kind": None,
            "subtype_code": 1,
            "subtype_label": V2_SUBTYPE_LABELS[1],
            "extra": {"is_restore": False},
        }
    if tok in ("罢废", "abolish"):
        return {
            "axis": "A",
            "op": "Remove",
            "edge_kind": None,
            "subtype_code": 2,
            "subtype_label": V2_SUBTYPE_LABELS[2],
            "extra": {},
        }
    if tok in ("复置", "restore"):
        return {
            "axis": "A",
            "op": "Add",
            "edge_kind": None,
            "subtype_code": 1,
            "subtype_label": V2_SUBTYPE_LABELS[1],
            "extra": {"is_restore": True},
        }
    if tok == "名存实废":
        return None
    if tok in ("改置", "机构改置", "职位改置", "演变·改置", "reorganize"):
        if is_office or tok == "职位改置":
            return {
                "axis": "D",
                "op": "UpdateAttr",
                "edge_kind": "E_T",
                "subtype_code": 23,
                "subtype_label": V2_SUBTYPE_LABELS[23],
                "extra": {"attr_key": "name", "identity_uncertain": False},
            }
        return {
            "axis": "A",
            "op": "Transform",
            "edge_kind": "E_T",
            "subtype_code": 3,
            "subtype_label": V2_SUBTYPE_LABELS[3],
            "extra": {},
        }
    if tok in ("分出独立机构", "分出独立"):
        return {
            "axis": "A",
            "op": "Transform",
            "edge_kind": "E_T",
            "subtype_code": 4,
            "subtype_label": V2_SUBTYPE_LABELS[4],
            "extra": {"domain": "entity", "source_survives": True},
        }
    if tok in ("分设下属机构", "分设下属"):
        return {
            "axis": "B",
            "op": "Attach",
            "edge_kind": "E_H",
            "subtype_code": 10,
            "subtype_label": V2_SUBTYPE_LABELS[10],
            "extra": {"is_concurrent": False, "is_multi_parent": False},
        }
    if tok in ("整体拆分为新机构", "整体拆分为另一机构", "一分为几", "演变·分拆", "split", "职位分拆"):
        code = 6 if (is_office or tok == "职位分拆") else 5
        return {
            "axis": "A",
            "op": "Transform",
            "edge_kind": "E_T",
            "subtype_code": code,
            "subtype_label": V2_SUBTYPE_LABELS[code],
            "extra": {"domain": "entity", "source_survives": False},
        }
    if tok in ("职事分掌", "职事合掌"):
        code = 16 if is_office else 14
        return {
            "axis": "C",
            "op": "Assign",
            "edge_kind": "E_D",
            "subtype_code": code,
            "subtype_label": V2_SUBTYPE_LABELS[code],
            "extra": {"is_shared": False},
        }
    if tok in ("并入既有机构", "并入既有", "部分并入", "演变·并入", "incorporate"):
        return {
            "axis": "A",
            "op": "Transform",
            "edge_kind": "E_T",
            "subtype_code": 7,
            "subtype_label": V2_SUBTYPE_LABELS[7],
            "extra": {"domain": "entity", "target_preexists": True, "is_partial": False},
        }
    if tok in ("合成新机构", "合成另一机构", "演变·合并", "merge", "职位合并"):
        code = 9 if (is_office or tok == "职位合并") else 8
        return {
            "axis": "A",
            "op": "Transform",
            "edge_kind": "E_T",
            "subtype_code": code,
            "subtype_label": V2_SUBTYPE_LABELS[code],
            "extra": {"domain": "entity", "target_preexists": False, "is_partial": False},
        }
    if tok in ("划为下属", "降为下属"):
        return {
            "axis": "B",
            "op": "Attach",
            "edge_kind": "E_H",
            "subtype_code": 10,
            "subtype_label": V2_SUBTYPE_LABELS[10],
            "extra": {"is_concurrent": False, "is_multi_parent": False},
        }
    if tok in ("转为独立", "独立"):
        return {
            "axis": "B",
            "op": "Detach",
            "edge_kind": "E_H",
            "subtype_code": 11,
            "subtype_label": V2_SUBTYPE_LABELS[11],
            "extra": {},
        }
    if tok in ("改隶", "affiliation_change"):
        return {
            "axis": "B",
            "op": "Detach" if edge_action == "detach" else "Attach",
            "edge_kind": "E_H",
            "subtype_code": 12,
            "subtype_label": V2_SUBTYPE_LABELS[12],
            "extra": {},
        }
    if tok in ("多头统属／兼管", "多头统属/兼管", "多头统属", "机构兼管", "兼管"):
        is_conc = relation_type == "兼管" or tok in ("机构兼管", "兼管")
        label = (
            "机构兼管"
            if tok == "机构兼管"
            else "多头统属"
            if tok == "多头统属"
            else V2_SUBTYPE_LABELS[13]
        )
        return {
            "axis": "B",
            "op": "Attach",
            "edge_kind": "E_H",
            "subtype_code": 13,
            "subtype_label": label,
            "extra": {"is_concurrent": is_conc, "is_multi_parent": not is_conc},
        }
    if tok in ("职掌扩大", "机构职事增减", "官职职事增减"):
        code = 16 if (is_office or tok == "官职职事增减") else 14
        return {
            "axis": "C",
            "op": "Assign",
            "edge_kind": "E_D",
            "subtype_code": code,
            "subtype_label": V2_SUBTYPE_LABELS[code],
            "extra": {"is_shared": False},
        }
    if tok == "职掌收窄":
        code = 16 if is_office else 14
        return {
            "axis": "C",
            "op": "Revoke",
            "edge_kind": "E_D",
            "subtype_code": code,
            "subtype_label": V2_SUBTYPE_LABELS[code],
            "extra": {"is_shared": False},
        }
    if tok in (
        "职事转入",
        "职掌·移交",
        "duty_transfer",
        "机构职事移交与共掌",
        "官职职事移交与共掌",
        "机构职事移交",
        "官职职事移交",
        "机构同期共掌",
        "官职同期共掌",
    ):
        code = 17 if (is_office or "官职" in tok) else 15
        is_shared = "共掌" in tok and "移交与共掌" not in tok
        label = (
            tok
            if tok in ("机构职事移交", "官职职事移交", "机构同期共掌", "官职同期共掌")
            else V2_SUBTYPE_LABELS[code]
        )
        return {
            "axis": "C",
            "op": "Assign",
            "edge_kind": "E_D",
            "subtype_code": code,
            "subtype_label": label,
            "extra": {"is_shared": is_shared, "is_transfer": not is_shared},
        }
    if tok == "职事转出":
        code = 17 if is_office else 15
        return {
            "axis": "C",
            "op": "Revoke",
            "edge_kind": "E_D",
            "subtype_code": code,
            "subtype_label": "官职职事移交" if code == 17 else "机构职事移交",
            "extra": {"is_shared": False, "is_transfer": True},
        }
    if tok in ("增置职位", "staffing_change"):
        return {
            "axis": "C",
            "op": "Assign",
            "edge_kind": "E_S",
            "subtype_code": 18,
            "subtype_label": V2_SUBTYPE_LABELS[18],
            "extra": {"is_concurrent": False},
        }
    if tok == "省罢职位":
        return {
            "axis": "C",
            "op": "Revoke",
            "edge_kind": "E_S",
            "subtype_code": 19,
            "subtype_label": V2_SUBTYPE_LABELS[19],
            "extra": {"is_concurrent": False},
        }
    if tok in ("改为兼领", "官职兼领与复专", "官职兼领与兼任"):
        return {
            "axis": "C",
            "op": "Assign",
            "edge_kind": "E_S",
            "subtype_code": 20,
            "subtype_label": V2_SUBTYPE_LABELS[20],
            "extra": {"is_concurrent": True},
        }
    if tok == "官职归属变更":
        return {
            "axis": "C",
            "op": "Assign",
            "edge_kind": "E_S",
            "subtype_code": 21,
            "subtype_label": V2_SUBTYPE_LABELS[21],
            "extra": {"is_concurrent": False},
        }
    if tok in ("改名", "改称", "机构改名", "演变·改称", "rename"):
        code = 23 if is_office else 22
        return {
            "axis": "D",
            "op": "UpdateAttr",
            "edge_kind": "E_T",
            "subtype_code": code,
            "subtype_label": V2_SUBTYPE_LABELS[code],
            "extra": {"attr_key": "name", "identity_uncertain": False},
        }
    if tok in ("官职改称", "官职改名"):
        return {
            "axis": "D",
            "op": "UpdateAttr",
            "edge_kind": "E_T",
            "subtype_code": 23,
            "subtype_label": V2_SUBTYPE_LABELS[23],
            "extra": {"attr_key": "name", "identity_uncertain": False},
        }
    if tok == "员额增减":
        return {
            "axis": "D",
            "op": "UpdateAttr",
            "edge_kind": "E_S",
            "subtype_code": 24,
            "subtype_label": V2_SUBTYPE_LABELS[24],
            "extra": {"attr_key": "quota"},
        }
    if tok in ("官职品级与性质类别变更", "品级与性质类别变更"):
        return {
            "axis": "D",
            "op": "UpdateAttr",
            "edge_kind": None,
            "subtype_code": 25,
            "subtype_label": V2_SUBTYPE_LABELS[25],
            "extra": {"attr_key": "grade/type"},
        }
    if tok in ("待核", "未细分"):
        if relation_type in ("兼管", "上下级机构"):
            return {
                "axis": "B",
                "op": "Attach",
                "edge_kind": "E_H",
                "subtype_code": None,
                "subtype_label": tok,
                "extra": {},
            }
        if relation_type == "前后演变":
            return {
                "axis": "A",
                "op": "Transform",
                "edge_kind": "E_T",
                "subtype_code": None,
                "subtype_label": tok,
                "extra": {},
            }
        return {
            "axis": "A",
            "op": "Transform",
            "edge_kind": None,
            "subtype_code": None,
            "subtype_label": tok,
            "extra": {},
        }
    return None


def _validate_relationship_specs_compatible(relation_type: str, specs: list[dict[str, Any]]) -> None:
    """校验 `Relationships` 映射出的 V2 AtomicOperations 细类与 `relation_type` 严格相容。"""
    rel_kind = editable_relation_kind(relation_type)
    for spec in specs:
        ek = spec.get("edge_kind")
        lbl = spec.get("subtype_label") or spec.get("op") or ""
        if rel_kind == "evolution" and ek not in ("E_T", "E_D"):
            raise RevisionError(
                f"前后演变关系不允许使用「{lbl}」，请使用机构改名、机构改置、并入既有机构、合成新机构、分出独立机构、整体拆分为新机构、职事移交或非变化",
                code="INVALID_CHANGE_TYPE",
            )
        if rel_kind == "hierarchy" and ek != "E_H":
            raise RevisionError(
                f"{relation_type}关系不允许使用「{lbl}」，仅允许划为下属、转为独立、改隶、多头统属、机构兼管或非变化",
                code="INVALID_CHANGE_TYPE",
            )
        if rel_kind == "concurrent" and ek not in ("E_H", "E_S"):
            raise RevisionError(
                f"{relation_type}关系不允许使用「{lbl}」，仅允许机构兼管、多头统属、官职兼领与复专或非变化",
                code="INVALID_CHANGE_TYPE",
            )
        if rel_kind == "staff" and ek != "E_S" and spec.get("subtype_code") != 25:
            raise RevisionError(
                f"编制隶属关系不允许使用「{lbl}」，仅允许增置职位、省罢职位、改为兼领、官职归属变更、员额增减或非变化",
                code="INVALID_CHANGE_TYPE",
            )


def _default_relationship_specs(
    relation_type: str,
    edge_action: str | None,
    *,
    is_office: bool = False,
) -> list[dict[str, Any]]:
    """当未显式指定 `change_type` 时，为上下级/兼管/编制关系推导规范的默认 V2 算子。"""
    if edge_action == "attest":
        return []
    rel_kind = editable_relation_kind(relation_type)
    if rel_kind == "hierarchy":
        tok = "转为独立" if edge_action == "detach" else "划为下属"
        spec = map_token_to_v2_atomic_spec(tok, relation_type=relation_type, edge_action=edge_action)
        return [spec] if spec is not None else []
    if rel_kind == "concurrent":
        tok = "改为兼领" if is_office else "机构兼管"
        spec = map_token_to_v2_atomic_spec(tok, is_office=is_office, relation_type="兼管", edge_action=edge_action)
        return [spec] if spec is not None else []
    if rel_kind == "staff":
        tok = "省罢职位" if edge_action == "revoke" else "增置职位"
        spec = map_token_to_v2_atomic_spec(tok, is_office=True, relation_type=relation_type, edge_action=edge_action)
        return [spec] if spec is not None else []
    return []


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


class RevisionValidationMixin:
    """封装机构层级环路与自指检查、草稿变更后跨表不变量校验及提交前后 SQLite 完整性核验。"""

    def _hierarchy_errors(self, state: dict, changed_ids: set[str]) -> list[str]:
        """按年份有向图校验本次编辑涉及的上下级机构关系是否引入同代循环隶属或悬空端点。"""
        changed = {
            key: state["Relationships"][key]
            for key in changed_ids
            if key in state["Relationships"]
            and state["Relationships"][key].get("relation_type") == "上下级机构"
        }
        if not changed:
            return []
        errors = []
        for key, row in changed.items():
            sub_tp_id, obj_tp_id = _rel_tp_ids(row)
            points = [state["Timepoints"].get(token(sub_tp_id)), state["Timepoints"].get(token(obj_tp_id))]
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

        active_changed = {
            key: row
            for key, row in changed.items()
            if row.get("edge_action") != "detach"
        }
        if not active_changed:
            return []

        moments, normalized_cache, normalized_points = {}, {}, {}
        nt_state = state.get("NormalizedTimes") or {}
        for key, point in state["Timepoints"].items():
            raw_time = _tp_raw_time(point)
            if key in nt_state:
                normalized = dict(nt_state[key])
            else:
                if raw_time not in normalized_cache:
                    normalized_cache[raw_time] = self._normalized_row(point.get("id", key), raw_time)
                normalized = normalized_cache[raw_time]
            normalized_points[key] = normalized
            year = normalized.get("year_start")
            if year is not None and normalized.get("time_type") in {"exact", "range", "bounded"}:
                if normalized.get("time_type") == "bounded":
                    moments[key] = (normalized.get("year_end") or year, 0, 0, 0)
                else:
                    month = normalized.get("month") or 0
                    moments[key] = (
                        year,
                        month,
                        (normalized.get("is_leap_month") or 0) if month else 0,
                        (normalized.get("day") or 0) if month else 0,
                    )

        edges, possible_graph, unknown_edges = [], {}, set()
        for key, row in state["Relationships"].items():
            if row.get("relation_type") != "上下级机构":
                continue
            if row.get("edge_action") == "detach":
                continue
            sub_tp_id, obj_tp_id = _rel_tp_ids(row)
            s, o = token(sub_tp_id), token(obj_tp_id)
            if s not in state["Timepoints"] or o not in state["Timepoints"]:
                continue
            parent = token(state["Timepoints"][s]["entity_id"])
            child = token(state["Timepoints"][o]["entity_id"])
            endpoint_moments = [moments[pt_key] for pt_key in (s, o) if pt_key in moments]
            unknown = not endpoint_moments
            possible_graph.setdefault(parent, []).append((child, unknown))
            if unknown:
                unknown_edges.add(key)
                continue
            child_event = _tp_summary(state["Timepoints"][o])
            additive = "附属机构" in child_event and not re.search(r"改隶|转隶|改归", child_event)
            group = (child, parent if additive else None)
            edges.append((key, parent, child, max(endpoint_moments), group))

        if unknown_edges:
            for key, row in active_changed.items():
                sub_tp_id, obj_tp_id = _rel_tp_ids(row)
                parent = token(state["Timepoints"][token(sub_tp_id)]["entity_id"])
                child = token(state["Timepoints"][token(obj_tp_id)]["entity_id"])
                pending, seen = [(child, key in unknown_edges)], set()
                while pending:
                    node, unknown = pending.pop()
                    if node == parent and unknown:
                        return [f"上下级关系 {key} 可能形成循环，相关关系时间未明，请先核定时间"]
                    if (node, unknown) not in seen:
                        seen.add((node, unknown))
                        pending.extend(
                            (target, unknown or undated)
                            for target, undated in possible_graph.get(node, ())
                        )

        edited_edges = [edge for edge in edges if edge[0] in active_changed]
        if not edited_edges:
            return []
        earliest = min(edge[3] for edge in edited_edges)
        lifecycle = {}

        def chain_depth(pt_key: str) -> int:
            depth, seen = 0, set()
            point = state["Timepoints"][pt_key]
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
                lifecycle.setdefault(token(point["entity_id"]), []).append((
                    moments[key],
                    normalized.get("year_end") or normalized.get("year_start"),
                    chain_depth(key),
                    order,
                    effect,
                ))

        boundaries = sorted(
            {edge[3] for edge in edges if edge[3] >= earliest}
            | {
                event[0]
                for events in lifecycle.values()
                for event in events
                if event[0] >= earliest
            }
        )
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
                    if key in active_changed:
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
        """对草稿重放后的变更记录执行 V2 时间点枚举、关系端点类型匹配与上下级无环校验。"""
        errors = []
        changed_timepoints = {
            token(operation["target_id"])
            for operation in operations
            if operation["target_table"] == "Timepoints" and operation["action"] != "delete"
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
            if row.get("lifecycle_effect") not in LIFECYCLE_EFFECTS:
                errors.append(f"时间点 {point_id} 的存废影响无效")
            if row.get("duty_state") not in DUTY_STATES:
                errors.append(f"时间点 {point_id} 的职事状态无效")
            if row.get("office_role") not in {None, *OFFICE_ROLES}:
                errors.append(f"时间点 {point_id} 的官职性质无效")
            if row.get("personnel_track") not in {None, *PERSONNEL_TRACKS}:
                errors.append(f"时间点 {point_id} 的人事序列无效")
        new_terminations = {
            token(op["target_id"]) for op in operations
            if op["target_table"] == "Timepoints"
            and (op.get("after") or {}).get("lifecycle_effect") == "deactivate"
            and (op.get("before") or {}).get("lifecycle_effect") != "deactivate"
        }
        if new_terminations:
            ended = set()
            ended_tp_ids = set()
            for ao in state["AtomicOperations"].values():
                srcs = _json_load(ao["source_ids_json"], [])
                tgts = _json_load(ao["target_ids_json"], [])
                pl = _json_load(ao["payload_json"], {})
                participants = set(terminated_sources(ao["op"], srcs, tgts, pl))
                if not participants and ao["op"] in ("UpdateAttr", "Rename"):
                    sc = ao.get("subtype_code") or pl.get("subtype_code")
                    if sc in (22, 23) or pl.get("attr_key") == "name":
                        participants = set(srcs) - set(tgts)
                if not participants:
                    continue
                part_tokens = {token(eid) for eid in participants}
                ended.update((token(ao["event_id"]), etok) for etok in part_tokens)
                if ao.get("timepoint_id") is not None:
                    tp_row = state["Timepoints"].get(token(ao["timepoint_id"]))
                    if tp_row and token(tp_row.get("entity_id")) in part_tokens:
                        ended_tp_ids.add(token(ao["timepoint_id"]))
                if ao.get("relation_id") is not None:
                    rel_row = state["Relationships"].get(token(ao["relation_id"]))
                    if rel_row:
                        s_tp_id, _ = _rel_tp_ids(rel_row)
                        s_tp = state["Timepoints"].get(token(s_tp_id))
                        if s_tp and token(s_tp.get("entity_id")) in part_tokens:
                            ended_tp_ids.add(token(s_tp_id))
            rel_events_by_sub_tp: dict[str, set[str]] = {}
            for rel_row in state["Relationships"].values():
                if rel_row.get("event_id") is not None:
                    s_tp_id, _ = _rel_tp_ids(rel_row)
                    rel_events_by_sub_tp.setdefault(token(s_tp_id), set()).add(token(rel_row["event_id"]))
            for tid in new_terminations:
                point = state["Timepoints"].get(tid)
                if not point:
                    continue
                etok = token(point["entity_id"])
                candidate_ev_toks = {token(point.get("event_id"))} | rel_events_by_sub_tp.get(tid, set())
                if tid not in ended_tp_ids and not any((ev_tok, etok) in ended for ev_tok in candidate_ev_toks):
                    errors.append(f"时间点 {tid} 标为罢废，请给出本主体罢废或被改置的原文，关联相应变革")
        # Rebinding a timepoint or changing an entity type also changes existing edges.
        rebound = {token(op["target_id"]) for op in operations
                   if op["target_table"] == "Timepoints" and op["action"] == "update"
                   and (op.get("before") or {}).get("entity_id") != (op.get("after") or {}).get("entity_id")
                   and "entity_id" in (op.get("after") or {})}
        retyped = {token(op["target_id"]) for op in operations
                   if op["target_table"] == "Entities" and op["action"] == "update"
                   and "type" in (op.get("after") or {})
                   and (op.get("before") or {}).get("type") != op["after"]["type"]}
        if retyped:
            rebound.update(k for k, tp in state["Timepoints"].items() if token(tp["entity_id"]) in retyped)
        if rebound:
            changed_relations.update(k for k, rel in state["Relationships"].items()
                                     if any(token(tid) in rebound for tid in _rel_tp_ids(rel)))
        for relation_id in changed_relations:
            row = state["Relationships"].get(relation_id)
            if not row:
                continue
            sub_tp_id, obj_tp_id = _rel_tp_ids(row)
            source = state["Timepoints"].get(token(sub_tp_id))
            target = state["Timepoints"].get(token(obj_tp_id))
            if not source or not target:
                errors.append(f"关系 {relation_id} 的端点不存在")
                continue
            source_entity = state["Entities"].get(token(source.get("entity_id")))
            target_entity = state["Entities"].get(token(target.get("entity_id")))
            reason = relation_endpoint_error(
                row.get("relation_type"), (source_entity or {}).get("type"), (target_entity or {}).get("type"),
                same_entity=token(source.get("entity_id")) == token(target.get("entity_id")),
            )
            if reason:
                errors.append(f"关系 {relation_id}：{reason}")
            if row.get("edge_action") not in EDGE_ACTIONS:
                errors.append(f"关系 {relation_id} 的边动作无效")
            if row.get("staff_role") not in {None, *STAFF_ROLES}:
                errors.append(f"关系 {relation_id} 的人员角色无效")
            if row.get("control_mode") not in CONTROL_MODES:
                errors.append(f"关系 {relation_id} 的统属方式无效")
            if row.get("quota_scope") not in QUOTA_SCOPES:
                errors.append(f"关系 {relation_id} 的员额口径无效")
        errors.extend(self._hierarchy_errors(state, changed_relations))
        return errors

    def _collect_ao_orphan_citation_ids(self, connection: sqlite3.Connection) -> set[int]:
        """收集 `data.Citations` 中指向已不存在 `AtomicOperations` 的历史孤儿引文主键集合。"""
        if not self._table_exists(connection, "Citations", "data"):
            return set()
        if not self._table_exists(connection, "AtomicOperations", "data"):
            return {
                int(r[0])
                for r in connection.execute(
                    "SELECT id FROM data.Citations WHERE target_table='AtomicOperations'"
                )
            }
        return {
            int(r[0])
            for r in connection.execute(
                'SELECT c.id FROM data.Citations c WHERE c.target_table=\'AtomicOperations\' '
                'AND NOT EXISTS (SELECT 1 FROM data."AtomicOperations" t WHERE t.id=c.target_id)'
            )
        }

    def _database_checks(self, connection: sqlite3.Connection, realized: list[dict], *, restoring=False) -> None:
        """在正式提交落盘前对 `data` 库执行外键检查、完整性检查、8 表引文孤儿核验、端点校验及 1:1 标准化时间核验。"""
        fk_rows = list(connection.execute("PRAGMA data.foreign_key_check"))
        if fk_rows:
            raise RevisionError(f"外键检查失败：{fk_rows[:3]}", code="FOREIGN_KEY_CHECK_FAILED")
        integrity = connection.execute("PRAGMA data.integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RevisionError(f"数据库完整性检查失败：{integrity}", code="INTEGRITY_CHECK_FAILED")

        if self._table_exists(connection, "Citations", "data"):
            placeholders = ",".join("?" for _ in CITATION_TARGET_TABLES)
            orphan_citations = connection.execute(
                f"SELECT COUNT(*) FROM data.Citations WHERE target_table NOT IN ({placeholders})",
                CITATION_TARGET_TABLES,
            ).fetchone()[0]
            pre_ao_orphan_ids = getattr(self, "_pre_ao_orphan_ids", None)
            for target_table in CITATION_TARGET_TABLES:
                if target_table == "AtomicOperations" and pre_ao_orphan_ids is not None:
                    post_ao_orphans = self._collect_ao_orphan_citation_ids(connection)
                    orphan_citations += len(post_ao_orphans - pre_ao_orphan_ids)
                elif self._table_exists(connection, target_table, "data"):
                    orphan_citations += connection.execute(
                        f'SELECT COUNT(*) FROM data.Citations c WHERE c.target_table=? '
                        f'AND NOT EXISTS (SELECT 1 FROM data."{target_table}" t WHERE t.id=c.target_id)',
                        (target_table,),
                    ).fetchone()[0]
                else:
                    orphan_citations += connection.execute(
                        "SELECT COUNT(*) FROM data.Citations WHERE target_table=?",
                        (target_table,),
                    ).fetchone()[0]
            if orphan_citations:
                raise RevisionError("引用孤儿检查失败", code="ORPHAN_CITATION_CHECK_FAILED")

        changed_relation_ids = [
            int(operation["target_id"])
            for operation in realized
            if operation["target_table"] == "Relationships"
            and operation["action"] != "delete"
        ]
        changed_hierarchy_ids = set()
        for relation_id in changed_relation_ids:
            row = connection.execute(
                """
                SELECT r.relation_type, es.type, eo.type, r.edge_action, es.id, eo.id
                FROM data.Relationships r
                JOIN data.Timepoints s ON s.id=r.subject_tp_id
                JOIN data.Timepoints o ON o.id=r.object_tp_id
                JOIN data.Entities es ON es.id=s.entity_id
                JOIN data.Entities eo ON eo.id=o.entity_id
                WHERE r.id=?
                """,
                (relation_id,),
            ).fetchone()
            if not row:
                raise RevisionError("关系端点不存在", code="INVALID_RELATION_ENDPOINTS")
            reason = relation_endpoint_error(row[0], row[1], row[2], same_entity=row[4] == row[5])
            if reason and not restoring:
                raise RevisionError(reason, code="INVALID_RELATION_ENDPOINTS")
            if row[0] == "上下级机构":
                changed_hierarchy_ids.add(token(relation_id))

        if changed_hierarchy_ids:
            hierarchy_state = {table: {} for table in SUPPORTED_TABLES}
            for table in ("Entities", "Timepoints", "NormalizedTimes", "Relationships"):
                if not self._table_exists(connection, table, "data"):
                    continue
                key_name = ROW_KEYS[table]
                hierarchy_state[table] = {
                    token(row[key_name]): dict(row)
                    for row in connection.execute(f'SELECT * FROM data."{table}"')
                }
            errors = self._hierarchy_errors(hierarchy_state, changed_hierarchy_ids)
            if errors:
                raise RevisionError(errors[0], code="INVALID_HIERARCHY")

        if self._table_exists(connection, "NormalizedTimes", "data"):
            missing_nt = connection.execute(
                """
                SELECT COUNT(*) FROM data.Timepoints t
                LEFT JOIN data.NormalizedTimes n ON n.timepoint_id=t.id
                WHERE n.timepoint_id IS NULL
                """
            ).fetchone()[0]
            orphan_nt = connection.execute(
                """
                SELECT COUNT(*) FROM data.NormalizedTimes n
                LEFT JOIN data.Timepoints t ON t.id=n.timepoint_id
                WHERE t.id IS NULL
                """
            ).fetchone()[0]
            if missing_nt or orphan_nt:
                raise RevisionError("标准化时间与时间点不一致", code="NORMALIZED_TIME_MISMATCH")


class RevisionPreviewMixin:
    """封装草稿指纹生成、预览副本库写出、临时 ID 解析落库与 V2 兼容投影差异补丁预览计算。"""

    def draft_key(self) -> str | None:
        """计算当前生效草稿操作序列（含撤回／重做游标位置）的短指纹；无生效草稿时返回 None。"""
        with self._lock, self._revision_connection() as connection:
            operations = self._draft_operations(connection)
        if not operations:
            return None
        return hashlib.sha256(canonical_json(operations).encode("utf-8")).hexdigest()[:16]

    def write_draft_database(self, target: Path) -> bool:
        """通过在线备份加内存重放，将当前草稿写入目标预览副本库（供沿革图等草稿态读取，绝不修改正式库）。"""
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

    def write_preview_database_with_extra_ops(self, target: Path, extra_operations: list[dict]) -> list[dict]:
        """在只读沙盒副本上重放「当前草稿 + 候选原子操作」，返回新增操作实现结果（绝不修改正式库或草稿表）。"""
        raw_extras = list(extra_operations or [])
        needs_expand = any("before" not in op for op in raw_extras)
        with self._lock, self._revision_connection() as connection:
            existing_ops = list(self._draft_operations(connection))
            if needs_expand:
                sim_state = self._materialize(connection)
                expanded_extras: list[dict] = []
                for req in raw_extras:
                    if "before" in req:
                        expanded_extras.append(req)
                    else:
                        expanded_extras.extend(
                            self._expand_manual_operation(
                                sim_state,
                                "sandbox",
                                req,
                                "sandbox",
                                [],
                                strict_atomic=True,
                                prior_operations=expanded_extras,
                            )
                        )
            else:
                expanded_extras = raw_extras
        combined_ops = existing_ops + expanded_extras
        target = Path(target)
        target.unlink(missing_ok=True)
        with self._entries_connection() as entries, closing(sqlite3.connect(target)) as copy:
            entries.backup(copy)
        if not combined_ops:
            return []
        with closing(sqlite3.connect(":memory:")) as connection:
            connection.row_factory = sqlite3.Row
            connection.execute("ATTACH DATABASE ? AS data", (str(target),))
            connection.execute("BEGIN")
            realized = self._apply_operations(connection, combined_ops)
            connection.commit()
        return realized[len(existing_ops):]

    @staticmethod
    def _build_ao_projection_context(state: dict) -> tuple[dict, dict, dict, dict]:
        ao_list = []
        for ao in state.get("AtomicOperations", {}).values():
            ao_list.append({
                "id": ao.get("id"),
                "eventId": ao.get("event_id"),
                "timepointId": ao.get("timepoint_id"),
                "relationId": ao.get("relation_id"),
                "subtypeCode": ao.get("subtype_code"),
                "subtypeLabel": ao.get("subtype_label"),
                "axis": ao.get("axis"),
                "op": ao.get("op"),
                "edgeKind": ao.get("edge_kind"),
                "sourceIds": _json_load(ao.get("source_ids_json"), []),
                "targetIds": _json_load(ao.get("target_ids_json"), []),
                "payload": _json_load(ao.get("payload_json"), {}),
            })
        aos_by_rel, aos_by_tp, aos_by_ev = index_atomic_operations(ao_list)
        canonical_map = {
            row["id"]: (row.get("canonical_entity_id") if row.get("canonical_entity_id") is not None else row["id"])
            for row in state.get("Entities", {}).values()
            if "id" in row
        }
        return aos_by_rel, aos_by_tp, aos_by_ev, canonical_map

    def _project_timepoint_row(
        self,
        row: dict | None,
        state: dict,
        ctx: tuple[dict, dict, dict, dict] | None = None,
    ) -> dict | None:
        if row is None:
            return None
        _, aos_by_tp, aos_by_ev, canonical_map = ctx or self._build_ao_projection_context(state)
        tp_id = row.get("id")
        ent_id = row.get("entity_id")
        ev_id = row.get("event_id")
        ent = state.get("Entities", {}).get(token(ent_id)) or {}
        nt = state.get("NormalizedTimes", {}).get(token(tp_id))
        raw_time = _tp_raw_time(row)
        summary = _tp_summary(row)
        if nt is None:
            nt = self._normalized_row(tp_id, raw_time)
        ops = match_timepoint_atomic_ops(tp_id, ent_id, ev_id, aos_by_tp, aos_by_ev, canonical_map)
        ev_type, cg, ct, rev = derive_timepoint_classification(ops, row.get("lifecycle_effect"))
        out = dict(row)
        out.update(nt)
        out["raw_time"] = raw_time
        out["time"] = raw_time
        out["summary"] = summary
        out["event"] = summary
        out["prev_id"] = None
        out["succ_id"] = None
        out["attr_category"] = ent.get("inst_category") or ""
        out["attr_officer_type"] = row.get("office_role") or row.get("personnel_track") or ""
        out["attr_grade"] = row.get("grade") or ""
        out["event_type"] = ev_type
        out["change_group"] = cg
        out["change_type"] = ct
        out["change_review_status"] = rev
        return out

    @staticmethod
    def _project_relationship_row(
        row: dict | None,
        state: dict,
        ctx: tuple[dict, dict, dict, dict] | None = None,
    ) -> dict | None:
        if row is None:
            return None
        aos_by_rel, _, aos_by_ev, canonical_map = ctx or RevisionPreviewMixin._build_ao_projection_context(state)
        sub_tp_id, obj_tp_id = _rel_tp_ids(row)
        sub_tp = state.get("Timepoints", {}).get(token(sub_tp_id)) or {}
        obj_tp = state.get("Timepoints", {}).get(token(obj_tp_id)) or {}
        sub_eid = sub_tp.get("entity_id")
        obj_eid = obj_tp.get("entity_id")
        rel_type = row.get("relation_type") or ""
        ops = match_relation_atomic_ops(
            row.get("id"),
            row.get("event_id"),
            rel_type,
            sub_eid,
            obj_eid,
            aos_by_rel,
            aos_by_ev,
            canonical_map,
        )
        r_sub, sub_code, cg, ct, rev = derive_relation_classification(rel_type, ops)
        q_min, q_max, q_text = row.get("quota_min"), row.get("quota_max"), row.get("quota_text")
        staff_quota, quantity_kind = format_v2_quota(q_min, q_max, q_text)
        if staff_quota is None and q_text:
            staff_quota = q_text
        elif q_min is not None and q_max is not None and q_min != q_max and q_text:
            staff_quota = q_text
        out = dict(row)
        out["subject_tp_id"] = sub_tp_id
        out["object_tp_id"] = obj_tp_id
        out["subject_id"] = sub_tp_id
        out["object_id"] = obj_tp_id
        out["staff_quota"] = staff_quota
        out["quantity_kind"] = quantity_kind
        out["staff_type"] = row.get("staff_role")
        out["relation_subtype"] = r_sub
        out["subtype_code"] = sub_code
        out["change_group"] = cg
        out["change_type"] = ct
        out["change_review_status"] = rev
        return out

    def _project_preview_tables(self, state: dict) -> dict[str, dict[str, dict]]:
        ctx = self._build_ao_projection_context(state)
        projected: dict[str, dict[str, dict]] = {}
        for table, _ in PREVIEW_PATCH_TABLES:
            if table == "Timepoints":
                projected[table] = {
                    k: self._project_timepoint_row(r, state, ctx)
                    for k, r in state[table].items()
                }
            elif table == "Relationships":
                projected[table] = {
                    k: self._project_relationship_row(r, state, ctx)
                    for k, r in state[table].items()
                }
            else:
                projected[table] = {k: dict(r) for k, r in state[table].items()}
        return projected

    def _collect_affected_scope(
        self,
        state: dict,
        patch: dict,
        operations: list[dict],
    ) -> tuple[list, list[int]]:
        """汇总当前草稿变更波及的实体 ID 列表（含 `tmp:*` 临时实体）与涉及的公元年份列表。"""
        affected_entities = set()
        affected_years = set()
        for row in patch["entities"]["upsert"]:
            affected_entities.add(row.get("id"))
        for row in patch["timepoints"]["upsert"]:
            affected_entities.add(row.get("entity_id"))
            for key in ("year_start", "year_end"):
                if isinstance(row.get(key), int):
                    affected_years.add(row[key])
        for operation in operations:
            if operation["target_table"] == "Entities":
                for row in (operation.get("before"), operation.get("after")):
                    if row and row.get("id") is not None:
                        affected_entities.add(row["id"])
            elif operation["target_table"] == "Timepoints":
                for row in (operation.get("before"), operation.get("after")):
                    if not row:
                        continue
                    affected_entities.add(row.get("entity_id"))
                    normalized_row = self._normalized_row(0, _tp_raw_time(row))
                    for key in ("year_start", "year_end"):
                        if isinstance(normalized_row.get(key), int):
                            affected_years.add(normalized_row[key])
            elif operation["target_table"] == "AtomicOperations":
                for row in (operation.get("before"), operation.get("after")):
                    if row:
                        affected_entities.update(ao_participant_entity_ids(row))
        all_timepoints = state["Timepoints"]
        relation_rows = list(patch["relationships"]["upsert"])
        for operation in operations:
            if operation["target_table"] == "Relationships":
                for row in (operation.get("before"), operation.get("after")):
                    if row:
                        relation_rows.append(row)
        for row in relation_rows:
            sub_tp_id, obj_tp_id = _rel_tp_ids(row)
            for pt_id in (sub_tp_id, obj_tp_id):
                point = all_timepoints.get(token(pt_id))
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
        """计算当前生效草稿相对于正式结果库的增量补丁、字段级差异列表、受影响实体与年份集合及校验结果。"""
        with self._lock, self._revision_connection() as connection:
            operations = self._draft_operations(connection)
            if not operations:
                return {
                    "relationshipCitations": {},
                    "relationshipSources": {},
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
            base_state = self._materialize(connection, [])
            state = self._materialize(connection, operations)
            errors = self._validate_changed_state(state, operations)

            projected_base = self._project_preview_tables(base_state)
            projected_final = self._project_preview_tables(state)
            manual_touched: dict[str, set[str]] = {table: set() for table, _ in PREVIEW_PATCH_TABLES}
            for op in operations:
                if not op["automatic"] and op["action"] != "delete" and op["target_table"] in manual_touched:
                    manual_touched[op["target_table"]].add(token(op["target_id"]))

            patch = {}
            for table, public_name in PREVIEW_PATCH_TABLES:
                base_rows = projected_base[table]
                final_rows = projected_final[table]
                upsert = [
                    row
                    for key, row in final_rows.items()
                    if base_rows.get(key) != row or key in manual_touched[table]
                ]
                deleted = [
                    base_rows[key][ROW_KEYS[table]]
                    for key in base_rows.keys() - final_rows.keys()
                ]
                patch[public_name] = {"upsert": upsert, "delete": deleted}

            # 按组顺序回放快照，将同组内联动的 AtomicOperations / NormalizedTimes 投影回 Timepoints / Relationships 的差异项，
            # 不修改 SQLite DraftOperations 原生列存储。
            ops_by_group: dict[str, list[dict]] = {}
            for op in operations:
                ops_by_group.setdefault(op["group_id"], []).append(op)

            running_state = {
                tbl: {k: dict(r) for k, r in rows.items()}
                for tbl, rows in base_state.items()
            }
            differences = []
            for group in ops_by_group.values():
                # 只有时间点、关系的差异需要投影。其余组仍须回放，后续组依赖这些修改。
                needs_projection = any(op["target_table"] in ("Timepoints", "Relationships") for op in group)
                pre_ctx = self._build_ao_projection_context(running_state) if needs_projection else None
                pre_snapshot = {
                    table: {k: dict(r) for k, r in running_state[table].items()}
                    for table in ("Entities", "Timepoints", "NormalizedTimes", "Relationships", "AtomicOperations")
                } if needs_projection else {}
                for op in group:
                    tbl_state = running_state[op["target_table"]]
                    key = token(op["target_id"])
                    if op["action"] == "delete":
                        tbl_state.pop(key, None)
                    elif op["action"] == "update":
                        cur = tbl_state.get(key)
                        if cur is not None:
                            tbl_state[key] = self._rebase_update(cur, op)
                    else:
                        tbl_state[key] = dict(op["after"])
                post_ctx = self._build_ao_projection_context(running_state) if needs_projection else None
                for op in group:
                    tbl = op["target_table"]
                    key = token(op["target_id"])
                    before_out = op["before"]
                    after_out = op["after"]
                    if tbl == "Timepoints":
                        before_raw = pre_snapshot["Timepoints"].get(key) or op["before"]
                        after_raw = running_state["Timepoints"].get(key) if op["action"] != "delete" else None
                        before_out = self._project_timepoint_row(before_raw, pre_snapshot, pre_ctx) if before_raw else None
                        after_out = self._project_timepoint_row(after_raw, running_state, post_ctx) if after_raw else None
                    elif tbl == "Relationships":
                        before_raw = pre_snapshot["Relationships"].get(key) or op["before"]
                        after_raw = running_state["Relationships"].get(key) if op["action"] != "delete" else None
                        before_out = self._project_relationship_row(before_raw, pre_snapshot, pre_ctx) if before_raw else None
                        after_out = self._project_relationship_row(after_raw, running_state, post_ctx) if after_raw else None
                    differences.append({
                        "group_id": op["group_id"],
                        "action": op["action"],
                        "target_table": tbl,
                        "target_id": op["target_id"],
                        "before": before_out,
                        "after": after_out,
                        "automatic": op["automatic"],
                    })

            affected_entity_ids, affected_years = self._collect_affected_scope(state, patch, operations)
            return {
                **build_preview_relationship_evidence(
                    state, operations, dict_db=self.dict_db, dict_table=self.dict_table
                ),
                "patch": patch,
                "differences": differences,
                "affected_entity_ids": affected_entity_ids,
                "affected_years": affected_years,
                "validation": {"valid": not errors, "errors": errors},
                "state": self.state(),
            }

    @staticmethod
    def _resolve_temp(value: Any, temp_ids: dict[str, int]) -> Any:
        """将可能是 `'tmp:*'` 的草稿临时 ID 解析为已分配的真实数据库整数主键。"""
        if is_temp(value):
            if value not in temp_ids:
                raise RevisionError(f"临时 ID 尚未解析：{value}", code="UNRESOLVED_TEMP_ID")
            return temp_ids[value]
        return value

    def _resolve_json_column(self, key: str, value: Any, temp_ids: dict[str, int]) -> Any:
        if value is None:
            return None
        if isinstance(value, list):
            items = value
        elif isinstance(value, str):
            try:
                decoded = json.loads(value)
            except (TypeError, ValueError, json.JSONDecodeError):
                return value
            if not isinstance(decoded, list):
                return value
            items = decoded
        else:
            return value
        resolved_items = []
        for item in items:
            if key == "participants_json" and isinstance(item, dict):
                copied = dict(item)
                if "entity_id" in copied and copied["entity_id"] is not None:
                    copied["entity_id"] = self._resolve_temp(copied["entity_id"], temp_ids)
                resolved_items.append(copied)
            else:
                resolved_items.append(self._resolve_temp(item, temp_ids) if item is not None else None)
        return json.dumps(resolved_items, ensure_ascii=False)

    def _resolve_row(self, row: dict | None, temp_ids: dict[str, int]) -> dict | None:
        """将记录字典中标量主键／外键及 JSON 参与者数组内的草稿临时 ID 替换为真实整数 ID。"""
        if row is None:
            return None
        result = {}
        for key, value in row.items():
            if key in TEMP_ID_REF_COLUMNS:
                result[key] = self._resolve_temp(value, temp_ids) if value is not None else None
            elif key in TEMP_ID_JSON_COLUMNS:
                result[key] = self._resolve_json_column(key, value, temp_ids)
            else:
                result[key] = value
        return result

    def _apply_operations(
        self,
        connection: sqlite3.Connection,
        operations: list[dict],
    ) -> list[dict]:
        """在已附加为 `data` schema 的目标数据库事务中顺序执行原子操作列表，分配真实自增 ID 并比对基线行快照。"""
        temp_ids: dict[str, int] = {}
        realized = []
        for operation in operations:
            table = operation["target_table"]
            key_name = ROW_KEYS[table]
            target_id = operation["target_id"]
            recorded_before = self._resolve_row(operation["before"], temp_ids)

            self_canon_on_insert = False
            if operation["action"] == "insert" and is_temp(target_id) and target_id not in temp_ids:
                unresolved_after = dict(operation["after"] or {})
                unresolved_after.pop(key_name, None)
                if table == "Entities" and unresolved_after.get("canonical_entity_id") in (None, target_id):
                    self_canon_on_insert = True
                    unresolved_after["canonical_entity_id"] = None
                after = self._resolve_row(unresolved_after, temp_ids)
            else:
                after = self._resolve_row(operation["after"], temp_ids)

            current = None
            if operation["action"] in {"update", "delete"}:
                resolved_id = self._resolve_temp(target_id, temp_ids)
                current_row = connection.execute(
                    f'SELECT * FROM data."{table}" WHERE "{key_name}"=?', (resolved_id,)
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
                if table == "Entities" and not preserve_id and insert_row.get("canonical_entity_id") is None:
                    self_canon_on_insert = True
                columns = [
                    column for column in self._columns(connection, table, "data")
                    if column in insert_row
                ]
                placeholders = ",".join("?" for _ in columns)
                quoted_cols = ",".join(f'"{column}"' for column in columns)
                cursor = connection.execute(
                    f'INSERT INTO data."{table}" ({quoted_cols}) VALUES ({placeholders})',
                    [insert_row[column] for column in columns],
                )
                actual_id = insert_row.get(key_name) if preserve_id else cursor.lastrowid
                if is_temp(target_id) and target_id not in temp_ids:
                    temp_ids[target_id] = actual_id
                if table == "Entities" and self_canon_on_insert and "canonical_entity_id" in self._columns(connection, "Entities", "data"):
                    connection.execute(
                        'UPDATE data."Entities" SET canonical_entity_id=? WHERE id=?',
                        (actual_id, actual_id),
                    )
                    after = dict(after or {})
                    after["canonical_entity_id"] = actual_id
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
    """将按逆序排列的 `RevisionOperations` 行转换为交换了 `before`/`after` 的反向回退操作字典列表。"""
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
                self._pre_ao_orphan_ids = self._collect_ao_orphan_citation_ids(connection)
                try:
                    realized = self._apply_operations(connection, inverse)
                    self._database_checks(connection, realized, restoring=True)
                finally:
                    self._pre_ao_orphan_ids = None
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
        operations = self._restore_operations(target_hash)
        return {
            "target_hash": target_hash,
            "operation_count": len(operations),
            "operations": operations,
        }

    def restore(self, target_hash: str, summary: str | None = None) -> dict:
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
    """封装草稿状态物化、更新变基、原生 V2 变更展开、多边算子剥离同步以及实体删除与合并级联。"""

    def _materialize(
        self,
        draft_connection: sqlite3.Connection,
        operations: list[dict] | None = None,
    ) -> dict:
        """将正式结果库受支持表加载至内存并顺序重放草稿操作，生成一致的内存态快照。"""
        state = {table: {} for table in SUPPORTED_TABLES}
        with self._entries_connection() as entries:
            for table in SUPPORTED_TABLES:
                if not self._table_exists(entries, table):
                    continue
                key_name = ROW_KEYS[table]
                for row in entries.execute(f'SELECT * FROM "{table}"'):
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

    def _rebase_update(self, current: dict, operation: dict) -> dict:
        """仅将单条更新操作实际改动的字段增量重放到当前内存行上。"""
        before = operation.get("before") or {}
        after = operation.get("after") or {}
        result = dict(current)
        key_name = ROW_KEYS[operation["target_table"]]
        missing = object()
        for field in set(before) | set(after):
            if field == key_name:
                continue
            if before.get(field, missing) == after.get(field, missing):
                continue
            if field in after:
                result[field] = after[field]
            else:
                result.pop(field, None)
        return result

    def _ensure_editable(self, table: str, action: str, after: dict | None) -> None:
        """校验目标表、动作类型及提交字段是否落在当前人工修订允许的白名单边界内。"""
        if table not in EDITABLE_FIELDS:
            raise RevisionError("仅支持校订实体、时间点、关系与引文表", code="TABLE_NOT_EDITABLE")
        if table == "Citations":
            if action not in {"insert", "update", "delete"}:
                raise RevisionError("引文操作类型必须是 insert、update 或 delete", code="INVALID_ACTION")
            if action == "delete":
                return
            if not isinstance(after, dict) or not after:
                raise RevisionError("新增或修改引文缺少 after 字段", code="MISSING_AFTER")
            invalid = set(after) - EDITABLE_FIELDS["Citations"]
            if invalid:
                raise RevisionError(
                    f"引文不可直接修改字段：{', '.join(sorted(invalid))}",
                    code="FIELD_NOT_EDITABLE",
                )
            if action == "insert":
                if after.get("target_table") not in ATOMIC_CITATION_TARGET_TABLES:
                    raise RevisionError(
                        f"新增引文的 target_table 必须是 {', '.join(ATOMIC_CITATION_TARGET_TABLES)}",
                        code="INVALID_CITATION_TARGET",
                    )
                if after.get("target_id") in (None, ""):
                    raise RevisionError("新增引文必须提供 target_id", code="INVALID_CITATION_TARGET")
                if not str(after.get("citation") or "").strip() and not str(after.get("quotation") or "").strip():
                    raise RevisionError("新增引文的 citation 与 quotation 至少有一项非空", code="MISSING_CITATION_CONTENT")
            elif "target_table" in after and after.get("target_table") not in CITATION_TARGET_TABLES:
                raise RevisionError("修改引文的 target_table 非法", code="INVALID_CITATION_TARGET")
            return
        if table == "Entities":
            if action == "insert":
                if not isinstance(after, dict):
                    raise RevisionError("新增实体缺少 after 字段", code="MISSING_AFTER")
                if not str(after.get("title") or "").strip():
                    raise RevisionError("新增实体必须填写名称", code="MISSING_TITLE")
                if after.get("type") not in INSERTABLE_ENTITY_TYPES:
                    raise RevisionError(
                        f"目前只能新增{'、'.join(INSERTABLE_ENTITY_TYPES)}实体",
                        code="ENTITY_TYPE_NOT_INSERTABLE",
                    )
                invalid = set(after) - INSERTABLE_ENTITY_FIELDS
                if invalid:
                    raise RevisionError(
                        f"新增实体不可填写字段：{', '.join(sorted(invalid))}",
                        code="FIELD_NOT_EDITABLE",
                    )
                if after.get("inst_category") not in (None, "") and after.get("inst_category") not in INST_CATEGORIES:
                    raise RevisionError(
                        "无效的机构层级类别（仅允许：内廷机构、中央机构、路级机构、州县机构、军队机构，或留空 null）",
                        code="INVALID_INST_CATEGORY",
                    )
                return
            if action == "update":
                if not isinstance(after, dict) or not after:
                    raise RevisionError("修改实体缺少 after 字段", code="MISSING_AFTER")
                invalid = set(after) - EDITABLE_FIELDS["Entities"]
                if invalid:
                    raise RevisionError(
                        f"实体不可直接修改字段：{', '.join(sorted(invalid))}",
                        code="FIELD_NOT_EDITABLE",
                    )
                if "title" in after and not str(after.get("title") or "").strip():
                    raise RevisionError("实体名称不能为空", code="MISSING_TITLE")
                if after.get("inst_category") not in (None, "") and after.get("inst_category") not in INST_CATEGORIES:
                    raise RevisionError(
                        "无效的机构层级类别（仅允许：内廷机构、中央机构、路级机构、州县机构、军队机构，或留空 null）",
                        code="INVALID_INST_CATEGORY",
                    )
                if "canonical_entity_id" in after and after.get("canonical_entity_id") in (None, ""):
                    raise RevisionError("canonical_entity_id 不能为空", code="INVALID_ENTITY")
                return
            if action == "split":
                if not isinstance(after, dict):
                    raise RevisionError("拆分实体缺少 after 字段", code="MISSING_AFTER")
                if not str(after.get("new_title") or "").strip():
                    raise RevisionError("拆分实体必须提供新实体名称 new_title", code="MISSING_TITLE")
                tp_ids = after.get("timepoint_ids")
                if not isinstance(tp_ids, list) or not tp_ids:
                    raise RevisionError("拆分实体必须指定至少一个待迁移的 timepoint_ids", code="INVALID_SPLIT")
                if after.get("new_inst_category") not in (None, "") and after.get("new_inst_category") not in INST_CATEGORIES:
                    raise RevisionError("无效的机构层级类别", code="INVALID_INST_CATEGORY")
                if "source_new_title" in after and after.get("source_new_title") is not None and not str(after.get("source_new_title")).strip():
                    raise RevisionError("原实体新名称不能为空", code="MISSING_TITLE")
                return
            if action == "delete":
                return
            if action != "merge":
                raise RevisionError("实体只支持修改、拆分、合并、删除与新增官职、机构", code="INVALID_ACTION")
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
                    f"不可直接修改字段：{', '.join(sorted(invalid))}",
                    code="FIELD_NOT_EDITABLE",
                )

    def _new_operation(
        self,
        state: dict,
        *,
        group_id: str,
        action: str,
        table: str,
        target_id: Any,
        after: dict | None,
        automatic: bool,
        reason: str,
    ) -> dict:
        """在内存状态字典上校验并应用单条增删改操作，同时生成带完整前后快照的草稿操作记录。"""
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

    def _normalized_row(self, timepoint_id: Any, raw_time: str) -> dict:
        """严格生成 V2 `NormalizedTimes` 的 12 列记录（结合 `self.normalizer` 与 `schema_v2.normalize_v2_time` 兜底）。"""
        raw = raw_time or ""
        payload = dict(self.normalizer(raw) or {})
        time_type = payload.get("time_type")
        if time_type not in NORMALIZED_TIME_TYPES or time_type == "unresolved" or raw.strip() in UNDATED_RAW_TIMES:
            v2_norm = normalize_v2_time(raw)
            if time_type not in NORMALIZED_TIME_TYPES or v2_norm.time_type != "unresolved":
                payload = {
                    "time_type": v2_norm.time_type,
                    "year_start": v2_norm.year_start,
                    "year_end": v2_norm.year_end,
                    "month": v2_norm.month,
                    "day": v2_norm.day,
                    "is_leap_month": int(bool(v2_norm.is_leap_month)),
                    "end_month": v2_norm.end_month,
                    "end_day": v2_norm.end_day,
                    "end_is_leap_month": int(bool(v2_norm.end_is_leap_month)),
                    "sort_order": v2_norm.sort_order,
                    "parse_note": v2_norm.parse_note,
                }
        return {
            "timepoint_id": timepoint_id,
            "time_type": payload.get("time_type") if payload.get("time_type") in NORMALIZED_TIME_TYPES else "unresolved",
            "year_start": payload.get("year_start"),
            "year_end": payload.get("year_end"),
            "month": payload.get("month"),
            "day": payload.get("day"),
            "is_leap_month": int(bool(payload.get("is_leap_month") or 0)),
            "end_month": payload.get("end_month"),
            "end_day": payload.get("end_day"),
            "end_is_leap_month": int(bool(payload.get("end_is_leap_month") or 0)),
            "sort_order": payload.get("sort_order"),
            "parse_note": payload.get("parse_note"),
        }

    @staticmethod
    def _infer_dict_entry_id(state: dict, target_table: str, target_id: Any) -> int:
        """推断新增 `Citations.dict_entry_id`：优先继承目标记录或所属实体既有引用／词条号，否则兜底为 `0`。"""
        fallback_zero = False
        for c in state.get("Citations", {}).values():
            if c.get("target_table") == target_table and token(c.get("target_id")) == token(target_id):
                did = c.get("dict_entry_id")
                if isinstance(did, int):
                    if did > 0:
                        return did
                    fallback_zero = True

        owner_eids: list[Any] = []
        if target_table == "Entities":
            owner_eids.append(target_id)
        elif target_table == "Timepoints":
            tp = state.get("Timepoints", {}).get(token(target_id)) or {}
            if tp.get("entity_id") is not None:
                owner_eids.append(tp["entity_id"])
        elif target_table == "Relationships":
            rel = state.get("Relationships", {}).get(token(target_id)) or {}
            sub_tp_id, obj_tp_id = _rel_tp_ids(rel)
            for pt_id in (sub_tp_id, obj_tp_id):
                tp = state.get("Timepoints", {}).get(token(pt_id)) or {}
                if tp.get("entity_id") is not None:
                    owner_eids.append(tp["entity_id"])
        elif target_table in ("EntityAliases", "DutyAssignments"):
            row = state.get(target_table, {}).get(token(target_id)) or {}
            if row.get("entity_id") is not None:
                owner_eids.append(row["entity_id"])

        for eid in owner_eids:
            ent = state.get("Entities", {}).get(token(eid)) or {}
            src_eid = ent.get("source_entry_id")
            if isinstance(src_eid, int) and src_eid > 0:
                return src_eid
            for c in state.get("Citations", {}).values():
                if c.get("target_table") == "Entities" and token(c.get("target_id")) == token(eid):
                    did = c.get("dict_entry_id")
                    if isinstance(did, int) and did > 0:
                        return did
            tp_keys = {
                token(tp["id"])
                for tp in state.get("Timepoints", {}).values()
                if token(tp.get("entity_id")) == token(eid)
            }
            for c in state.get("Citations", {}).values():
                if c.get("target_table") == "Timepoints" and token(c.get("target_id")) in tp_keys:
                    did = c.get("dict_entry_id")
                    if isinstance(did, int) and did > 0:
                        return did
        return 0 if fallback_zero else 0

    @staticmethod
    def _entity_title(state: dict, entity_id: Any) -> str:
        ent = state.get("Entities", {}).get(token(entity_id)) or {}
        return str(ent.get("title") or "")

    @staticmethod
    def _canonical_map(state: dict) -> dict[Any, Any]:
        return {
            row["id"]: (row.get("canonical_entity_id") if row.get("canonical_entity_id") is not None else row["id"])
            for row in state.get("Entities", {}).values()
            if "id" in row
        }

    def _find_covering_relation_aos(
        self,
        state: dict,
        rel_id: Any,
        event_id: Any,
        relation_type: str,
        sub_eid: Any,
        obj_eid: Any,
    ) -> list[dict]:
        """查找内存态中覆盖指定关系边 `(sub_eid -> obj_eid)` 的全部 `AtomicOperations` 行。"""
        canon = self._canonical_map(state)
        s_set = {sub_eid, canon.get(sub_eid, sub_eid)}
        o_set = {obj_eid, canon.get(obj_eid, obj_eid)}
        expected_eks = EXPECTED_EDGE_KINDS.get(relation_type, ())
        matched: list[dict] = []
        seen: set[str] = set()
        for key, ao in state["AtomicOperations"].items():
            if ao.get("relation_id") is not None and token(ao["relation_id"]) == token(rel_id):
                matched.append(ao)
                seen.add(key)
        if event_id is not None and expected_eks:
            for key, ao in state["AtomicOperations"].items():
                if key in seen:
                    continue
                if token(ao.get("event_id")) != token(event_id):
                    continue
                if ao.get("edge_kind") not in expected_eks:
                    continue
                srcs = _json_load(ao.get("source_ids_json"), [])
                tgts = _json_load(ao.get("target_ids_json"), [])
                srcs_c = set(srcs) | {canon.get(x, x) for x in srcs}
                tgts_c = set(tgts) | {canon.get(x, x) for x in tgts}
                if relation_type == "前后演变":
                    if (s_set & srcs_c) and (o_set & tgts_c):
                        matched.append(ao)
                        seen.add(key)
                else:
                    if ((s_set & srcs_c) and (o_set & tgts_c)) or ((o_set & srcs_c) and (s_set & tgts_c)):
                        matched.append(ao)
                        seen.add(key)
        return matched

    @staticmethod
    def _ao_directed_pairs(ao: dict) -> list[tuple[Any, Any]]:
        srcs = _json_load(ao.get("source_ids_json"), [])
        tgts = _json_load(ao.get("target_ids_json"), [])
        return [(s, t) for s in srcs for t in tgts if token(s) != token(t)]

    def _find_surviving_sibling_relation(
        self,
        state: dict,
        *,
        exclude_rel_ids: set[str],
        event_id: Any,
        edge_kind: str | None,
        remaining_pairs: list[tuple[Any, Any]],
    ) -> dict | None:
        if event_id is None or not remaining_pairs:
            return None
        canon = self._canonical_map(state)
        pair_tokens = {
            (token(s), token(t)) for s, t in remaining_pairs
        } | {
            (token(canon.get(s, s)), token(canon.get(t, t))) for s, t in remaining_pairs
        }
        for key, rel in state["Relationships"].items():
            if key in exclude_rel_ids:
                continue
            if token(rel.get("event_id")) != token(event_id):
                continue
            rtype = rel.get("relation_type") or ""
            if edge_kind and edge_kind not in EXPECTED_EDGE_KINDS.get(rtype, ()):
                continue
            stp_id, otp_id = _rel_tp_ids(rel)
            stp = state["Timepoints"].get(token(stp_id)) or {}
            otp = state["Timepoints"].get(token(otp_id)) or {}
            se, oe = stp.get("entity_id"), otp.get("entity_id")
            if (token(se), token(oe)) in pair_tokens:
                return rel
            if rtype != "前后演变" and (token(oe), token(se)) in pair_tokens:
                return rel
        return None

    def _detach_pair_from_multi_edge_ao(
        self,
        state: dict,
        *,
        ao: dict,
        rel_id: Any,
        relation_type: str,
        old_s_eid: Any,
        old_o_eid: Any,
        exclude_tp_ids: set[str] | None = None,
        group_id: str,
        reason: str,
    ) -> dict:
        """从覆盖多条有向边的 `AtomicOperations` 中无损剥离 `(old_s_eid, old_o_eid)` 并重绑存活兄弟边。"""
        canon = self._canonical_map(state)
        s_match = {token(old_s_eid), token(canon.get(old_s_eid, old_s_eid))}
        o_match = {token(old_o_eid), token(canon.get(old_o_eid, old_o_eid))}

        srcs = _json_load(ao.get("source_ids_json"), [])
        tgts = _json_load(ao.get("target_ids_json"), [])
        pairs = self._ao_directed_pairs(ao)

        def is_detached_pair(s: Any, t: Any) -> bool:
            if token(s) in s_match and token(t) in o_match:
                return True
            if relation_type != "前后演变" and token(s) in o_match and token(t) in s_match:
                return True
            return False

        rem_pairs = [(s, t) for s, t in pairs if not is_detached_pair(s, t)]
        rem_s_set = {token(s) for s, _ in rem_pairs}
        rem_t_set = {token(t) for _, t in rem_pairs}
        orig_t_set = {token(t) for t in tgts}
        self_survive = {token(s) for s in srcs if token(s) in orig_t_set and token(s) in rem_s_set}

        new_srcs = [s for s in srcs if token(s) in rem_s_set]
        new_tgts = [t for t in tgts if token(t) in rem_t_set or token(t) in self_survive]

        payload = dict(_json_load(ao.get("payload_json"), {}))
        if "targets" in payload and isinstance(payload["targets"], list):
            payload["targets"] = [self._entity_title(state, tid) for tid in new_tgts]
        if "sources" in payload and isinstance(payload["sources"], list):
            payload["sources"] = [self._entity_title(state, sid) for sid in new_srcs]
        if len(new_srcs) == 1 and "source" in payload:
            payload["source"] = self._entity_title(state, new_srcs[0])
        if len(new_tgts) == 1 and "target" in payload:
            payload["target"] = self._entity_title(state, new_tgts[0])

        sibling = self._find_surviving_sibling_relation(
            state,
            exclude_rel_ids={token(rel_id)},
            event_id=ao.get("event_id"),
            edge_kind=ao.get("edge_kind"),
            remaining_pairs=rem_pairs,
        )
        new_rel_id = ao.get("relation_id")
        if new_rel_id is not None and token(new_rel_id) == token(rel_id):
            new_rel_id = sibling["id"] if sibling is not None else None

        new_tp_id = ao.get("timepoint_id")
        excluded_tps = exclude_tp_ids or set()
        if new_tp_id is not None and token(new_tp_id) in excluded_tps:
            if sibling is not None:
                sib_s, sib_o = _rel_tp_ids(sibling)
                new_tp_id = sib_s if _is_split_op(ao) else sib_o
            else:
                new_tp_id = None

        ao_after = {
            "relation_id": new_rel_id,
            "timepoint_id": new_tp_id,
            "source_ids_json": json.dumps(new_srcs, ensure_ascii=False),
            "target_ids_json": json.dumps(new_tgts, ensure_ascii=False),
            "payload_json": json.dumps(payload, ensure_ascii=False),
        }
        return self._new_operation(
            state,
            group_id=group_id,
            action="update",
            table="AtomicOperations",
            target_id=ao["id"],
            after=ao_after,
            automatic=True,
            reason=reason,
        )

    def _delete_atomic_op_with_citations(
        self,
        state: dict,
        *,
        ao_id: Any,
        group_id: str,
        reason: str,
    ) -> list[dict]:
        ops = []
        for c in list(state["Citations"].values()):
            if c.get("target_table") == "AtomicOperations" and token(c.get("target_id")) == token(ao_id):
                ops.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="Citations",
                    target_id=c["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))
        ops.append(self._new_operation(
            state,
            group_id=group_id,
            action="delete",
            table="AtomicOperations",
            target_id=ao_id,
            after=None,
            automatic=True,
            reason=reason,
        ))
        return ops

    def _build_atomic_op_row(
        self,
        state: dict,
        *,
        spec: dict[str, Any],
        event_id: Any,
        timepoint_id: Any,
        relation_id: Any,
        source_ids: list[Any],
        target_ids: list[Any],
        review_status: str | None,
    ) -> dict[str, Any]:
        reason = atomic_spec_error(spec["axis"], spec["op"], spec["subtype_code"])
        if reason:
            raise RevisionError(reason, code="INVALID_ATOMIC_SPEC")
        payload: dict[str, Any] = {"op": spec["op"], **spec.get("extra", {})}
        if spec["op"] == "Add" and target_ids:
            payload["target"] = self._entity_title(state, target_ids[0])
        elif spec["op"] == "Remove" and source_ids:
            payload["target"] = self._entity_title(state, source_ids[0])
        elif _is_split_op(spec):
            if source_ids:
                payload["source"] = self._entity_title(state, source_ids[0])
            payload["targets"] = [self._entity_title(state, tid) for tid in target_ids]
        elif _is_merge_op(spec):
            payload["sources"] = [self._entity_title(state, sid) for sid in source_ids]
            if target_ids:
                payload["target"] = self._entity_title(state, target_ids[0])
        elif spec["op"] == "Transform":
            if source_ids:
                payload["source"] = self._entity_title(state, source_ids[0])
            if target_ids:
                payload["target"] = self._entity_title(state, target_ids[0])
        elif spec["op"] in ("Attach", "Detach"):
            if source_ids:
                payload["parent"] = self._entity_title(state, source_ids[0])
            if target_ids:
                payload["child"] = self._entity_title(state, target_ids[0])
        elif spec["op"] in ("Assign", "Revoke") and spec["edge_kind"] == "E_S":
            if source_ids:
                payload["inst"] = self._entity_title(state, source_ids[0])
            if target_ids:
                payload["office"] = self._entity_title(state, target_ids[0])
        elif spec["op"] in ("Assign", "Revoke") and spec["edge_kind"] == "E_D":
            if source_ids:
                payload["holder"] = self._entity_title(state, source_ids[0])
        elif _is_reweight_op(spec):
            if source_ids:
                payload["inst"] = self._entity_title(state, source_ids[0])
            if target_ids:
                payload["office"] = self._entity_title(state, target_ids[0])
        elif _is_retype_op(spec) and target_ids:
            payload["target"] = self._entity_title(state, target_ids[0])
        elif spec["op"] == "UpdateAttr":
            if source_ids:
                payload["source"] = self._entity_title(state, source_ids[0])
            if target_ids:
                payload["target"] = self._entity_title(state, target_ids[0])

        payload["axis"] = spec["axis"]
        payload["edge_kind"] = spec["edge_kind"]
        payload["subtype_code"] = spec["subtype_code"]
        payload["subtype_label"] = spec["subtype_label"]
        if review_status:
            payload["review_status"] = review_status
        return {
            "event_id": event_id,
            "timepoint_id": timepoint_id,
            "relation_id": relation_id,
            "axis": spec["axis"],
            "op": spec["op"],
            "edge_kind": spec["edge_kind"],
            "subtype_code": spec["subtype_code"],
            "subtype_label": spec["subtype_label"],
            "source_ids_json": json.dumps(source_ids, ensure_ascii=False),
            "target_ids_json": json.dumps(target_ids, ensure_ascii=False),
            "payload_json": json.dumps(payload, ensure_ascii=False),
        }

    def _create_auto_event(
        self,
        state: dict,
        *,
        raw_time: str,
        summary: str,
        participant_eids: list[Any],
        group_id: str,
        reason: str,
    ) -> tuple[str, dict]:
        ev_id = f"tmp:{uuid.uuid4().hex}"
        participants = []
        seen = set()
        for eid in participant_eids:
            if eid is None or token(eid) in seen:
                continue
            seen.add(token(eid))
            participants.append({
                "entity_id": eid,
                "title": self._entity_title(state, eid),
                "role": "participant",
            })
        ev_after = {
            "raw_time": (raw_time or "原文未载").strip() or "原文未载",
            "summary": (summary or "人工校订事件").strip() or "人工校订事件",
            "participants_json": json.dumps(participants, ensure_ascii=False),
        }
        op = self._new_operation(
            state,
            group_id=group_id,
            action="insert",
            table="Events",
            target_id=ev_id,
            after=ev_after,
            automatic=True,
            reason=reason,
        )
        return ev_id, op

    @staticmethod
    def _derive_relationship_edge_action(
        relation_type: str,
        explicit_action: str | None,
        current_action: str | None,
        specs: list[dict[str, Any]],
        change_cleared_or_nonchange: bool,
    ) -> str:
        if explicit_action:
            if explicit_action not in EDGE_ACTIONS:
                raise RevisionError(f"无效的边动作：{explicit_action}", code="INVALID_EDGE_ACTION")
            return explicit_action
        if relation_type == "前后演变":
            return "evolve"
        if relation_type in ("上下级机构", "官职上下级", "兼管"):
            if specs:
                first_op = specs[0]["op"]
                if first_op == "Detach":
                    return "detach"
                if first_op == "Attach":
                    return "attach"
            if change_cleared_or_nonchange and relation_type == "兼管":
                return "attest"
            if current_action in EDGE_ACTIONS:
                return current_action
            return "attach" if relation_type == "上下级机构" else "attest"
        if relation_type in ("编制隶属", "官职兼任"):
            if specs:
                first_op = specs[0]["op"]
                if first_op == "Revoke":
                    return "revoke"
                if first_op == "Assign":
                    return "assign"
            if current_action in EDGE_ACTIONS:
                return current_action
            return "assign"
        return current_action if current_action in EDGE_ACTIONS else "attest"

    def _extract_timepoint_v2_and_specs(
        self,
        state: dict,
        after_input: dict,
        *,
        entity_id: Any,
        current: dict | None,
    ) -> tuple[dict, str | None, bool, list[dict[str, Any]] | None, str | None]:
        """将前端／旧字段时间点输入转换为纯净 V2 列及可选分类算子规格。

        Returns:
            `(v2_tp_fields, valid_inst_category_to_sync, has_class_edit, atomic_specs_or_none, review_status)`
        """
        working = dict(after_input)
        proj_current = self._project_timepoint_row(current, state) if current else None

        if "event_type" in working and working["event_type"] not in EVENT_TYPES:
            raise RevisionError(f"时间点的事件类型无效：{working['event_type']}", code="DRAFT_VALIDATION_FAILED")
        if "lifecycle_effect" in working:
            raw_le = working["lifecycle_effect"]
            if raw_le in (None, "") and current is None:
                working["lifecycle_effect"] = "preserve"
            elif raw_le not in LIFECYCLE_EFFECTS:
                raise RevisionError(
                    f"无效的存废状态 lifecycle_effect：{raw_le}（仅允许：{', '.join(sorted(LIFECYCLE_EFFECTS))}）",
                    code="INVALID_LIFECYCLE_EFFECT",
                )

        normalize_change_fields(working, table="Timepoints", current=proj_current)

        ent = state["Entities"].get(token(entity_id)) or {}
        is_office = ent.get("type") == "官职"

        has_class_edit = any(
            k in after_input
            for k in ("change_type", "change_group", "change_review_status", "event_type")
        )
        review_status = working.get("change_review_status")
        specs: list[dict[str, Any]] | None = None
        auto_duty_none = False

        if has_class_edit:
            if "change_type" in after_input:
                raw_ct = working.get("change_type")
                if not raw_ct or raw_ct in ("非变化", "类外"):
                    specs = []
                else:
                    specs = []
                    for tok in CT.split_change_tokens(str(after_input.get("change_type") or "")):
                        if tok in ("非变化", "类外"):
                            continue
                        if tok == "名存实废":
                            auto_duty_none = True
                            continue
                        spec = map_token_to_v2_atomic_spec(tok, is_office=is_office)
                        if spec is not None:
                            specs.append(spec)
            elif "event_type" in after_input:
                ev_t = working["event_type"]
                if ev_t == "record":
                    specs = []
                else:
                    spec = map_token_to_v2_atomic_spec(ev_t, is_office=is_office)
                    specs = [spec] if spec is not None else []
            else:
                specs = None  # 仅修改了 change_review_status / change_group

        v2_after: dict[str, Any] = {}
        if current is None:
            v2_after["entity_id"] = entity_id
            v2_after["raw_time"] = str(
                working.get("raw_time") if "raw_time" in working else working.get("time") or ""
            )
            v2_after["summary"] = str(
                working.get("summary") if "summary" in working else working.get("event") or ""
            )
            v2_after["lifecycle_effect"] = working.get("lifecycle_effect") or "preserve"
        else:
            if "raw_time" in working or "time" in working:
                v2_after["raw_time"] = str(
                    working.get("raw_time") if "raw_time" in working else working.get("time") or ""
                )
            if "summary" in working or "event" in working:
                v2_after["summary"] = str(
                    working.get("summary") if "summary" in working else working.get("event") or ""
                )
            if "lifecycle_effect" in working:
                v2_after["lifecycle_effect"] = working["lifecycle_effect"]

        if "duty_state" in working:
            v2_after["duty_state"] = None if working["duty_state"] == "" else working["duty_state"]
        elif auto_duty_none and (current is None or current.get("duty_state") is None):
            v2_after["duty_state"] = "none"

        if "grade" in working or "attr_grade" in working:
            raw_grade = working.get("grade") if "grade" in working else working.get("attr_grade")
            v2_after["grade"] = str(raw_grade).strip() or None if raw_grade is not None else None

        if "appointment_note" in working:
            v2_after["appointment_note"] = (
                str(working["appointment_note"]).strip() or None
                if working["appointment_note"] is not None
                else None
            )

        if "office_role" in working:
            role_val = str(working["office_role"] or "").strip() or None
            if role_val is not None and role_val not in OFFICE_ROLES:
                raise RevisionError(f"无效的官职性质：{role_val}", code="INVALID_OFFICER_TYPE")
            v2_after["office_role"] = role_val
        if "personnel_track" in working:
            track_val = str(working["personnel_track"] or "").strip() or None
            if track_val is not None and track_val not in PERSONNEL_TRACKS:
                raise RevisionError(f"无效的人事序列：{track_val}", code="INVALID_OFFICER_TYPE")
            v2_after["personnel_track"] = track_val

        if "attr_officer_type" in working and "office_role" not in working and "personnel_track" not in working:
            raw_off = str(working.get("attr_officer_type") or "").strip()
            if not raw_off:
                if current is not None:
                    if current.get("office_role") is not None:
                        v2_after["office_role"] = None
                    elif current.get("personnel_track") is not None:
                        v2_after["personnel_track"] = None
            elif raw_off in OFFICE_ROLES:
                v2_after["office_role"] = raw_off
            elif raw_off in PERSONNEL_TRACKS:
                v2_after["personnel_track"] = raw_off
            elif raw_off == "吏":
                v2_after["personnel_track"] = "吏人"
            elif raw_off != "官":
                raise RevisionError(f"无效的官员类型：{raw_off}", code="INVALID_OFFICER_TYPE")

        inst_cat_sync: str | None = None
        if "attr_category" in working:
            cat_val = str(working.get("attr_category") or "").strip()
            if cat_val in INST_CATEGORIES and ent.get("type") == "机构":
                inst_cat_sync = cat_val

        return v2_after, inst_cat_sync, has_class_edit, specs, review_status

    def _delete_orphan_events(
        self,
        state: dict,
        candidate_ev_ids: set[str],
        *,
        group_id: str,
        reason: str,
    ) -> list[dict]:
        """在引用某 `Events` 的全部时间点／关系／算子／职事记录均已移除时清理空悬事件及其引用。"""
        ops: list[dict] = []
        for ev_key in sorted(candidate_ev_ids):
            if ev_key not in state["Events"]:
                continue
            still_used = (
                any(token(r.get("event_id")) == ev_key for r in state["Timepoints"].values())
                or any(token(r.get("event_id")) == ev_key for r in state["Relationships"].values())
                or any(token(r.get("event_id")) == ev_key for r in state["AtomicOperations"].values())
                or any(token(r.get("event_id")) == ev_key for r in state["DutyAssignments"].values())
                or any(token(r.get("event_id")) == ev_key for r in state["DutyEvolutions"].values())
            )
            if still_used:
                continue
            for c in list(state["Citations"].values()):
                if c.get("target_table") == "Events" and token(c.get("target_id")) == ev_key:
                    ops.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="delete",
                        table="Citations",
                        target_id=c["id"],
                        after=None,
                        automatic=True,
                        reason=reason,
                    ))
            ops.append(self._new_operation(
                state,
                group_id=group_id,
                action="delete",
                table="Events",
                target_id=state["Events"][ev_key]["id"],
                after=None,
                automatic=True,
                reason=reason,
            ))
        return ops

    def _expand_timepoint_operation(
        self,
        state: dict,
        group_id: str,
        action: str,
        target_id: Any,
        after_input: dict | None,
        reason: str,
    ) -> list[dict]:
        operations: list[dict] = []
        if action == "insert":
            raw_in = dict(after_input or {})
            entity_id = raw_in.get("entity_id")
            if entity_id is None:
                raise RevisionError("新增时间点必须指定所属实体", code="MISSING_ENTITY")
            if token(entity_id) not in state["Entities"]:
                raise RevisionError("新增时间点所属实体不存在", code="INVALID_ENTITY")
            entity_id = state["Entities"][token(entity_id)]["id"]
            v2_after, inst_cat_sync, _, specs, review_status = self._extract_timepoint_v2_and_specs(
                state, raw_in, entity_id=entity_id, current=None
            )
            ev_id = raw_in.get("event_id")
            if specs and ev_id is None:
                ev_id, ev_op = self._create_auto_event(
                    state,
                    raw_time=v2_after["raw_time"],
                    summary=v2_after["summary"],
                    participant_eids=[entity_id],
                    group_id=group_id,
                    reason=reason,
                )
                operations.append(ev_op)
            v2_after["event_id"] = ev_id
            v2_after.setdefault("duty_state", None)
            v2_after.setdefault("office_role", None)
            v2_after.setdefault("personnel_track", None)
            v2_after.setdefault("grade", None)
            v2_after.setdefault("appointment_note", None)

            if inst_cat_sync and state["Entities"][token(entity_id)].get("inst_category") != inst_cat_sync:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="Entities",
                    target_id=entity_id,
                    after={"inst_category": inst_cat_sync},
                    automatic=True,
                    reason=reason,
                ))

            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="insert",
                table="Timepoints",
                target_id=target_id,
                after=v2_after,
                automatic=False,
                reason=reason,
            ))
            if self.has_normalized_times:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="insert",
                    table="NormalizedTimes",
                    target_id=target_id,
                    after=self._normalized_row(target_id, v2_after["raw_time"]),
                    automatic=True,
                    reason=reason,
                ))
            if specs:
                for spec in specs:
                    src_ids, tgt_ids = self._tp_spec_endpoints(spec, entity_id)
                    ao_row = self._build_atomic_op_row(
                        state,
                        spec=spec,
                        event_id=ev_id,
                        timepoint_id=target_id,
                        relation_id=None,
                        source_ids=src_ids,
                        target_ids=tgt_ids,
                        review_status=review_status,
                    )
                    operations.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="insert",
                        table="AtomicOperations",
                        target_id=f"tmp:{uuid.uuid4().hex}",
                        after=ao_row,
                        automatic=True,
                        reason=reason,
                    ))
            return operations

        if action == "update":
            current = state["Timepoints"].get(token(target_id))
            if not current:
                raise RevisionError("时间点不存在", code="ROW_NOT_FOUND", status=404)
            old_entity_id = current["entity_id"]
            entity_id = old_entity_id
            raw_in = dict(after_input or {})
            entity_rebound = False
            if "entity_id" in raw_in:
                req_eid = raw_in.get("entity_id")
                if req_eid in (None, ""):
                    raise RevisionError("时间点所属实体 entity_id 不能为空", code="MISSING_ENTITY")
                new_ent = state["Entities"].get(token(req_eid))
                if new_ent is None:
                    raise RevisionError("目标所属实体不存在", code="INVALID_ENTITY")
                old_ent = state["Entities"].get(token(old_entity_id)) or {}
                if old_ent.get("type") and new_ent.get("type") and old_ent.get("type") != new_ent.get("type"):
                    raise RevisionError("不能跨实体类型（机构/官职）迁移时间点", code="ENTITY_TYPE_MISMATCH")
                entity_id = new_ent["id"]
                entity_rebound = token(entity_id) != token(old_entity_id)

            v2_after, inst_cat_sync, has_class_edit, specs, review_status = self._extract_timepoint_v2_and_specs(
                state, raw_in, entity_id=entity_id, current=current
            )
            if entity_rebound:
                v2_after["entity_id"] = entity_id

            ev_id = current.get("event_id")
            if specs and ev_id is None:
                ev_id, ev_op = self._create_auto_event(
                    state,
                    raw_time=v2_after.get("raw_time", _tp_raw_time(current)),
                    summary=v2_after.get("summary", _tp_summary(current)),
                    participant_eids=[entity_id],
                    group_id=group_id,
                    reason=reason,
                )
                operations.append(ev_op)
                v2_after["event_id"] = ev_id
            elif specs == [] and ev_id is not None:
                # 若明确清空为非变化/record，检查该 event_id 下是否有关系算子把当前实体卷入；若有则将本时间点与该事件解绑
                canon = self._canonical_map(state)
                e_set = {entity_id, canon.get(entity_id, entity_id)}
                event_rel_aos = [
                    ao
                    for ao in state["AtomicOperations"].values()
                    if token(ao.get("event_id")) == token(ev_id)
                    and ao.get("relation_id") is not None
                    and bool(e_set & (ao_participant_entity_ids(ao) | {canon.get(x, x) for x in ao_participant_entity_ids(ao)}))
                ]
                if event_rel_aos:
                    for ao in event_rel_aos:
                        if ao.get("timepoint_id") is not None and token(ao["timepoint_id"]) == token(target_id):
                            operations.append(self._new_operation(
                                state,
                                group_id=group_id,
                                action="update",
                                table="AtomicOperations",
                                target_id=ao["id"],
                                after={"timepoint_id": None},
                                automatic=True,
                                reason=reason,
                            ))
                    v2_after["event_id"] = None
                    ev_id = None

            if inst_cat_sync and state["Entities"][token(entity_id)].get("inst_category") != inst_cat_sync:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="Entities",
                    target_id=entity_id,
                    after={"inst_category": inst_cat_sync},
                    automatic=True,
                    reason=reason,
                ))

            # 即使仅修改了 change_type，也保留 Timepoints 上的 manual update 记录（automatic=False），以挂载证据与 _revision_status
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table="Timepoints",
                target_id=target_id,
                after=v2_after,
                automatic=False,
                reason=reason,
            ))

            if ("raw_time" in v2_after) and self.has_normalized_times:
                normalized = self._normalized_row(target_id, state["Timepoints"][token(target_id)]["raw_time"])
                norm_action = "update" if token(target_id) in state["NormalizedTimes"] else "insert"
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action=norm_action,
                    table="NormalizedTimes",
                    target_id=target_id,
                    after=normalized,
                    automatic=True,
                    reason=reason,
                ))

            if has_class_edit:
                owned_aos = [
                    ao
                    for ao in list(state["AtomicOperations"].values())
                    if ao.get("relation_id") is None and token(ao.get("timepoint_id")) == token(target_id)
                ]
                if specs is None:
                    if review_status is not None:
                        targets_for_status = owned_aos
                        if not targets_for_status and ev_id is not None:
                            canon = self._canonical_map(state)
                            e_set = {entity_id, canon.get(entity_id, entity_id)}
                            targets_for_status = [
                                ao
                                for ao in state["AtomicOperations"].values()
                                if token(ao.get("event_id")) == token(ev_id)
                                and bool(e_set & (ao_participant_entity_ids(ao) | {canon.get(x, x) for x in ao_participant_entity_ids(ao)}))
                            ]
                        for ao in targets_for_status:
                            pl = dict(_json_load(ao.get("payload_json"), {}))
                            pl["review_status"] = review_status
                            operations.append(self._new_operation(
                                state,
                                group_id=group_id,
                                action="update",
                                table="AtomicOperations",
                                target_id=ao["id"],
                                after={"payload_json": json.dumps(pl, ensure_ascii=False)},
                                automatic=True,
                                reason=reason,
                            ))
                else:
                    old_ev_ids = {token(ao["event_id"]) for ao in owned_aos if ao.get("event_id") is not None}
                    for ao in owned_aos:
                        operations.extend(self._delete_atomic_op_with_citations(
                            state, ao_id=ao["id"], group_id=group_id, reason=reason
                        ))
                    for spec in specs:
                        src_ids, tgt_ids = self._tp_spec_endpoints(spec, entity_id)
                        ao_row = self._build_atomic_op_row(
                            state,
                            spec=spec,
                            event_id=ev_id,
                            timepoint_id=target_id,
                            relation_id=None,
                            source_ids=src_ids,
                            target_ids=tgt_ids,
                            review_status=review_status,
                        )
                        operations.append(self._new_operation(
                            state,
                            group_id=group_id,
                            action="insert",
                            table="AtomicOperations",
                            target_id=f"tmp:{uuid.uuid4().hex}",
                            after=ao_row,
                            automatic=True,
                            reason=reason,
                        ))
                    if not specs and old_ev_ids:
                        if current.get("event_id") is not None and token(current["event_id"]) in old_ev_ids:
                            still_has_others = (
                                any(token(r.get("event_id")) in old_ev_ids and token(r["id"]) != token(target_id) for r in state["Timepoints"].values())
                                or any(token(r.get("event_id")) in old_ev_ids for r in state["Relationships"].values())
                                or any(token(r.get("event_id")) in old_ev_ids for r in state["AtomicOperations"].values())
                                or any(token(r.get("event_id")) in old_ev_ids for r in state["DutyAssignments"].values())
                                or any(token(r.get("event_id")) in old_ev_ids for r in state["DutyEvolutions"].values())
                            )
                            if not still_has_others:
                                operations.append(self._new_operation(
                                    state,
                                    group_id=group_id,
                                    action="update",
                                    table="Timepoints",
                                    target_id=target_id,
                                    after={"event_id": None},
                                    automatic=True,
                                    reason=reason,
                                ))
                                operations.extend(self._delete_orphan_events(
                                    state, old_ev_ids, group_id=group_id, reason=reason
                                ))
            if entity_rebound:
                operations.extend(self._sync_timepoint_entity_rebind(
                    state,
                    group_id=group_id,
                    tp_id=target_id,
                    old_eid=old_entity_id,
                    new_eid=entity_id,
                    reason=reason,
                ))
            return operations

        # action == "delete" on Timepoints
        current = state["Timepoints"].get(token(target_id))
        if not current:
            raise RevisionError("时间点不存在", code="ROW_NOT_FOUND", status=404)
        tp_tok = token(target_id)
        if getattr(self, "_active_strict_atomic", False):
            rem_rels = sorted(
                [
                    r["id"]
                    for r in state["Relationships"].values()
                    if token(_rel_tp_ids(r)[0]) == tp_tok or token(_rel_tp_ids(r)[1]) == tp_tok
                ],
                key=lambda x: str(x),
            )
            if rem_rels:
                raise RevisionError(
                    f"时间点 {target_id} 仍被关系边引用：{rem_rels}，请先在同事务前序步骤中重连或删除这些关系",
                    code="DEPENDENCY_REMAINING",
                )
            rem_cites = sorted(
                [
                    c["id"]
                    for c in state["Citations"].values()
                    if c.get("target_table") == "Timepoints" and token(c.get("target_id")) == tp_tok
                ],
                key=lambda x: str(x),
            )
            if rem_cites:
                raise RevisionError(
                    f"时间点 {target_id} 名下仍挂有引文：{rem_cites}，请先通过 Citations.update 迁移或显式执行 Citations.delete",
                    code="PROVENANCE_REMAINING",
                )
        candidate_ev_ids: set[str] = set()
        if current.get("event_id") is not None:
            candidate_ev_ids.add(token(current["event_id"]))

        related_relations = [
            row
            for row in state["Relationships"].values()
            if token(_rel_tp_ids(row)[0]) == tp_tok or token(_rel_tp_ids(row)[1]) == tp_tok
        ]
        deleted_rel_ids = {token(r["id"]) for r in related_relations}
        for rel in related_relations:
            if rel.get("event_id") is not None:
                candidate_ev_ids.add(token(rel["event_id"]))
            stp_id, otp_id = _rel_tp_ids(rel)
            stp = state["Timepoints"].get(token(stp_id)) or {}
            otp = state["Timepoints"].get(token(otp_id)) or {}
            covering = self._find_covering_relation_aos(
                state,
                rel["id"],
                rel.get("event_id"),
                rel.get("relation_type") or "",
                stp.get("entity_id"),
                otp.get("entity_id"),
            )
            for ao in covering:
                if token(ao["id"]) not in state["AtomicOperations"]:
                    continue
                pairs = self._ao_directed_pairs(ao)
                if len(pairs) > 1:
                    operations.append(self._detach_pair_from_multi_edge_ao(
                        state,
                        ao=ao,
                        rel_id=rel["id"],
                        relation_type=rel.get("relation_type") or "",
                        old_s_eid=stp.get("entity_id"),
                        old_o_eid=otp.get("entity_id"),
                        exclude_tp_ids={tp_tok},
                        group_id=group_id,
                        reason=reason,
                    ))
                else:
                    if ao.get("event_id") is not None:
                        candidate_ev_ids.add(token(ao["event_id"]))
                    operations.extend(self._delete_atomic_op_with_citations(
                        state, ao_id=ao["id"], group_id=group_id, reason=reason
                    ))

        # 清理仍直接指向该时间点或被删关系的 AtomicOperations
        for ao in list(state["AtomicOperations"].values()):
            if ao.get("relation_id") is not None and token(ao["relation_id"]) in deleted_rel_ids:
                if ao.get("event_id") is not None:
                    candidate_ev_ids.add(token(ao["event_id"]))
                operations.extend(self._delete_atomic_op_with_citations(
                    state, ao_id=ao["id"], group_id=group_id, reason=reason
                ))
            elif ao.get("timepoint_id") is not None and token(ao["timepoint_id"]) == tp_tok:
                if ao.get("relation_id") is not None and token(ao["relation_id"]) not in deleted_rel_ids:
                    operations.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="update",
                        table="AtomicOperations",
                        target_id=ao["id"],
                        after={"timepoint_id": None},
                        automatic=True,
                        reason=reason,
                    ))
                else:
                    if ao.get("event_id") is not None:
                        candidate_ev_ids.add(token(ao["event_id"]))
                    operations.extend(self._delete_atomic_op_with_citations(
                        state, ao_id=ao["id"], group_id=group_id, reason=reason
                    ))

        # 清理 DataConflicts / DutyAssignments / DutyEvolutions
        for dc in list(state["DataConflicts"].values()):
            if (
                (dc.get("timepoint_id") is not None and token(dc["timepoint_id"]) == tp_tok)
                or (dc.get("relation_id") is not None and token(dc["relation_id"]) in deleted_rel_ids)
            ):
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="DataConflicts",
                    target_id=dc["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        for da in list(state["DutyAssignments"].values()):
            if da.get("timepoint_id") is not None and token(da["timepoint_id"]) == tp_tok:
                if da.get("event_id") is not None:
                    candidate_ev_ids.add(token(da["event_id"]))
                for c in list(state["Citations"].values()):
                    if c.get("target_table") == "DutyAssignments" and token(c.get("target_id")) == token(da["id"]):
                        operations.append(self._new_operation(
                            state,
                            group_id=group_id,
                            action="delete",
                            table="Citations",
                            target_id=c["id"],
                            after=None,
                            automatic=True,
                            reason=reason,
                        ))
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="DutyAssignments",
                    target_id=da["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        for de in list(state["DutyEvolutions"].values()):
            if de.get("timepoint_id") is not None and token(de["timepoint_id"]) == tp_tok:
                if de.get("event_id") is not None:
                    candidate_ev_ids.add(token(de["event_id"]))
                for c in list(state["Citations"].values()):
                    if c.get("target_table") == "DutyEvolutions" and token(c.get("target_id")) == token(de["id"]):
                        operations.append(self._new_operation(
                            state,
                            group_id=group_id,
                            action="delete",
                            table="Citations",
                            target_id=c["id"],
                            after=None,
                            automatic=True,
                            reason=reason,
                        ))
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="DutyEvolutions",
                    target_id=de["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        for c in list(state["Citations"].values()):
            if c.get("target_table") == "Relationships" and token(c.get("target_id")) in deleted_rel_ids:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="Citations",
                    target_id=c["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        for rel in related_relations:
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="delete",
                table="Relationships",
                target_id=rel["id"],
                after=None,
                automatic=True,
                reason=reason,
            ))

        for c in list(state["Citations"].values()):
            if c.get("target_table") == "Timepoints" and token(c.get("target_id")) == tp_tok:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="Citations",
                    target_id=c["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        if tp_tok in state["NormalizedTimes"]:
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="delete",
                table="NormalizedTimes",
                target_id=target_id,
                after=None,
                automatic=True,
                reason=reason,
            ))

        operations.append(self._new_operation(
            state,
            group_id=group_id,
            action="delete",
            table="Timepoints",
            target_id=target_id,
            after=None,
            automatic=False,
            reason=reason,
        ))
        operations.extend(self._delete_orphan_events(
            state, candidate_ev_ids, group_id=group_id, reason=reason
        ))
        return operations

    @staticmethod
    def _tp_spec_endpoints(spec: dict[str, Any], entity_id: Any) -> tuple[list[Any], list[Any]]:
        if spec["op"] == "Add":
            return [], [entity_id]
        if spec["op"] == "Remove":
            return [entity_id], []
        if _is_retype_op(spec):
            return [entity_id], [entity_id]
        return [entity_id], []

    def _extract_relationship_v2_and_specs(
        self,
        state: dict,
        after_input: dict,
        *,
        relation_type: str,
        current: dict | None,
    ) -> tuple[dict, bool, list[dict[str, Any]] | None, str | None]:
        """将前端／旧字段关系输入转换为纯净 V2 列及可选分类算子规格。"""
        working = dict(after_input)
        proj_current = self._project_relationship_row(current, state) if current else None

        if "relation_subtype" in working or current is None:
            check_relation_subtype(relation_type, working)
        normalize_change_fields(
            working,
            table="Relationships",
            relation_type=relation_type,
            current=proj_current,
        )

        sub_tp_id = (
            working.get("subject_tp_id")
            if "subject_tp_id" in working
            else working.get("subject_id")
            if "subject_id" in working
            else (_rel_tp_ids(current)[0] if current else None)
        )
        obj_tp_id = (
            working.get("object_tp_id")
            if "object_tp_id" in working
            else working.get("object_id")
            if "object_id" in working
            else (_rel_tp_ids(current)[1] if current else None)
        )
        sub_tp = state["Timepoints"].get(token(sub_tp_id)) or {}
        obj_tp = state["Timepoints"].get(token(obj_tp_id)) or {}
        if "id" in sub_tp:
            sub_tp_id = sub_tp["id"]
        if "id" in obj_tp:
            obj_tp_id = obj_tp["id"]
        sub_ent = state["Entities"].get(token(sub_tp.get("entity_id"))) or {}
        obj_ent = state["Entities"].get(token(obj_tp.get("entity_id"))) or {}
        is_office = sub_ent.get("type") == "官职" or obj_ent.get("type") == "官职"
        is_office_pair = sub_ent.get("type") == "官职" and obj_ent.get("type") == "官职"

        has_class_edit = any(
            k in after_input
            for k in ("change_type", "change_group", "change_review_status", "relation_subtype")
        )
        review_status = working.get("change_review_status")
        specs: list[dict[str, Any]] | None = None
        change_cleared_or_nonchange = False
        explicit_edge_action = working.get("edge_action")
        if "edge_action" in working:
            if explicit_edge_action in (None, ""):
                explicit_edge_action = None
            elif explicit_edge_action not in EDGE_ACTIONS:
                raise RevisionError(
                    f"无效的关系动作 edge_action：{explicit_edge_action}（仅允许：{', '.join(sorted(EDGE_ACTIONS))}）",
                    code="INVALID_EDGE_ACTION",
                )

        if has_class_edit:
            if "change_type" in after_input:
                raw_ct = working.get("change_type")
                if not raw_ct or raw_ct in ("非变化", "类外"):
                    specs = []
                    change_cleared_or_nonchange = True
                else:
                    specs = []
                    for tok in CT.split_change_tokens(str(after_input.get("change_type") or "")):
                        if tok in ("非变化", "类外"):
                            continue
                        spec = map_token_to_v2_atomic_spec(
                            tok,
                            is_office=is_office,
                            is_office_pair=is_office_pair,
                            relation_type=relation_type,
                            edge_action=explicit_edge_action,
                        )
                        if spec is not None:
                            specs.append(spec)
                    if not specs:
                        raise RevisionError(f"未能识别的关系变化细类：{raw_ct}", code="INVALID_CHANGE_TYPE")
            elif "relation_subtype" in after_input:
                r_sub = working.get("relation_subtype")
                if not r_sub:
                    specs = []
                    change_cleared_or_nonchange = True
                else:
                    spec = map_token_to_v2_atomic_spec(
                        r_sub,
                        is_office=is_office,
                        is_office_pair=is_office_pair,
                        relation_type=relation_type,
                        edge_action=explicit_edge_action,
                    )
                    if spec is None:
                        raise RevisionError(f"未能识别的关系子类型：{r_sub}", code="INVALID_CHANGE_TYPE")
                    specs = [spec]
            else:
                specs = None

        if specs:
            _validate_relationship_specs_compatible(relation_type, specs)

        edge_action = self._derive_relationship_edge_action(
            relation_type,
            explicit_edge_action,
            current.get("edge_action") if current else None,
            specs or [],
            change_cleared_or_nonchange,
        )

        v2_after: dict[str, Any] = {}
        if current is None:
            v2_after["relation_type"] = relation_type
            v2_after["subject_tp_id"] = sub_tp_id
            v2_after["object_tp_id"] = obj_tp_id
            v2_after["edge_action"] = edge_action
            v2_after["control_mode"] = working.get("control_mode")
        else:
            if "subject_tp_id" in working or "subject_id" in working:
                v2_after["subject_tp_id"] = sub_tp_id
            if "object_tp_id" in working or "object_id" in working:
                v2_after["object_tp_id"] = obj_tp_id
            if "edge_action" in working or edge_action != current.get("edge_action"):
                v2_after["edge_action"] = edge_action
            if "control_mode" in working:
                v2_after["control_mode"] = working.get("control_mode")

        # 编制角色与员额解析
        if "staff_role" in working or "staff_type" in working or current is None:
            raw_role = working.get("staff_role") if "staff_role" in working else working.get("staff_type")
            v2_after["staff_role"] = normalize_staff_role(raw_role)

        has_quota_input = any(
            k in working for k in ("staff_quota", "quota_text", "quota_min", "quota_max", "quota_scope")
        )
        if has_quota_input or current is None:
            if relation_type == "编制隶属" or has_quota_input:
                raw_qt = working.get("quota_text") if "quota_text" in working else working.get("staff_quota")
                qt_str = "" if raw_qt is None else str(raw_qt).strip()
                explicit_scope = working.get("quota_scope")
                q_min, q_max, q_scope = parse_quota(qt_str or None, explicit_scope)
                if "quota_min" in working:
                    q_min = working["quota_min"]
                if "quota_max" in working:
                    q_max = working["quota_max"]
                if relation_type != "编制隶属" and not qt_str and "quota_scope" not in working:
                    q_scope = None
                v2_after["quota_min"] = q_min
                v2_after["quota_max"] = q_max
                v2_after["quota_text"] = qt_str or None
                v2_after["quota_scope"] = q_scope
            else:
                v2_after["quota_min"] = None
                v2_after["quota_max"] = None
                v2_after["quota_text"] = None
                v2_after["quota_scope"] = None

        return v2_after, has_class_edit, specs, review_status

    def _expand_relationship_operation(
        self,
        state: dict,
        group_id: str,
        action: str,
        target_id: Any,
        after_input: dict | None,
        reason: str,
    ) -> list[dict]:
        operations: list[dict] = []
        if action == "insert":
            raw_in = dict(after_input or {})
            relation_type = str(raw_in.get("relation_type") or "前后演变").strip()
            if relation_type not in INSERTABLE_RELATION_TYPES:
                raise RevisionError(
                    f"不支持新增“{relation_type}”关系类型，目前只能新增：{'、'.join(INSERTABLE_RELATION_TYPES)}",
                    code="RELATION_TYPE_NOT_INSERTABLE",
                )
            v2_after, _, specs, review_status = self._extract_relationship_v2_and_specs(
                state, raw_in, relation_type=relation_type, current=None
            )
            sub_tp = state["Timepoints"].get(token(v2_after["subject_tp_id"])) or {}
            obj_tp = state["Timepoints"].get(token(v2_after["object_tp_id"])) or {}
            if specs is None and (
                editable_relation_kind(relation_type) in ("hierarchy", "concurrent")
                and v2_after.get("edge_action") in ("attach", "detach")
            ):
                sub_ent_t = (state["Entities"].get(token(sub_tp.get("entity_id"))) or {}).get("type")
                obj_ent_t = (state["Entities"].get(token(obj_tp.get("entity_id"))) or {}).get("type")
                default_specs = _default_relationship_specs(
                    relation_type,
                    v2_after.get("edge_action"),
                    is_office=(sub_ent_t == "官职" or obj_ent_t == "官职"),
                )
                if default_specs:
                    specs = default_specs
            sub_eid = sub_tp.get("entity_id")
            obj_tp = state["Timepoints"].get(token(v2_after["object_tp_id"])) or {}
            sub_eid = sub_tp.get("entity_id")
            obj_eid = obj_tp.get("entity_id")

            ev_id = raw_in.get("event_id")
            if specs and ev_id is None:
                ev_id = sub_tp.get("event_id") or obj_tp.get("event_id")
                if ev_id is None:
                    ev_id, ev_op = self._create_auto_event(
                        state,
                        raw_time=_tp_raw_time(obj_tp) or _tp_raw_time(sub_tp),
                        summary=_tp_summary(obj_tp) or _tp_summary(sub_tp) or f"{relation_type}关系",
                        participant_eids=[sub_eid, obj_eid],
                        group_id=group_id,
                        reason=reason,
                    )
                    operations.append(ev_op)
                # 若端点在同一组中刚新建了孤立半边算子（target_ids 为空），清理之并统一以本关系算子为准
                for pt_tp in (sub_tp, obj_tp):
                    pt_id = pt_tp.get("id")
                    if pt_id is None or not is_temp(pt_id):
                        continue
                    for ao in list(state["AtomicOperations"].values()):
                        if (
                            ao.get("relation_id") is None
                            and token(ao.get("timepoint_id")) == token(pt_id)
                            and ao.get("edge_kind") == "E_T"
                            and not _json_load(ao.get("target_ids_json"), [])
                        ):
                            operations.extend(self._delete_atomic_op_with_citations(
                                state, ao_id=ao["id"], group_id=group_id, reason=reason
                            ))
            v2_after["event_id"] = ev_id

            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="insert",
                table="Relationships",
                target_id=target_id,
                after=v2_after,
                automatic=False,
                reason=reason,
            ))

            if specs:
                ao_tp_id = v2_after["subject_tp_id"] if _is_split_op(specs[0]) else v2_after["object_tp_id"]
                for spec in specs:
                    ao_row = self._build_atomic_op_row(
                        state,
                        spec=spec,
                        event_id=ev_id,
                        timepoint_id=ao_tp_id,
                        relation_id=target_id,
                        source_ids=[sub_eid] if sub_eid is not None else [],
                        target_ids=[obj_eid] if obj_eid is not None else [],
                        review_status=review_status,
                    )
                    operations.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="insert",
                        table="AtomicOperations",
                        target_id=f"tmp:{uuid.uuid4().hex}",
                        after=ao_row,
                        automatic=True,
                        reason=reason,
                    ))
            return operations

        if action == "update":
            current = state["Relationships"].get(token(target_id))
            if not current or editable_relation_kind(current.get("relation_type")) is None:
                raise RevisionError(
                    "当前仅支持修改上下级机构、前后演变、结构演变、兼管和编制隶属关系",
                    code="RELATION_NOT_EDITABLE",
                )
            old_relation_type = current["relation_type"]
            raw_in = dict(after_input or {})
            relation_type = old_relation_type
            if "relation_type" in raw_in and raw_in.get("relation_type") is not None:
                cand_rt = str(raw_in["relation_type"]).strip()
                if cand_rt != old_relation_type and cand_rt not in INSERTABLE_RELATION_TYPES:
                    raise RevisionError(
                        f"不支持将关系类型修改为“{cand_rt}”，仅支持：{'、'.join(INSERTABLE_RELATION_TYPES)}",
                        code="RELATION_TYPE_NOT_INSERTABLE",
                    )
                relation_type = cand_rt
            old_sub_tp_id, old_obj_tp_id = _rel_tp_ids(current)
            old_sub_tp = state["Timepoints"].get(token(old_sub_tp_id)) or {}
            old_obj_tp = state["Timepoints"].get(token(old_obj_tp_id)) or {}
            old_s_eid = old_sub_tp.get("entity_id")
            old_o_eid = old_obj_tp.get("entity_id")
            old_ev_id = current.get("event_id")

            v2_after, has_class_edit, specs, review_status = self._extract_relationship_v2_and_specs(
                state, raw_in, relation_type=relation_type, current=current
            )
            if relation_type != old_relation_type:
                v2_after["relation_type"] = relation_type
                has_class_edit = True
                if specs is None:
                    specs = _default_relationship_specs(
                        relation_type,
                        v2_after.get("edge_action", current.get("edge_action")),
                        is_office=(relation_type == "编制隶属"),
                    )
            elif (
                specs is None
                and editable_relation_kind(relation_type) in ("hierarchy", "concurrent", "staff")
                and "edge_action" in v2_after
                and v2_after["edge_action"] != current.get("edge_action")
            ):
                specs = _default_relationship_specs(
                    relation_type,
                    v2_after["edge_action"],
                    is_office=(relation_type == "编制隶属"),
                )
                has_class_edit = True

            new_sub_tp_id = v2_after.get("subject_tp_id", old_sub_tp_id)
            new_obj_tp_id = v2_after.get("object_tp_id", old_obj_tp_id)
            new_sub_tp = state["Timepoints"].get(token(new_sub_tp_id)) or {}
            new_obj_tp = state["Timepoints"].get(token(new_obj_tp_id)) or {}
            new_s_eid = new_sub_tp.get("entity_id")
            new_o_eid = new_obj_tp.get("entity_id")
            endpoints_changed = (token(new_s_eid) != token(old_s_eid)) or (token(new_o_eid) != token(old_o_eid))

            covering_aos = self._find_covering_relation_aos(
                state, target_id, old_ev_id, old_relation_type, old_s_eid, old_o_eid
            )

            need_dedicated_ao = bool(specs) or (
                specs is None and review_status is not None and bool(covering_aos)
            ) or (endpoints_changed and bool(covering_aos) and specs != [])

            ev_id = old_ev_id
            if need_dedicated_ao and ev_id is None:
                ev_id, ev_op = self._create_auto_event(
                    state,
                    raw_time=_tp_raw_time(new_obj_tp) or _tp_raw_time(new_sub_tp),
                    summary=_tp_summary(new_obj_tp) or _tp_summary(new_sub_tp) or f"{relation_type}关系",
                    participant_eids=[new_s_eid, new_o_eid],
                    group_id=group_id,
                    reason=reason,
                )
                operations.append(ev_op)
                v2_after["event_id"] = ev_id

            # 即使仅修改了 change_type，也保留 Relationships 上的 manual update 记录（automatic=False）
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table="Relationships",
                target_id=target_id,
                after=v2_after,
                automatic=False,
                reason=reason,
            ))

            if not (has_class_edit or (endpoints_changed and covering_aos)):
                return operations

            # 先从任何覆盖多条有向边的共享算子中剥离当前边 (old_s_eid, old_o_eid)
            single_aos: list[dict] = []
            template_ao: dict | None = covering_aos[0] if covering_aos else None
            for ao in covering_aos:
                pairs = self._ao_directed_pairs(ao)
                if len(pairs) > 1:
                    operations.append(self._detach_pair_from_multi_edge_ao(
                        state,
                        ao=ao,
                        rel_id=target_id,
                        relation_type=old_relation_type,
                        old_s_eid=old_s_eid,
                        old_o_eid=old_o_eid,
                        group_id=group_id,
                        reason=reason,
                    ))
                else:
                    single_aos.append(ao)

            if specs is None:
                # 仅修改端点或仅修改 review_status
                if single_aos:
                    for ao in single_aos:
                        pl = dict(_json_load(ao.get("payload_json"), {}))
                        if review_status is not None:
                            pl["review_status"] = review_status
                        ao_upd: dict[str, Any] = {
                            "relation_id": target_id,
                            "payload_json": json.dumps(pl, ensure_ascii=False),
                        }
                        if endpoints_changed:
                            ao_upd["source_ids_json"] = json.dumps([new_s_eid], ensure_ascii=False)
                            ao_upd["target_ids_json"] = json.dumps([new_o_eid], ensure_ascii=False)
                        operations.append(self._new_operation(
                            state,
                            group_id=group_id,
                            action="update",
                            table="AtomicOperations",
                            target_id=ao["id"],
                            after=ao_upd,
                            automatic=True,
                            reason=reason,
                        ))
                elif template_ao is not None:
                    # 原本来自刚被剥离的多边算子：为当前边补建专属算子副本
                    pl = dict(_json_load(template_ao.get("payload_json"), {}))
                    if review_status is not None:
                        pl["review_status"] = review_status
                    if "targets" in pl:
                        pl["targets"] = [self._entity_title(state, new_o_eid)]
                    if "sources" in pl:
                        pl["sources"] = [self._entity_title(state, new_s_eid)]
                    if "source" in pl:
                        pl["source"] = self._entity_title(state, new_s_eid)
                    if "target" in pl:
                        pl["target"] = self._entity_title(state, new_o_eid)
                    ao_tp_id = new_sub_tp_id if _is_split_op(template_ao) else new_obj_tp_id
                    operations.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="insert",
                        table="AtomicOperations",
                        target_id=f"tmp:{uuid.uuid4().hex}",
                        after={
                            "event_id": ev_id,
                            "timepoint_id": ao_tp_id,
                            "relation_id": target_id,
                            "axis": template_ao["axis"],
                            "op": template_ao["op"],
                            "edge_kind": template_ao.get("edge_kind"),
                            "subtype_code": template_ao.get("subtype_code"),
                            "subtype_label": template_ao.get("subtype_label"),
                            "source_ids_json": json.dumps([new_s_eid], ensure_ascii=False),
                            "target_ids_json": json.dumps([new_o_eid], ensure_ascii=False),
                            "payload_json": json.dumps(pl, ensure_ascii=False),
                        },
                        automatic=True,
                        reason=reason,
                    ))
                return operations

            # specs 已明确给出（空列表表示非变化/清空，非空列表表示指定的新细类集合）
            if not specs:
                for ao in single_aos:
                    operations.extend(self._delete_atomic_op_with_citations(
                        state, ao_id=ao["id"], group_id=group_id, reason=reason
                    ))
                return operations

            ao_tp_id = new_sub_tp_id if _is_split_op(specs[0]) else new_obj_tp_id
            if len(single_aos) == 1 and len(specs) == 1:
                ao_row = self._build_atomic_op_row(
                    state,
                    spec=specs[0],
                    event_id=ev_id,
                    timepoint_id=ao_tp_id,
                    relation_id=target_id,
                    source_ids=[new_s_eid],
                    target_ids=[new_o_eid],
                    review_status=review_status,
                )
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="AtomicOperations",
                    target_id=single_aos[0]["id"],
                    after=ao_row,
                    automatic=True,
                    reason=reason,
                ))
            else:
                for ao in single_aos:
                    operations.extend(self._delete_atomic_op_with_citations(
                        state, ao_id=ao["id"], group_id=group_id, reason=reason
                    ))
                for spec in specs:
                    ao_row = self._build_atomic_op_row(
                        state,
                        spec=spec,
                        event_id=ev_id,
                        timepoint_id=ao_tp_id,
                        relation_id=target_id,
                        source_ids=[new_s_eid],
                        target_ids=[new_o_eid],
                        review_status=review_status,
                    )
                    operations.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="insert",
                        table="AtomicOperations",
                        target_id=f"tmp:{uuid.uuid4().hex}",
                        after=ao_row,
                        automatic=True,
                        reason=reason,
                    ))
            return operations

        # action == "delete" on Relationships
        current = state["Relationships"].get(token(target_id))
        if not current or editable_relation_kind(current.get("relation_type")) is None:
            raise RevisionError(
                "当前仅支持删除上下级机构、前后演变、结构演变、兼管和编制隶属关系",
                code="RELATION_NOT_EDITABLE",
            )
        if getattr(self, "_active_strict_atomic", False):
            rem_cites = sorted(
                [
                    c["id"]
                    for c in state["Citations"].values()
                    if c.get("target_table") == "Relationships" and token(c.get("target_id")) == token(target_id)
                ],
                key=lambda x: str(x),
            )
            if rem_cites:
                raise RevisionError(
                    f"关系 {target_id} 名下仍挂有引文：{rem_cites}，请先通过 Citations.update 无损迁移至保留边，或显式执行 Citations.delete",
                    code="PROVENANCE_REMAINING",
                )
        relation_type = current["relation_type"]
        sub_tp_id, obj_tp_id = _rel_tp_ids(current)
        sub_tp = state["Timepoints"].get(token(sub_tp_id)) or {}
        obj_tp = state["Timepoints"].get(token(obj_tp_id)) or {}
        if "id" in sub_tp:
            sub_tp_id = sub_tp["id"]
        if "id" in obj_tp:
            obj_tp_id = obj_tp["id"]
        old_s_eid = sub_tp.get("entity_id")
        old_o_eid = obj_tp.get("entity_id")
        old_ev_id = current.get("event_id")
        candidate_ev_ids: set[str] = set()
        if old_ev_id is not None:
            candidate_ev_ids.add(token(old_ev_id))

        covering_aos = self._find_covering_relation_aos(
            state, target_id, old_ev_id, relation_type, old_s_eid, old_o_eid
        )
        for ao in covering_aos:
            if token(ao["id"]) not in state["AtomicOperations"]:
                continue
            pairs = self._ao_directed_pairs(ao)
            if len(pairs) > 1:
                operations.append(self._detach_pair_from_multi_edge_ao(
                    state,
                    ao=ao,
                    rel_id=target_id,
                    relation_type=relation_type,
                    old_s_eid=old_s_eid,
                    old_o_eid=old_o_eid,
                    group_id=group_id,
                    reason=reason,
                ))
            else:
                if ao.get("event_id") is not None:
                    candidate_ev_ids.add(token(ao["event_id"]))
                operations.extend(self._delete_atomic_op_with_citations(
                    state, ao_id=ao["id"], group_id=group_id, reason=reason
                ))

        for ao in list(state["AtomicOperations"].values()):
            if ao.get("relation_id") is not None and token(ao["relation_id"]) == token(target_id):
                if ao.get("event_id") is not None:
                    candidate_ev_ids.add(token(ao["event_id"]))
                operations.extend(self._delete_atomic_op_with_citations(
                    state, ao_id=ao["id"], group_id=group_id, reason=reason
                ))

        for dc in list(state["DataConflicts"].values()):
            if dc.get("relation_id") is not None and token(dc["relation_id"]) == token(target_id):
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="DataConflicts",
                    target_id=dc["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        for citation_row in list(state["Citations"].values()):
            if (
                citation_row.get("target_table") == "Relationships"
                and token(citation_row.get("target_id")) == token(target_id)
            ):
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="Citations",
                    target_id=citation_row["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))

        operations.append(self._new_operation(
            state,
            group_id=group_id,
            action="delete",
            table="Relationships",
            target_id=target_id,
            after=None,
            automatic=False,
            reason=reason,
        ))
        operations.extend(self._delete_orphan_events(
            state, candidate_ev_ids, group_id=group_id, reason=reason
        ))
        return operations

    def _sync_timepoint_entity_rebind(
        self,
        state: dict,
        *,
        group_id: str,
        tp_id: Any,
        old_eid: Any,
        new_eid: Any,
        reason: str,
    ) -> list[dict]:
        """当时间点 `tp_id` 的 `entity_id` 从 `old_eid` 改绑为 `new_eid` 时，自动同步依附于该时间点的职掌、冲突、算子与事件参与者。"""
        tp_tok = token(tp_id)
        old_etok = token(old_eid)
        new_etok = token(new_eid)
        if old_etok == new_etok:
            return []
        ops: list[dict] = []
        tp_row = state["Timepoints"].get(tp_tok) or {}
        touched_event_ids: set[str] = set()
        if tp_row.get("event_id") is not None:
            touched_event_ids.add(token(tp_row["event_id"]))

        for da in list(state.get("DutyAssignments", {}).values()):
            if da.get("timepoint_id") is not None and token(da["timepoint_id"]) == tp_tok and token(da.get("entity_id")) == old_etok:
                ops.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="DutyAssignments",
                    target_id=da["id"],
                    after={"entity_id": new_eid},
                    automatic=True,
                    reason=reason,
                ))
                if da.get("event_id") is not None:
                    touched_event_ids.add(token(da["event_id"]))

        for dc in list(state.get("DataConflicts", {}).values()):
            if dc.get("timepoint_id") is not None and token(dc["timepoint_id"]) == tp_tok and dc.get("entity_id") is not None and token(dc["entity_id"]) == old_etok:
                ops.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="DataConflicts",
                    target_id=dc["id"],
                    after={"entity_id": new_eid},
                    automatic=True,
                    reason=reason,
                ))

        # 1) 该时间点自有的非关系算子
        for ao in list(state.get("AtomicOperations", {}).values()):
            if ao.get("relation_id") is None and ao.get("timepoint_id") is not None and token(ao["timepoint_id"]) == tp_tok:
                srcs = _json_load(ao.get("source_ids_json"), [])
                tgts = _json_load(ao.get("target_ids_json"), [])
                ek = ao.get("edge_kind")
                new_srcs = [new_eid if token(x) == old_etok else x for x in srcs]
                new_tgts = list(tgts) if ek == "E_D" else [new_eid if token(x) == old_etok else x for x in tgts]
                if new_srcs != srcs or new_tgts != tgts:
                    pl = dict(_json_load(ao.get("payload_json"), {}))
                    if "sources" in pl and isinstance(pl["sources"], list):
                        pl["sources"] = [self._entity_title(state, x) for x in new_srcs]
                    if ek != "E_D" and "targets" in pl and isinstance(pl["targets"], list):
                        pl["targets"] = [self._entity_title(state, x) for x in new_tgts]
                    if len(new_srcs) == 1 and "source" in pl:
                        pl["source"] = self._entity_title(state, new_srcs[0])
                    if ek != "E_D" and len(new_tgts) == 1 and "target" in pl:
                        pl["target"] = self._entity_title(state, new_tgts[0])
                    ops.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="update",
                        table="AtomicOperations",
                        target_id=ao["id"],
                        after={
                            "source_ids_json": json.dumps(new_srcs, ensure_ascii=False),
                            "target_ids_json": json.dumps(new_tgts, ensure_ascii=False),
                            "payload_json": json.dumps(pl, ensure_ascii=False),
                        },
                        automatic=True,
                        reason=reason,
                    ))
                if ao.get("event_id") is not None:
                    touched_event_ids.add(token(ao["event_id"]))

        # 2) 以该时间点为端点的关系边及其关联算子
        for rel in list(state.get("Relationships", {}).values()):
            stp_id, otp_id = _rel_tp_ids(rel)
            sub_moved = token(stp_id) == tp_tok
            obj_moved = token(otp_id) == tp_tok
            if not (sub_moved or obj_moved):
                continue
            if rel.get("event_id") is not None:
                touched_event_ids.add(token(rel["event_id"]))
            stp = state["Timepoints"].get(token(stp_id)) or {}
            otp = state["Timepoints"].get(token(otp_id)) or {}
            cur_s_eid = stp.get("entity_id")
            cur_o_eid = otp.get("entity_id")
            prev_s_eid = old_eid if sub_moved else cur_s_eid
            prev_o_eid = old_eid if obj_moved else cur_o_eid
            covering = self._find_covering_relation_aos(
                state,
                rel["id"],
                rel.get("event_id"),
                rel.get("relation_type") or "",
                prev_s_eid,
                prev_o_eid,
            )
            for ao in covering:
                if token(ao["id"]) not in state["AtomicOperations"]:
                    continue
                if ao.get("event_id") is not None:
                    touched_event_ids.add(token(ao["event_id"]))
                pairs = self._ao_directed_pairs(ao)
                pl = dict(_json_load(ao.get("payload_json"), {}))
                if "sources" in pl:
                    pl["sources"] = [self._entity_title(state, cur_s_eid)]
                if "targets" in pl:
                    pl["targets"] = [self._entity_title(state, cur_o_eid)]
                if "source" in pl:
                    pl["source"] = self._entity_title(state, cur_s_eid)
                if "target" in pl:
                    pl["target"] = self._entity_title(state, cur_o_eid)
                if len(pairs) > 1:
                    ops.append(self._detach_pair_from_multi_edge_ao(
                        state,
                        ao=ao,
                        rel_id=rel["id"],
                        relation_type=rel.get("relation_type") or "",
                        old_s_eid=prev_s_eid,
                        old_o_eid=prev_o_eid,
                        group_id=group_id,
                        reason=reason,
                    ))
                    ao_tp_id = stp_id if _is_split_op(ao) else otp_id
                    ops.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="insert",
                        table="AtomicOperations",
                        target_id=f"tmp:{uuid.uuid4().hex}",
                        after={
                            "event_id": ao.get("event_id") or rel.get("event_id"),
                            "timepoint_id": ao_tp_id,
                            "relation_id": rel["id"],
                            "axis": ao["axis"],
                            "op": ao["op"],
                            "edge_kind": ao.get("edge_kind"),
                            "subtype_code": ao.get("subtype_code"),
                            "subtype_label": ao.get("subtype_label"),
                            "source_ids_json": json.dumps([cur_s_eid], ensure_ascii=False),
                            "target_ids_json": json.dumps([cur_o_eid], ensure_ascii=False),
                            "payload_json": json.dumps(pl, ensure_ascii=False),
                        },
                        automatic=True,
                        reason=reason,
                    ))
                else:
                    ops.append(self._new_operation(
                        state,
                        group_id=group_id,
                        action="update",
                        table="AtomicOperations",
                        target_id=ao["id"],
                        after={
                            "relation_id": rel["id"],
                            "source_ids_json": json.dumps([cur_s_eid], ensure_ascii=False),
                            "target_ids_json": json.dumps([cur_o_eid], ensure_ascii=False),
                            "payload_json": json.dumps(pl, ensure_ascii=False),
                        },
                        automatic=True,
                        reason=reason,
                    ))

        # 3) 同步受影响 Events 的 participants_json
        new_title = self._entity_title(state, new_eid)
        for ev_tok in sorted(touched_event_ids):
            ev = state.get("Events", {}).get(ev_tok)
            if not ev:
                continue
            old_still_in_ev = (
                any(token(t.get("event_id")) == ev_tok and token(t.get("entity_id")) == old_etok for t in state["Timepoints"].values())
                or any(token(da.get("event_id")) == ev_tok and token(da.get("entity_id")) == old_etok for da in state.get("DutyAssignments", {}).values())
                or any(
                    token(ao.get("event_id")) == ev_tok
                    and (
                        any(token(x) == old_etok for x in _json_load(ao.get("source_ids_json"), []))
                        or (ao.get("edge_kind") != "E_D" and any(token(x) == old_etok for x in _json_load(ao.get("target_ids_json"), [])))
                    )
                    for ao in state.get("AtomicOperations", {}).values()
                )
            )
            parts = _json_load(ev.get("participants_json"), [])
            use_dict = any(isinstance(p, dict) for p in parts) or not parts
            new_parts = []
            seen_eids: set[str] = set()
            for p in parts:
                p_eid = p.get("entity_id") if isinstance(p, dict) else p
                p_tok = token(p_eid) if p_eid is not None else ""
                if p_tok == old_etok and not old_still_in_ev:
                    if new_etok not in seen_eids:
                        seen_eids.add(new_etok)
                        new_parts.append({"entity_id": new_eid, "title": new_title} if isinstance(p, dict) else new_eid)
                    continue
                if p_tok:
                    if p_tok in seen_eids:
                        continue
                    seen_eids.add(p_tok)
                new_parts.append(p)
            if new_etok not in seen_eids:
                seen_eids.add(new_etok)
                new_parts.append({"entity_id": new_eid, "title": new_title} if use_dict else new_eid)
            if new_parts != parts:
                ops.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="Events",
                    target_id=ev["id"],
                    after={"participants_json": json.dumps(new_parts, ensure_ascii=False)},
                    automatic=True,
                    reason=reason,
                ))
        return ops

    def _expand_citation_operation(
        self,
        state: dict,
        group_id: str,
        action: str,
        target_id: Any,
        after_input: dict | None,
        reason: str,
    ) -> list[dict]:
        """展开对 `Citations` 表的一等原子增改删操作（支持引文无损跨记录重绑与自动去重合并）。"""
        operations: list[dict] = []
        if action == "insert":
            raw_in = dict(after_input or {})
            t_table = str(raw_in.get("target_table") or "").strip()
            if t_table not in ATOMIC_CITATION_TARGET_TABLES:
                raise RevisionError(
                    f"新增引文的 target_table 必须是 {', '.join(ATOMIC_CITATION_TARGET_TABLES)}",
                    code="INVALID_CITATION_TARGET",
                )
            t_ref = raw_in.get("target_id")
            if t_ref in (None, "") or token(t_ref) not in state.get(t_table, {}):
                raise RevisionError(f"引文指向的目标记录 {t_table}#{t_ref} 不存在", code="ROW_NOT_FOUND", status=404)
            actual_t_ref = state[t_table][token(t_ref)][ROW_KEYS[t_table]]
            cit_text = str(raw_in.get("citation") or "").strip()
            quo_text = str(raw_in.get("quotation") or "").strip()
            if not cit_text and not quo_text:
                raise RevisionError("引文的 citation 与 quotation 至少有一项非空", code="MISSING_CITATION_CONTENT")
            raw_deid = raw_in.get("dict_entry_id")
            if isinstance(raw_deid, int) and raw_deid >= 0:
                deid = raw_deid
            elif isinstance(raw_deid, str) and raw_deid.strip().isdigit():
                deid = int(raw_deid.strip())
            else:
                deid = self._infer_dict_entry_id(state, t_table, actual_t_ref)
            src_doc = str(raw_in.get("source_doc_id") or "").strip() or None
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="insert",
                table="Citations",
                target_id=target_id,
                after={
                    "target_table": t_table,
                    "target_id": actual_t_ref,
                    "dict_entry_id": deid,
                    "citation": cit_text,
                    "quotation": quo_text,
                    "source_doc_id": src_doc,
                },
                automatic=False,
                reason=reason,
            ))
            return operations

        current = state["Citations"].get(token(target_id))
        if current is None:
            raise RevisionError(f"引文 {target_id} 不存在", code="ROW_NOT_FOUND", status=404)

        if action == "delete":
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="delete",
                table="Citations",
                target_id=current["id"],
                after=None,
                automatic=False,
                reason=reason,
            ))
            return operations

        raw_in = dict(after_input or {})
        t_table = str(raw_in.get("target_table") if "target_table" in raw_in else current.get("target_table") or "").strip()
        if t_table not in CITATION_TARGET_TABLES:
            raise RevisionError(f"非法的引文目标表：{t_table}", code="INVALID_CITATION_TARGET")
        t_ref = raw_in.get("target_id") if "target_id" in raw_in else current.get("target_id")
        if t_ref in (None, "") or token(t_ref) not in state.get(t_table, {}):
            raise RevisionError(f"引文指向的目标记录 {t_table}#{t_ref} 不存在", code="ROW_NOT_FOUND", status=404)
        actual_t_ref = state[t_table][token(t_ref)][ROW_KEYS[t_table]]
        cit_text = str(raw_in["citation"]).strip() if "citation" in raw_in and raw_in["citation"] is not None else str(current.get("citation") or "").strip()
        quo_text = str(raw_in["quotation"]).strip() if "quotation" in raw_in and raw_in["quotation"] is not None else str(current.get("quotation") or "").strip()
        if not cit_text and not quo_text:
            raise RevisionError("修改后引文的 citation 与 quotation 不能同时为空", code="MISSING_CITATION_CONTENT")

        if "dict_entry_id" in raw_in and raw_in["dict_entry_id"] is not None:
            raw_deid = raw_in["dict_entry_id"]
            deid = int(raw_deid) if (isinstance(raw_deid, int) or str(raw_deid).strip().isdigit()) else (current.get("dict_entry_id") or 0)
        else:
            deid = current.get("dict_entry_id") if isinstance(current.get("dict_entry_id"), int) else self._infer_dict_entry_id(state, t_table, actual_t_ref)
        src_doc = (
            (str(raw_in["source_doc_id"]).strip() or None)
            if "source_doc_id" in raw_in and raw_in["source_doc_id"] is not None
            else current.get("source_doc_id")
        )

        # 若重绑至新目标且该目标上已存在逐字相同的 (citation, quotation)，自动去重合并而不产生重复引文行
        existing_dup = next(
            (
                c
                for c in state["Citations"].values()
                if token(c["id"]) != token(current["id"])
                and c.get("target_table") == t_table
                and token(c.get("target_id")) == token(actual_t_ref)
                and str(c.get("citation") or "").strip() == cit_text
                and str(c.get("quotation") or "").strip() == quo_text
            ),
            None,
        )
        if existing_dup is not None:
            if (existing_dup.get("dict_entry_id") in (None, 0)) and deid > 0:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="Citations",
                    target_id=existing_dup["id"],
                    after={"dict_entry_id": deid},
                    automatic=True,
                    reason=reason,
                ))
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="delete",
                table="Citations",
                target_id=current["id"],
                after=None,
                automatic=False,
                reason=reason,
            ))
            return operations

        updated = dict(current)
        updated.update({
            "target_table": t_table,
            "target_id": actual_t_ref,
            "dict_entry_id": deid,
            "citation": cit_text,
            "quotation": quo_text,
            "source_doc_id": src_doc,
        })
        operations.append(self._new_operation(
            state,
            group_id=group_id,
            action="update",
            table="Citations",
            target_id=current["id"],
            after=updated,
            automatic=False,
            reason=reason,
        ))
        return operations

    def _expand_strict_entity_delete(
        self,
        state: dict,
        group_id: str,
        entity_id: Any,
        reason: str,
        prior_operations: list[dict],
    ) -> list[dict]:
        """在 `strict_atomic` 模式下删除已腾空时间点与引文的实体；若同事务前序步骤将其记录迁往唯一目标实体，则自动归并别称与 canonical 指针。"""
        eid_tok = token(entity_id)
        if eid_tok not in state["Entities"]:
            raise RevisionError("实体不存在或已在草稿中删除", code="ROW_NOT_FOUND", status=404)
        rem_tps = sorted(
            [tp["id"] for tp in state["Timepoints"].values() if token(tp.get("entity_id")) == eid_tok],
            key=lambda x: str(x),
        )
        if rem_tps:
            raise RevisionError(
                f"实体 {entity_id} 名下仍存在时间点：{rem_tps}，请先通过 Timepoints.update 迁移或 Timepoints.delete 删除",
                code="DEPENDENCY_REMAINING",
            )
        rem_cites = sorted(
            [
                c["id"]
                for c in state["Citations"].values()
                if c.get("target_table") == "Entities" and token(c.get("target_id")) == eid_tok
            ],
            key=lambda x: str(x),
        )
        if rem_cites:
            raise RevisionError(
                f"实体 {entity_id} 名下仍挂有实体级引文：{rem_cites}，请先通过 Citations.update 迁移或显式执行 Citations.delete",
                code="PROVENANCE_REMAINING",
            )

        migrated_targets: set[str] = set()
        for op in prior_operations:
            if op["action"] != "update" or op.get("before") is None or op.get("after") is None:
                continue
            if op["target_table"] == "Timepoints" and token(op["before"].get("entity_id")) == eid_tok:
                tgt = op["after"].get("entity_id")
                if tgt is not None and token(tgt) != eid_tok and token(tgt) in state["Entities"]:
                    migrated_targets.add(token(tgt))
            elif (
                op["target_table"] == "Citations"
                and op["before"].get("target_table") == "Entities"
                and token(op["before"].get("target_id")) == eid_tok
                and op["after"].get("target_table") == "Entities"
            ):
                tgt = op["after"].get("target_id")
                if tgt is not None and token(tgt) != eid_tok and token(tgt) in state["Entities"]:
                    migrated_targets.add(token(tgt))

        if len(migrated_targets) == 1:
            into_tok = next(iter(migrated_targets))
            into_pk = state["Entities"][into_tok]["id"]
            return self._expand_entity_merge(state, group_id, entity_id, into_pk, reason)
        return self._expand_entity_delete(state, group_id, entity_id, reason)

    def _expand_manual_operation(
        self,
        state: dict,
        group_id: str,
        request: dict,
        reason: str,
        evidence: list[dict],
        *,
        strict_atomic: bool = False,
        prior_operations: list[dict] | None = None,
    ) -> list[dict]:
        """将前端或校订代理提交的一条编辑请求展开为原生 V2 10 表可逆原子操作序列。"""
        action = request.get("action")
        table = request.get("target_table")
        target_id = request.get("target_id")
        after_input = request.get("after")
        self._ensure_editable(table, action, after_input)
        if action != "insert" and target_id is None:
            raise RevisionError("操作缺少 target_id", code="MISSING_TARGET_ID")
        if action == "insert" and target_id is None:
            target_id = f"tmp:{uuid.uuid4().hex}"
        elif isinstance(target_id, str) and not is_temp(target_id) and target_id.strip().isdigit():
            target_id = int(target_id.strip())

        prev_flag = getattr(self, "_active_strict_atomic", False)
        self._active_strict_atomic = strict_atomic
        try:
            operations: list[dict] = []
            legacy_entity_quotation = ""
            if table == "Citations":
                return self._expand_citation_operation(state, group_id, action, target_id, after_input, reason)
            if table == "Entities" and action == "insert":
                title = str(after_input["title"]).strip()
                entity_type = after_input["type"]
                legacy_entity_quotation = str(after_input.get("quotation") or "").strip()
                if not strict_atomic:
                    duplicate = next(
                        (
                            row
                            for row in state["Entities"].values()
                            if row.get("type") == entity_type and str(row.get("title") or "").strip() == title
                        ),
                        None,
                    )
                    if duplicate is not None:
                        raise RevisionError(
                            f"已有同名{entity_type}实体（{duplicate['id']}），请直接关联该实体",
                            code="DUPLICATE_ENTITY",
                        )
                inst_cat = str(after_input.get("inst_category") or "").strip() or None
                after = {
                    "title": title,
                    "type": entity_type,
                    "canonical_entity_id": target_id,
                    "inst_category": inst_cat if entity_type == "机构" else None,
                    "identity_note": str(after_input.get("identity_note") or "").strip() or None,
                    "source_entry_id": after_input.get("source_entry_id"),
                }
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="insert",
                    table="Entities",
                    target_id=target_id,
                    after=after,
                    automatic=False,
                    reason=reason,
                ))
            elif table == "Entities" and action == "update":
                current = state["Entities"].get(token(target_id))
                if current is None:
                    raise RevisionError("待修改的实体不存在", code="NOT_FOUND", status=404)
                updated = dict(current)
                if "title" in after_input:
                    updated["title"] = str(after_input["title"]).strip()
                if "inst_category" in after_input:
                    val = after_input["inst_category"]
                    updated["inst_category"] = str(val).strip() if val not in (None, "") else None
                if "identity_note" in after_input:
                    val = after_input["identity_note"]
                    updated["identity_note"] = str(val).strip() if val not in (None, "") else None
                if "canonical_entity_id" in after_input:
                    canon_ref = after_input["canonical_entity_id"]
                    canon_ent = state["Entities"].get(token(canon_ref))
                    if canon_ent is None:
                        raise RevisionError("canonical_entity_id 指向的实体不存在", code="INVALID_ENTITY")
                    if canon_ent.get("type") != current.get("type"):
                        raise RevisionError("canonical_entity_id 必须指向同类型实体", code="ENTITY_TYPE_MISMATCH")
                    updated["canonical_entity_id"] = canon_ent["id"]
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="Entities",
                    target_id=current["id"],
                    after=updated,
                    automatic=False,
                    reason=reason,
                ))
            elif table == "Entities" and action == "split":
                operations.extend(self._expand_entity_split(state, group_id, target_id, after_input, reason))
            elif table == "Entities" and action == "delete":
                if strict_atomic:
                    operations.extend(
                        self._expand_strict_entity_delete(
                            state, group_id, target_id, reason, prior_operations or []
                        )
                    )
                else:
                    operations.extend(self._expand_entity_delete(state, group_id, target_id, reason))
            elif table == "Entities":
                operations.extend(self._expand_entity_merge(state, group_id, target_id, after_input["into"], reason))
            elif table == "Timepoints":
                operations.extend(
                    self._expand_timepoint_operation(state, group_id, action, target_id, after_input, reason)
                )
            else:
                operations.extend(
                    self._expand_relationship_operation(state, group_id, action, target_id, after_input, reason)
                )
        finally:
            self._active_strict_atomic = prev_flag

        manual = next((operation for operation in operations if not operation["automatic"]), None)
        merge_into = after_input.get("into") if table == "Entities" and action == "merge" else None
        if manual and (manual["action"] != "delete" or merge_into is not None):
            cite_target_id = merge_into if merge_into is not None else target_id
            dict_entry_id = self._infer_dict_entry_id(state, table, cite_target_id)
            has_new_evidence = False
            for item in evidence:
                if item["mode"] != "new":
                    continue
                has_new_evidence = True
                citation_id = f"tmp:{uuid.uuid4().hex}"
                citation_after = {
                    "target_table": table,
                    "target_id": cite_target_id,
                    "dict_entry_id": dict_entry_id,
                    "citation": item["citation"],
                    "quotation": item["quotation"] or legacy_entity_quotation,
                    "source_doc_id": None,
                }
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="insert",
                    table="Citations",
                    target_id=citation_id,
                    after=citation_after,
                    automatic=True,
                    reason=reason,
                ))
            if table == "Entities" and action == "insert" and legacy_entity_quotation and not has_new_evidence:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="insert",
                    table="Citations",
                    target_id=f"tmp:{uuid.uuid4().hex}",
                    after={
                        "target_table": "Entities",
                        "target_id": cite_target_id,
                        "dict_entry_id": dict_entry_id,
                        "citation": "",
                        "quotation": legacy_entity_quotation,
                        "source_doc_id": None,
                    },
                    automatic=True,
                    reason=reason,
                ))
        return operations

    def delete_entity_preview(self, entity_id: Any) -> dict:
        """在不改动当前草稿的前提下预览删除指定实体将波及的 V2 各表记录计数与联动更新数。"""
        with self._lock, self._revision_connection() as connection:
            self._assert_editable_state(connection)
            state = self._materialize(connection)
            raw_ent = state["Entities"].get(token(entity_id))
            if raw_ent is None:
                raise RevisionError("实体不存在或已在草稿中删除", code="ROW_NOT_FOUND", status=404)
            entity = dict(raw_ent)
            ent_quotes = [
                str(c.get("quotation") or "").strip()
                for c in state["Citations"].values()
                if c.get("target_table") == "Entities"
                and token(c.get("target_id")) == token(entity_id)
                and str(c.get("quotation") or "").strip()
            ]
            entity["quotation"] = ent_quotes[0] if ent_quotes else ""
            operations = self._expand_entity_delete(state, "preview", entity_id, "")
            counts = {table: 0 for table in SUPPORTED_TABLES}
            for operation in operations:
                if operation["action"] == "delete":
                    counts[operation["target_table"]] += 1
            return {
                "entity": entity,
                "counts": counts,
                "total": sum(counts.values()),
                "updated_records": sum(op["action"] == "update" for op in operations),
            }

    def _expand_entity_delete(self, state: dict, group_id: str, entity_id: Any, reason: str) -> list[dict]:
        """将删除单个实体的请求展开为覆盖 V2 10 表的外键安全、双向可逆原子操作序列。"""
        eid_tok = token(entity_id)
        if eid_tok not in state["Entities"]:
            raise RevisionError("实体不存在或已在草稿中删除", code="ROW_NOT_FOUND", status=404)

        deleted = {table: set() for table in SUPPORTED_TABLES}
        deleted["Entities"].add(eid_tok)
        deleted["EntityAliases"] = {
            k for k, r in state["EntityAliases"].items() if token(r.get("entity_id")) == eid_tok
        }
        deleted["Timepoints"] = {
            k for k, r in state["Timepoints"].items() if token(r.get("entity_id")) == eid_tok
        }
        deleted["NormalizedTimes"] = set(state["NormalizedTimes"]) & deleted["Timepoints"]
        deleted["Relationships"] = {
            k
            for k, r in state["Relationships"].items()
            if token(_rel_tp_ids(r)[0]) in deleted["Timepoints"]
            or token(_rel_tp_ids(r)[1]) in deleted["Timepoints"]
        }
        deleted["DutyAssignments"] = {
            k
            for k, r in state["DutyAssignments"].items()
            if token(r.get("entity_id")) == eid_tok or token(r.get("timepoint_id")) in deleted["Timepoints"]
        }
        deleted["DutyEvolutions"] = {
            k
            for k, r in state["DutyEvolutions"].items()
            if r.get("timepoint_id") is not None and token(r.get("timepoint_id")) in deleted["Timepoints"]
        }
        deleted["DataConflicts"] = {
            k
            for k, r in state["DataConflicts"].items()
            if (r.get("entity_id") is not None and token(r.get("entity_id")) == eid_tok)
            or (r.get("timepoint_id") is not None and token(r.get("timepoint_id")) in deleted["Timepoints"])
            or (r.get("relation_id") is not None and token(r.get("relation_id")) in deleted["Relationships"])
        }

        ao_updates: list[tuple[Any, dict]] = []
        for k, ao in state["AtomicOperations"].items():
            srcs = _json_load(ao.get("source_ids_json"), [])
            tgts = _json_load(ao.get("target_ids_json"), [])
            ek = ao.get("edge_kind")
            part_ids = {token(x) for x in srcs} | ({token(x) for x in tgts} if ek != "E_D" else set())
            rel_deleted = ao.get("relation_id") is not None and token(ao["relation_id"]) in deleted["Relationships"]
            tp_deleted = ao.get("timepoint_id") is not None and token(ao["timepoint_id"]) in deleted["Timepoints"]
            ent_involved = eid_tok in part_ids
            if not (rel_deleted or tp_deleted or ent_involved):
                continue

            if ek == "E_D" or ao.get("op") in ("Add", "Remove") or _is_retype_op(ao) or _is_reweight_op(ao):
                deleted["AtomicOperations"].add(k)
                continue

            new_srcs = [s for s in srcs if token(s) != eid_tok]
            new_tgts = [t for t in tgts if token(t) != eid_tok]
            rem_pairs = [(s, t) for s in new_srcs for t in new_tgts if token(s) != token(t)]
            if not rem_pairs:
                deleted["AtomicOperations"].add(k)
                continue

            payload = dict(_json_load(ao.get("payload_json"), {}))
            if "targets" in payload and isinstance(payload["targets"], list):
                payload["targets"] = [self._entity_title(state, tid) for tid in new_tgts]
            if "sources" in payload and isinstance(payload["sources"], list):
                payload["sources"] = [self._entity_title(state, sid) for sid in new_srcs]
            if len(new_srcs) == 1 and "source" in payload:
                payload["source"] = self._entity_title(state, new_srcs[0])
            if len(new_tgts) == 1 and "target" in payload:
                payload["target"] = self._entity_title(state, new_tgts[0])

            sibling = self._find_surviving_sibling_relation(
                state,
                exclude_rel_ids=deleted["Relationships"],
                event_id=ao.get("event_id"),
                edge_kind=ek,
                remaining_pairs=rem_pairs,
            )
            new_rel_id = ao.get("relation_id")
            if rel_deleted:
                new_rel_id = sibling["id"] if sibling is not None else None
            new_tp_id = ao.get("timepoint_id")
            if tp_deleted:
                if sibling is not None:
                    sib_s, sib_o = _rel_tp_ids(sibling)
                    new_tp_id = sib_s if _is_split_op(ao) else sib_o
                else:
                    new_tp_id = None
            ao_updates.append((
                ao["id"],
                {
                    "relation_id": new_rel_id,
                    "timepoint_id": new_tp_id,
                    "source_ids_json": json.dumps(new_srcs, ensure_ascii=False),
                    "target_ids_json": json.dumps(new_tgts, ensure_ascii=False),
                    "payload_json": json.dumps(payload, ensure_ascii=False),
                },
            ))

        # 判断哪些 Events 已完全空悬可删除，哪些存活 Events 需剥离 participants_json
        event_updates: list[tuple[Any, dict]] = []
        for k, ev in state["Events"].items():
            still_used = (
                any(token(r.get("event_id")) == k and rk not in deleted["Timepoints"] for rk, r in state["Timepoints"].items())
                or any(token(r.get("event_id")) == k and rk not in deleted["Relationships"] for rk, r in state["Relationships"].items())
                or any(token(r.get("event_id")) == k and rk not in deleted["AtomicOperations"] for rk, r in state["AtomicOperations"].items())
                or any(token(r.get("event_id")) == k and rk not in deleted["DutyAssignments"] for rk, r in state["DutyAssignments"].items())
                or any(token(r.get("event_id")) == k and rk not in deleted["DutyEvolutions"] for rk, r in state["DutyEvolutions"].items())
            )
            parts = _json_load(ev.get("participants_json"), [])
            filtered_parts = [
                p
                for p in parts
                if not (
                    (isinstance(p, dict) and token(p.get("entity_id")) == eid_tok)
                    or (not isinstance(p, dict) and token(p) == eid_tok)
                )
            ]
            if not still_used and filtered_parts != parts:
                deleted["Events"].add(k)
            elif not still_used and any(
                (token(r.get("event_id")) == k and rk in deleted[tbl])
                for tbl in ("Timepoints", "Relationships", "AtomicOperations", "DutyAssignments", "DutyEvolutions")
                for rk, r in state[tbl].items()
            ):
                deleted["Events"].add(k)
            elif filtered_parts != parts:
                event_updates.append((
                    ev["id"],
                    {"participants_json": json.dumps(filtered_parts, ensure_ascii=False)},
                ))

        for k, c in state["Citations"].items():
            if token(c.get("target_id")) in deleted.get(c.get("target_table"), set()):
                deleted["Citations"].add(k)

        operations: list[dict] = []
        # 1. 先解除存活记录对将被删实体／时间点／关系的引用（反向回滚时将在记录重插之后恢复）
        for k, ent in list(state["Entities"].items()):
            if k != eid_tok and ent.get("canonical_entity_id") is not None and token(ent["canonical_entity_id"]) == eid_tok:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="Entities",
                    target_id=ent["id"],
                    after={"canonical_entity_id": ent["id"]},
                    automatic=True,
                    reason=reason,
                ))
        for ao_id, ao_after in ao_updates:
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table="AtomicOperations",
                target_id=ao_id,
                after=ao_after,
                automatic=True,
                reason=reason,
            ))
        for ev_id, ev_after in event_updates:
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table="Events",
                target_id=ev_id,
                after=ev_after,
                automatic=True,
                reason=reason,
            ))

        # 2. 严格按子表 -> 父表顺序删除（反向回滚时自动变为父表 -> 子表插入）
        delete_order = (
            "Citations",
            "DataConflicts",
            "AtomicOperations",
            "DutyAssignments",
            "DutyEvolutions",
            "Relationships",
            "NormalizedTimes",
            "Timepoints",
            "EntityAliases",
            "Events",
            "Entities",
        )
        for table in delete_order:
            for key in sorted(deleted[table], key=lambda x: (not x.isdigit(), int(x) if x.isdigit() else x)):
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table=table,
                    target_id=state[table][key][ROW_KEYS[table]],
                    after=None,
                    automatic=table != "Entities",
                    reason=reason,
                ))
        return operations

    def _expand_entity_split(
        self,
        state: dict,
        group_id: str,
        source_id: Any,
        after_input: dict,
        reason: str,
    ) -> list[dict]:
        """在 V2 10 表架构上将误合并实体 `source_id` 原子拆分为原实体 + 新实体，无损迁移指定时间点及其关联关系与职掌。"""
        src_tok = token(source_id)
        source = state["Entities"].get(src_tok)
        if source is None:
            raise RevisionError("待拆分的实体不存在", code="ROW_NOT_FOUND", status=404)

        new_title = str(after_input.get("new_title") or "").strip()
        if not new_title:
            raise RevisionError("拆分实体必须提供新实体名称 new_title", code="MISSING_TITLE")

        raw_tp_ids = after_input.get("timepoint_ids") or []
        moved_tp_tokens: set[str] = set()
        moved_tp_pks: list[Any] = []
        for raw_tid in raw_tp_ids:
            tk = token(raw_tid)
            if tk in moved_tp_tokens:
                continue
            tp_row = state["Timepoints"].get(tk)
            if tp_row is None:
                raise RevisionError(f"待迁移的时间点 {raw_tid} 不存在", code="ROW_NOT_FOUND", status=404)
            if token(tp_row.get("entity_id")) != src_tok:
                raise RevisionError(f"时间点 {raw_tid} 不属于实体 {source_id}", code="INVALID_SPLIT")
            moved_tp_tokens.add(tk)
            moved_tp_pks.append(tp_row["id"])

        if not moved_tp_pks:
            raise RevisionError("拆分实体必须指定至少一个有效的时间点", code="INVALID_SPLIT")

        all_src_tp_tokens = {
            tk for tk, tp in state["Timepoints"].items() if token(tp.get("entity_id")) == src_tok
        }
        if len(moved_tp_tokens) >= len(all_src_tp_tokens) and len(all_src_tp_tokens) > 0:
            raise RevisionError(
                "不能把原实体的全部时间点都迁走（若全归同一实体请直接修改名称，无需拆分）",
                code="INVALID_SPLIT",
            )

        new_cat = after_input.get("new_inst_category")
        if new_cat in (None, ""):
            new_cat = source.get("inst_category")
        else:
            new_cat = str(new_cat).strip()

        new_id = f"tmp:{uuid.uuid4().hex}"
        new_entity_after = {
            "title": new_title,
            "type": source.get("type"),
            "canonical_entity_id": new_id,
            "inst_category": new_cat,
            "identity_note": str(after_input.get("new_identity_note") or "").strip() or None,
        }

        operations: list[dict] = []
        operations.append(self._new_operation(
            state,
            group_id=group_id,
            action="insert",
            table="Entities",
            target_id=new_id,
            after=new_entity_after,
            automatic=False,
            reason=reason,
        ))

        source_new_title = str(after_input.get("source_new_title") or "").strip()
        if source_new_title and source_new_title != str(source.get("title") or "").strip():
            updated_src = dict(source)
            updated_src["title"] = source_new_title
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table="Entities",
                target_id=source["id"],
                after=updated_src,
                automatic=True,
                reason=reason,
            ))

        for tp_pk in moved_tp_pks:
            tp_row = dict(state["Timepoints"][token(tp_pk)])
            tp_row["entity_id"] = new_id
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table="Timepoints",
                target_id=tp_pk,
                after=tp_row,
                automatic=True,
                reason=reason,
            ))

        # 同步迁移挂在这些时间点上的 DutyAssignments（Relationships 通过 subject_tp_id/object_tp_id 自动跟随）
        for da_key, da in list(state.get("DutyAssignments", {}).items()):
            if token(da.get("entity_id")) == src_tok and da.get("timepoint_id") is not None and token(da["timepoint_id"]) in moved_tp_tokens:
                updated_da = dict(da)
                updated_da["entity_id"] = new_id
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="DutyAssignments",
                    target_id=da["id"],
                    after=updated_da,
                    automatic=True,
                    reason=reason,
                ))

        # 同步迁移关联的 AtomicOperations 实体指针
        moved_rel_tokens = {
            rk for rk, rel in state.get("Relationships", {}).items()
            if token(rel.get("subject_tp_id")) in moved_tp_tokens or token(rel.get("object_tp_id")) in moved_tp_tokens
        }
        for ao_key, ao in list(state.get("AtomicOperations", {}).items()):
            touches_moved = (
                (ao.get("timepoint_id") is not None and token(ao["timepoint_id"]) in moved_tp_tokens)
                or (ao.get("relation_id") is not None and token(ao["relation_id"]) in moved_rel_tokens)
            )
            if not touches_moved:
                continue
            changed_ao = False
            updated_ao = dict(ao)
            if ao.get("subject_entity_id") is not None and token(ao["subject_entity_id"]) == src_tok:
                updated_ao["subject_entity_id"] = new_id
                changed_ao = True
            if ao.get("object_entity_id") is not None and token(ao["object_entity_id"]) == src_tok:
                updated_ao["object_entity_id"] = new_id
                changed_ao = True
            if changed_ao:
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="update",
                    table="AtomicOperations",
                    target_id=ao["id"],
                    after=updated_ao,
                    automatic=True,
                    reason=reason,
                ))

        return operations

    def _expand_entity_merge(
        self,
        state: dict,
        group_id: str,
        source_id: Any,
        into_id: Any,
        reason: str,
    ) -> list[dict]:
        """在 V2 10 表架构上将重复源实体 `source_id` 无损并入同类型目标实体 `into_id`。"""
        src_tok = token(source_id)
        into_tok = token(into_id)
        source = state["Entities"].get(src_tok)
        into = state["Entities"].get(into_tok)
        if source is None or into is None:
            raise RevisionError("合并的实体不存在", code="ROW_NOT_FOUND", status=404)
        if src_tok == into_tok:
            raise RevisionError("不能把实体合并到自身", code="INVALID_MERGE")
        if source.get("type") != into.get("type"):
            raise RevisionError("只能合并同类型的实体（机构并入机构、官职并入官职）", code="INVALID_MERGE")

        into_pk = into["id"]
        into_canon = into.get("canonical_entity_id") if into.get("canonical_entity_id") is not None else into_pk
        into_title = str(into.get("title") or "")
        operations: list[dict] = []

        def auto_update(table: str, target: Any, after: dict) -> None:
            operations.append(self._new_operation(
                state,
                group_id=group_id,
                action="update",
                table=table,
                target_id=target,
                after=after,
                automatic=True,
                reason=reason,
            ))

        for k, ent in list(state["Entities"].items()):
            if k == src_tok:
                continue
            if ent.get("canonical_entity_id") is not None and token(ent["canonical_entity_id"]) == src_tok:
                auto_update("Entities", ent["id"], {"canonical_entity_id": into_canon})

        into_aliases = {
            str(a.get("alias") or ""): a["id"]
            for a in state["EntityAliases"].values()
            if token(a.get("entity_id")) == into_tok
        }
        for a in list(state["EntityAliases"].values()):
            if token(a.get("entity_id")) != src_tok:
                continue
            alias_text = str(a.get("alias") or "")
            if alias_text in into_aliases:
                kept_alias_id = into_aliases[alias_text]
                for c in list(state["Citations"].values()):
                    if c.get("target_table") == "EntityAliases" and token(c.get("target_id")) == token(a["id"]):
                        auto_update("Citations", c["id"], {"target_id": kept_alias_id})
                operations.append(self._new_operation(
                    state,
                    group_id=group_id,
                    action="delete",
                    table="EntityAliases",
                    target_id=a["id"],
                    after=None,
                    automatic=True,
                    reason=reason,
                ))
            else:
                auto_update("EntityAliases", a["id"], {"entity_id": into_pk})
                into_aliases[alias_text] = a["id"]

        for tp in list(state["Timepoints"].values()):
            if token(tp.get("entity_id")) == src_tok:
                auto_update("Timepoints", tp["id"], {"entity_id": into_pk})

        for da in list(state["DutyAssignments"].values()):
            if token(da.get("entity_id")) == src_tok:
                auto_update("DutyAssignments", da["id"], {"entity_id": into_pk})

        for dc in list(state["DataConflicts"].values()):
            if dc.get("entity_id") is not None and token(dc["entity_id"]) == src_tok:
                auto_update("DataConflicts", dc["id"], {"entity_id": into_pk})

        for ao in list(state["AtomicOperations"].values()):
            srcs = _json_load(ao.get("source_ids_json"), [])
            tgts = _json_load(ao.get("target_ids_json"), [])
            ek = ao.get("edge_kind")
            changed_ao = False
            new_srcs = []
            for s in srcs:
                val = into_pk if token(s) == src_tok else s
                if token(s) == src_tok:
                    changed_ao = True
                if not any(token(x) == token(val) for x in new_srcs):
                    new_srcs.append(val)
            new_tgts = list(tgts)
            if ek != "E_D":
                new_tgts = []
                for t in tgts:
                    val = into_pk if token(t) == src_tok else t
                    if token(t) == src_tok:
                        changed_ao = True
                    if not any(token(x) == token(val) for x in new_tgts):
                        new_tgts.append(val)
            if changed_ao:
                auto_update("AtomicOperations", ao["id"], {
                    "source_ids_json": json.dumps(new_srcs, ensure_ascii=False),
                    "target_ids_json": json.dumps(new_tgts, ensure_ascii=False),
                })

        for ev in list(state["Events"].values()):
            parts = _json_load(ev.get("participants_json"), [])
            changed_ev = False
            new_parts = []
            seen_eids = set()
            for p in parts:
                if isinstance(p, dict) and p.get("entity_id") is not None:
                    if token(p["entity_id"]) == src_tok:
                        changed_ev = True
                        p = {**p, "entity_id": into_pk, "title": into_title}
                    eid_k = token(p["entity_id"])
                    if eid_k not in seen_eids:
                        seen_eids.add(eid_k)
                        new_parts.append(p)
                elif not isinstance(p, dict) and token(p) == src_tok:
                    changed_ev = True
                    if into_tok not in seen_eids:
                        seen_eids.add(into_tok)
                        new_parts.append(into_pk)
                else:
                    new_parts.append(p)
            if changed_ev:
                auto_update("Events", ev["id"], {
                    "participants_json": json.dumps(new_parts, ensure_ascii=False),
                })

        for c in list(state["Citations"].values()):
            if c.get("target_table") == "Entities" and token(c.get("target_id")) == src_tok:
                auto_update("Citations", c["id"], {"target_id": into_pk})

        operations.append(self._new_operation(
            state,
            group_id=group_id,
            action="delete",
            table="Entities",
            target_id=source_id,
            after=None,
            automatic=False,
            reason=reason,
        ))
        return operations

    def _normalize_evidence(self, state: dict, request: list, operation_request: dict) -> list[dict]:
        """校验并规范化前端随编辑请求提交的证据列表（支持复用已有 `Citations` 或新增出处／引文）。"""
        target_table = operation_request.get("target_table")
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
                same_target = (
                    row.get("target_table") == target_table
                    and token(row.get("target_id")) == token(target_id)
                )
                if not same_target:
                    raise RevisionError("已有证据不属于当前事实", code="EVIDENCE_TARGET_MISMATCH")
                result.append({
                    "mode": "existing",
                    "citation_id": row["id"],
                    "citation": row.get("citation") or "",
                    "quotation": row.get("quotation") or "",
                    "note": str(item.get("note") or ""),
                    "conflict_flag": int(bool(item.get("conflict_flag"))),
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
        *,
        dict_db: Path | None = None,
        dict_table: str = "chapter1t12",
    ):
        self.entries_db = Path(entries_db).resolve()
        self.dict_db = Path(dict_db).resolve() if dict_db is not None else None
        self.dict_table = dict_table
        self.revisions_db = Path(revisions_db or self.entries_db.with_suffix(".revisions.db")).resolve()
        self.normalizer = normalizer
        self._lock = threading.RLock()
        with self._entries_connection() as entries:
            self.has_normalized_times = self._table_exists(entries, "NormalizedTimes")
        self.revisions_db.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    @property
    def rollback_db(self) -> Path:
        return self.entries_db.with_name(f"{self.entries_db.stem}.latest-rollback{self.entries_db.suffix}")

    @property
    def rollback_revisions_db(self) -> Path:
        return self.revisions_db.with_name(
            f"{self.revisions_db.stem}.latest-rollback{self.revisions_db.suffix}"
        )

    @contextmanager
    def _revision_connection(self):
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
        with self._lock, self._revision_connection() as connection:
            if connection.execute("SELECT count(*) FROM DraftGroups").fetchone()[0]:
                raise RevisionError("存在未处理草稿，不能迁移字段基线", code="DRAFT_NOT_EMPTY")
            with self._entries_connection() as entries:
                fingerprint = self._content_fingerprint(entries)
            if fingerprint != self._meta(connection, "expected_fingerprint"):
                baseline_hash = hashlib.sha256(
                    f"v2-schema-baseline\n{fingerprint}".encode("utf-8")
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
        row = connection.execute("SELECT value FROM RevisionMeta WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None

    @staticmethod
    def _set_meta(connection: sqlite3.Connection, key: str, value: str) -> None:
        connection.execute(
            "INSERT INTO RevisionMeta(key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    def _file_marker(self) -> str:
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
        return connection.execute(
            f"SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone() is not None

    @staticmethod
    def _columns(connection: sqlite3.Connection, table: str, schema: str = "main") -> list[str]:
        return [row[1] for row in connection.execute(f'PRAGMA {schema}.table_info("{table}")')]

    def _active_groups(self, connection: sqlite3.Connection) -> list[sqlite3.Row]:
        cursor = connection.execute("SELECT cursor FROM RevisionWorkspace WHERE id=1").fetchone()[0]
        return list(
            connection.execute(
                "SELECT * FROM DraftGroups WHERE position <= ? ORDER BY position", (cursor,)
            )
        )

    def _draft_operations(self, connection: sqlite3.Connection) -> list[dict]:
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

    def _preview_version(self, connection: sqlite3.Connection) -> str:
        source = (self._meta(connection, "head"), self._file_marker(), self._draft_operations(connection))
        return hashlib.sha256(canonical_json(source).encode("utf-8")).hexdigest()

    def preview_version(self) -> str:
        with self._lock, self._revision_connection() as connection:
            return self._preview_version(connection)

    def add_group(self, payload: dict, *, expected_version: str | None = None) -> dict:
        reason = str(payload.get("reason") or "").strip()
        requests = payload.get("operations")
        if not isinstance(requests, list) or not requests:
            raise RevisionError("操作组不能为空", code="OPERATIONS_REQUIRED")
        with self._lock, self._revision_connection() as connection:
            self._assert_editable_state(connection)
            connection.commit()
            connection.execute("BEGIN IMMEDIATE")
            if expected_version is not None and self._preview_version(connection) != expected_version:
                raise RevisionError("预检期间底库或草稿已变化，请重新核查。", code="STALE_PREFLIGHT", status=409)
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
            strict_atomic = bool(payload.get("strict_atomic"))
            for request in requests:
                self._ensure_editable(request.get("target_table"), request.get("action"), request.get("after"))
                evidence = self._normalize_evidence(state, request.get("evidence", payload.get("evidence")), request)
                all_evidence.extend(evidence)
                all_operations.extend(
                    self._expand_manual_operation(
                        state,
                        group_id,
                        request,
                        reason,
                        evidence,
                        strict_atomic=strict_atomic,
                        prior_operations=all_operations,
                    )
                )
            if strict_atomic:
                touched_entity_toks = {
                    token(op["target_id"])
                    for op in all_operations
                    if op["target_table"] == "Entities" and op["action"] in ("insert", "update")
                }
                for etok in touched_entity_toks:
                    ent_row = state["Entities"].get(etok)
                    if not ent_row:
                        continue
                    e_type = ent_row.get("type")
                    e_title = str(ent_row.get("title") or "").strip()
                    dup = next(
                        (
                            other
                            for ok, other in state["Entities"].items()
                            if ok != etok
                            and other.get("type") == e_type
                            and str(other.get("title") or "").strip() == e_title
                        ),
                        None,
                    )
                    if dup is not None:
                        raise RevisionError(
                            f"已有同名{e_type}实体（{dup['id']}），请消歧名称或直接关联该实体",
                            code="DUPLICATE_ENTITY",
                        )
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
        return self._workspace_action("undo")

    def redo(self) -> dict:
        return self._workspace_action("redo")

    def discard(self) -> dict:
        return self._workspace_action("discard")

    def remove_group(self, group_id: str) -> dict:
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
                self._pre_ao_orphan_ids = self._collect_ao_orphan_citation_ids(connection)
                try:
                    realized = self._apply_operations(connection, draft_operations)
                    if reverts_hash:
                        target = connection.execute("SELECT result_fingerprint FROM RevisionCommits WHERE hash=?",
                                                    (reverts_hash,)).fetchone()
                        if not target or self._content_fingerprint(connection, "data") != target[0]:
                            raise RevisionError("恢复结果与历史版本不一致", code="RESTORE_MISMATCH")
                    self._database_checks(connection, realized, restoring=bool(reverts_hash))
                finally:
                    self._pre_ao_orphan_ids = None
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
    "CITATION_TARGET_TABLES",
    "EDITABLE_FIELDS",
    "EVENT_TYPES",
    "INSERTABLE_ENTITY_TYPES",
    "INSERTABLE_RELATION_TYPES",
    "LIFECYCLE_EFFECTS",
    "PREVIEW_PATCH_TABLES",
    "RELATION_SUBTYPES",
    "REVISION_SCHEMA_SQL",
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
