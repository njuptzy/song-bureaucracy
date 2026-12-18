"""Canonical domain constants, orthogonal axis schemas, and deterministic serialization."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

AXES: tuple[str, ...] = ("存续", "层级", "编制", "职事")

AXIS_KINDS: dict[str, tuple[str, ...]] = {
    "存续": ("实体状态", "前后演变"),
    "层级": ("上下级机构", "兼管", "官职上下级", "统称与实例"),
    "编制": ("编制隶属", "官职兼任", "兼管"),
    "职事": ("职事",),
}

ALL_KINDS: tuple[str, ...] = (
    "实体状态",
    "前后演变",
    "上下级机构",
    "兼管",
    "官职上下级",
    "统称与实例",
    "编制隶属",
    "官职兼任",
    "职事",
)

ENTITY_CLASSES: tuple[str, ...] = ("org", "office", "collective", "generic")
MEMBER_TYPES: tuple[str, ...] = ("机构", "官职")

EFFECTS: tuple[str, ...] = ("activate", "deactivate", "attest", "preserve", "ignore")

STATE_EFFECTS: dict[str, frozenset[str]] = {
    "establish": frozenset({"activate"}),
    "restore": frozenset({"activate"}),
    "abolish": frozenset({"deactivate"}),
    "rename": frozenset({"preserve"}),
    "grade_change": frozenset({"preserve"}),
    "nature_change": frozenset({"preserve"}),
    "record": frozenset({"attest", "preserve", "ignore"}),
}

DYNAMIC_STATE_EVENTS: frozenset[str] = frozenset({
    "establish",
    "restore",
    "abolish",
    "rename",
    "grade_change",
    "nature_change",
})

ACTIONS_BY_KIND: dict[str, frozenset[str]] = {
    "上下级机构": frozenset({"attest", "attach", "detach"}),
    "官职上下级": frozenset({"attest"}),
    "统称与实例": frozenset({"attest"}),
    "编制隶属": frozenset({"attest", "assign", "revoke", "quota_change"}),
    "兼管": frozenset({"attest", "assign", "revoke"}),
    "官职兼任": frozenset({"attest", "assign", "revoke"}),
    "前后演变": frozenset({"evolve"}),
    "职事": frozenset({"attest", "assign", "revoke", "transfer", "share", "unshare"}),
}

CONTROL_MODES: frozenset[str] = frozenset({"actual", "nominal", "dual"})
QUOTA_SCOPES: frozenset[str] = frozenset({
    "per_office",
    "institution_total",
    "per_sub_unit",
    "indeterminate",
    "unrecorded",
})
OFFICE_NATURES: frozenset[str] = frozenset({
    "职事官",
    "差遣",
    "寄禄官",
    "职名",
    "勋爵",
    "吏役",
})
DUTY_CATEGORIES: frozenset[str] = frozenset({
    "财赋",
    "综合政务",
    "军政",
    "礼乐",
    "文书机要",
    "宫禁供奉",
    "司法监察",
    "铨选",
    "营造",
})

CLAIM_OPTION_KEYS: frozenset[str] = frozenset({
    "event_type",
    "effect",
    "action",
    "a_effect",
    "b_effect",
    "independent",
    "control_mode",
    "quota",
    "quota_scope",
    "grade",
    "nature",
    "before",
    "after",
    "duty_name",
    "duty_category",
    "local_event_key",
})

ENTITY_FLAGS: frozenset[str] = frozenset({
    "suspect_collective",
    "suspect_generic",
    "identity_uncertain",
})


def db_type_for_class(entity_class: str, member_type: str | None = None) -> str | None:
    """Map V5 entity_class to V2 SQLite Entities.type ('机构' or '官职')."""
    if entity_class == "org":
        return "机构"
    if entity_class == "office":
        return "官职"
    if entity_class == "collective":
        return member_type if member_type in MEMBER_TYPES else None
    return None


def is_dynamic_claim(claim: dict[str, Any]) -> bool:
    """Return True if the claim represents an institutional, staffing, duty, or attribute change."""
    kind = claim["kind"]
    if kind == "实体状态":
        return claim.get("event_type") in DYNAMIC_STATE_EVENTS
    action = claim.get("action", "attest")
    return action != "attest"


def entry_sections(entry: dict[str, Any]) -> list[tuple[str, str, str]]:
    """Return ordered (field_name, prefix, text) tuples for a dictionary entry."""
    parts: list[tuple[str, str, str]] = [("正文", "", entry.get("text") or "")]
    fields = entry.get("fields") or {}
    for key, value in fields.items():
        if not str(key).startswith("_") and isinstance(value, str):
            parts.append((str(key), f"[{key}] ", value))
    return parts


def dump_json(value: Any, *, indent: int | None = None) -> str:
    """Deterministic UTF-8 JSON serialization."""
    if indent is None:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return json.dumps(value, ensure_ascii=False, indent=indent)


def save_json(path: Path, value: Any, *, indent: int | None = None) -> None:
    """Atomically write JSON to path via a sibling temporary file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(dump_json(value, indent=indent), encoding="utf-8")
    tmp.replace(path)
