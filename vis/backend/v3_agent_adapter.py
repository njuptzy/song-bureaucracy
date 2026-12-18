#!/usr/bin/env python3
"""Pure V3 ScribeAgent adapter (entity inspection, tool schemas, atomic proposal & R1-R16 sandbox preflight).

Clean decoupled-V3 implementation with ZERO V2 legacy tables (`Timepoints` / `Relationships`):
- Inspects `Entities`, `EntityAliases`, `EntityStates`, `Relations`, `DutyAssignments`,
  `AtomicOperations`, `DataConflicts`, and `Citations` (joined with `TimeExpressions`).
- Validates and compiles `propose_revision` across the 6 editable V3 tables:
  `Entities`, `EntityStates`, `Relations`, `DutyAssignments`, `DataConflicts`, `Citations`.
- Replays every candidate proposal in a real SQLite V3 sandbox (enforcing `PROVENANCE_REMAINING`,
  `TYPE_PURITY_ERROR`, `HIERARCHY_CYCLE`, `ORPHAN_CITATION`, `ANCIENT_QUOTE_UNGROUNDED`,
  and deterministic 25-subtype `compile_atomic_operations`) plus full frontend `R1-R16`
  zero-regression preflight before staging a confirmation card for human review.
"""

from __future__ import annotations

from contextlib import closing
import copy
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import uuid
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from formal_model_api import resolve_data_conflicts_from_conn  # noqa: E402
from v3_revision_store import (  # noqa: E402
    V3_ALLOWED_FIELDS,
    V3_EDITABLE_TABLES,
    V3RevisionStore,
    _online_backup,
)

V3_ATOMIC_TABLES: tuple[str, ...] = V3_EDITABLE_TABLES
V3_ATOMIC_ACTIONS: tuple[str, ...] = ("insert", "update", "delete")

V3_SYSTEM_PROMPT_ADDENDUM = """

---
## 【当前数据库：纯 V3 解耦 Schema 契约（必须严格遵守，严禁使用旧 V2 表名）】
当前工作区挂载的是 **纯 V3 解耦数据库**（`schema_version = 3`），**不存在**旧版 `Timepoints`、`Relationships` 或 `subject_tp_id / object_tp_id`：
1. **统一时间表 `TimeExpressions`（系统自动维护）**：写入 `EntityStates`、`Relations`、`DutyAssignments` 时，直接填写原文纪年字符串 `raw_time`（如 `"元丰五年五月"`、`"宋初"`、`"原文未载"`），系统自动归一化并去重入库。
2. **六张可编辑一等表**（`propose_revision` 仅接受这 6 张表）：
   - `Entities`：`{title, type(机构|官职), inst_category(内廷机构|中央机构|路级机构|州县机构|军队机构|null), identity_note, canonical_entity_id, source_entry_id}`
   - `EntityStates`（仅记单个实体的存续态与自身属性变更，绝不为建关系边凭空造状态行）：`{entity_id, raw_time, summary, lifecycle_effect(activate|deactivate|preserve|attest|ignore), duty_state(full|residual|none|added|null), office_role(职事官|差遣|寄禄官|职名|勋爵|吏役|null), personnel_track(文官|武官|内侍|吏人|技术官|女官|宗室|僧道|null), grade, appointment_note, attr_update_kind(quota|grade|duty_state|office_role|personnel_track|nature|null), attr_payload_json}`
   - `Relations`（**直连实体 ID** `subject_entity_id → object_entity_id`，彻底解耦，自带 `CHECK(subject_entity_id != object_entity_id)`）：`{raw_time, subject_entity_id, object_entity_id, relation_type(上下级机构|官职上下级|编制隶属|兼管|官职兼任|前后演变|统称与实例), edge_action(attach|detach|assign|revoke|evolve|attest), evolve_kind(rename|reorganize|split_sub|split_whole|merge_into|merge_new|office_split|office_merge|null), control_mode(actual|nominal|dual|null), staff_role(长官|副贰|属官|吏人|兵匠|null), quota_text, quota_min, quota_max, quota_scope(per_office|institution_total|per_sub_unit|indeterminate|unrecorded|null), is_quota_update(0|1), summary}`
     - 方向契约：`上下级机构` = 上级机构 → 下级机构（无环，禁连官职）；`编制隶属` = 机构 → 官职；`前后演变` = 同类型前身 → 后继（配合 `evolve_kind`）；`兼管` = 同类型兼管方 → 被兼管方。
     - 改隶/脱离旧上级时，对旧上级补写 `edge_action='detach'`（或对旧官职写 `revoke`），旧上级无需罢废。
   - `DutyAssignments`（职事层唯一真源，同时驱动静态职事脉线与跨机构移交/共掌）：`{raw_time, entity_id, duty_id 或 duty_name(+duty_category), action(assign|revoke|attest), is_shared(0|1), scope_note, summary}`
   - `DataConflicts`（史料异说并存台账；确属原典矛盾无法消除时，记录 `conflict_type='lifecycle_conflict'` 等）：`{entity_id, state_id, relation_id, conflict_type(date_conflict|lifecycle_conflict|fact_conflict), summary, sources_json, resolution_status(open|coexist|resolved)}`
   - `Citations`（逐字引文，100% 忠实原文）：`{target_table(Entities|EntityAliases|Events|EntityStates|Relations|DutyAssignments|DutyEvolutions), target_id, citation, quotation, dict_entry_id}`
3. **派生表全自动编译**：`AtomicOperations`（四轴 25 细类）、`Events`、`TimeExpressions`、`Duties` 由系统在沙盒预检与提交时**确定性自动编译**，无需手动编辑。
4. **零静默丢证红线**：删除任何挂有 `Citations` 的记录（或仍有关联 `EntityStates / Relations / DutyAssignments` 的 `Entities`）前，必须在同事务前序步骤显式迁移或删除。
"""

V3_PROPOSE_REVISION_DESCRIPTION = (
    "【纯 V3 解耦 Schema】在单个原子事务组（DraftGroup）中组合六张 V3 核心表"
    "（Entities / EntityStates / Relations / DutyAssignments / DataConflicts / Citations）"
    "的正交增改删原语（insert / update / delete）。支持在 insert 步骤绑定符号临时 ID（如 'tmp:ent_1'、'tmp:rel_1'）"
    "并在同事务后续步骤外键（entity_id / subject_entity_id / object_entity_id / target_id 等）中直接引用。"
    "Relations 直接连接实体 ID（subject_entity_id → object_entity_id）并自带 raw_time，绝无需伪造状态点。"
    "严格执行零静默丢证不变量（PROVENANCE_REMAINING）：删除任何仍挂有 Citations 或子记录的行前，"
    "必须在同事务前序步骤先显式迁移或删除。AtomicOperations（四轴 25 细类）与 TimeExpressions 由系统确定性自动编译。"
)

V3_PROPOSE_REVISION_VALUES_DESC = (
    "insert/update 的字段键值对象（delete 省略）。纯 V3 各表封闭字段：\n"
    "- Entities={title, type(机构|官职), inst_category(内廷机构|中央机构|路级机构|州县机构|军队机构|null), identity_note, canonical_entity_id, source_entry_id}\n"
    "- EntityStates={entity_id, raw_time, summary, lifecycle_effect(activate|deactivate|preserve|attest|ignore), duty_state(full|residual|none|added|null), office_role(职事官|差遣|寄禄官|职名|勋爵|吏役|null), personnel_track(文官|武官|内侍|吏人|技术官|女官|宗室|僧道|null), grade, appointment_note, attr_update_kind(quota|grade|duty_state|office_role|personnel_track|nature|null), attr_payload_json}\n"
    "- Relations={raw_time, subject_entity_id, object_entity_id, relation_type(上下级机构|官职上下级|编制隶属|兼管|官职兼任|前后演变|统称与实例), edge_action(attach|detach|assign|revoke|evolve|attest), evolve_kind(rename|reorganize|split_sub|split_whole|merge_into|merge_new|office_split|office_merge|null), control_mode(actual|nominal|dual|null), staff_role(长官|副贰|属官|吏人|兵匠|null), quota_text, quota_min, quota_max, quota_scope(per_office|institution_total|per_sub_unit|indeterminate|unrecorded|null), is_quota_update(0|1), summary}\n"
    "  [方向与类型纯度] 上下级机构=上级机构→下级机构（无环，禁连官职）；编制隶属=机构→官职；前后演变=同类型前身→后继（配合 evolve_kind）；兼管=同类型兼管方→被兼管方。\n"
    "- DutyAssignments={raw_time, entity_id, duty_id 或 duty_name(+duty_category), action(assign|revoke|attest), is_shared(0|1), scope_note, summary}\n"
    "- DataConflicts={entity_id, state_id, relation_id, conflict_type(date_conflict|lifecycle_conflict|fact_conflict), summary, sources_json, resolution_status(open|coexist|resolved)}\n"
    "- Citations={target_table(Entities|EntityAliases|Events|EntityStates|Relations|DutyAssignments|DutyEvolutions), target_id, citation, quotation, dict_entry_id}"
)


def v3_openai_tools_payload(base_tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return a deep-copied OpenAI tool schema list adapted cleanly for Pure V3 databases."""
    adapted = copy.deepcopy(base_tools)
    for tool in adapted:
        fn = tool.get("function")
        if not isinstance(fn, dict):
            continue
        name = fn.get("name")
        if name == "get_entity_record":
            fn["description"] = (
                "读取纯 V3 实体完整档案：Entities 元数据、EntityAliases、EntityStates（含规范化纪年）、"
                "Relations（实体直连关系及 edge_action/evolve_kind）、DutyAssignments、自动编译的 AtomicOperations、"
                "DataConflicts、全部 Citations（含 Citations.id）及关联辞典词条索引。"
            )
        elif name == "propose_revision":
            fn["description"] = V3_PROPOSE_REVISION_DESCRIPTION
            props = (fn.get("parameters") or {}).get("properties") or {}
            ops_items = ((props.get("ops") or {}).get("items") or {}).get("properties") or {}
            if "table" in ops_items:
                ops_items["table"]["enum"] = list(V3_ATOMIC_TABLES)
                ops_items["table"]["description"] = "目标 V3 核心表"
            if "values" in ops_items:
                ops_items["values"]["description"] = V3_PROPOSE_REVISION_VALUES_DESC
    return adapted


def _coerce_op_id(raw_id: Any, *, allow_none: bool = False) -> int | str | None:
    if raw_id is None:
        return None if allow_none else None
    if isinstance(raw_id, bool):
        return None
    if isinstance(raw_id, int):
        return raw_id
    s = str(raw_id).strip()
    if not s:
        return None
    if s.startswith("tmp:"):
        return s if len(s) > 4 else None
    if s.isdigit():
        return int(s)
    return f"tmp:{s}"


def v3_coerce_fk_values(table: str, values: dict[str, Any]) -> dict[str, Any]:
    out = dict(values)
    fk_keys = {
        "Entities": ("canonical_entity_id",),
        "EntityStates": ("entity_id", "event_id"),
        "Relations": ("subject_entity_id", "object_entity_id", "event_id"),
        "DutyAssignments": ("entity_id", "duty_id", "event_id"),
        "DataConflicts": ("entity_id", "state_id", "relation_id"),
        "Citations": ("target_id",),
    }.get(table, ())
    for fk in fk_keys:
        if fk in out and out[fk] not in (None, ""):
            coerced = _coerce_op_id(out[fk], allow_none=False)
            if coerced is not None:
                out[fk] = coerced
    # Normalize `time` alias -> `raw_time` on V3 tables
    if table in ("EntityStates", "Relations", "DutyAssignments") and "time" in out and "raw_time" not in out:
        out["raw_time"] = out.pop("time")
    return out


def v3_compile_atomic_step(step_item: dict[str, Any], error_cls: type[Exception]) -> dict[str, Any]:
    """Compile a human-reviewed V3 step into a `V3RevisionStore` operation dict."""
    table = str(step_item.get("table") or step_item.get("target_table") or "").strip()
    action = str(step_item.get("action") or "").strip().lower()
    if table not in V3_ATOMIC_TABLES or action not in V3_ATOMIC_ACTIONS:
        raise error_cls(f"非法的纯 V3 原子操作：{table}.{action}", code="INVALID_PROPOSALS", status=400)  # type: ignore[call-arg]
    raw_id = step_item.get("id") if step_item.get("id") is not None else step_item.get("target_id")
    op_id = _coerce_op_id(raw_id, allow_none=(action == "insert"))
    if action in ("update", "delete") and op_id is None:
        raise error_cls(f"{table}.{action} 缺少目标 id", code="INVALID_PROPOSALS", status=400)  # type: ignore[call-arg]
    op: dict[str, Any] = {"action": action, "target_table": table}
    if op_id is not None:
        op["target_id"] = op_id
    if action in ("insert", "update"):
        raw_vals = step_item.get("values") if isinstance(step_item.get("values"), dict) else step_item.get("after")
        if not isinstance(raw_vals, dict) or not raw_vals:
            raise error_cls(f"{table}.{action} 缺少有效的 values 字段", code="INVALID_PROPOSALS", status=400)  # type: ignore[call-arg]
        allowed = V3_ALLOWED_FIELDS[table]
        filtered = {k: v for k, v in raw_vals.items() if k in allowed}
        if not filtered:
            raise error_cls(f"{table}.{action} 过滤后无有效字段", code="INVALID_PROPOSALS", status=400)  # type: ignore[call-arg]
        op["after"] = v3_coerce_fk_values(table, filtered)
    return op


def v3_get_entity_record(toolbox: Any, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Pure V3 implementation of `AgentToolbox._tool_get_entity_record`."""
    try:
        entity_id = int(args["entity_id"])
    except (KeyError, TypeError, ValueError):
        return {"ok": False, "error": "需要有效的整数 entity_id"}, []

    with closing(toolbox._open_entries()) as conn:
        ent = conn.execute("SELECT * FROM Entities WHERE id = ?", (entity_id,)).fetchone()
        if ent is None:
            return {"ok": False, "error": f"实体 {entity_id} 不存在"}, []
        ent_dict = dict(ent)

        # 1) EntityAliases
        aliases: list[dict[str, Any]] = []
        alias_ids: list[int] = []
        for a in conn.execute(
            "SELECT id, alias, kind, period FROM EntityAliases WHERE entity_id = ? ORDER BY id",
            (entity_id,),
        ):
            alias_ids.append(int(a["id"]))
            aliases.append({
                "id": int(a["id"]),
                "alias": a["alias"] or "",
                "kind": a["kind"] or "",
                "period": a["period"] or "",
            })

        # 2) EntityStates + TimeExpressions (up to 100)
        st_rows = conn.execute(
            """
            SELECT s.*, te.raw_time, te.year_start, te.year_end, te.month, te.day,
                   te.time_type, te.sort_order
            FROM EntityStates s
            JOIN TimeExpressions te ON te.id = s.time_id
            WHERE s.entity_id = ?
            ORDER BY te.sort_order IS NULL, te.sort_order, s.id
            LIMIT 100
            """,
            (entity_id,),
        ).fetchall()
        st_ids = [int(r["id"]) for r in st_rows]
        event_ids: set[int] = {int(r["event_id"]) for r in st_rows if r["event_id"] is not None}

        # 3) Relations + TimeExpressions + endpoint Entities (up to 120)
        rel_rows = conn.execute(
            """
            SELECT r.*, te.raw_time, te.year_start, te.year_end, te.month, te.day,
                   te.time_type, te.sort_order,
                   es.title AS s_title, es.type AS s_type,
                   eo.title AS o_title, eo.type AS o_type
            FROM Relations r
            JOIN TimeExpressions te ON te.id = r.time_id
            LEFT JOIN Entities es ON es.id = r.subject_entity_id
            LEFT JOIN Entities eo ON eo.id = r.object_entity_id
            WHERE r.subject_entity_id = ? OR r.object_entity_id = ?
            ORDER BY te.sort_order IS NULL, te.sort_order, r.id
            LIMIT 120
            """,
            (entity_id, entity_id),
        ).fetchall()
        rel_ids = [int(r["id"]) for r in rel_rows]
        for r in rel_rows:
            if r["event_id"] is not None:
                event_ids.add(int(r["event_id"]))

        # 4) DutyAssignments + Duties + TimeExpressions (up to 60)
        da_rows = conn.execute(
            """
            SELECT da.*, du.canonical_name, du.category,
                   te.raw_time, te.year_start, te.year_end, te.time_type, te.sort_order
            FROM DutyAssignments da
            JOIN Duties du ON du.id = da.duty_id
            JOIN TimeExpressions te ON te.id = da.time_id
            WHERE da.entity_id = ?
            ORDER BY te.sort_order IS NULL, te.sort_order, da.id
            LIMIT 60
            """,
            (entity_id,),
        ).fetchall()
        da_ids = [int(r["id"]) for r in da_rows]
        for r in da_rows:
            if r["event_id"] is not None:
                event_ids.add(int(r["event_id"]))

        # 5) Deterministically compiled AtomicOperations touching this entity (up to 60)
        ao_rows = []
        for r in conn.execute(
            """
            SELECT ao.*, te.raw_time, te.year_start, ev.summary AS event_summary
            FROM AtomicOperations ao
            JOIN Events ev ON ev.id = ao.event_id
            JOIN TimeExpressions te ON te.id = ev.time_id
            ORDER BY te.sort_order IS NULL, te.sort_order, ao.id
            """
        ):
            src_ids = json.loads(r["source_ids_json"] or "[]")
            tgt_ids = json.loads(r["target_ids_json"] or "[]")
            if entity_id in src_ids or entity_id in tgt_ids:
                ao_rows.append(r)
                if len(ao_rows) >= 60:
                    break

        # 6) Citations across V3 tables (with Citations.id PKs) + dictionary entry counts
        ent_cites: dict[int, list[dict[str, Any]]] = {}
        st_cites: dict[int, list[dict[str, Any]]] = {}
        rel_cites: dict[int, list[dict[str, Any]]] = {}
        da_cites: dict[int, list[dict[str, Any]]] = {}
        dict_entry_counts: dict[int, int] = {}
        dict_entry_roles: dict[int, set[str]] = {}

        def _record_dict_ref(deid: Any, role: str) -> None:
            if deid is None:
                return
            try:
                did = int(deid)
            except (TypeError, ValueError):
                return
            if did > 0:
                dict_entry_counts[did] = dict_entry_counts.get(did, 0) + 1
                dict_entry_roles.setdefault(did, set()).add(role)

        if ent_dict.get("source_entry_id") is not None:
            _record_dict_ref(ent_dict["source_entry_id"], "primary_entry")

        def _fetch_cites(
            table_name: str,
            ids: list[int],
            role: str,
            bucket: dict[int, list[dict[str, Any]]] | None,
        ) -> None:
            if not ids:
                return
            ph = ",".join("?" for _ in ids)
            for c in conn.execute(
                f"SELECT id, target_id, citation, quotation, dict_entry_id FROM Citations WHERE target_table = ? AND target_id IN ({ph}) ORDER BY id",
                (table_name, *ids),
            ):
                deid = c["dict_entry_id"]
                _record_dict_ref(deid, role)
                if bucket is not None:
                    item: dict[str, Any] = {
                        "id": int(c["id"]),
                        "citation": c["citation"] or "",
                        "quotation": c["quotation"] or "",
                    }
                    if deid is not None:
                        item["dict_entry_id"] = int(deid)
                    bucket.setdefault(int(c["target_id"]), []).append(item)

        _fetch_cites("Entities", [entity_id], "entity_evidence", ent_cites)
        _fetch_cites("EntityStates", st_ids, "state_evidence", st_cites)
        _fetch_cites("Relations", rel_ids, "relation_evidence", rel_cites)
        _fetch_cites("DutyAssignments", da_ids, "duty_evidence", da_cites)
        _fetch_cites("EntityAliases", alias_ids, "alias_evidence", None)
        _fetch_cites("Events", sorted(event_ids), "event_evidence", None)

        quotes: list[str] = []
        entity_states: list[dict[str, Any]] = []
        for r in st_rows:
            rd = dict(r)
            sid = int(rd["id"])
            c_list = st_cites.get(sid, [])
            for c in c_list[:1]:
                qtxt = f"{c.get('citation') or ''}：{c.get('quotation') or ''}".strip("：")
                if qtxt:
                    quotes.append(qtxt)
            entry: dict[str, Any] = {
                "id": sid,
                "raw_time": rd.get("raw_time") or "",
                "year_start": rd.get("year_start"),
                "year_end": rd.get("year_end"),
                "time_type": rd.get("time_type") or "",
                "lifecycle_effect": rd.get("lifecycle_effect") or "attest",
                "summary": rd.get("summary") or "",
                "duty_state": rd.get("duty_state") or "",
                "citations": c_list,
            }
            for opt in ("event_id", "office_role", "personnel_track", "grade", "appointment_note", "attr_update_kind"):
                if rd.get(opt) is not None and rd.get(opt) != "":
                    entry[opt] = rd[opt]
            if rd.get("attr_payload_json") and rd["attr_payload_json"] != "{}":
                entry["attr_payload_json"] = rd["attr_payload_json"]
            entity_states.append(entry)

        relations: list[dict[str, Any]] = []
        for r in rel_rows:
            rd = dict(r)
            rid = int(rd["id"])
            rc_list = rel_cites.get(rid, [])
            for c in rc_list[:1]:
                qtxt = f"{c.get('citation') or ''}：{c.get('quotation') or ''}".strip("：")
                if qtxt:
                    quotes.append(qtxt)
            rel_entry: dict[str, Any] = {
                "id": rid,
                "raw_time": rd.get("raw_time") or "",
                "year_start": rd.get("year_start"),
                "year_end": rd.get("year_end"),
                "time_type": rd.get("time_type") or "",
                "subject_entity_id": int(rd["subject_entity_id"]),
                "subject_entity": f"{rd.get('s_title') or ''}({rd['subject_entity_id']})",
                "subject_type": rd.get("s_type") or "",
                "object_entity_id": int(rd["object_entity_id"]),
                "object_entity": f"{rd.get('o_title') or ''}({rd['object_entity_id']})",
                "object_type": rd.get("o_type") or "",
                "relation_type": rd["relation_type"],
                "edge_action": rd["edge_action"],
                "evolve_kind": rd.get("evolve_kind"),
                "control_mode": rd.get("control_mode") or "",
                "staff_role": rd.get("staff_role") or "",
                "quota_text": rd.get("quota_text") or "",
                "summary": rd.get("summary") or "",
                "citations": rc_list,
            }
            if rd.get("event_id") is not None:
                rel_entry["event_id"] = int(rd["event_id"])
            if rd.get("quota_min") is not None:
                rel_entry["quota_min"] = rd["quota_min"]
            if rd.get("quota_max") is not None:
                rel_entry["quota_max"] = rd["quota_max"]
            if rd.get("is_quota_update"):
                rel_entry["is_quota_update"] = True
            relations.append(rel_entry)

        duty_assignments: list[dict[str, Any]] = []
        for r in da_rows:
            rd = dict(r)
            daid = int(rd["id"])
            duty_assignments.append({
                "id": daid,
                "duty_id": int(rd["duty_id"]),
                "duty_name": rd.get("canonical_name") or "",
                "duty_category": rd.get("category") or "",
                "action": rd.get("action") or "attest",
                "is_shared": bool(rd.get("is_shared")),
                "raw_time": rd.get("raw_time") or "",
                "year_start": rd.get("year_start"),
                "scope_note": rd.get("scope_note") or "",
                "summary": rd.get("summary") or "",
                "citations": da_cites.get(daid, []),
            })

        atomic_operations = [
            {
                "id": int(r["id"]),
                "event_id": int(r["event_id"]),
                "axis": r["axis"],
                "op": r["op"],
                "edge_kind": r["edge_kind"],
                "subtype_code": r["subtype_code"],
                "subtype_label": r["subtype_label"],
                "raw_time": r["raw_time"] or "",
                "year_start": r["year_start"],
                "source_ids": json.loads(r["source_ids_json"] or "[]"),
                "target_ids": json.loads(r["target_ids_json"] or "[]"),
                "summary": r["event_summary"] or "",
            }
            for r in ao_rows
        ]

        conflicts = [
            c
            for c in resolve_data_conflicts_from_conn(conn)
            if c.get("entityId") == entity_id or entity_id in (c.get("participantEntityIds") or [])
        ][:15]

    # Related dictionary entries metadata (without full text)
    meta_by_id = toolbox._lookup_dict_entries_meta(list(dict_entry_counts.keys()))
    title_hits = toolbox._find_dict_entries_by_titles([ent_dict["title"], *[a["alias"] for a in aliases]])
    for th in title_hits:
        did = th["dict_entry_id"]
        if did not in meta_by_id:
            meta_by_id[did] = th
        role = "primary_entry" if th["title"] == ent_dict["title"] else "alias_entry"
        dict_entry_roles.setdefault(did, set()).add(role)

    related_dict_entries = []
    for did, meta in meta_by_id.items():
        roles = sorted(dict_entry_roles.get(did) or set())
        related_dict_entries.append({
            **meta,
            "roles": roles,
            "citation_count": dict_entry_counts.get(did, 0),
        })
    related_dict_entries.sort(
        key=lambda x: (
            0 if "primary_entry" in x["roles"] else 1,
            -int(x["citation_count"]),
            int(x["dict_entry_id"]),
        )
    )

    return {
        "ok": True,
        "schema_version": 3,
        "entity": {
            "id": ent_dict["id"],
            "title": ent_dict["title"],
            "type": ent_dict["type"],
            "canonical_entity_id": ent_dict.get("canonical_entity_id"),
            "inst_category": ent_dict.get("inst_category"),
            "identity_note": ent_dict.get("identity_note"),
            "source_entry_id": ent_dict.get("source_entry_id"),
            "aliases": aliases,
            "citations": ent_cites.get(entity_id, []),
        },
        "related_dict_entries": related_dict_entries[:25],
        "entity_states": entity_states,
        "relations": relations,
        "duty_assignments": duty_assignments,
        "atomic_operations": atomic_operations,
        "conflicts": conflicts,
    }, quotes[:4]


def _v3_step_summary(
    table: str,
    action: str,
    op_id: int | str,
    values: dict[str, Any] | None,
    before: dict[str, Any] | None,
    ent_titles: dict[str, str],
) -> str:
    vals = values or {}
    bef = before or {}
    if table == "Entities":
        if action == "insert":
            return f"新增{vals.get('type') or '机构'}实体「{vals.get('title') or ''}」（{op_id}）"
        if action == "update":
            return f"修改实体 #{op_id}「{bef.get('title') or vals.get('title') or ''}」"
        return f"删除实体 #{op_id}「{bef.get('title') or ''}」"
    if table == "EntityStates":
        eid = vals.get("entity_id") if "entity_id" in vals else bef.get("entity_id")
        et = ent_titles.get(str(eid), f"#{eid}")
        rt = vals.get("raw_time") or bef.get("raw_time") or "原文未载"
        if action == "insert":
            return f"新增状态 {op_id}（{et} · {rt} · {vals.get('lifecycle_effect') or 'attest'}）"
        if action == "update":
            return f"修改状态 S{op_id}（{et} · {rt}）"
        return f"删除状态 S{op_id}（{et} · {rt}）"
    if table == "Relations":
        sid = vals.get("subject_entity_id") if "subject_entity_id" in vals else bef.get("subject_entity_id")
        oid = vals.get("object_entity_id") if "object_entity_id" in vals else bef.get("object_entity_id")
        st = ent_titles.get(str(sid), f"#{sid}")
        ot = ent_titles.get(str(oid), f"#{oid}")
        rt_name = vals.get("relation_type") or bef.get("relation_type") or ""
        ea = vals.get("edge_action") or bef.get("edge_action") or ""
        if action == "insert":
            return f"新增关系 {op_id}（{rt_name}/{ea}：{st} → {ot}）"
        if action == "update":
            return f"修改关系 R{op_id}（{rt_name}/{ea}：{st} → {ot}）"
        return f"删除关系 R{op_id}（{rt_name}：{st} → {ot}）"
    if table == "DutyAssignments":
        eid = vals.get("entity_id") if "entity_id" in vals else bef.get("entity_id")
        et = ent_titles.get(str(eid), f"#{eid}")
        dname = vals.get("duty_name") or bef.get("duty_name") or f"duty#{vals.get('duty_id') or bef.get('duty_id')}"
        if action == "insert":
            return f"新增职事配置 {op_id}（{et} · {dname} · {vals.get('action') or 'attest'}）"
        if action == "update":
            return f"修改职事配置 DA{op_id}（{et} · {dname}）"
        return f"删除职事配置 DA{op_id}（{et}）"
    if table == "DataConflicts":
        if action == "insert":
            return f"登记史料异说 {op_id}（{vals.get('conflict_type') or 'conflict'}）"
        if action == "update":
            return f"更新冲突台账 DC{op_id}"
        return f"删除冲突台账 DC{op_id}"
    if table == "Citations":
        if action == "insert":
            return f"新增引文 {op_id}（挂于 {vals.get('target_table')}#{vals.get('target_id')}）"
        if action == "update":
            old_loc = f"{bef.get('target_table')}#{bef.get('target_id')}"
            new_loc = f"{vals.get('target_table', bef.get('target_table'))}#{vals.get('target_id', bef.get('target_id'))}"
            return f"迁移引文 C{op_id}：{old_loc} → {new_loc}" if old_loc != new_loc else f"修改引文 C{op_id}（{new_loc}）"
        return f"显式删除引文 C{op_id}（原挂于 {bef.get('target_table')}#{bef.get('target_id')}）"
    return f"{table}.{action} {op_id}"


def _run_v3_preflight(
    toolbox: Any,
    sandbox_db: Path,
    candidate_inst_ids: list[int],
    deleted_inst_ids: set[int],
    new_inst_ids: list[int],
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Compare baseline vs sandbox V3 evolution R1-R16 invariants on affected institutions."""
    if toolbox.evolution_loader is None or toolbox.sandbox_evolution_loader is None:
        return None, None
    if not candidate_inst_ids and not new_inst_ids:
        return None, None

    adj_map = (
        toolbox.memory_store.get_adjudication_map()
        if toolbox.memory_store is not None and hasattr(toolbox.memory_store, "get_adjudication_map")
        else {}
    )

    before_items: dict[str, dict[str, Any]] = {}
    covered_before: set[int] = set()
    for eid in candidate_inst_ids:
        if eid in covered_before:
            continue
        try:
            raw_before = toolbox.evolution_loader(eid)
        except Exception as exc:
            return {"ok": False, "code": "PREFLIGHT_BASELINE_FAILED", "error": f"无法读取改前沿革（实体 #{eid}）：{exc}"}, None
        rep_b, cov_b, err_b = toolbox._run_invariant_report_on_bytes(raw_before)
        if err_b is not None or rep_b is None:
            return {"ok": False, "code": "PREFLIGHT_BASELINE_FAILED", "error": err_b or f"改前检核失败（实体 #{eid}）"}, None
        covered_before.update(cov_b or {eid})
        for it in rep_b.get("items") or []:
            iid = it.get("adjudicationKey") or it.get("id")
            if iid and it.get("adjudicationKey") not in adj_map:
                before_items[iid] = it

    target_after_roots: list[int] = []
    for eid in [x for x in candidate_inst_ids if x not in deleted_inst_ids] + new_inst_ids:
        if eid not in target_after_roots:
            target_after_roots.append(eid)

    after_items: dict[str, dict[str, Any]] = {}
    covered_after: set[int] = set()
    after_topologies: list[dict[str, Any]] = []
    for eid in target_after_roots:
        if eid in covered_after:
            continue
        try:
            raw_after = toolbox.sandbox_evolution_loader(sandbox_db, eid)
        except Exception as exc:
            return {"ok": False, "code": "PREFLIGHT_SANDBOX_FAILED", "error": f"写前沙盒生成沿革图失败（实体 #{eid}）：{exc}"}, None
        rep_a, cov_a, err_a = toolbox._run_invariant_report_on_bytes(raw_after)
        if err_a is not None or rep_a is None:
            return {"ok": False, "code": "PREFLIGHT_SANDBOX_FAILED", "error": err_a or "写前沙盒检核失败"}, None
        covered_after.update(cov_a or {eid})
        topo = rep_a.get("clusterTopology")
        if isinstance(topo, dict):
            after_topologies.append(topo)
        for it in rep_a.get("items") or []:
            iid = it.get("adjudicationKey") or it.get("id")
            if iid and it.get("adjudicationKey") not in adj_map:
                after_items[iid] = it

    before_errors = [it for it in before_items.values() if it.get("severity") == "error"]
    before_warnings = [it for it in before_items.values() if it.get("severity") == "warning"]
    after_errors = [it for it in after_items.values() if it.get("severity") == "error"]
    after_warnings = [it for it in after_items.values() if it.get("severity") == "warning"]

    before_err_ids = {iid for iid, it in before_items.items() if it.get("severity") == "error"}
    new_errors = [it for iid, it in after_items.items() if it.get("severity") == "error" and iid not in before_err_ids]
    if new_errors:
        verified_new: list[dict[str, Any]] = []
        extra_cache: dict[int, set[str]] = {}
        for it in new_errors:
            err_eid = it.get("entityId")
            iid = it.get("adjudicationKey") or it.get("id")
            if isinstance(err_eid, int) and err_eid > 0 and err_eid not in covered_before and err_eid not in new_inst_ids:
                if err_eid not in extra_cache:
                    try:
                        raw_eb = toolbox.evolution_loader(err_eid)
                        rep_eb, _, err_eb = toolbox._run_invariant_report_on_bytes(raw_eb)
                        extra_cache[err_eid] = {
                            x.get("adjudicationKey") or x.get("id")
                            for x in ((rep_eb or {}).get("items") or [])
                            if x.get("severity") == "error"
                        } if err_eb is None else set()
                    except Exception:
                        extra_cache[err_eid] = set()
                if iid in extra_cache[err_eid]:
                    continue
            verified_new.append(it)
        new_errors = verified_new

    new_warnings = [it for iid, it in after_items.items() if it.get("severity") == "warning" and iid not in before_items]
    resolved_items = [it for iid, it in before_items.items() if iid not in after_items]

    def _fmt_issue(it: dict[str, Any]) -> str:
        rel_txt = f" | 关系: {','.join(f'R{r}' for r in it.get('relationIds') or [])}" if it.get("relationIds") else ""
        det = f" — {it.get('detail')}" if it.get("detail") else ""
        return f"- [{it.get('ruleCode')}] {it.get('title')}{det}{rel_txt}"

    after_cluster_intervals: list[dict[str, Any]] = []
    seen_org: set[int] = set()
    for topo in after_topologies:
        for org in topo.get("orgs") or []:
            oid = org.get("id")
            if not isinstance(oid, int) or oid in seen_org:
                continue
            seen_org.add(oid)
            spans = []
            for iv in org.get("intervals") or []:
                lbl = f"{iv.get('startLabel') or iv.get('start')} ~ {iv.get('endLabel') or iv.get('end')}"
                pts = [str(p) for p in (iv.get("parentTitles") or []) if p]
                if pts:
                    lbl += f" [隶属:{','.join(pts)}]"
                spans.append(lbl)
            after_cluster_intervals.append({"id": oid, "title": org.get("title") or "", "intervals": spans})
            if len(after_cluster_intervals) >= 25:
                break

    if new_errors:
        short_summary = f"新增 {len(new_errors)} 项结构错误" + (f"、{len(new_warnings)} 项待核提示" if new_warnings else "")
        lines = [
            f"写前 R1–R16 沙盒预检拦截（未向用户弹卡，也未写入草稿）：{short_summary}（错误 {len(before_errors)} → {len(after_errors)}，待核 {len(before_warnings)} → {len(after_warnings)}）。",
            "新增错误：",
            *(_fmt_issue(it) for it in new_errors[:8]),
            "请根据以上新增冲突补齐配平修改并在同一 propose_revision 事务中重试；若确属原典异说无法消除，可同步登记 DataConflicts(conflict_type='lifecycle_conflict') 或向用户说明。",
        ]
        return {
            "ok": False,
            "code": "PREFLIGHT_INVARIANT_REGRESSION",
            "short_summary": short_summary,
            "error": "\n".join(lines),
            "new_errors": new_errors[:10],
            "new_warnings": new_warnings[:10],
            "after_cluster_intervals": after_cluster_intervals,
        }, None

    reviewed: list[list[str]] = []
    if new_warnings:
        warn_sig = tuple(sorted(str(it.get("id") or it.get("title") or "") for it in new_warnings))
        reviewed.append(list(warn_sig))
        if warn_sig not in toolbox._preflight_warned_sigs:
            toolbox._preflight_warned_sigs.add(warn_sig)
            short_summary = f"0 新增错误，但产生 {len(new_warnings)} 项新增待核提示"
            lines = [
                f"写前 R1–R16 沙盒预检首次提醒（暂未弹卡，未写入草稿）：{short_summary}（错误 {len(before_errors)} → {len(after_errors)}，待核 {len(before_warnings)} → {len(after_warnings)}）。",
                *(_fmt_issue(it) for it in new_warnings[:8]),
                "请检查能否在同一事务中顺带补全以消除待核提示；若核实确属史料缺载，可再次调用 propose_revision 提交给用户确认。",
            ]
            return {
                "ok": False,
                "code": "PREFLIGHT_WARNING_REGRESSION",
                "short_summary": short_summary,
                "error": "\n".join(lines),
                "new_warnings": new_warnings[:10],
                "after_cluster_intervals": after_cluster_intervals,
            }, None

    preflight_meta = {
        "checked": True,
        "reviewed_signatures": reviewed,
        "status": "passed_with_warnings" if new_warnings else "passed",
        "before": {"errors": len(before_errors), "warnings": len(before_warnings)},
        "after": {"errors": len(after_errors), "warnings": len(after_warnings)},
        "resolved": [
            {
                "id": str(it.get("id") or ""),
                "ruleCode": str(it.get("ruleCode") or ""),
                "severity": str(it.get("severity") or ""),
                "title": str(it.get("title") or ""),
            }
            for it in resolved_items[:12]
        ],
        "new_warnings": [
            {
                "id": str(it.get("id") or ""),
                "ruleCode": str(it.get("ruleCode") or ""),
                "title": str(it.get("title") or ""),
                "detail": str(it.get("detail") or ""),
            }
            for it in new_warnings[:10]
        ],
        "cluster_intervals": after_cluster_intervals,
    }
    return None, preflight_meta


def v3_propose_revision(toolbox: Any, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Pure V3 implementation of `AgentToolbox._tool_propose_revision`."""
    version = toolbox.revision_store.preview_version() if toolbox.revision_store is not None else None
    title = str(args.get("title") or "").strip()
    reason = str(args.get("reason") or "").strip()
    raw_ops = args.get("ops")
    if not title:
        return {"ok": False, "error": "必须提供简明校订标题 title"}, []
    if not reason:
        return {"ok": False, "error": "必须提供史料依据与建模修正理由 reason"}, []
    if not isinstance(raw_ops, list) or not raw_ops:
        return {"ok": False, "error": "ops 必须是非空的原子操作数组"}, []

    compiled_steps: list[dict[str, Any]] = []
    revision_ops: list[dict[str, Any]] = []
    quotes: list[str] = []
    defined_temps: dict[str, str] = {}
    touched_entity_ids: list[int] = []
    deleted_inst_ids: set[int] = set()

    def _push_ent(val: Any) -> None:
        if isinstance(val, int) and not isinstance(val, bool) and val > 0 and val not in touched_entity_ids:
            touched_entity_ids.append(val)

    if isinstance(toolbox.context_entity_id, int) and toolbox.context_entity_id > 0:
        _push_ent(toolbox.context_entity_id)

    with closing(toolbox._open_entries()) as conn:
        ent_rows = {str(r["id"]): dict(r) for r in conn.execute("SELECT id, title, type, inst_category FROM Entities")}
        ent_titles = {k: str(v.get("title") or k) for k, v in ent_rows.items()}

        def _fetch_existing(table: str, row_id: int) -> dict[str, Any] | None:
            if table == "EntityStates":
                row = conn.execute(
                    "SELECT s.*, te.raw_time FROM EntityStates s JOIN TimeExpressions te ON te.id = s.time_id WHERE s.id = ?",
                    (row_id,),
                ).fetchone()
            elif table == "Relations":
                row = conn.execute(
                    "SELECT r.*, te.raw_time FROM Relations r JOIN TimeExpressions te ON te.id = r.time_id WHERE r.id = ?",
                    (row_id,),
                ).fetchone()
            elif table == "DutyAssignments":
                row = conn.execute(
                    """SELECT da.*, du.canonical_name AS duty_name, te.raw_time
                       FROM DutyAssignments da
                       JOIN Duties du ON du.id = da.duty_id
                       JOIN TimeExpressions te ON te.id = da.time_id
                       WHERE da.id = ?""",
                    (row_id,),
                ).fetchone()
            else:
                row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (row_id,)).fetchone()
            return dict(row) if row is not None else None

        for idx, item in enumerate(raw_ops, start=1):
            if not isinstance(item, dict):
                return {"ok": False, "error": f"第 {idx} 步操作必须是对象"}, []
            table = str(item.get("table") or item.get("target_table") or "").strip()
            action = str(item.get("action") or "").strip().lower()
            if table not in V3_ATOMIC_TABLES:
                return {
                    "ok": False,
                    "error": f"第 {idx} 步 table 非法（纯 V3 仅允许 {', '.join(V3_ATOMIC_TABLES)}）：{table}",
                }, []
            if action not in V3_ATOMIC_ACTIONS:
                return {"ok": False, "error": f"第 {idx} 步 action 非法（仅允许 insert / update / delete）：{action}"}, []

            raw_id = item.get("id") if item.get("id") is not None else item.get("target_id")
            if raw_id is None:
                raw_id = item.get("temp_id")
            op_id = _coerce_op_id(raw_id, allow_none=(action == "insert"))
            if action in ("update", "delete") and op_id is None:
                return {"ok": False, "error": f"第 {idx} 步 {table}.{action} 必须提供目标主键 id"}, []
            if action == "insert":
                if op_id is None:
                    op_id = f"tmp:step_{idx}_{uuid.uuid4().hex[:6]}"
                elif isinstance(op_id, int):
                    return {
                        "ok": False,
                        "error": f"第 {idx} 步 {table}.insert 的临时主键必须以 'tmp:' 开头（不能直接指定整数 ID {op_id}）",
                    }, []
                if str(op_id) in defined_temps:
                    return {"ok": False, "error": f"第 {idx} 步临时 ID {op_id} 在同事务中重复定义"}, []
                defined_temps[str(op_id)] = table

            raw_vals = item.get("values") if item.get("values") is not None else item.get("after")
            values: dict[str, Any] | None = None
            if action in ("insert", "update"):
                if not isinstance(raw_vals, dict) or not raw_vals:
                    return {"ok": False, "error": f"第 {idx} 步 {table}.{action} 必须提供非空 values 对象"}, []
                allowed = V3_ALLOWED_FIELDS[table]
                invalid = set(raw_vals) - allowed
                if invalid:
                    return {
                        "ok": False,
                        "error": f"第 {idx} 步 {table}.{action} 含不支持的字段：{', '.join(sorted(invalid))}（允许：{', '.join(sorted(allowed))}）",
                    }, []
                values = v3_coerce_fk_values(table, raw_vals)

            before_row: dict[str, Any] | None = None
            if action in ("update", "delete") and isinstance(op_id, int):
                before_row = _fetch_existing(table, op_id)
                if before_row is None:
                    return {"ok": False, "error": f"第 {idx} 步目标记录 {table}#{op_id} 不存在"}, []

            # Ancient primary-source verbatim grounding guard (`ANCIENT_QUOTE_UNGROUNDED`)
            if table == "Citations" and action in ("insert", "update") and values is not None:
                eff_cit = str(values.get("citation") if "citation" in values else (before_row or {}).get("citation") or "").strip()
                eff_quo = str(values.get("quotation") if "quotation" in values else (before_row or {}).get("quotation") or "").strip()
                old_quo = str((before_row or {}).get("quotation") or "").strip()
                old_cit = str((before_row or {}).get("citation") or "").strip()
                if (action == "insert" or eff_quo != old_quo or eff_cit != old_cit) and toolbox._ungrounded_quote(eff_cit, eff_quo):
                    return {
                        "ok": False,
                        "code": "ANCIENT_QUOTE_UNGROUNDED",
                        "error": (
                            f"ANCIENT_QUOTE_UNGROUNDED：第 {idx} 步一手古籍引文（{eff_cit}）未在本会话已检索的"
                            "《宋史》/《宋会要辑稿》原文中逐字命中。请先调用 read_ancient_passage 并逐字摘录"
                        ),
                    }, []
                q_preview = f"{eff_cit}：{eff_quo}".strip("：")
                if q_preview:
                    quotes.append(q_preview)

            # Track titles for new entities & affected entity IDs for R1-R16 preflight
            if table == "Entities":
                if action == "insert" and values is not None:
                    ent_titles[str(op_id)] = str(values.get("title") or op_id)
                elif isinstance(op_id, int):
                    _push_ent(op_id)
                    if action == "delete" and (before_row or {}).get("type") == "机构":
                        deleted_inst_ids.add(op_id)
                if values is not None:
                    _push_ent(values.get("canonical_entity_id"))
            elif table in ("EntityStates", "DutyAssignments", "DataConflicts"):
                if values is not None:
                    _push_ent(values.get("entity_id"))
                if before_row is not None:
                    _push_ent(before_row.get("entity_id"))
            elif table == "Relations":
                for k in ("subject_entity_id", "object_entity_id"):
                    if values is not None:
                        _push_ent(values.get(k))
                    if before_row is not None:
                        _push_ent(before_row.get(k))

            before_snap = (
                {k: before_row.get(k) for k in values}
                if (before_row is not None and values is not None)
                else (dict(before_row) if before_row is not None else None)
            )
            step_summary = _v3_step_summary(table, action, op_id, values, before_row, ent_titles)
            rev_op: dict[str, Any] = {
                "action": action,
                "target_table": table,
                "target_id": op_id,
            }
            if values is not None:
                rev_op["after"] = dict(values)
            revision_ops.append(rev_op)
            compiled_steps.append({
                "step": idx,
                "table": table,
                "action": action,
                "id": op_id,
                "summary": step_summary,
                "before": before_snap,
                "values": dict(values) if values is not None else None,
            })

        existing_inst_ids = [
            eid for eid in touched_entity_ids
            if (ent_rows.get(str(eid), {}).get("type") == "机构") or eid in deleted_inst_ids
        ]

    # Full SQLite V3 sandbox materialization + deterministic AtomicOperations compile + R1-R16 preflight
    preflight_meta: dict[str, Any] | None = None
    with tempfile.TemporaryDirectory(prefix="song-v3-preflight-") as tmpdir:
        sandbox_db = Path(tmpdir) / "sandbox_v3.db"
        try:
            if toolbox.revision_store is not None and hasattr(toolbox.revision_store, "write_preview_database_with_extra_ops"):
                realized = toolbox.revision_store.write_preview_database_with_extra_ops(sandbox_db, revision_ops)
            else:
                # Lightweight standalone sandbox when invoked without a mounted V3RevisionStore
                _online_backup(toolbox._effective_entries_db(), sandbox_db)
                ephemeral_store = V3RevisionStore(sandbox_db, revisions_db=Path(tmpdir) / "ephemeral.revisions.db")
                realized = ephemeral_store.write_preview_database_with_extra_ops(Path(tmpdir) / "sandbox_out.db", revision_ops)
                sandbox_db = Path(tmpdir) / "sandbox_out.db"
        except Exception as exc:
            code = getattr(exc, "code", "VALIDATION_ERROR")
            return {"ok": False, "code": code, "error": f"{code}：{exc}"}, []

        new_inst_ids: list[int] = []
        for rop in realized:
            if (
                rop.get("target_table") == "Entities"
                and rop.get("action") == "insert"
                and (rop.get("after") or {}).get("type") == "机构"
            ):
                rid = rop.get("realized_id")
                if isinstance(rid, int) and rid > 0 and rid not in new_inst_ids:
                    new_inst_ids.append(rid)

        preflight_err, preflight_meta = _run_v3_preflight(
            toolbox,
            sandbox_db,
            existing_inst_ids,
            deleted_inst_ids,
            new_inst_ids,
        )
        if preflight_err is not None:
            return preflight_err, []

    proposal_id = f"prop-{len(toolbox.proposals) + 1}-{uuid.uuid4().hex[:6]}"
    action_label = f"{title}（{len(compiled_steps)} 步 V3 原子操作）"
    proposal: dict[str, Any] = {
        "proposal_id": proposal_id,
        "tool": "propose_revision",
        "schema_version": 3,
        "title": title,
        "action_label": action_label,
        "reason": reason,
        "strict_atomic": True,
        "ops": compiled_steps,
        "revision_operations": revision_ops,
    }
    if version is not None:
        proposal["preview_version"] = version
    if preflight_meta is not None:
        proposal["preflight"] = preflight_meta
    toolbox.proposals.append(proposal)
    res_obs: dict[str, Any] = {
        "ok": True,
        "schema_version": 3,
        "proposal_id": proposal_id,
        "status": "staged_for_human_review",
        "action_label": action_label,
        "step_count": len(compiled_steps),
    }
    if preflight_meta is not None:
        res_obs["preflight"] = preflight_meta
    return res_obs, quotes[:6]
