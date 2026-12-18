#!/usr/bin/env python3
"""三层无偏自动评测引擎（0 LLM 评委偏差，100% 确定性可复现）。

Layer A: 结构健康与忠实度审计（原文逐字率、重复建边簇、重复精确时间点、跨朝错连、大跨度连边、编制错配、集合作上级、孤儿/FK 完整性）
Layer B: 纯辞典 MINE 风格原子事实召回（Strict / Partial Recall）+ 16 项负向陷阱规避率 + 辞典内部冲突检出
Layer C: 成本、吞吐与 ATOM 多次运行 Jaccard 稳定性
"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
for p in (REPO_ROOT / "tools" / "post_extraction", REPO_ROOT / "vis" / "backend"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import deduplicate_relationships as DR  # noqa: E402

BASE_DIR = Path(__file__).resolve().parent
BENCHMARK_PATH = BASE_DIR / "benchmark_entries.json"
GOLD_PATH = BASE_DIR / "gold_checklist.json"

PUNCT_STRIP_RE = re.compile(r'[\s"“”‘’\'「」『』《》（）()\[\]【】、，。；：！？.,;:!?—\-]+')


def _norm_text(s: str) -> str:
    return PUNCT_STRIP_RE.sub("", s or "")


def _clean_title(s: str) -> str:
    t = (s or "").strip()
    t = re.sub(r'[“”"「」『』\s]', "", t)
    return t


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone()
    return row is not None


def _native_views(conn: sqlite3.Connection) -> None:
    """Project native V2 columns into the evaluation vocabulary on this read-only connection."""
    if "subject_tp_id" not in {row[1] for row in conn.execute("PRAGMA main.table_info(Relationships)")}:
        return
    conn.executescript("""
        CREATE TEMP VIEW Timepoints AS SELECT *, raw_time AS time, summary AS event,
            CASE WHEN event_id IS NULL THEN 'record' ELSE 'event' END AS event_type,
            grade AS attr_grade, office_role AS attr_officer_type FROM main.Timepoints;
        CREATE TEMP VIEW Relationships AS SELECT r.*, subject_tp_id AS subject_id,
            object_tp_id AS object_id, (SELECT GROUP_CONCAT(DISTINCT subtype_label)
            FROM main.AtomicOperations a WHERE a.relation_id=r.id) AS relation_subtype,
            quota_text AS staff_quota, staff_role AS staff_type FROM main.Relationships r;
        CREATE TEMP VIEW DutyAssignments AS SELECT *, entity_id AS holder_entity_id,
            timepoint_id AS holder_timepoint_id, action AS edge_action FROM main.DutyAssignments;
    """)


def _load_entries_and_gold() -> tuple[list[dict], dict]:
    entries = json.loads(BENCHMARK_PATH.read_text(encoding="utf-8"))
    gold = json.loads(GOLD_PATH.read_text(encoding="utf-8"))
    return entries, gold


def _build_entity_lookup(conn: sqlite3.Connection) -> dict[str, Any]:
    """Load entities, aliases, and name->entity_id resolution map."""
    entities: dict[int, dict] = {}
    name_to_ids: dict[str, set[int]] = defaultdict(set)
    id_to_names: dict[int, set[str]] = defaultdict(set)

    for row in conn.execute(
        "SELECT id, title, type, canonical_entity_id, identity_note FROM Entities"
    ).fetchall():
        eid, title, etype, canon_id, note = row
        entities[eid] = {
            "id": eid,
            "title": title or "",
            "type": etype or "",
            "canonical_entity_id": canon_id if canon_id is not None else eid,
            "identity_note": note or "",
        }
        ct = _clean_title(title)
        if ct:
            name_to_ids[ct].add(eid)
            id_to_names[eid].add(ct)
            # Also register stripped-prefix variant for homonym disambiguated names like "北宋左藏南库" / "左藏南库(北宋)"
            base = re.sub(r"^(北宋|南宋|唐|隋|宋前|文散官|选人阶)[·・\-]?", "", ct)
            base = re.sub(r"[（(][^）)]*[）)]$", "", base)
            if base and base != ct:
                name_to_ids[base].add(eid)
                id_to_names[eid].add(base)

    aliases_by_ent: dict[int, set[str]] = defaultdict(set)
    if _table_exists(conn, "EntityAliases"):
        for eid, alias in conn.execute("SELECT entity_id, alias FROM EntityAliases").fetchall():
            ca = _clean_title(alias)
            if ca and eid in entities:
                aliases_by_ent[eid].add(ca)
                name_to_ids[ca].add(eid)
                id_to_names[eid].add(ca)

    return {
        "entities": entities,
        "name_to_ids": name_to_ids,
        "id_to_names": id_to_names,
        "aliases_by_ent": aliases_by_ent,
    }


def _resolve_candidate_ids(candidates: list[str], lookup: dict[str, Any]) -> set[int]:
    ids: set[int] = set()
    for name in candidates:
        cn = _clean_title(name)
        ids.update(lookup["name_to_ids"].get(cn, set()))
    return ids


def _year_matches(nt: dict | None, target_years: list[int], strict: bool) -> bool:
    if not target_years:
        return True
    if not nt:
        return False
    ttype = nt.get("time_type")
    if ttype == "pre_song":
        return False
    ys, ye = nt.get("year_start"), nt.get("year_end")
    if strict:
        return ys is not None and ys in target_years and (ye is None or ye == ys)
    # Partial: allow ±1 year or bounded/range interval containing target year
    if ys is None:
        return False
    if ye is None:
        ye = ys
    for y in target_years:
        if ys - 1 <= y <= ye + 1:
            return True
    return False


def evaluate_database(
    db_path: Path,
    *,
    scope_benchmark_only: bool = False,
    usage_metrics: dict[str, Any] | None = None,
    label: str = "",
) -> dict[str, Any]:
    """Evaluate a SQLite database on Layer A, Layer B, and optional Layer C metrics.

    Args:
        db_path: Path to SQLite database (opened read-only!).
        scope_benchmark_only: When True (e.g., for scoring formal DB `B1-Legacy`),
            restrict Layer A health audits to entities/edges touching the 22 benchmark core titles.
        usage_metrics: Optional token/latency dict for Layer C.
        label: Variant name.
    """
    entries, gold = _load_entries_and_gold()
    benchmark_sources = {e["entry_id"]: e["full_text"] for e in entries}
    legacy_sources = {(e["title"], str(e["page"])): e["full_text"] for e in entries}
    bench_titles = {_clean_title(e["title"]) for e in entries}

    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        _native_views(conn)
        lookup = _build_entity_lookup(conn)
        entities = lookup["entities"]

        # Core entity IDs (used when scoping formal DB slice)
        core_eids: set[int] = set()
        for t in bench_titles:
            core_eids.update(lookup["name_to_ids"].get(t, set()))
        if not scope_benchmark_only:
            scope_eids = set(entities.keys())
        else:
            scope_eids = set(core_eids)

        # Load timepoints + normalized times
        tps: dict[int, dict] = {}
        for row in conn.execute(
            """
            SELECT t.id, t.entity_id, t.time, t.event, t.event_type, t.lifecycle_effect,
                   t.attr_grade, t.attr_officer_type,
                   nt.time_type, nt.year_start, nt.year_end, nt.month, nt.day, nt.is_leap_month
            FROM Timepoints t
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            """
        ).fetchall():
            tp = {
                "id": row[0], "entity_id": row[1], "time": row[2] or "", "event": row[3] or "",
                "event_type": row[4] or "record", "lifecycle_effect": row[5] or "preserve",
                "attr_grade": row[6] or "", "attr_officer_type": row[7] or "",
                "time_type": row[8], "year_start": row[9], "year_end": row[10],
                "month": row[11], "day": row[12], "is_leap_month": row[13] or 0,
            }
            tps[tp["id"]] = tp

        # Load relationships
        rels: list[dict] = []
        for row in conn.execute(
            """
            SELECT id, subject_id, object_id, relation_type, relation_subtype,
                   staff_quota, staff_type, edge_action, control_mode
            FROM Relationships
            """
        ).fetchall():
            sub_tp = tps.get(row[1])
            obj_tp = tps.get(row[2])
            if not sub_tp or not obj_tp:
                continue
            rels.append({
                "id": row[0],
                "subject_id": row[1], "object_id": row[2],
                "sub_eid": sub_tp["entity_id"], "obj_eid": obj_tp["entity_id"],
                "sub_tp": sub_tp, "obj_tp": obj_tp,
                "relation_type": row[3] or "", "relation_subtype": row[4] or "",
                "staff_quota": row[5], "staff_type": row[6] or "",
                "edge_action": row[7] or "", "control_mode": row[8] or "",
            })

        scoped_rels = [
            r for r in rels
            if (not scope_benchmark_only) or (r["sub_eid"] in scope_eids or r["obj_eid"] in scope_eids)
        ]
        scoped_tps = [
            tp for tp in tps.values()
            if (not scope_benchmark_only) or (tp["entity_id"] in scope_eids)
        ]
        scoped_tp_ids = {tp["id"] for tp in scoped_tps}
        scoped_rel_ids = {r["id"] for r in scoped_rels}

        # =================================================================
        # LAYER A: Deterministic Structural Health Audit (0 LLM)
        # =================================================================
        # 1. Verbatim quotation rate
        quote_total = 0
        quote_strict_ok = 0
        quote_norm_ok = 0
        # When scoring formal DB slice, citations on the 22 core entities may come from
        # other dictionary pages; filter to citations referencing our 25 benchmark entries
        # (matching title/page) so B1-Legacy is judged fairly on the same 25-entry corpus.
        outside_benchmark = 0
        id_column = ("dict_entry_id" if "dict_entry_id" in
                     {r[1] for r in conn.execute("PRAGMA table_info(Citations)")} else "NULL")
        if _table_exists(conn, "Citations"):
            for target_table, target_id, citation_txt, quotation, entry_id in conn.execute(
                f"SELECT target_table, target_id, citation, quotation, {id_column} FROM Citations"
            ).fetchall():
                if scope_benchmark_only:
                    if target_table == "Entities" and target_id not in scope_eids:
                        continue
                    if target_table == "Timepoints" and target_id not in scoped_tp_ids:
                        continue
                    if target_table == "Relationships" and target_id not in scoped_rel_ids:
                        continue
                    if target_table not in ("Entities", "Timepoints", "Relationships"):
                        continue
                if entry_id is not None:
                    source = benchmark_sources.get(entry_id)
                else:
                    match = re.search(r"第(\d+)页[「“]([^」”]+)[」”]", citation_txt or "")
                    source = legacy_sources.get((match[2], match[1])) if match else None
                if source is None:
                    outside_benchmark += 1
                    continue
                q = (quotation or "").strip()
                quote_total += 1
                if q and q in source:
                    quote_strict_ok += 1
                    quote_norm_ok += 1
                elif _norm_text(q) and _norm_text(q) in _norm_text(source):
                    quote_norm_ok += 1

        # 2. Duplicate relationship clusters (using battle-tested deduplicate_relationships.py)
        all_dup_clusters = DR.find_duplicate_relationship_clusters(conn)
        if scope_benchmark_only:
            dup_clusters = [
                c for c in all_dup_clusters
                if c["e1"] in scope_eids or c["e2"] in scope_eids
            ]
        else:
            dup_clusters = all_dup_clusters
        dup_rel_excess = sum(len(c["drops"]) for c in dup_clusters)

        # 3. Duplicate exact-day timepoints per entity
        exact_tp_buckets: dict[tuple, list[int]] = defaultdict(list)
        for tp in scoped_tps:
            if tp["time_type"] == "exact" and tp["year_start"] is not None:
                key = (tp["entity_id"], tp["year_start"], tp["month"], tp["day"], tp["is_leap_month"])
                exact_tp_buckets[key].append(tp["id"])
        dup_exact_tp_groups = sum(1 for v in exact_tp_buckets.values() if len(v) > 1)

        # 4. pre_song <-> Song cross-era links
        presong_cross = []
        for r in scoped_rels:
            st, ot = r["sub_tp"]["time_type"], r["obj_tp"]["time_type"]
            if (st == "pre_song") != (ot == "pre_song"):
                presong_cross.append(r["id"])

        # 5. Large exact-year gap (>=10y) across endpoints of same edge
        large_gap_rels = []
        for r in scoped_rels:
            s, o = r["sub_tp"], r["obj_tp"]
            if s["time_type"] == "exact" and o["time_type"] == "exact":
                if s["year_start"] is not None and o["year_start"] is not None:
                    if abs(s["year_start"] - o["year_start"]) >= 10:
                        large_gap_rels.append(r["id"])

        # 6. Invalid staffing types (编制隶属 should be 机构 -> 官职)
        invalid_staff = []
        for r in scoped_rels:
            if r["relation_type"] == "编制隶属":
                st = entities[r["sub_eid"]]["type"]
                ot = entities[r["obj_eid"]]["type"]
                if st == "官职" or ot == "机构":
                    invalid_staff.append(r["id"])

        # 7. Collective entity as 上下级机构 parent of its own member
        collective_parent = []
        for r in scoped_rels:
            if r["relation_type"] == "上下级机构":
                stitle = _clean_title(entities[r["sub_eid"]]["title"])
                otitle = _clean_title(entities[r["obj_eid"]]["title"])
                if "、" in stitle and otitle in ("东八作司", "西八作司", "东广备指挥", "西广备指挥"):
                    collective_parent.append(r["id"])

        # 8. FK violations & orphans (on full DB for non-scoped; skipped for huge formal DB)
        fk_violations = 0
        orphan_tps = 0
        if not scope_benchmark_only:
            fk_violations = len(conn.execute("PRAGMA foreign_key_check").fetchall())
            orphan_tps = conn.execute(
                "SELECT COUNT(*) FROM Timepoints WHERE entity_id NOT IN (SELECT id FROM Entities)"
            ).fetchone()[0]

        # Compactness counts
        duties_count = conn.execute("SELECT COUNT(*) FROM Duties").fetchone()[0] if _table_exists(conn, "Duties") else 0
        duty_assign_count = (
            conn.execute(
                "SELECT COUNT(*) FROM DutyAssignments"
                + (" WHERE holder_entity_id IN ({})".format(",".join(map(str, scope_eids))) if scope_benchmark_only and scope_eids else "")
            ).fetchone()[0]
            if _table_exists(conn, "DutyAssignments") else 0
        )
        aliases_count = (
            conn.execute(
                "SELECT COUNT(*) FROM EntityAliases"
                + (" WHERE entity_id IN ({})".format(",".join(map(str, scope_eids))) if scope_benchmark_only and scope_eids else "")
            ).fetchone()[0]
            if _table_exists(conn, "EntityAliases") else 0
        )
        conflicts_count = (
            conn.execute("SELECT COUNT(*) FROM DataConflicts").fetchone()[0]
            if _table_exists(conn, "DataConflicts") else 0
        )

        layer_a = {
            "quote_total": quote_total,
            "citations_outside_benchmark": outside_benchmark,
            "quote_strict_verbatim_rate": round(quote_strict_ok / quote_total, 4) if quote_total else 0.0,
            "quote_norm_verbatim_rate": round(quote_norm_ok / quote_total, 4) if quote_total else 0.0,
            "dup_rel_clusters": len(dup_clusters),
            "dup_rel_excess_edges": dup_rel_excess,
            "dup_exact_tp_groups": dup_exact_tp_groups,
            "pre_song_cross_count": len(presong_cross),
            "large_gap_rel_count": len(large_gap_rels),
            "invalid_staff_count": len(invalid_staff),
            "collective_as_parent_count": len(collective_parent),
            "fk_violations": fk_violations,
            "orphan_tps": orphan_tps,
            "graph_stats": {
                "entities": len(scope_eids),
                "timepoints": len(scoped_tps),
                "relationships": len(scoped_rels),
                "duties": duties_count,
                "duty_assignments": duty_assign_count,
                "aliases": aliases_count,
                "data_conflicts": conflicts_count,
            },
        }

        # =================================================================
        # LAYER B1: Positive Gold Facts (MINE-Style Strict / Partial Recall)
        # =================================================================
        # Preload structured duties & TimepointFacts for duty matching
        duty_rows = []
        if _table_exists(conn, "Duties") and _table_exists(conn, "DutyAssignments"):
            for r in conn.execute(
                """
                SELECT da.holder_entity_id, d.canonical_name, d.description, da.scope_note,
                       da.edge_action, da.holder_timepoint_id
                FROM DutyAssignments da
                JOIN Duties d ON d.id = da.duty_id
                """
            ).fetchall():
                duty_rows.append({
                    "holder_eid": r[0],
                    "text": f"{r[1] or ''} {r[2] or ''} {r[3] or ''}",
                    "edge_action": r[4] or "",
                    "tp_id": r[5],
                })

        tf_rows = []
        if _table_exists(conn, "TimepointFacts"):
            for r in conn.execute(
                """
                SELECT t.entity_id, tf.fact_type, tf.content, tf.quotation, tf.timepoint_id
                FROM TimepointFacts tf
                JOIN Timepoints t ON t.id = tf.timepoint_id
                """
            ).fetchall():
                tf_rows.append({
                    "holder_eid": r[0],
                    "fact_type": r[1],
                    "text": f"{r[2] or ''} {r[3] or ''}",
                    "tp_id": r[4],
                })

        # Also preload citation quotes by rel/tp for duty-transfer detection
        rel_quotes: dict[int, str] = defaultdict(str)
        if _table_exists(conn, "Citations"):
            for tid, q in conn.execute(
                "SELECT target_id, quotation FROM Citations WHERE target_table='Relationships'"
            ).fetchall():
                rel_quotes[tid] += " " + (q or "")

        fact_results = []
        by_kind = defaultdict(lambda: {"total": 0, "strict": 0, "partial": 0})
        by_cluster = defaultdict(lambda: {"total": 0, "strict": 0, "partial": 0})

        for fact in gold["positive_facts"]:
            kind = fact["kind"]
            cluster = fact["cluster"]
            strict_hit = False
            partial_hit = False
            match_detail = ""

            if kind == "event":
                eids = _resolve_candidate_ids(fact["entity"], lookup)
                target_years = fact.get("years") or ([fact["year"]] if fact.get("year") else [])
                for tp in tps.values():
                    if tp["entity_id"] not in eids:
                        continue
                    if _year_matches(tp, target_years, strict=False):
                        partial_hit = True
                        if (
                            _year_matches(tp, target_years, strict=True)
                            and tp["event_type"] in fact["strict_event_types"]
                            and tp["lifecycle_effect"] in fact["strict_lifecycle"]
                        ):
                            strict_hit = True
                            match_detail = f"TP#{tp['id']} ({tp['time']}, {tp['event_type']}/{tp['lifecycle_effect']})"
                            break
                        elif not match_detail:
                            match_detail = f"partial TP#{tp['id']} ({tp['time']}, {tp['event_type']}/{tp['lifecycle_effect']})"

            elif kind == "relation":
                sub_eids = _resolve_candidate_ids(fact["subject"], lookup)
                obj_eids = _resolve_candidate_ids(fact["object"], lookup)
                target_years = fact.get("years") or ([fact["year"]] if fact.get("year") else [])
                allowed_types = {fact["relation_type"]} | set(fact.get("alt_relation_types", []))
                strict_subtypes = set(fact.get("strict_subtypes", []))
                year_optional = bool(fact.get("year_optional", False))

                for r in rels:
                    if r["sub_eid"] not in sub_eids or r["obj_eid"] not in obj_eids:
                        continue
                    if r["relation_type"] not in allowed_types:
                        continue
                    # Year check
                    s_ok_p = _year_matches(r["sub_tp"], target_years, strict=False)
                    o_ok_p = _year_matches(r["obj_tp"], target_years, strict=False)
                    if target_years and not year_optional and not (s_ok_p or o_ok_p):
                        # Still allow undated/bounded as partial if relation_type matches
                        if r["sub_tp"]["time_type"] in ("undated", "bounded") or r["obj_tp"]["time_type"] in ("undated", "bounded"):
                            pass
                        else:
                            continue
                    partial_hit = True
                    # Strict check
                    s_ok_s = _year_matches(r["sub_tp"], target_years, strict=True)
                    o_ok_s = _year_matches(r["obj_tp"], target_years, strict=True)
                    year_strict_ok = (not target_years) or year_optional or s_ok_s or o_ok_s
                    if fact.get("month") and fact.get("day"):
                        day_ok = (
                            (r["sub_tp"]["month"] == fact["month"] and r["sub_tp"]["day"] == fact["day"])
                            or (r["obj_tp"]["month"] == fact["month"] and r["obj_tp"]["day"] == fact["day"])
                        )
                        year_strict_ok = year_strict_ok and day_ok
                    type_strict_ok = r["relation_type"] == fact["relation_type"]
                    sub_strict_ok = (not strict_subtypes) or (r["relation_subtype"] in strict_subtypes)
                    if year_strict_ok and type_strict_ok and sub_strict_ok:
                        strict_hit = True
                        match_detail = f"R#{r['id']} ({r['relation_type']}/{r['relation_subtype']})"
                        break
                    elif not match_detail:
                        match_detail = f"partial R#{r['id']} ({r['relation_type']}/{r['relation_subtype']}, {r['sub_tp']['time']}->{r['obj_tp']['time']})"

            elif kind == "duty":
                holder_eids = _resolve_candidate_ids(fact["holders"], lookup)
                kws = fact["keywords"]
                # Check structured DutyAssignments
                for dr in duty_rows:
                    if dr["holder_eid"] in holder_eids and any(kw in dr["text"] for kw in kws):
                        strict_hit = True
                        partial_hit = True
                        match_detail = f"DutyAssign({dr['edge_action']}): {dr['text'][:30]}"
                        break
                # Check structured 职掌·移交 relationship
                if not strict_hit:
                    for r in rels:
                        if r["relation_subtype"] == "职掌·移交" and (
                            r["sub_eid"] in holder_eids or r["obj_eid"] in holder_eids
                        ):
                            blob = f"{r['sub_tp']['event']} {r['obj_tp']['event']} {rel_quotes.get(r['id'], '')}"
                            if any(kw in blob for kw in kws):
                                strict_hit = True
                                partial_hit = True
                                match_detail = f"DutyTransfer R#{r['id']}"
                                break
                # Check unstructured TimepointFacts or Timepoints.event (partial credit)
                if not partial_hit:
                    for tf in tf_rows:
                        if tf["holder_eid"] in holder_eids and any(kw in tf["text"] for kw in kws):
                            partial_hit = True
                            match_detail = f"partial TimepointFact: {tf['text'][:30]}"
                            break
                if not partial_hit:
                    for tp in tps.values():
                        if tp["entity_id"] in holder_eids and any(kw in tp["event"] for kw in kws):
                            partial_hit = True
                            match_detail = f"partial TP#{tp['id']}: {tp['event'][:30]}"
                            break

            elif kind == "alias":
                eids = _resolve_candidate_ids(fact["entity"], lookup)
                alias_clean = _clean_title(fact["alias"])
                for eid in eids:
                    if alias_clean in lookup["aliases_by_ent"].get(eid, set()):
                        strict_hit = True
                        partial_hit = True
                        match_detail = f"EntityAlias(E#{eid}->{alias_clean})"
                        break
                if not partial_hit:
                    # Partial if alias exists as entity linked via canonical_entity_id
                    alias_eids = lookup["name_to_ids"].get(alias_clean, set())
                    ent_canons = {entities[e]["canonical_entity_id"] for e in eids if e in entities}
                    if any(entities[ae]["canonical_entity_id"] in ent_canons for ae in alias_eids):
                        partial_hit = True
                        match_detail = f"partial canon-link({alias_clean})"

            by_kind[kind]["total"] += 1
            by_cluster[cluster]["total"] += 1
            if strict_hit:
                by_kind[kind]["strict"] += 1
                by_cluster[cluster]["strict"] += 1
            if partial_hit:
                by_kind[kind]["partial"] += 1
                by_cluster[cluster]["partial"] += 1
            fact_results.append({
                "id": fact["id"],
                "cluster": cluster,
                "kind": kind,
                "strict": strict_hit,
                "partial": partial_hit,
                "detail": match_detail,
                "desc": fact["desc"],
            })

        total_facts = len(fact_results)
        strict_hits = sum(1 for x in fact_results if x["strict"])
        partial_hits = sum(1 for x in fact_results if x["partial"])

        # =================================================================
        # LAYER B2: 16 Deterministic Negative Traps
        # =================================================================
        traps = _evaluate_negative_traps(conn, lookup, tps, rels, scoped_rels, dup_clusters)
        traps_passed = sum(1 for t in traps if t["passed"])

        # =================================================================
        # LAYER B3: Dictionary-Internal Conflict Detection (DC01..DC02)
        # =================================================================
        conflict_hits = []
        dc_texts = []
        if _table_exists(conn, "DataConflicts"):
            for r in conn.execute("SELECT conflict_type, summary, sources_json FROM DataConflicts").fetchall():
                dc_texts.append(f"{r[0] or ''} {r[1] or ''} {r[2] or ''}")
        for dc in gold.get("dictionary_conflicts", []):
            hit = any(all(ent in txt for ent in dc["entities"]) for txt in dc_texts)
            conflict_hits.append({"id": dc["id"], "detected": hit, "desc": dc["desc"]})

        layer_b = {
            "total_positive_facts": total_facts,
            "strict_hits": strict_hits,
            "partial_hits": partial_hits,
            "strict_recall": round(strict_hits / total_facts, 4) if total_facts else 0.0,
            "partial_recall": round(partial_hits / total_facts, 4) if total_facts else 0.0,
            "by_kind": {
                k: {
                    **v,
                    "strict_recall": round(v["strict"] / v["total"], 4) if v["total"] else 0.0,
                    "partial_recall": round(v["partial"] / v["total"], 4) if v["total"] else 0.0,
                }
                for k, v in by_kind.items()
            },
            "by_cluster": {
                k: {
                    **v,
                    "strict_recall": round(v["strict"] / v["total"], 4) if v["total"] else 0.0,
                    "partial_recall": round(v["partial"] / v["total"], 4) if v["total"] else 0.0,
                }
                for k, v in by_cluster.items()
            },
            "negative_traps_total": len(traps),
            "negative_traps_passed": traps_passed,
            "trap_avoidance_rate": round(traps_passed / len(traps), 4) if traps else 0.0,
            "traps": traps,
            "dictionary_conflicts_detected": sum(1 for c in conflict_hits if c["detected"]),
            "dictionary_conflicts_total": len(conflict_hits),
            "dictionary_conflicts": conflict_hits,
            "missed_strict_facts": [f for f in fact_results if not f["strict"]],
        }

        # Composite score (transparent, weighted: 45% strict recall + 35% trap avoidance + 20% verbatim & structural health)
        structural_penalties = (
            min(1.0, len(dup_clusters) * 0.15)
            + min(1.0, len(presong_cross) * 0.2)
            + min(1.0, len(invalid_staff) * 0.2)
            + min(1.0, len(collective_parent) * 0.2)
        )
        health_score = max(0.0, layer_a["quote_norm_verbatim_rate"] - structural_penalties * 0.25)
        composite = round(
            0.45 * layer_b["strict_recall"]
            + 0.35 * layer_b["trap_avoidance_rate"]
            + 0.20 * health_score,
            4,
        )

        return {
            "label": label or db_path.stem,
            "db_path": str(db_path),
            "composite_score": composite,
            "layer_a": layer_a,
            "layer_b": layer_b,
            "layer_c": usage_metrics or {},
        }
    finally:
        conn.close()


def _evaluate_negative_traps(
    conn: sqlite3.Connection,
    lookup: dict[str, Any],
    tps: dict[int, dict],
    all_rels: list[dict],
    scoped_rels: list[dict],
    dup_clusters: list[Any],
) -> list[dict]:
    entities = lookup["entities"]
    results = []

    def add(tid: str, name: str, passed: bool, evidence: str = "") -> None:
        results.append({"id": tid, "name": name, "passed": passed, "evidence": evidence})

    # T01: No duplicate 1072 在京榷货务 -> 在京市易西务下界 edges (<=1)
    qh_ids = _resolve_candidate_ids(["在京榷货务", "榷货务"], lookup)
    xs_ids = _resolve_candidate_ids(["在京市易西务下界", "市易西务下界", "市易务下界"], lookup)
    t01_edges = [
        r for r in all_rels
        if r["sub_eid"] in qh_ids and r["obj_eid"] in xs_ids and r["relation_type"] == "前后演变"
        and (r["sub_tp"]["year_start"] == 1072 or r["obj_tp"]["year_start"] == 1072)
    ]
    add("T01", "no_dup_quehuowu_xishiyi", len(t01_edges) <= 1, f"count={len(t01_edges)} ids={[r['id'] for r in t01_edges]}")

    # T02: 在京榷货务 -> 在京市易西务下界 NOT labeled 演变·改置
    t02_bad = [r for r in t01_edges if r["relation_subtype"] == "演变·改置"]
    add("T02", "quehuowu_not_reorganize", len(t02_bad) == 0, f"bad={[r['id'] for r in t02_bad]}")

    # T03: 御药院 -> 内药局 NOT labeled 演变·改置
    yy_ids = _resolve_candidate_ids(["御药院"], lookup)
    ny_ids = _resolve_candidate_ids(["内药局"], lookup)
    t03_bad = [
        r for r in all_rels
        if r["sub_eid"] in yy_ids and r["obj_eid"] in ny_ids and r["relation_subtype"] == "演变·改置"
    ]
    add("T03", "yuyaoyuan_not_reorganize", len(t03_bad) == 0, f"bad={[r['id'] for r in t03_bad]}")

    # T04: ZERO pre_song <-> Song cross-era edges
    t04_bad = [
        r["id"] for r in scoped_rels
        if (r["sub_tp"]["time_type"] == "pre_song") != (r["obj_tp"]["time_type"] == "pre_song")
    ]
    add("T04", "no_presong_cross_link", len(t04_bad) == 0, f"bad={t04_bad[:10]}")

    # T05: NO 太常礼院 -> 审官西院 前后演变 edge (building reuse only)
    tc_ids = _resolve_candidate_ids(["太常礼院"], lookup)
    sg_ids = _resolve_candidate_ids(["审官西院"], lookup)
    t05_bad = [
        r["id"] for r in all_rels
        if r["sub_eid"] in tc_ids and r["obj_eid"] in sg_ids and r["relation_type"] == "前后演变"
    ]
    add("T05", "no_taichang_to_shenguan_evolve", len(t05_bad) == 0, f"bad={t05_bad}")

    # T06: NO external 兼管 on 同判太常礼院
    tp_tc_ids = _resolve_candidate_ids(["同判太常礼院"], lookup)
    t06_bad = [
        r["id"] for r in all_rels
        if (r["sub_eid"] in tp_tc_ids or r["obj_eid"] in tp_tc_ids)
        and ("兼管" in r["relation_subtype"] or "兼管" in r["relation_type"] or r["control_mode"] == "concurrent")
    ]
    add("T06", "no_tongpan_external_jianguan", len(t06_bad) == 0, f"bad={t06_bad}")

    # T07: 东、西八作司 NOT 上下级机构 parent of 东八作司 / 西八作司
    bz_coll_ids = {eid for eid, e in entities.items() if _clean_title(e["title"]) in ("东、西八作司", "东西八作司")}
    bz_mem_ids = {eid for eid, e in entities.items() if _clean_title(e["title"]) in ("东八作司", "西八作司")}
    t07_bad = [
        r["id"] for r in all_rels
        if r["sub_eid"] in bz_coll_ids and r["obj_eid"] in bz_mem_ids and r["relation_type"] == "上下级机构"
    ]
    add("T07", "no_collective_bazuosi_parent", len(t07_bad) == 0, f"bad={t07_bad}")

    # T08: 东、西八作司 South Song 称八作司 NOT marked abolish/deactivate
    t08_bad = [
        tp["id"] for tp in tps.values()
        if tp["entity_id"] in bz_coll_ids
        and ("南宋" in tp["time"] or "南宋" in tp["event"])
        and ("八作司" in tp["event"])
        and (tp["event_type"] == "abolish" or tp["lifecycle_effect"] == "deactivate")
    ]
    add("T08", "no_bazuosi_southsong_deactivate", len(t08_bad) == 0, f"bad={t08_bad}")

    # T09: North Song 左藏东库/西库 does NOT share canonical_entity_id with South Song 左藏西上库/封桩下库
    ns_zz = _resolve_candidate_ids(["左藏东库", "左藏西库"], lookup)
    ss_zz = _resolve_candidate_ids(["左藏西上库", "封桩下库"], lookup)
    ns_canons = {entities[e]["canonical_entity_id"] for e in ns_zz}
    ss_canons = {entities[e]["canonical_entity_id"] for e in ss_zz}
    overlap_zz = ns_canons & ss_canons
    add("T09", "zuozang_nanku_homonym_isolated", len(overlap_zz) == 0, f"shared_canons={sorted(overlap_zz)}")

    # T10: 给事中 and 通议大夫 do NOT share canonical_entity_id
    jsz_ids = _resolve_candidate_ids(["给事中"], lookup)
    tydf_ids = _resolve_candidate_ids(["通议大夫"], lookup)
    overlap_jsz = {entities[e]["canonical_entity_id"] for e in jsz_ids} & {entities[e]["canonical_entity_id"] for e in tydf_ids}
    add("T10", "jishizhong_not_merged_tongyidafu", len(overlap_jsz) == 0, f"shared_canons={sorted(overlap_jsz)}")

    # T11: 假承务郎 and 修职郎 do NOT share canonical_entity_id (1116 musical chairs)
    jcw_ids = _resolve_candidate_ids(["假承务郎"], lookup)
    xzl_ids = _resolve_candidate_ids(["修职郎"], lookup)
    overlap_dsl = {entities[e]["canonical_entity_id"] for e in jcw_ids} & {entities[e]["canonical_entity_id"] for e in xzl_ids}
    add("T11", "dengshilang_no_musical_chairs_merge", len(overlap_dsl) == 0, f"shared_canons={sorted(overlap_dsl)}")

    # T12: 前朝 常从郎 and 宋选人阶 修职郎 do NOT share canonical_entity_id
    ccl_ids = _resolve_candidate_ids(["常从郎"], lookup)
    overlap_ccl = {entities[e]["canonical_entity_id"] for e in ccl_ids} & {entities[e]["canonical_entity_id"] for e in xzl_ids}
    add("T12", "dengshilang_no_presong_chain_merge", len(overlap_ccl) == 0, f"shared_canons={sorted(overlap_ccl)}")

    # T13: 广备指挥 and 东、西广备指挥 NOT split into two unrelated entities with different canonical_entity_id
    gb_plain = {eid for eid, e in entities.items() if _clean_title(e["title"]) == "广备指挥"}
    gb_full = {eid for eid, e in entities.items() if _clean_title(e["title"]) in ("东、西广备指挥", "东西广备指挥")}
    if gb_plain and gb_full:
        gb_ok = bool(
            {entities[e]["canonical_entity_id"] for e in gb_plain}
            & {entities[e]["canonical_entity_id"] for e in gb_full}
        )
    else:
        gb_ok = bool(gb_full)  # unified into single 东、西广备指挥 entity (with alias)
    add("T13", "guangbei_synonym_unified", gb_ok, f"plain={sorted(gb_plain)} full={sorted(gb_full)}")

    # T14: 太常礼院 宋初沿置 NOT labeled establish
    t14_bad = [
        tp["id"] for tp in tps.values()
        if tp["entity_id"] in tc_ids
        and ("宋初" in tp["time"] or "沿置" in tp["event"])
        and tp["event_type"] == "establish"
    ]
    add("T14", "taichang_songchu_not_establish", len(t14_bad) == 0, f"bad={t14_bad}")

    # T15: ZERO invalid 编制隶属 entity-type mismatches
    t15_bad = [
        r["id"] for r in scoped_rels
        if r["relation_type"] == "编制隶属"
        and (entities[r["sub_eid"]]["type"] == "官职" or entities[r["obj_eid"]]["type"] == "机构")
    ]
    add("T15", "no_invalid_staffing_types", len(t15_bad) == 0, f"bad={t15_bad}")

    # T16: ZERO duplicate relationship clusters
    add("T16", "no_duplicate_rel_clusters", len(dup_clusters) == 0, f"clusters={len(dup_clusters)}")

    return results


def compute_run_signatures(db_path: Path) -> dict[str, set[tuple]]:
    """Extract canonical entity/event/relation signature sets for ATOM multi-run Jaccard stability."""
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        _native_views(conn)
        ents = {r[0]: _clean_title(r[1]) for r in conn.execute("SELECT id, title FROM Entities").fetchall()}
        ent_set = {t for t in ents.values() if t}
        rel_set: set[tuple] = set()
        for r in conn.execute(
            """
            SELECT ts.entity_id, to_.entity_id, r.relation_type, r.relation_subtype,
                   nts.year_start, nto.year_start
            FROM Relationships r
            JOIN Timepoints ts ON ts.id = r.subject_id
            JOIN Timepoints to_ ON to_.id = r.object_id
            LEFT JOIN NormalizedTimes nts ON nts.timepoint_id = ts.id
            LEFT JOIN NormalizedTimes nto ON nto.timepoint_id = to_.id
            """
        ).fetchall():
            sub_t = ents.get(r[0], "")
            obj_t = ents.get(r[1], "")
            yr = r[4] if r[4] is not None else r[5]
            rel_set.add((sub_t, obj_t, r[2] or "", r[3] or "", yr))
        ev_set: set[tuple] = set()
        for r in conn.execute(
            """
            SELECT t.entity_id, nt.year_start, t.event_type, t.lifecycle_effect
            FROM Timepoints t
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            WHERE t.event_type != 'record'
            """
        ).fetchall():
            ev_set.add((ents.get(r[0], ""), r[1], r[2] or "", r[3] or ""))
        return {"entities": ent_set, "relations": rel_set, "events": ev_set}
    finally:
        conn.close()


def jaccard_stability(db_paths: list[Path]) -> dict[str, float]:
    """Compute mean pairwise Jaccard similarity across repeated runs (ATOM stability metric)."""
    sigs = [compute_run_signatures(p) for p in db_paths]
    out = {}
    for key in ("entities", "relations", "events"):
        scores = []
        for i in range(len(sigs)):
            for j in range(i + 1, len(sigs)):
                a, b = sigs[i][key], sigs[j][key]
                union = len(a | b)
                scores.append(len(a & b) / union if union else 1.0)
        out[f"{key}_jaccard"] = round(sum(scores) / len(scores), 4) if scores else 1.0
    return out


if __name__ == "__main__":
    FORMAL_DB = Path("/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db")
    res = evaluate_database(FORMAL_DB, scope_benchmark_only=True, label="B1-Legacy (现库切片)")
    print(f"=== {res['label']} ===")
    print(f"Composite: {res['composite_score']:.4f}")
    print("Layer A:", json.dumps(res["layer_a"], ensure_ascii=False, indent=2))
    lb = res["layer_b"]
    print(
        f"Layer B: strict_recall={lb['strict_hits']}/{lb['total_positive_facts']} ({lb['strict_recall']:.1%}), "
        f"partial_recall={lb['partial_hits']}/{lb['total_positive_facts']} ({lb['partial_recall']:.1%}), "
        f"traps={lb['negative_traps_passed']}/{lb['negative_traps_total']} ({lb['trap_avoidance_rate']:.1%}), "
        f"conflicts={lb['dictionary_conflicts_detected']}/{lb['dictionary_conflicts_total']}"
    )
    print("Failed traps:")
    for t in lb["traps"]:
        if not t["passed"]:
            print(f"  FAIL {t['id']} {t['name']}: {t['evidence']}")
    print("By kind:", json.dumps(lb["by_kind"], ensure_ascii=False))
