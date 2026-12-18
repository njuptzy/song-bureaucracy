"""Stage 4: Zero-LLM deterministic SQLite materialization and full graph diagnostics.

Writes once in a single transaction to a fresh V2 database, derives all 25 subtypes
via core/taxonomy.py, runs hard_errors() + PRAGMA foreign_key_check, and records
all structural/temporal/audit diagnostics transparently in DataConflicts + 04_diagnostics.json.
"""

from __future__ import annotations

from collections import defaultdict
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import time
from typing import Any

from extraction_agent.graph.contract import hard_errors
from extraction_agent.graph.schema import parse_quota
from extraction_agent.v2_clean.schema_v2 import init_v2_db
from extraction_agent.v5.core.calendar import NormalizedDate, dates_compatible_for_event, normalize_fact_time
from extraction_agent.v5.core.models import save_json
from extraction_agent.v5.core.spans import locate_quote
from extraction_agent.v5.core.taxonomy import project_events_and_operations
from extraction_agent.v5.core.validator import validate_claim


def _detect_hierarchy_cycles(
    db: sqlite3.Connection,
    entity_titles: dict[int, str],
) -> list[dict[str, Any]]:
    """Full DFS cycle detection over non-detach 上下级机构 edges (catches 2-cycles and k-cycles)."""
    adj: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for rid, subj_ent, obj_ent in db.execute(
        """
        SELECT r.id, s.entity_id, o.entity_id
        FROM Relationships r
        JOIN Timepoints s ON s.id = r.subject_tp_id
        JOIN Timepoints o ON o.id = r.object_tp_id
        WHERE r.relation_type = '上下级机构' AND r.edge_action != 'detach'
        ORDER BY r.id
        """
    ):
        adj[subj_ent].append((obj_ent, rid))

    visited: set[int] = set()
    on_stack: list[int] = []
    stack_pos: dict[int, int] = {}
    edge_stack: list[int] = []
    seen_cycles: set[tuple[int, ...]] = set()
    diagnostics: list[dict[str, Any]] = []

    def dfs(node: int) -> None:
        visited.add(node)
        stack_pos[node] = len(on_stack)
        on_stack.append(node)
        for nxt, rid in adj.get(node, ()):
            if nxt in stack_pos:
                cycle_nodes = on_stack[stack_pos[nxt] :]
                cycle_rids = edge_stack[stack_pos[nxt] :] + [rid]
                min_idx = min(range(len(cycle_nodes)), key=lambda i: cycle_nodes[i])
                canonical = tuple(cycle_nodes[min_idx:] + cycle_nodes[:min_idx])
                if canonical not in seen_cycles:
                    seen_cycles.add(canonical)
                    names = " → ".join(entity_titles.get(n, str(n)) for n in (*canonical, canonical[0]))
                    diagnostics.append({
                        "code": "hierarchy_cycle",
                        "conflict_type": "fact_conflict",
                        "source_stage": "s1_extract",
                        "entity_id": canonical[0],
                        "relation_id": cycle_rids[0],
                        "entity_ids": list(canonical),
                        "relation_ids": list(cycle_rids),
                        "summary": f"上下级机构存在有向环路：{names}",
                    })
            elif nxt not in visited:
                edge_stack.append(rid)
                dfs(nxt)
                edge_stack.pop()
        on_stack.pop()
        stack_pos.pop(node, None)

    for node in sorted(adj):
        if node not in visited:
            dfs(node)
    return diagnostics


def _detect_concurrent_non_dual_parents(
    db: sqlite3.Connection,
    entity_titles: dict[int, str],
) -> list[dict[str, Any]]:
    """Detect concurrent non-dual parents on a child, exempting same-event detach+attach (#12)."""
    rows = db.execute(
        """
        SELECT r.id, r.event_id, r.edge_action, r.control_mode,
               s.entity_id AS parent_id, o.entity_id AS child_id,
               t.raw_time, nt.time_type, nt.year_start, nt.year_end,
               nt.month, nt.day, nt.is_leap_month,
               nt.end_month, nt.end_day, nt.end_is_leap_month, nt.sort_order, nt.parse_note
        FROM Relationships r
        JOIN Timepoints s ON s.id = r.subject_tp_id
        JOIN Timepoints o ON o.id = r.object_tp_id
        JOIN Timepoints t ON t.id = r.subject_tp_id
        JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
        WHERE r.relation_type = '上下级机构'
        ORDER BY r.id
        """
    ).fetchall()

    # Track confirmed same-event reparenting: (child_id, event_id, old_parent) detached.
    detached_in_event: dict[tuple[int, int], set[int]] = defaultdict(set)
    active_by_child: dict[int, list[dict[str, Any]]] = defaultdict(list)

    for row in rows:
        if row["edge_action"] == "detach":
            if row["event_id"] is not None:
                detached_in_event[(row["child_id"], row["event_id"])].add(row["parent_id"])
            continue
        if row["control_mode"] == "dual":
            continue
        nd = NormalizedDate(
            time_type=row["time_type"],
            year_start=row["year_start"],
            year_end=row["year_end"],
            month=row["month"],
            day=row["day"],
            is_leap_month=row["is_leap_month"],
            end_month=row["end_month"],
            end_day=row["end_day"],
            end_is_leap_month=row["end_is_leap_month"],
            sort_order=row["sort_order"],
            parse_note=row["parse_note"],
        )
        active_by_child[row["child_id"]].append({
            "rid": row["id"],
            "event_id": row["event_id"],
            "parent_id": row["parent_id"],
            "raw_time": row["raw_time"],
            "nd": nd,
        })

    diagnostics: list[dict[str, Any]] = []
    seen_pairs: set[tuple[int, int, int]] = set()
    for child_id, items in sorted(active_by_child.items()):
        for i in range(len(items)):
            a = items[i]
            if a["nd"].year_start is None:
                continue
            for j in range(i + 1, len(items)):
                b = items[j]
                if b["nd"].year_start is None or a["parent_id"] == b["parent_id"]:
                    continue
                if not dates_compatible_for_event(a["nd"], b["nd"]):
                    continue
                # Exempt confirmed reparenting (#12) where one parent was detached in the other's event.
                if (
                    b["event_id"] is not None
                    and a["parent_id"] in detached_in_event.get((child_id, b["event_id"]), set())
                ) or (
                    a["event_id"] is not None
                    and b["parent_id"] in detached_in_event.get((child_id, a["event_id"]), set())
                ):
                    continue
                # Also exempt if a detach for either parent occurred at the exact same date.
                key = (child_id, min(a["parent_id"], b["parent_id"]), max(a["parent_id"], b["parent_id"]))
                if key in seen_pairs:
                    continue
                seen_pairs.add(key)
                diagnostics.append({
                    "code": "concurrent_non_dual_parents",
                    "conflict_type": "fact_conflict",
                    "source_stage": "s1_extract",
                    "entity_id": child_id,
                    "relation_id": a["rid"],
                    "relation_ids": [a["rid"], b["rid"]],
                    "entity_ids": [child_id, a["parent_id"], b["parent_id"]],
                    "summary": (
                        f"机构「{entity_titles[child_id]}」在相容时间（{a['raw_time']} / {b['raw_time']}）"
                        f"同时存在非 dual 的双上级「{entity_titles[a['parent_id']]}」与「{entity_titles[b['parent_id']]}」"
                    ),
                })
    return diagnostics


def _detect_same_event_hierarchy_contradictions(
    db: sqlite3.Connection,
    entity_titles: dict[int, str],
) -> list[dict[str, Any]]:
    """Detect the same event containing BOTH attach and detach for the exact same (parent, child)."""
    by_ev_pair: dict[tuple[int, int, int], dict[str, list[int]]] = defaultdict(lambda: defaultdict(list))
    for rid, ev_id, action, parent_id, child_id in db.execute(
        """
        SELECT r.id, r.event_id, r.edge_action, s.entity_id, o.entity_id
        FROM Relationships r
        JOIN Timepoints s ON s.id = r.subject_tp_id
        JOIN Timepoints o ON o.id = r.object_tp_id
        WHERE r.relation_type = '上下级机构'
          AND r.event_id IS NOT NULL
          AND r.edge_action IN ('attach', 'detach')
        ORDER BY r.id
        """
    ):
        by_ev_pair[(ev_id, parent_id, child_id)][action].append(rid)

    diagnostics: list[dict[str, Any]] = []
    for (ev_id, parent_id, child_id), acts in sorted(by_ev_pair.items()):
        if acts.get("attach") and acts.get("detach"):
            rids = acts["attach"] + acts["detach"]
            diagnostics.append({
                "code": "same_event_attach_detach_conflict",
                "conflict_type": "fact_conflict",
                "source_stage": "s1_extract",
                "entity_id": child_id,
                "relation_id": rids[0],
                "relation_ids": rids,
                "entity_ids": [parent_id, child_id],
                "summary": (
                    f"同一事件（event_id={ev_id}）中对「{entity_titles.get(parent_id, parent_id)} → "
                    f"{entity_titles.get(child_id, child_id)}」同时出现 attach（划为下属）与 detach（解除隶属）"
                ),
            })
    return diagnostics


def _detect_lifecycle_and_date_issues(
    db: sqlite3.Connection,
    entity_titles: dict[int, str],
) -> list[dict[str, Any]]:
    """Detect same-date activate/deactivate contradictions and unresolved dates."""
    diagnostics: list[dict[str, Any]] = []

    # 1. Unresolved dates
    for tid, ent_id, raw_time, parse_note in db.execute(
        """
        SELECT t.id, t.entity_id, t.raw_time, nt.parse_note
        FROM Timepoints t
        JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
        WHERE nt.time_type = 'unresolved'
        ORDER BY t.id
        """
    ):
        diagnostics.append({
            "code": "unresolved_date",
            "conflict_type": "date_conflict",
            "source_stage": "s1_extract",
            "entity_id": ent_id,
            "timepoint_id": tid,
            "summary": f"「{entity_titles.get(ent_id, ent_id)}」纪年未解析：{raw_time}（{parse_note or '无说明'}）",
        })

    # 2. Same exact date both activate and deactivate outside a single event
    by_ent_date: dict[tuple[int, int, int | None, int, int | None], list[sqlite3.Row]] = defaultdict(list)
    for row in db.execute(
        """
        SELECT t.id, t.entity_id, t.event_id, t.lifecycle_effect, t.raw_time,
               nt.year_start, nt.month, nt.is_leap_month, nt.day
        FROM Timepoints t
        JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
        WHERE nt.time_type = 'exact' AND nt.year_start IS NOT NULL
          AND t.lifecycle_effect IN ('activate', 'deactivate')
        ORDER BY t.id
        """
    ):
        key = (row["entity_id"], row["year_start"], row["month"], row["is_leap_month"], row["day"])
        by_ent_date[key].append(row)

    for (ent_id, year, month, leap, day), rows in by_ent_date.items():
        effects = {r["lifecycle_effect"] for r in rows}
        events = {r["event_id"] for r in rows if r["event_id"] is not None}
        if effects == {"activate", "deactivate"} and len(events) != 1:
            diagnostics.append({
                "code": "same_date_lifecycle_conflict",
                "conflict_type": "lifecycle_conflict",
                "source_stage": "s1_extract",
                "entity_id": ent_id,
                "timepoint_id": rows[0]["id"],
                "timepoint_ids": [r["id"] for r in rows],
                "summary": (
                    f"「{entity_titles.get(ent_id, ent_id)}」在 {rows[0]['raw_time']}（{year}）"
                    "同时出现分属不同事件的 activate 与 deactivate"
                ),
            })

    return diagnostics


def run_stage4(
    entries: list[dict[str, Any]],
    stage3_output: dict[str, Any],
    work_dir: Path,
    *,
    db_name: str = "final.db",
) -> dict[str, Any]:
    """Deterministically materialize Stage 3 aligned claims into a fresh V2 SQLite DB."""
    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    db_path = work_dir / db_name
    tmp_path = work_dir / f"{db_name}.{time.time_ns()}.tmp"

    sources = {int(e["id"]): e for e in entries}
    entities: dict[str, dict[str, Any]] = stage3_output["entities"]
    aligned_claims: list[dict[str, Any]] = stage3_output["aligned_claims"]

    entity_db_ids: dict[str, int] = {}
    state_events: dict[int, str] = {}
    rel_meta: dict[int, dict[str, Any]] = {}
    claims_by_tid: dict[int, dict[str, Any]] = {}
    duty_records: list[tuple[dict[str, Any], int, int | None]] = []
    event_group_anchors: dict[str, int] = {}
    event_links: list[tuple[int, int]] = []
    cited_keys: set[tuple[str, int, int, str]] = set()
    diagnostics: list[dict[str, Any]] = []

    try:
        with closing(init_v2_db(tmp_path, pipeline_version="V5")) as db:
            db.row_factory = sqlite3.Row
            with db:
                def cite(table: str, target_id: int, evidence: list[dict[str, Any]]) -> None:
                    for item in evidence:
                        eid, quote = int(item["id"]), item["quote"]
                        ident = (table, target_id, eid, quote)
                        if ident in cited_keys:
                            continue
                        label, where = locate_quote(sources[eid], quote)
                        db.execute(
                            """
                            INSERT INTO Citations(
                                target_table, target_id, dict_entry_id,
                                quotation, citation, source_spans_json
                            )
                            VALUES (?, ?, ?, ?, ?, ?)
                            """,
                            (*ident, label, where),
                        )
                        cited_keys.add(ident)

                def ensure_entity(canon_key: str, evidence: list[dict[str, Any]]) -> int:
                    if canon_key not in entity_db_ids:
                        ent = entities[canon_key]
                        notes: list[str] = []
                        if ent.get("anchor_mode") == "unlisted":
                            notes.append("unlisted")
                        if ent["entity_class"] == "collective":
                            notes.append("collective")
                        for flag in ent.get("flags", []):
                            notes.append(flag)
                        identity_note = ";".join(notes) if notes else None
                        src_entry_id = (
                            int(ent["dict_entry_id"])
                            if ent.get("dict_entry_id") is not None
                            else int(evidence[0]["id"])
                        )
                        db_eid = db.execute(
                            """
                            INSERT INTO Entities(title, type, identity_note, source_entry_id)
                            VALUES (?, ?, ?, ?)
                            """,
                            (ent["title"], ent["type"], identity_note, src_entry_id),
                        ).lastrowid
                        db.execute("UPDATE Entities SET canonical_entity_id = id WHERE id = ?", (db_eid,))
                        entity_db_ids[canon_key] = db_eid
                        cite("Entities", db_eid, evidence)
                        for alias in ent.get("aliases", []):
                            if alias and alias != ent["title"]:
                                cur = db.execute(
                                    """
                                    INSERT OR IGNORE INTO EntityAliases(entity_id, alias, kind)
                                    VALUES (?, ?, '别称')
                                    """,
                                    (db_eid, alias),
                                )
                                if cur.rowcount == 1:
                                    cite("EntityAliases", cur.lastrowid, evidence)
                        for flag in ent.get("flags", []):
                            diagnostics.append({
                                "code": flag,
                                "conflict_type": "fact_conflict",
                                "source_stage": "s1_extract",
                                "entity_id": db_eid,
                                "summary": f"Stage 2 核查标记「{ent['title']}」为 {flag}，请回查 Stage 1 提及分类",
                            })
                    else:
                        cite("Entities", entity_db_ids[canon_key], evidence)
                    return entity_db_ids[canon_key]

                def insert_timepoint(claim: dict[str, Any], side: str) -> int:
                    canon_key = claim[side]
                    evidence = claim["evidence"]
                    db_eid = ensure_entity(canon_key, evidence)
                    kind = claim["kind"]
                    if kind == "实体状态":
                        effect = claim["effect"]
                        grade = claim.get("grade")
                        role = claim.get("nature")
                    elif kind == "前后演变":
                        effect = claim[f"{side}_effect"]
                        grade = None
                        role = None
                    else:
                        effect = "attest"
                        grade = None
                        role = None
                    tid = db.execute(
                        """
                        INSERT INTO Timepoints(entity_id, raw_time, summary, lifecycle_effect, grade, office_role)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (db_eid, claim["time"], claim["summary"], effect, grade, role),
                    ).lastrowid
                    claims_by_tid[tid] = claim
                    anchor = claim.get("time_anchor") or {}
                    nd = normalize_fact_time(
                        claim["time"],
                        anchor_time=anchor.get("time"),
                        anchor_id=anchor.get("id"),
                        start=claim.get("start"),
                        end=claim.get("end"),
                    )
                    db.execute(
                        """
                        INSERT INTO NormalizedTimes(
                            timepoint_id, time_type, year_start, year_end,
                            month, day, is_leap_month, end_month, end_day,
                            end_is_leap_month, sort_order, parse_note
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (tid, *nd.as_tuple()),
                    )
                    cite("Timepoints", tid, evidence)
                    if kind == "实体状态":
                        state_events[tid] = claim["event_type"]
                    return tid

                # Validate every aligned claim strictly before materialization (zero-fallback gate).
                for claim in aligned_claims:
                    validate_claim(claim, entities, allow_metadata=True)
                    a_tid = insert_timepoint(claim, "a")
                    eg = claim.get("event_group")
                    if eg:
                        if eg in event_group_anchors:
                            event_links.append((event_group_anchors[eg], a_tid))
                        else:
                            event_group_anchors[eg] = a_tid

                    kind = claim["kind"]
                    if kind == "实体状态":
                        continue
                    action = claim["action"]
                    if kind == "职事":
                        b_tid = insert_timepoint(claim, "b") if claim.get("b") else None
                        duty_records.append((claim, a_tid, b_tid))
                        continue

                    b_tid = insert_timepoint(claim, "b")
                    is_quota_change = kind == "编制隶属" and action == "quota_change"
                    db_action = "attest" if is_quota_change else action
                    if kind == "兼管" and entities[claim["a"]]["type"] == "机构":
                        db_action = {"assign": "attach", "revoke": "detach"}.get(db_action, db_action)
                    quota = claim.get("quota") if kind == "编制隶属" else None
                    low, high, scope = (
                        parse_quota(quota, claim.get("quota_scope"))
                        if kind == "编制隶属"
                        else (None, None, None)
                    )
                    rid = db.execute(
                        """
                        INSERT INTO Relationships(
                            subject_tp_id, object_tp_id, relation_type, edge_action,
                            quota_min, quota_max, quota_text, quota_scope, control_mode
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (a_tid, b_tid, kind, db_action, low, high, quota, scope, claim.get("control_mode")),
                    ).lastrowid
                    rel_meta[rid] = {"quota_change": is_quota_change}
                    cite("Relationships", rid, claim["evidence"])

                taxonomy_stats = project_events_and_operations(
                    db,
                    state_events=state_events,
                    rel_meta=rel_meta,
                    event_links=event_links,
                    claims_by_tid=claims_by_tid,
                    duty_records=duty_records,
                    cite_fn=cite,
                )

                # Run full deterministic diagnostics and persist transparently to DataConflicts.
                entity_titles = {
                    eid: title for eid, title in db.execute("SELECT id, title FROM Entities")
                }
                diagnostics.extend(_detect_hierarchy_cycles(db, entity_titles))
                diagnostics.extend(_detect_concurrent_non_dual_parents(db, entity_titles))
                diagnostics.extend(_detect_same_event_hierarchy_contradictions(db, entity_titles))
                diagnostics.extend(_detect_lifecycle_and_date_issues(db, entity_titles))
                for rej in stage3_output.get("rejected_transitive_merges", []):
                    diagnostics.append({
                        "code": "rejected_transitive_event_merge",
                        "conflict_type": "date_conflict",
                        "source_stage": "s3_align",
                        "summary": f"事件传递合并冲突：{rej['claim_a']} 与 {rej['claim_b']}（{rej['reason']}）",
                        "detail": rej,
                    })

                for diag in diagnostics:
                    db.execute(
                        """
                        INSERT INTO DataConflicts(
                            entity_id, timepoint_id, relation_id,
                            conflict_type, summary, sources_json, resolution_status
                        )
                        VALUES (?, ?, ?, ?, ?, ?, 'open')
                        """,
                        (
                            diag.get("entity_id"),
                            diag.get("timepoint_id"),
                            diag.get("relation_id"),
                            diag["conflict_type"],
                            diag["summary"],
                            json.dumps(diag, ensure_ascii=False),
                        ),
                    )

                checks = hard_errors(db)
                fk_violations = db.execute("PRAGMA foreign_key_check").fetchall()
                if any(checks.values()) or fk_violations:
                    raise ValueError(f"V5 物化未通过硬契约检查：hard_errors={checks}, fk={len(fk_violations)}")

                counts = {
                    table: db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                    for table in (
                        "Entities",
                        "EntityAliases",
                        "Events",
                        "Timepoints",
                        "NormalizedTimes",
                        "Relationships",
                        "Duties",
                        "DutyAssignments",
                        "AtomicOperations",
                        "Citations",
                        "DataConflicts",
                    )
                }

        tmp_path.replace(db_path)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise

    diag_report = {
        "stage": "s4_materialize",
        "database": db_path.name,
        "counts": counts,
        "taxonomy": taxonomy_stats,
        "hard_errors": checks,
        "diagnostic_count": len(diagnostics),
        "diagnostics": diagnostics,
    }
    save_json(work_dir / "04_diagnostics.json", diag_report, indent=2)
    return diag_report
