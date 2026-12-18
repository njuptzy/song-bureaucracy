#!/usr/bin/env python3
"""Review V2 conflict cases from a read-only snapshot and publish a candidate copy."""

from __future__ import annotations

import argparse
import hashlib
import concurrent.futures
import json
import os
import sqlite3
import sys
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from extraction_agent.v2_ablation.llm_runner import LLMRunner, resolve_provider  # noqa: E402
from extraction_agent.v2_clean import atomic_deriver, pipeline_v2  # noqa: E402

DEFAULT_V2_DB = REPO_ROOT / "output" / "v2_clean" / "full_ch1t12_v2_final" / "song_bureaucracy_v2.db"
DEFAULT_DICT_DB = pipeline_v2.DICT_DB_DEFAULT
DEFAULT_MAX_CASE_CHARS = 32000

SYSTEM_PROMPT = """你是宋代官制史料与知识图谱质检专家。
请核对冲突两方的逐字引文、所属词条、关系和时间点，区分误抽、史料异说和证据不足。
只对允许撤回的 ID 提议撤回。其余关系、时间点和算子均为对读背景。
撤回必须给出每个目标的原文反证。异说共存须给出两条不同的原文依据。
即使允许撤回的 ID 为空，也要核实疑点并说明依据。确有异说可保留共存；不能唯一判断、修正涉及不可撤回的事实或材料不全时，交人工核查。

只输出一个 JSON 对象，字段固定为：
{
  "case_key": "原输入中的冲突编号",
  "verdict": "retract_erroneous | keep_coexist_historical | needs_human_review",
  "confidence": "high | medium | low",
  "retract_relation_ids": [整数ID],
  "retract_timepoint_ids": [整数ID],
  "evidence": [
    {"record_key": "Relationships:ID、Timepoints:ID 或 case", "entry_id": 整数词条ID, "quotation": "所给词条的连续逐字原句"}
  ],
  "rationale": "说明原句如何证伪目标，或为什么保留共存、交人工核查",
  "suggested_fix_note": ""
}
须逐条为撤回对象列出对应 record_key。共存证据用 case。仅在建议撤回时填写 ID，其他结论留空数组。
"""


def _safe_json_loads(raw: str | None) -> Any:
    if not raw:
        return {}
    try:
        return json.loads(raw)
    except Exception:
        return {}


def _read_only(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)


def _load_dict_lookup(dict_db: Path) -> tuple[dict[int, dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    by_id, by_title = pipeline_v2.load_dictionary_index(dict_db)
    entries = {eid: {"id": eid, **item} for eid, item in by_id.items()}
    return entries, {title: [entries[item["entry_id"]] for item in items] for title, items in by_title.items()}


def _entry_text(entry: dict) -> str:
    if isinstance(entry.get("full_text"), str):
        return entry["full_text"]
    parts = [entry.get("text") or ""]
    parts.extend(f"[{key}] {value}" for key, value in (entry.get("fields") or {}).items() if isinstance(value, str))
    return "\n".join(parts)


def _rows_for_ids(conn: sqlite3.Connection, sql: str, ids: set[int]) -> list[dict]:
    values = sorted(ids)
    rows = []
    for offset in range(0, len(values), 500):
        chunk = values[offset:offset + 500]
        marks = ",".join("?" for _ in chunk)
        rows.extend(dict(row) for row in conn.execute(sql.format(marks=marks), chunk))
    return rows


def _source_entry_ids(value: Any) -> set[int]:
    """Locate referenced dictionary sources in structured conflict evidence."""
    if isinstance(value, list):
        return set().union(*(_source_entry_ids(row) for row in value))
    if not isinstance(value, dict):
        return set()
    ids = set()
    for key, item in value.items():
        if key in ("entry_id", "dict_entry_id", "entry_ids"):
            for entry_id in (item if isinstance(item, list) else [item]):
                if type(entry_id) is int or isinstance(entry_id, str) and entry_id.isdecimal():
                    ids.add(int(entry_id))
        else:
            ids.update(_source_entry_ids(item))
    return ids


def _stage4_targets(conn: sqlite3.Connection, src: dict, row: sqlite3.Row) -> tuple[set[int], dict | None]:
    """Resolve only the original Stage 4 item, never IDs from its model receipt."""
    kind, _, raw_id = str(src.get("item_id") or "").partition(":")
    if kind not in ("R", "AO") or len(raw_id) > 19 or not raw_id.isdecimal() or not 0 < int(raw_id) < 2**63:
        raise ValueError("invalid_stage4_item")
    item_id = int(raw_id)
    operation = None
    if kind == "R":
        targets = {item_id}
        snapshots = [src["relation"]] if src.get("relation") is not None else []
    else:
        operation = atomic_deriver.atomic_operation_record(conn, item_id)
        if not operation:
            raise ValueError("missing_stage4_operation")
        saved = src.get("operation")
        if saved is not None and (not isinstance(saved, dict) or any(
            saved[k] != v for k, v in operation.items() if k in saved
        )):
            raise ValueError("changed_stage4_operation")
        targets = atomic_deriver.operation_relations(conn, operation)
        snapshots = src.get("linked_relations", [])
    if (row["relation_id"] is not None and row["relation_id"] not in targets
            or row["timepoint_id"] is not None and (not operation or row["timepoint_id"] != operation["timepoint_id"])):
        raise ValueError("mismatched_stage4_target")
    if not isinstance(snapshots, list) or any(not isinstance(r, dict) or type(r.get("id")) is not int for r in snapshots):
        raise ValueError("invalid_stage4_relations")
    if snapshots and {r["id"] for r in snapshots} != targets:
        raise ValueError("mismatched_stage4_relations")
    current = {r["id"]: r for r in _rows_for_ids(conn, "SELECT * FROM Relationships WHERE id IN ({marks})", targets)}
    if set(current) != targets or any(any(r[k] != v for k, v in current[r["id"]].items() if k in r) for r in snapshots):
        raise ValueError("changed_stage4_relation")
    if kind == "R" and (current[item_id]["event_id"] is not None or current[item_id]["edge_action"] != "attest"):
        raise ValueError("not_static_stage4_relation")
    return targets, operation


def collect_conflict_cases(
    conn: sqlite3.Connection,
    dict_by_id: dict[int, dict[str, Any]],
    dict_by_title: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    """收集全部 `DataConflicts` 与未入表的结构性「改名+上下级」矛盾，组装证据包。"""
    conn.row_factory = sqlite3.Row
    # A read-only connection may use TEMP projections. Support both native output and old exports.
    native = "subject_tp_id" in {row[1] for row in conn.execute("PRAGMA table_info(Relationships)")}
    if native:
        conn.executescript("""
            DROP TABLE IF EXISTS temp.stage5_rel;
            CREATE TEMP TABLE stage5_rel AS
            SELECT r.*,r.subject_tp_id AS subject_id,r.object_tp_id AS object_id,
                   COALESCE(a.labels,CASE r.edge_action WHEN 'attest' THEN '非变化' ELSE r.edge_action END) AS change_type
              FROM main.Relationships r LEFT JOIN (
                SELECT relation_id, GROUP_CONCAT(DISTINCT subtype_label) AS labels FROM main.AtomicOperations
                WHERE relation_id IS NOT NULL GROUP BY relation_id
              ) a ON a.relation_id=r.id;
            CREATE UNIQUE INDEX temp.stage5_rel_id ON stage5_rel(id);
            CREATE INDEX temp.stage5_rel_s ON stage5_rel(subject_id);
            CREATE INDEX temp.stage5_rel_o ON stage5_rel(object_id);
            CREATE TEMP VIEW IF NOT EXISTS stage5_tp AS
            SELECT t.*,raw_time AS time,summary AS event,
                   CASE WHEN event_id IS NULL THEN 'record' ELSE 'event' END AS event_type,
                   lifecycle_effect AS change_type FROM main.Timepoints t;
        """)
    else:
        conn.executescript("""
            CREATE TEMP VIEW IF NOT EXISTS stage5_rel AS SELECT * FROM main.Relationships;
            CREATE TEMP VIEW IF NOT EXISTS stage5_tp AS SELECT * FROM main.Timepoints;
        """)
    entities_by_id: dict[int, dict[str, Any]] = {}
    entities_by_title: dict[str, list[int]] = {}
    for row in conn.execute("SELECT id, title, type, canonical_entity_id FROM Entities"):
        eid = int(row["id"])
        cid = int(row["canonical_entity_id"]) if row["canonical_entity_id"] is not None else eid
        entities_by_id[eid] = {"id": eid, "title": row["title"] or "", "type": row["type"] or "", "canonical_id": cid}
        entities_by_title.setdefault(row["title"] or "", []).append(eid)

    aliases_by_canon: dict[int, list[int]] = {}
    for eid, info in entities_by_id.items():
        aliases_by_canon.setdefault(info["canonical_id"], []).append(eid)

    existing_decisions = {}
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ConflictAdjudications'").fetchone():
        existing_decisions = {row["case_key"]: dict(row) for row in conn.execute("SELECT * FROM ConflictAdjudications")}
    relation_columns = {row[1] for row in conn.execute("PRAGMA temp.table_info(stage5_rel)")}
    timepoint_columns = {row[1] for row in conn.execute("PRAGMA temp.table_info(stage5_tp)")}

    def fetch_context(entity_ids: set[int], extra_entry_ids: set[int], relation_ids: set[int],
                      timepoint_ids: set[int], operation: dict | None = None) -> dict[str, Any]:
        expanded = set().union(*(aliases_by_canon.get(entities_by_id[eid]["canonical_id"], [eid])
                                 for eid in entity_ids if eid in entities_by_id))
        pids = {r["id"] for r in _rows_for_ids(conn, "SELECT id FROM stage5_tp WHERE entity_id IN ({marks})", expanded)}
        pids |= timepoint_ids
        rels = {}
        for column in ("id", "subject_id", "object_id"):
            ids = relation_ids if column == "id" else pids
            rels.update((r["id"], r) for r in _rows_for_ids(conn, f"SELECT * FROM stage5_rel WHERE {column} IN ({{marks}})", ids))
        endpoint_ids = {r[key] for r in rels.values() for key in ("subject_id", "object_id")}
        if operation and operation["timepoint_id"] is not None:
            # An operation's timepoint is context, not an independent retraction target.
            pids.add(operation["timepoint_id"])
        tps = {t["id"]: t for t in _rows_for_ids(conn, "SELECT * FROM stage5_tp WHERE id IN ({marks})", pids | endpoint_ids)}
        for tp in tps.values():
            tp["entity"] = entities_by_id.get(tp["entity_id"], {}).get("title", "")
        for r in rels.values():
            for role, key in (("subject", "subject_id"), ("object", "object_id")):
                endpoint = tps.get(r[key], {})
                r[f"{role}_entity"] = endpoint.get("entity", "")
                r[f"{role}_time"] = endpoint.get("time", "")

        events = {}
        if "event_id" in relation_columns or "event_id" in timepoint_columns:
            event_ids = {row["event_id"] for row in [*rels.values(), *tps.values()] if row.get("event_id") is not None}
            if operation:
                event_ids.add(operation["event_id"])
            events = {e["id"]: e for e in _rows_for_ids(conn, "SELECT * FROM Events WHERE id IN ({marks})", event_ids)}
        operations = {}
        if native:
            for column, ids in (("event_id", set(events)), ("relation_id", set(rels)), ("timepoint_id", set(tps))):
                operations.update((a["id"], a) for a in _rows_for_ids(conn, f"SELECT * FROM AtomicOperations WHERE {column} IN ({{marks}})", ids))
        entry_ids = set(extra_entry_ids)
        missing_evidence = []
        for table, records in (("Relationships", rels), ("Timepoints", tps), ("Events", events), ("AtomicOperations", operations)):
            citations = _rows_for_ids(conn, f"SELECT * FROM Citations WHERE target_table='{table}' AND target_id IN ({{marks}})", set(records))
            for cite in sorted(citations, key=lambda record: record["id"]):
                did = cite["dict_entry_id"]
                records[cite["target_id"]].setdefault("citations", []).append(cite)
                entry = dict_by_id.get(did)
                quote = cite.get("quotation")
                if entry and quote and quote in _entry_text(entry):
                    entry_ids.add(did)
                else:
                    missing_evidence.append({"table": table, "id": cite["target_id"], "citation_id": cite["id"]})
        for did in sorted(extra_entry_ids - set(dict_by_id)):
            missing_evidence.append({"entry_id": did})
        entity_ids = sorted(expanded | {t["entity_id"] for t in tps.values()})
        for eid in entity_ids:
            entity = entities_by_id.get(eid)
            if entity:
                entry_ids.update(entry["id"] for entry in dict_by_title.get(entity["title"], ()))
        # A linked transform also asserts lifecycle changes and can carry more
        # than one edge. A request to retract just one edge leaves it for review.
        dependent_relations = set()
        for a in operations.values():
            if a["op"] == "Transform":
                dependent_relations.update(atomic_deriver.operation_relations(conn, a))
                dependent_relations.add(a["relation_id"])
        dependent_tps = endpoint_ids | {a.get("timepoint_id") for a in operations.values()}
        if native:
            for table in ("DutyAssignments", "DutyEvolutions"):
                rows = _rows_for_ids(conn, f"SELECT timepoint_id FROM {table} WHERE timepoint_id IN ({{marks}})", timepoint_ids)
                dependent_tps.update(r["timepoint_id"] for r in rows)
        return {
            "entities": [entities_by_id[eid] for eid in entity_ids if eid in entities_by_id],
            "relations": [rels[rid] for rid in sorted(rels)],
            "timepoints": [tps[tid] for tid in sorted(tps)],
            "events": [events[eid] for eid in sorted(events)],
            "operations": [operations[aid] for aid in sorted(operations)],
            "dict_entries": [dict_by_id[did] for did in sorted(entry_ids) if did in dict_by_id],
            "retractable_relation_ids": sorted(rid for rid in (relation_ids & set(rels)) - dependent_relations
                                               if rels[rid].get("citations")),
            "retractable_timepoint_ids": sorted(tid for tid in (timepoint_ids & set(tps)) - dependent_tps if tps[tid].get("citations")),
            "missing_evidence": missing_evidence,
        }

    cases: list[dict[str, Any]] = []
    for row in conn.execute(
        "SELECT id, entity_id, timepoint_id, relation_id, conflict_type, summary, sources_json, resolution_status"
        " FROM DataConflicts ORDER BY id"
    ):
        src = _safe_json_loads(row["sources_json"])
        case_key = f"dc:{row['id']}"
        if row["resolution_status"] == "resolved" or case_key in existing_decisions or (
                isinstance(src, dict) and (src.get("review_scope") in ("entity_admission", "extraction_evidence")
                                          or src.get("reason") == "relation_contract")):
            continue
        eids = {row["entity_id"]} if row["entity_id"] is not None else set()
        if isinstance(src, dict):
            for title in src.get("entities") or []:
                eids.update(entities_by_title.get(str(title), ()))
            rec = src.get("record")
            if isinstance(rec, dict):
                for key in ("subject", "object", "entity", "source", "target"):
                    eids.update(entities_by_title.get(str(rec.get(key) or ""), ()))
        rids = {row["relation_id"]} if row["relation_id"] is not None else set()
        tids = {row["timepoint_id"]} if row["timepoint_id"] is not None else set()
        operation = None
        problem = None
        stage4 = native and isinstance(src, dict) and src.get("review_scope") == "stage4"
        if stage4:
            tids = set()
            try:
                rids, operation = _stage4_targets(conn, src, row)
            except ValueError as exc:
                rids = set()
                problem = str(exc)
        entry_ids = _source_entry_ids({k: v for k, v in src.items() if k != "receipt"} if stage4 else src)
        ctx = fetch_context(eids, entry_ids, rids, tids, operation)
        if stage4:
            if problem:
                ctx["missing_evidence"].append({"problem": problem})
            for table, records, targets in (
                ("Relationships", ctx["relations"], rids),
                ("AtomicOperations", ctx["operations"], {operation["id"]} if operation else set()),
            ):
                for target in sorted(targets - {rec["id"] for rec in records if rec.get("citations")}):
                    ctx["missing_evidence"].append({"problem": "missing_stage4_citation", "table": table, "id": target})
        cases.append({
            "case_key": case_key,
            "source_kind": "data_conflict",
            "conflict_id": int(row["id"]),
            "conflict_type": row["conflict_type"] or "",
            "prev_status": row["resolution_status"] or "open",
            "summary": row["summary"] or "",
            "sources": src,
            "source_record": {key: row[key] for key in row.keys() if key != "sources_json"},
            **ctx,
        })

    # 2. 补充结构自检：同一对机构同时存在「机构改名」与「上下级机构」且未被 DataConflicts 覆盖的矛盾
    struct_rows = conn.execute(
        """
        SELECT r1.id AS rename_rid, e1.id AS e1_id, e1.title AS e1_title, t1.time AS rename_time,
               e2.id AS e2_id, e2.title AS e2_title,
               r2.id AS hier_rid, r2.change_type AS hier_ct, t3.time AS hier_time
        FROM stage5_rel r1
        JOIN stage5_tp t1 ON r1.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
        JOIN stage5_tp t2 ON r1.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
        JOIN stage5_rel r2 ON r2.relation_type = '上下级机构'
        JOIN stage5_tp t3 ON r2.subject_id = t3.id JOIN Entities e3 ON t3.entity_id = e3.id
        JOIN stage5_tp t4 ON r2.object_id = t4.id JOIN Entities e4 ON t4.entity_id = e4.id
        WHERE r1.relation_type = '前后演变' AND r1.change_type LIKE '%改名%'
          AND ((e1.id = e4.id AND e2.id = e3.id) OR (e1.id = e3.id AND e2.id = e4.id))
        ORDER BY r1.id, r2.id
        """
    ).fetchall()
    for sr in struct_rows:
        r_a, r_b = sorted((int(sr["rename_rid"]), int(sr["hier_rid"])))
        case_key = f"struct:{r_a}:{r_b}"
        if case_key in existing_decisions:
            continue
        ctx = fetch_context({int(sr["e1_id"]), int(sr["e2_id"])}, set(), {r_a, r_b}, set())
        cases.append({
            "case_key": case_key,
            "source_kind": "structural_rename_hierarchy",
            "conflict_id": None,
            "conflict_type": "structural_contradiction",
            "prev_status": "open",
            "summary": (
                f"结构矛盾：「{sr['e1_title']}」与「{sr['e2_title']}」既存在改名关系 R{sr['rename_rid']}"
                f"（{sr['rename_time']}），又存在上下级机构关系 R{sr['hier_rid']}（{sr['hier_ct']}，{sr['hier_time']}）；"
                "请核对原文判定是误抽改名（实为并入/分设/上级隶属）还是历史不同时期确有其事。"
            ),
            "sources": {"rename_relation_id": int(sr["rename_rid"]), "hierarchy_relation_id": int(sr["hier_rid"])},
            **ctx,
        })
    return cases


def build_user_prompt(case: dict[str, Any]) -> str:
    return json.dumps(case, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _pending_receipt(case_key: str, reason: str) -> dict[str, Any]:
    return {
        "case_key": case_key,
        "verdict": "needs_human_review",
        "confidence": "low",
        "retract_relation_ids": [],
        "retract_timepoint_ids": [],
        "evidence": [],
        "rationale": reason,
        "suggested_fix_note": "",
    }


def _validate_receipt(case: dict, reply: dict) -> None:
    if not isinstance(reply, dict) or reply.get("case_key") != case["case_key"]:
        raise ValueError("裁决缺少本案编号")
    verdict = reply.get("verdict")
    if verdict not in ("retract_erroneous", "keep_coexist_historical", "needs_human_review"):
        raise ValueError("裁决结论无效")
    if reply.get("confidence") not in ("high", "medium", "low"):
        raise ValueError("裁决置信度无效")
    for key in ("rationale", "suggested_fix_note"):
        value = reply.get(key)
        if not isinstance(value, str) or (key == "rationale" and not value.strip()):
            raise ValueError(f"裁决缺少文本字段 {key}")

    record_keys = set()
    for table, suffix in (("Relationships", "relation_ids"), ("Timepoints", "timepoint_ids")):
        ids = reply.get(f"retract_{suffix}")
        if not isinstance(ids, list) or any(type(i) is not int for i in ids):
            raise ValueError(f"撤回 ID 必须为整数数组 {suffix}")
        if len(set(ids)) != len(ids) or not set(ids).issubset(case[f"retractable_{suffix}"]):
            raise ValueError(f"裁决重复或超出本案允许撤回的范围 {suffix}")
        record_keys.update(f"{table}:{i}" for i in ids)
    if (verdict == "retract_erroneous") != bool(record_keys):
        raise ValueError("裁决结论与撤回对象不相符")

    evidence = reply.get("evidence")
    if not isinstance(evidence, list):
        raise ValueError("裁决缺少原文证据数组")
    texts = {entry["id"]: _entry_text(entry) for entry in case["dict_entries"]}
    cited_records = set()
    passages = set()
    for evidence_row in evidence:
        if not isinstance(evidence_row, dict):
            raise ValueError("裁决证据不是对象")
        key = evidence_row.get("record_key")
        eid = evidence_row.get("entry_id")
        quote = evidence_row.get("quotation")
        if (not isinstance(key, str) or key not in (record_keys or {"case"})
                or type(eid) is not int or not isinstance(quote, str)
                or len(quote.strip()) < 2 or quote not in texts.get(eid, "")):
            raise ValueError("裁决证据未逐字命中本案提供的词条或目标")
        cited_records.add(key)
        passages.add((eid, quote))
    if record_keys - cited_records or (verdict == "keep_coexist_historical" and len(passages) < 2):
        raise ValueError("裁决缺少对应事实的反证或异说原句")


def _result(case: dict, receipt: dict) -> dict:
    return {
        **receipt,
        "source_kind": case["source_kind"],
        "conflict_id": case["conflict_id"],
        "conflict_type": case["conflict_type"],
        "summary": case["summary"],
    }


def adjudicate_single_case(runner: LLMRunner, case: dict[str, Any]) -> dict[str, Any]:
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": build_user_prompt(case)},
    ]
    started = time.monotonic()
    parsed = runner.call_json(messages, tag=f"stage5_scope_{case['case_key']}")
    _validate_receipt(case, parsed)
    receipt_keys = ("case_key", "verdict", "confidence", "retract_relation_ids", "retract_timepoint_ids",
                    "evidence", "rationale", "suggested_fix_note")
    return {**_result(case, {key: parsed[key] for key in receipt_keys}), "elapsed_sec": round(time.monotonic() - started, 2)}


def _apply_results(dst: sqlite3.Connection, results: list[dict[str, Any]]) -> None:
    dst.execute("""
        CREATE TABLE IF NOT EXISTS ConflictAdjudications (
            case_key TEXT PRIMARY KEY,
            conflict_id INTEGER,
            source_kind TEXT NOT NULL,
            conflict_type TEXT NOT NULL,
            verdict TEXT NOT NULL,
            confidence TEXT NOT NULL,
            retract_relation_ids_json TEXT NOT NULL,
            retract_timepoint_ids_json TEXT NOT NULL,
            rationale TEXT NOT NULL,
            suggested_fix_note TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)
    columns = {row[1] for row in dst.execute("PRAGMA table_info(ConflictAdjudications)")}
    for column in ("evidence_json", "evidence_fingerprint"):
        if column not in columns:
            dst.execute(f"ALTER TABLE ConflictAdjudications ADD COLUMN {column} TEXT")
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for res in results:
        status = "open"
        if res["verdict"] == "keep_coexist_historical":
            status = "coexist"
        elif res["verdict"] == "retract_erroneous" and res["confidence"] == "high":
            status = "resolved"
        dst.execute("""
            INSERT INTO ConflictAdjudications
            (case_key, conflict_id, source_kind, conflict_type, verdict, confidence,
             retract_relation_ids_json, retract_timepoint_ids_json, rationale, suggested_fix_note, created_at,
             evidence_json, evidence_fingerprint)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            res["case_key"], res["conflict_id"], res["source_kind"], res["conflict_type"], res["verdict"],
            res["confidence"], json.dumps(res["retract_relation_ids"]), json.dumps(res["retract_timepoint_ids"]),
            res["rationale"], res["suggested_fix_note"], now_iso, json.dumps(res.get("evidence", []), ensure_ascii=False),
            res.get("evidence_fingerprint"),
        ))
        if res["conflict_id"] is not None:
            dst.execute("UPDATE DataConflicts SET resolution_status=? WHERE id=? AND resolution_status!='resolved'",
                        (status, res["conflict_id"]))


def _backup(source_db: Path, target_db: Path) -> None:
    with closing(_read_only(source_db)) as src, closing(sqlite3.connect(target_db)) as dst:
        src.backup(dst)


def write_candidate_db(source_db: Path, candidate_db: Path, results: list[dict[str, Any]]) -> None:
    """Publish a complete copy without replacing any existing destination."""
    if candidate_db.resolve() == source_db.resolve():
        raise ValueError("候选副本路径与源数据库相同")
    if candidate_db.exists() or candidate_db.is_symlink():
        raise FileExistsError(candidate_db)
    candidate_db.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".stage5-write-", dir=candidate_db.parent) as tmp:
        pending_db = Path(tmp) / "candidate.db"
        _backup(source_db, pending_db)
        with closing(sqlite3.connect(pending_db)) as dst, dst:
            _apply_results(dst, results)
        os.link(pending_db, candidate_db)


def _read_cached_results(path: Path, cases: dict[str, dict], fingerprints: dict[str, str]) -> dict[str, dict]:
    results = {}
    if path.exists():
        with path.open("rb") as handle:
            for line in handle:
                obj = _safe_json_loads(line)
                if not isinstance(obj, dict) or not isinstance(key := obj.get("case_key"), str) or key not in cases:
                    continue
                if obj.get("evidence_fingerprint") != fingerprints[key]:
                    continue
                try:
                    _validate_receipt(cases[key], obj)
                except ValueError:
                    continue
                results[key] = _result(cases[key], obj)
    return results


def _validate_output_paths(source_db: Path, dict_db: Path, cache: Path, candidate: Path) -> None:
    def same_path(a: Path, b: Path) -> bool:
        return a.resolve() == b.resolve() or (a.exists() and b.exists() and a.samefile(b))

    if any(same_path(cache, source) or same_path(candidate, source) for source in (source_db, dict_db)):
        raise ValueError("Stage5 输出路径与只读输入数据库相同")
    if same_path(cache, candidate):
        raise ValueError("Stage5 回执缓存与候选数据库的路径相同")
    if candidate.exists() or candidate.is_symlink():
        raise FileExistsError(candidate)


def run_stage5_adjudication(
    v2_db: Path,
    dict_db: Path = DEFAULT_DICT_DB,
    *,
    provider: str = "gpt6sol",
    workers: int = 6,
    limit: int = 0,
    out_jsonl: Path | None = None,
    candidate_db: Path | None = None,
    in_place: bool = False,
    max_case_chars: int = DEFAULT_MAX_CASE_CHARS,
) -> dict[str, Any]:
    """Review a consistent snapshot. Validated receipts survive failed runs."""
    if in_place:
        raise ValueError("Stage5 需要独立的候选数据库路径")
    if max_case_chars < 1:
        raise ValueError("Stage5 证据字符上限必须为正数")
    cache = out_jsonl or (v2_db.parent / "stage5_conflict_adjudication.jsonl")
    candidate = candidate_db or (v2_db.parent / f"{v2_db.stem}_stage5_candidate.db")
    _validate_output_paths(v2_db, dict_db, cache, candidate)
    dict_by_id, dict_by_title = _load_dict_lookup(dict_db)
    model = resolve_provider(provider)["model"]
    candidate.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".stage5-read-", dir=candidate.parent) as temp:
        snapshot = Path(temp) / "source.db"
        _backup(v2_db, snapshot)
        with closing(_read_only(snapshot)) as conn:
            cases = collect_conflict_cases(conn, dict_by_id, dict_by_title)
        total_cases = len(cases)
        if limit > 0:
            cases = cases[:limit]
        by_key = {c["case_key"]: c for c in cases}
        fingerprints = {
            key: hashlib.sha256(build_user_prompt({
                "prompt": SYSTEM_PROMPT, "provider": provider, "model": model, "case": case, "max_case_chars": max_case_chars,
            }).encode()).hexdigest()
            for key, case in by_key.items()
        }
        results = _read_cached_results(cache, by_key, fingerprints)
        cache_hits = len(results)
        cache.parent.mkdir(parents=True, exist_ok=True)
        pending_cases = []
        counts = {"over_limit": 0, "missing_evidence": 0, "non_retractable_stage4_pending": 0}
        errors = []
        with cache.open("ab") as handle:
            def remember(key: str, receipt: dict) -> None:
                result = {**receipt, "evidence_fingerprint": fingerprints[key]}
                # The leading newline isolates an incomplete final line after an interruption.
                handle.write(("\n" + json.dumps(result, ensure_ascii=False) + "\n").encode())
                handle.flush()
                os.fsync(handle.fileno())
                results[key] = result

            for key, case in by_key.items():
                size = len(SYSTEM_PROMPT) + len(build_user_prompt(case))
                hold_reason = ""
                if size > max_case_chars:
                    counts["over_limit"] += 1
                    hold_reason = f"完整案情共 {size} 字符，超过裁决输入上限 {max_case_chars}，留待人工核查。"
                elif case["missing_evidence"] or not case["dict_entries"]:
                    counts["missing_evidence"] += 1
                    hold_reason = ("第四阶段待核对象缺失或已变化，留待人工核查。" if any(
                        item.get("problem") and item["problem"] != "missing_stage4_citation"
                        for item in case["missing_evidence"]
                    ) else "部分引文无法核实其辞典来源，留待人工核查。")
                elif (not case["retractable_relation_ids"] and not case["retractable_timepoint_ids"]
                      and isinstance(case["sources"], dict) and case["sources"].get("review_scope") == "stage4"):
                    counts["non_retractable_stage4_pending"] += 1
                if key in results:
                    continue
                if hold_reason:
                    remember(key, _result(case, _pending_receipt(key, hold_reason)))
                else:
                    pending_cases.append(case)

            if pending_cases:
                # The versioned receipt cache is the only reusable model output.
                runner = LLMRunner(provider=provider, temperature=0.0, run_seed="v2_stage5_scoped", use_cache=False)
                with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
                    futures = {pool.submit(adjudicate_single_case, runner, case): case["case_key"] for case in pending_cases}
                    for future in concurrent.futures.as_completed(futures):
                        key = futures[future]
                        try:
                            receipt = future.result()
                        except Exception as exc:
                            errors.append({"case_key": key, "error_type": type(exc).__name__})
                        else:
                            remember(key, receipt)
        ordered_results = [results[key] for key in by_key if key in results]
        if not errors:
            write_candidate_db(snapshot, candidate, ordered_results)

    summary_counts = {}
    for result in ordered_results:
        verdict = result["verdict"]
        summary_counts[verdict] = summary_counts.get(verdict, 0) + 1
    return {
        "total_adjudicated": len(ordered_results),
        "total_cases": total_cases,
        "not_selected_by_limit": total_cases - len(cases),
        "cached": cache_hits,
        "errors": len(errors),
        "failed_cases": sorted(errors, key=lambda error: error["case_key"]),
        **counts,
        "verdict_counts": summary_counts,
        "unique_retract_relation_ids": len({i for r in ordered_results for i in r["retract_relation_ids"]}),
        "unique_retract_timepoint_ids": len({i for r in ordered_results for i in r["retract_timepoint_ids"]}),
        "out_jsonl": str(cache),
        "target_db": str(candidate) if not errors else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="SongKG-v2 Stage 5 LLM Conflict Adjudicator")
    parser.add_argument("--v2-db", default=str(DEFAULT_V2_DB))
    parser.add_argument("--dict-db", default=str(DEFAULT_DICT_DB))
    parser.add_argument("--provider", default="gpt6sol", choices=["gpt6sol", "deepseek", "sub2api"])
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--out-jsonl", default="")
    parser.add_argument("--candidate-db", default="")
    parser.add_argument("--max-case-chars", type=int, default=DEFAULT_MAX_CASE_CHARS)
    args = parser.parse_args()

    summary = run_stage5_adjudication(
        Path(args.v2_db),
        Path(args.dict_db),
        provider=args.provider,
        workers=args.workers,
        limit=args.limit,
        out_jsonl=Path(args.out_jsonl) if args.out_jsonl else None,
        candidate_db=Path(args.candidate_db) if args.candidate_db else None,
        max_case_chars=args.max_case_chars,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
    if summary["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
