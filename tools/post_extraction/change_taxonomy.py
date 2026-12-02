"""机构演变变化最新统一标准（唯一真源，对应 Google Doc《宋代官制可视化 → 机构演变分类》）。

与旧版 change_facts.py（61 条试跑实验）彻底隔离。
本模块定义最新 7 大类 × 25 细类、引文归一化、多标签解析校验与安全映射函数，供批跑、迁移与人工修订服务共用。
"""

from __future__ import annotations

import re

CHANGE_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("存废变化", ("始置", "罢废", "复置", "名存实废")),
    ("改名与改置", ("改名", "改置")),
    ("分拆", ("分出独立机构", "分设下属机构", "整体拆分为新机构")),
    ("合并", ("并入既有机构", "部分并入", "合成新机构")),
    ("隶属变化", ("改隶", "转为独立", "划为下属", "多头统属／兼管")),
    ("职责与职掌变化", ("职事转入", "职事转出", "职掌扩大", "职掌收窄")),
    ("编制变化", ("增置职位", "省罢职位", "员额增减", "改为兼领", "官职改称")),
)

# 25 个标准细类 → 所属大类
CANONICAL_SUBTYPE_TO_GROUP: dict[str, str] = {
    subtype: group
    for group, subtypes in CHANGE_GROUPS
    for subtype in subtypes
}

CANONICAL_GROUPS: set[str] = {group for group, _ in CHANGE_GROUPS}
ALLOWED_CHANGE_GROUPS: set[str] = CANONICAL_GROUPS | {"待核", "非变化"}
ALLOWED_MODEL_TYPES: set[str] = set(CANONICAL_SUBTYPE_TO_GROUP) | {"非变化", "类外", "待核"}
ALLOWED_STORED_TYPES: set[str] = ALLOWED_MODEL_TYPES | {"未细分"}
REVIEW_STATUSES: tuple[str, ...] = ("已归类", "待核", "未判定", "非变化")

# 隔离的历史/同义输入兼容表：只用于入口归一化，绝不作为输出标准对外暴露
_INPUT_COMPAT_MAP: dict[str, tuple[str, str, bool]] = {
    "改称": ("改名与改置", "改名", False),
    "演变·改称": ("改名与改置", "改名", False),
    "演变·改置": ("改名与改置", "改置", False),
    "整体拆分为另一机构": ("分拆", "整体拆分为新机构", False),
    "一分为几": ("分拆", "整体拆分为新机构", False),
    "分出独立": ("分拆", "分出独立机构", False),
    "分设下属": ("分拆", "分设下属机构", False),
    "分拆": ("分拆", "未细分", True),
    "并入既有": ("合并", "并入既有机构", False),
    "演变·并入": ("合并", "并入既有机构", False),
    "合成另一机构": ("合并", "合成新机构", False),
    "演变·合并": ("合并", "合成新机构", False),
    "合并": ("合并", "未细分", True),
    "独立": ("隶属变化", "转为独立", False),
    "降为下属": ("隶属变化", "划为下属", False),
    "多头统属": ("隶属变化", "多头统属／兼管", False),
    "多头统属/兼管": ("隶属变化", "多头统属／兼管", False),
    "兼管": ("隶属变化", "多头统属／兼管", False),
    "职事移交": ("职责与职掌变化", "未细分", True),
    "编制·改为兼领": ("编制变化", "改为兼领", False),
    "编制·官职改称": ("编制变化", "官职改称", False),
    "官职改名": ("编制变化", "官职改称", False),
    # 对齐《09_形式化框架与演变分类.md》32 项标准细类兼容入口
    "机构改名": ("改名与改置", "改名", False),
    "机构改置": ("改名与改置", "改置", False),
    "职位改置": ("编制变化", "职位改置", False),
    "职位合并": ("编制变化", "职位合并", False),
    "职位分拆": ("编制变化", "职位分拆", False),
    "职事分掌": ("职责与职掌变化", "职事分掌", False),
    "职事合掌": ("职责与职掌变化", "职事合掌", False),
    "官职内部上下级改隶": ("隶属变化", "官职内部上下级改隶", False),
    "机构职事增减": ("职责与职掌变化", "机构职事增减", False),
    "机构职事移交与共掌": ("职责与职掌变化", "机构职事移交与共掌", False),
    "官职职事增减": ("职责与职掌变化", "官职职事增减", False),
    "官职职事移交与共掌": ("职责与职掌变化", "官职职事移交与共掌", False),
    "官职兼领与复专": ("编制变化", "改为兼领", False),
    "官职归属变更": ("编制变化", "官职归属变更", False),
    "官职品级与性质类别变更": ("编制变化", "官职品级与性质类别变更", False),
}

# 标准细类 → 底层 Timepoints.event_type 兼容映射（人工修订只选细类时自动保持旧列同步）
SUBTYPE_TO_EVENT_TYPE: dict[str, str] = {
    "始置": "establish",
    "复置": "restore",
    "罢废": "abolish",
    "名存实废": "record",
    "改名": "rename",
    "改置": "reorganize",
    "分出独立机构": "split",
    "分设下属机构": "split",
    "整体拆分为新机构": "split",
    "并入既有机构": "incorporate",
    "部分并入": "incorporate",
    "合成新机构": "merge",
    "改隶": "affiliation_change",
    "转为独立": "affiliation_change",
    "划为下属": "affiliation_change",
    "多头统属／兼管": "affiliation_change",
    "职事转入": "duty_transfer",
    "职事转出": "duty_transfer",
    "职掌扩大": "duty_transfer",
    "职掌收窄": "duty_transfer",
    "增置职位": "staffing_change",
    "省罢职位": "staffing_change",
    "员额增减": "staffing_change",
    "改为兼领": "staffing_change",
    "官职改称": "staffing_change",
    "非变化": "record",
    "类外": "record",
}

# 标准细类 → 底层 Relationships.relation_subtype 兼容映射（仅前后演变关系适用）
SUBTYPE_TO_RELATION_SUBTYPE: dict[str, str] = {
    "改名": "演变·改称",
    "改置": "演变·改置",
    "分出独立机构": "演变·分拆",
    "分设下属机构": "演变·分拆",
    "整体拆分为新机构": "演变·分拆",
    "合成新机构": "演变·合并",
    "并入既有机构": "演变·并入",
    "部分并入": "演变·并入",
    "职事转入": "职掌·移交",
    "职事转出": "职掌·移交",
    "职掌扩大": "职掌·移交",
    "职掌收窄": "职掌·移交",
}

_KEEP_CHARS = re.compile(r"[㐀-鿿豈-﫿0-9A-Za-z]")
_TOKEN_SPLIT = re.compile(r"[、，,;；]+")


def normalize_quote_text(text: str | None) -> str:
    """只保留汉字、数字与字母，用于逐字引文核对（忽略标点、空白与全半角差异）。"""
    return "".join(_KEEP_CHARS.findall(text or ""))


def split_change_tokens(raw: str | None) -> list[str]:
    """按顿号/逗号/分号拆分多值变化字段并去重保序。"""
    if raw is None:
        return []
    tokens: list[str] = []
    for part in _TOKEN_SPLIT.split(str(raw).strip()):
        cleaned = part.strip()
        if cleaned and cleaned not in tokens:
            tokens.append(cleaned)
    return tokens


def canonicalize_type(raw_type: str | None) -> str:
    """将模型输出的 type 归一化为 25 个标准细类或 非变化 / 类外 / 待核。"""
    text = (raw_type or "").strip()
    if text in ALLOWED_MODEL_TYPES:
        return text
    compat = _INPUT_COMPAT_MAP.get(text)
    if compat and not compat[2]:
        return compat[1]
    return "待核"


def normalize_model_type(raw_type: str | None) -> tuple[str, str, bool]:
    """返回 (change_group, change_type, is_coarse)。"""
    text = (raw_type or "").strip()
    if text in CANONICAL_SUBTYPE_TO_GROUP:
        return (CANONICAL_SUBTYPE_TO_GROUP[text], text, False)
    if text in {"非变化", "类外"}:
        return ("非变化", text, False)
    if text == "待核" or not text:
        return ("待核", "待核", True)
    if text in _INPUT_COMPAT_MAP:
        return _INPUT_COMPAT_MAP[text]
    return ("待核", "待核", True)


def parse_strict_change_types(
    raw_change_type: str | None,
    *,
    fallback_group: str | None = None,
) -> tuple[str | None, str | None, str | None]:
    """严格校验并规范化人工修订提交的 change_type（支持顿号多选）。

    Returns:
        `(change_group, change_type, suggested_review_status)`；输入为空时返回 `(None, None, None)`。

    Raises:
        ValueError: 存在无法识别的细类名称时抛出。
    """
    tokens = split_change_tokens(raw_change_type)
    if not tokens:
        return (None, None, None)

    groups: list[str] = []
    types: list[str] = []
    any_pending = False
    all_non_change = True

    for token in tokens:
        if token in CANONICAL_SUBTYPE_TO_GROUP:
            group, ctype, coarse = CANONICAL_SUBTYPE_TO_GROUP[token], token, False
        elif token in {"非变化", "类外"}:
            group, ctype, coarse = "非变化", token, False
        elif token == "待核":
            group, ctype, coarse = "待核", "待核", True
        elif token == "未细分":
            existing_groups = [g for g in split_change_tokens(fallback_group) if g in ALLOWED_CHANGE_GROUPS]
            group = existing_groups[0] if existing_groups else "待核"
            ctype, coarse = "未细分", True
        elif token in _INPUT_COMPAT_MAP:
            group, ctype, coarse = _INPUT_COMPAT_MAP[token]
        else:
            raise ValueError(f"无效的变化细类：{token}")

        if group not in groups:
            groups.append(group)
        if ctype not in types:
            types.append(ctype)
        if group != "非变化":
            all_non_change = False
        if group == "待核" or coarse:
            any_pending = True

    if all_non_change:
        return ("非变化", "、".join(types), "非变化")

    non_empty_groups = [g for g in groups if g != "非变化"] or groups
    non_empty_types = [t for t in types if t not in {"非变化", "类外"}] or types
    suggested_status = "待核" if any_pending else "已归类"
    return ("、".join(non_empty_groups), "、".join(non_empty_types), suggested_status)


def infer_event_type_from_change_type(change_type: str | None) -> str | None:
    """由标准细类推导兼容的 Timepoints.event_type；待核/未细分返回 None 表示保持原值。"""
    tokens = split_change_tokens(change_type)
    if not tokens:
        return "record"
    mapped = [SUBTYPE_TO_EVENT_TYPE[t] for t in tokens if t in SUBTYPE_TO_EVENT_TYPE]
    if not mapped:
        return None
    for candidate in mapped:
        if candidate != "record":
            return candidate
    return "record"


def infer_relation_subtype_from_change_type(change_type: str | None) -> str | None:
    """由标准细类推导兼容的 Relationships.relation_subtype（前后演变用）。"""
    for token in split_change_tokens(change_type):
        if token in SUBTYPE_TO_RELATION_SUBTYPE:
            return SUBTYPE_TO_RELATION_SUBTYPE[token]
    return None
