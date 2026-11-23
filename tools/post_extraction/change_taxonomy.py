"""机构演变变化最新统一标准（唯一真源，对应 Google Doc《宋代官制可视化 → 机构演变分类》）。

与旧版 change_facts.py（61 条试跑实验，含已废止的“改为兼领”等旧概念）彻底隔离。
本模块只定义最新 7 大类 × 23 细类、引文归一化与安全映射函数，供批跑与迁移脚本共用。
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
    ("编制变化", ("增置职位", "省罢职位", "员额增减")),
)

# 23 个标准细类 → 所属大类
CANONICAL_SUBTYPE_TO_GROUP: dict[str, str] = {
    subtype: group
    for group, subtypes in CHANGE_GROUPS
    for subtype in subtypes
}

ALLOWED_MODEL_TYPES: set[str] = set(CANONICAL_SUBTYPE_TO_GROUP) | {"非变化", "类外", "待核"}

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
    "改为兼领": ("编制变化", "省罢职位", False),
}

_KEEP_CHARS = re.compile(r"[㐀-鿿豈-﫿0-9A-Za-z]")


def normalize_quote_text(text: str | None) -> str:
    """只保留汉字、数字与字母，用于逐字引文核对（忽略标点、空白与全半角差异）。"""
    return "".join(_KEEP_CHARS.findall(text or ""))


def canonicalize_type(raw_type: str | None) -> str:
    """将模型输出的 type 归一化为 23 个标准细类或 非变化 / 类外 / 待核。"""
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
