#!/usr/bin/env python3
"""SongKG-v2 纯净 10 表 SQLite → 可视化后端（vis/backend）兼容投影导出器（0 LLM、确定性）。

用途：
- 保持原始 10 表 `song_bureaucracy_v2.db` 只读不变（作为形式化主产出）；
- 确定性投影生成完全符合 `vis/backend/` 契约的 `song_bureaucracy_v2_vis.db`
  （含 Entities / EntityAliases / Timepoints / NormalizedTimes / Relationships /
   AtomicOperations / Duties / DutyAssignments / DutyEvolutions / Citations /
   DataConflicts / BuildRecords / TimelineEvents），可直接供 `./start_vis_server.sh`
  或 `vis/backend/server.py --entries-db ...` 加载渲染全部层级、编制与机构沿革视图。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(REPO_ROOT / "vis" / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import normalize_times as NT  # noqa: E402
from extraction_agent.v2_ablation import schema_builder  # noqa: E402
from extraction_agent.v2_clean import pipeline_v2  # noqa: E402

NOW_ISO = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

OP_TO_EVENT_TYPE = {
    "Add": "establish",
    "Remove": "abolish",
    "Rename": "rename",
    "Convert": "reorganize",
    "Merge": "merge",
    "Split": "split",
    "Attach": "affiliation_change",
    "Detach": "affiliation_change",
    "Assign": "staffing_change",
    "Revoke": "staffing_change",
    "Reweight": "reorganize",
    "Retype": "reorganize",
}

AXIS_TO_CHANGE_GROUP = {
    "A": "存废变化",
    "B": "隶属与编制变化",
    "C": "职责与职掌变化",
    "D": "改名与改置",
}


def _derive_change_group(axis: str, op: str, subtype_label: str) -> str:
    lbl = subtype_label or ""
    if op == "Merge" or "合并" in lbl or "并入" in lbl:
        return "合并"
    if op == "Split" or "分拆" in lbl or "拆分" in lbl:
        return "分拆"
    if op in ("Attach", "Detach") or "隶属" in lbl or "改隶" in lbl or "兼管" in lbl:
        return "隶属变化"
    if op in ("Assign", "Revoke"):
        return "职责与职掌变化" if axis == "C" else "编制变化"
    if op in ("Reweight", "Retype") or "员额" in lbl or "官职" in lbl:
        return "编制变化"
    if op in ("Rename", "Convert"):
        return "编制变化" if "官职" in lbl or "职位" in lbl else "改名与改置"
    return AXIS_TO_CHANGE_GROUP.get(axis, "存废变化")


def _derive_event_type(ops: list[dict[str, Any]], lifecycle_effect: str) -> str:
    if not ops:
        if lifecycle_effect == "activate":
            return "establish"
        if lifecycle_effect == "deactivate":
            return "abolish"
        return "record"
    # Prioritize structural lifecycle ops over attribute ops
    priority = [
        "Merge", "Split", "Convert", "Rename", "Remove", "Add",
        "Attach", "Detach", "Assign", "Revoke", "Reweight", "Retype",
    ]
    ops_sorted = sorted(ops, key=lambda o: priority.index(o["op"]) if o["op"] in priority else 99)
    top = ops_sorted[0]
    op = top["op"]
    lbl = top.get("subtype_label") or ""
    if op == "Add" and ("复置" in lbl or "恢复" in lbl):
        return "restore"
    if op == "Merge" and "并入" in lbl:
        return "incorporate"
    if op in ("Assign", "Revoke") and top.get("axis") == "C":
        return "duty_transfer"
    return OP_TO_EVENT_TYPE.get(op, "record")


def _derive_relation_subtype(rel_type: str, ops: list[dict[str, Any]]) -> str | None:
    if rel_type != "前后演变":
        return None
    for o in ops:
        op = o["op"]
        lbl = o.get("subtype_label") or ""
        if op == "Rename":
            return "演变·改称"
        if op == "Merge":
            return "演变·并入" if ("并入" in lbl or o.get("subtype_code") == 14) else "演变·合并"
        if op == "Split":
            return "演变·分拆"
        if op == "Convert":
            return "演变·改置"
        if o.get("axis") == "C":
            return "职掌·移交"
    return "演变·改称"


def _precision_from_time_type(time_type: str | None) -> str:
    if time_type == "exact":
        return "exact"
    if time_type in ("bounded", "range", "pre_song"):
        return "bounded"
    return "unknown"


def export_v2_to_vis_db(
    v2_db_path: Path,
    vis_db_path: Path,
    *,
    dict_db_path: Path = pipeline_v2.DICT_DB_DEFAULT,
) -> dict[str, Any]:
    """Deterministically project pure 10-table V2 SQLite DB into vis-backend-compatible SQLite DB."""
    by_id, _ = pipeline_v2.load_dictionary_index(dict_db_path)

    src = sqlite3.connect(f"file:{v2_db_path}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row

    vis_db_path.parent.mkdir(parents=True, exist_ok=True)
    if vis_db_path.exists():
        vis_db_path.unlink()
    dst = sqlite3.connect(str(vis_db_path))
    dst.executescript(schema_builder.SCHEMA_SQL)
    dst.executescript(
        """
        CREATE TABLE IF NOT EXISTS TimeNormalizationMetadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS AtomicOperations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id INTEGER,
            timepoint_id INTEGER REFERENCES Timepoints(id),
            relation_id INTEGER REFERENCES Relationships(id),
            axis TEXT NOT NULL,
            op TEXT NOT NULL,
            edge_kind TEXT,
            subtype_code INTEGER,
            subtype_label TEXT,
            source_ids_json TEXT,
            target_ids_json TEXT,
            payload_json TEXT,
            evidence_precision TEXT,
            source_run TEXT,
            review_status TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS DutyEvolutions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_duty_id INTEGER NOT NULL REFERENCES Duties(id),
            target_duty_id INTEGER NOT NULL REFERENCES Duties(id),
            timepoint_id INTEGER REFERENCES Timepoints(id),
            op_type TEXT NOT NULL,
            citation_id INTEGER REFERENCES Citations(id),
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS TimelineEvents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_key TEXT NOT NULL UNIQUE,
            entity_id INTEGER NOT NULL REFERENCES Entities(id),
            source_entity_id INTEGER REFERENCES Entities(id),
            target_entity_id INTEGER REFERENCES Entities(id),
            relation_type TEXT,
            lane TEXT,
            event_type TEXT NOT NULL,
            time_type TEXT NOT NULL,
            event_time TEXT,
            staff_type TEXT,
            staff_quota INTEGER,
            review_status TEXT NOT NULL DEFAULT 'pending',
            source_record_ids TEXT NOT NULL DEFAULT '[]',
            event_evidence_ids TEXT NOT NULL DEFAULT '[]',
            field_overrides TEXT NOT NULL DEFAULT '{}',
            description TEXT NOT NULL DEFAULT '',
            raw_time TEXT NOT NULL DEFAULT '',
            mapping_reason TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_vis_tp_ent ON Timepoints(entity_id);
        CREATE INDEX IF NOT EXISTS idx_vis_rel_sub ON Relationships(subject_id);
        CREATE INDEX IF NOT EXISTS idx_vis_rel_obj ON Relationships(object_id);
        CREATE INDEX IF NOT EXISTS idx_vis_cite_tgt ON Citations(target_table, target_id);
        CREATE INDEX IF NOT EXISTS idx_vis_ao_tp ON AtomicOperations(timepoint_id);
        CREATE INDEX IF NOT EXISTS idx_vis_ao_rel ON AtomicOperations(relation_id);
        CREATE INDEX IF NOT EXISTS idx_vis_da_ent ON DutyAssignments(holder_entity_id);
        CREATE INDEX IF NOT EXISTS idx_vis_da_duty ON DutyAssignments(duty_id);
        CREATE INDEX IF NOT EXISTS idx_vis_br_tgt ON BuildRecords(target_table, target_id);
        """
    )
    dst.execute("PRAGMA foreign_keys = OFF;")

    stats: dict[str, int] = defaultdict(int)

    # Load lookup maps from V2 DB
    v2_entities = {r["id"]: dict(r) for r in src.execute("SELECT * FROM Entities ORDER BY id").fetchall()}
    v2_events = {r["id"]: dict(r) for r in src.execute("SELECT * FROM Events ORDER BY id").fetchall()}
    v2_tps = {r["id"]: dict(r) for r in src.execute("SELECT * FROM Timepoints ORDER BY id").fetchall()}
    v2_nts = {r["timepoint_id"]: dict(r) for r in src.execute("SELECT * FROM NormalizedTimes").fetchall()}
    v2_rels = [dict(r) for r in src.execute("SELECT * FROM Relationships ORDER BY id").fetchall()]
    v2_aos = [dict(r) for r in src.execute("SELECT * FROM AtomicOperations ORDER BY id").fetchall()]
    v2_cites = [dict(r) for r in src.execute("SELECT * FROM Citations ORDER BY id").fetchall()]

    # Index citations by (target_table, target_id)
    cites_by_target: dict[tuple[str, int], list[dict[str, Any]]] = defaultdict(list)
    for c in v2_cites:
        cites_by_target[(c["target_table"], c["target_id"])].append(c)

    # Index AtomicOperations by timepoint_id, relation_id, and event_id
    aos_by_tp: dict[int, list[dict[str, Any]]] = defaultdict(list)
    aos_by_rel: dict[int, list[dict[str, Any]]] = defaultdict(list)
    aos_by_ev: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for ao in v2_aos:
        if ao["timepoint_id"] is not None:
            aos_by_tp[ao["timepoint_id"]].append(ao)
        if ao["relation_id"] is not None:
            aos_by_rel[ao["relation_id"]].append(ao)
        if ao["event_id"] is not None:
            aos_by_ev[ao["event_id"]].append(ao)

    # Index Timepoints by entity_id
    tps_by_entity: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for tp in v2_tps.values():
        tps_by_entity[tp["entity_id"]].append(tp)

    # 1. Entities (pure 1-to-1 projection; keep defining source_entry_id as sole BuildRecords source to prevent cross-entry catalog pollution!)
    entity_build_sources: dict[int, set[tuple[str, str]]] = defaultdict(set)
    entity_has_own_source: set[int] = set()
    for eid, ent in v2_entities.items():
        title = ent["title"]
        note = ent["identity_note"]
        seid = ent.get("source_entry_id")

        # Pick best quotation for Entities.quotation
        q = ""
        ecites = cites_by_target.get(("Entities", eid), [])
        if ecites:
            q = ecites[0]["quotation"] or ""
        if not q:
            for tp in tps_by_entity.get(eid, []):
                tc = cites_by_target.get(("Timepoints", tp["id"]), [])
                if tc:
                    q = tc[0]["quotation"] or ""
                    break
        if not q and seid in by_id:
            q = (by_id[seid].get("full_text") or "")[:120]
        dst.execute(
            "INSERT INTO Entities (id, title, type, quotation, canonical_entity_id, identity_note) VALUES (?, ?, ?, ?, ?, ?)",
            (eid, title, ent["type"], q, ent["canonical_entity_id"], note),
        )
        stats["entities"] += 1
        if seid in by_id:
            de = by_id[seid]
            entity_build_sources[eid].add((de["title"], str(de.get("page") or "")))
            entity_has_own_source.add(eid)
        else:
            for c in ecites:
                if c["dict_entry_id"] in by_id:
                    de = by_id[c["dict_entry_id"]]
                    entity_build_sources[eid].add((de["title"], str(de.get("page") or "")))

    # 2. EntityAliases
    for al in src.execute("SELECT * FROM EntityAliases ORDER BY id").fetchall():
        acites = cites_by_target.get(("EntityAliases", al["id"]), [])
        aq = acites[0]["quotation"] if acites else al["alias"]
        kind = al["kind"] if al["kind"] in ("简称", "省称", "全称", "旧称", "别称", "雅称", "俗称", "其他") else "别称"
        dst.execute(
            "INSERT OR IGNORE INTO EntityAliases (id, entity_id, alias, kind, period, quotation) VALUES (?, ?, ?, ?, ?, ?)",
            (al["id"], al["entity_id"], al["alias"], kind, al["period"], aq),
        )
        stats["aliases"] += 1

    # 3. Timepoints + NormalizedTimes (with prev_id / succ_id chronological chain)
    max_tp_id = max(v2_tps.keys(), default=0)
    # Guarantee every institution entity has at least 1 timepoint carrying attr_category
    for eid, ent in v2_entities.items():
        if ent["type"] == "机构" and not tps_by_entity.get(eid):
            max_tp_id += 1
            syn_tp = {
                "id": max_tp_id,
                "entity_id": eid,
                "event_id": None,
                "raw_time": "原文未载",
                "summary": f"{ent['title']}见存",
                "lifecycle_effect": "attest",
                "duty_state": None,
                "office_role": None,
                "personnel_track": None,
                "grade": None,
                "appointment_note": None,
            }
            v2_tps[max_tp_id] = syn_tp
            v2_nts[max_tp_id] = {
                "timepoint_id": max_tp_id,
                "time_type": "undated",
                "year_start": None,
                "year_end": None,
                "month": None,
                "day": None,
                "is_leap_month": 0,
                "end_month": None,
                "end_day": None,
                "end_is_leap_month": 0,
                "sort_order": None,
                "parse_note": "原文未载时间",
            }
            tps_by_entity[eid].append(syn_tp)
            stats["synthetic_inst_tps"] += 1

    # Compute chronological prev_id / succ_id per entity
    prev_map: dict[int, int | None] = {}
    succ_map: dict[int, int | None] = {}
    for eid, tlist in tps_by_entity.items():
        ordered = sorted(
            tlist,
            key=lambda t: (
                v2_nts.get(t["id"], {}).get("sort_order") is None,
                v2_nts.get(t["id"], {}).get("sort_order") or 999999999,
                t["id"],
            ),
        )
        for idx, t in enumerate(ordered):
            prev_map[t["id"]] = ordered[idx - 1]["id"] if idx > 0 else None
            succ_map[t["id"]] = ordered[idx + 1]["id"] if idx + 1 < len(ordered) else None

    for tp_id, tp in sorted(v2_tps.items()):
        ent = v2_entities[tp["entity_id"]]
        ev = v2_events.get(tp["event_id"]) if tp["event_id"] is not None else None
        ops = aos_by_tp.get(tp_id) or (aos_by_ev.get(tp["event_id"], []) if tp["event_id"] is not None else [])
        event_type = _derive_event_type(ops, tp["lifecycle_effect"])
        if ops:
            cg = "、".join(dict.fromkeys(_derive_change_group(o["axis"], o["op"], o["subtype_label"] or "") for o in ops))
            ct = "、".join(dict.fromkeys((o["subtype_label"] or o["op"]) for o in ops))
            rev_st = "auto_v2"
        else:
            cg = "非变化"
            ct = "非变化"
            rev_st = "auto_v2"
        event_text = tp["summary"] or (ev["summary"] if ev else "") or f"{ent['title']}记录"
        attr_category = ent["inst_category"] if ent["type"] == "机构" else None
        dst.execute(
            """
            INSERT INTO Timepoints (
                id, entity_id, time, event, prev_id, succ_id,
                attr_category, attr_officer_type, attr_grade,
                event_type, lifecycle_effect, attr_nature, attr_system,
                duty_state, change_group, change_type, change_review_status, attr_officer_class
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tp_id,
                tp["entity_id"],
                tp["raw_time"],
                event_text,
                prev_map.get(tp_id),
                succ_map.get(tp_id),
                attr_category,
                tp["office_role"],
                tp["grade"],
                event_type,
                tp["lifecycle_effect"],
                None,
                None,
                tp["duty_state"],
                cg,
                ct,
                rev_st,
                tp["personnel_track"],
            ),
        )
        stats["timepoints"] += 1

        nt = v2_nts.get(tp_id)
        parsed = NT.normalize_time(tp["raw_time"])
        if nt:
            dst.execute(
                """
                INSERT INTO NormalizedTimes (
                    timepoint_id, raw_time, year_start, year_end,
                    month, is_leap_month, day, end_month, end_is_leap_month, end_day,
                    month_text, day_text, end_month_text, end_day_text,
                    sort_order, time_type, parse_note
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tp_id,
                    tp["raw_time"] or "原文未载",
                    nt["year_start"],
                    nt["year_end"],
                    nt["month"],
                    nt["is_leap_month"],
                    nt["day"],
                    nt["end_month"],
                    nt["end_is_leap_month"],
                    nt["end_day"],
                    parsed.month_text,
                    parsed.day_text,
                    parsed.end_month_text,
                    parsed.end_day_text,
                    nt["sort_order"],
                    nt["time_type"],
                    nt["parse_note"],
                ),
            )
        else:
            dst.execute(
                """
                INSERT INTO NormalizedTimes (
                    timepoint_id, raw_time, year_start, year_end,
                    month, is_leap_month, day, end_month, end_is_leap_month, end_day,
                    month_text, day_text, end_month_text, end_day_text,
                    sort_order, time_type, parse_note
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tp_id,
                    tp["raw_time"] or "原文未载",
                    parsed.year_start,
                    parsed.year_end,
                    parsed.month,
                    int(bool(parsed.is_leap_month)),
                    parsed.day,
                    parsed.end_month,
                    int(bool(parsed.end_is_leap_month)),
                    parsed.end_day,
                    parsed.month_text,
                    parsed.day_text,
                    parsed.end_month_text,
                    parsed.end_day_text,
                    parsed.sort_order,
                    parsed.time_type,
                    parsed.parse_note,
                ),
            )

        # Collect BuildRecords sources from Timepoint citations ONLY if entity lacks its own source_entry_id!
        if tp["entity_id"] not in entity_has_own_source:
            for c in cites_by_target.get(("Timepoints", tp_id), []):
                if c["dict_entry_id"] in by_id:
                    de = by_id[c["dict_entry_id"]]
                    entity_build_sources[tp["entity_id"]].add((de["title"], str(de.get("page") or "")))

    # 4. Relationships (pure 1-to-1 projection; all ER, collective boundaries, staffing direction, and anchoring are handled natively in Stage 2/3/4!)
    kept_rel_ids: set[int] = set()
    for rel in v2_rels:
        rid = rel["id"]
        sub_tp = rel["subject_tp_id"]
        obj_tp = rel["object_tp_id"]
        rtype = rel["relation_type"]
        sub_eid = v2_tps[sub_tp]["entity_id"]
        obj_eid = v2_tps[obj_tp]["entity_id"]
        sub_ent = v2_entities[sub_eid]
        obj_ent = v2_entities[obj_eid]

        if rtype == "编制隶属" and not (sub_ent["type"] == "机构" and obj_ent["type"] == "官职"):
            if sub_ent["type"] == "官职" and obj_ent["type"] == "机构":
                sub_tp, obj_tp = obj_tp, sub_tp
                stats["repaired_staff_flipped"] += 1
            elif sub_ent["type"] == "机构" and obj_ent["type"] == "机构":
                rtype = "上下级机构"
                stats["repaired_staff_to_inst_hier"] += 1
            elif sub_ent["type"] == "官职" and obj_ent["type"] == "官职":
                rtype = "官职上下级"
                stats["repaired_staff_to_off_hier"] += 1

        ops = aos_by_rel.get(rid) or (aos_by_ev.get(rel["event_id"], []) if rel["event_id"] is not None else [])
        r_subtype = _derive_relation_subtype(rtype, ops)
        if ops:
            cg = "、".join(dict.fromkeys(_derive_change_group(o["axis"], o["op"], o["subtype_label"] or "") for o in ops))
            ct = "、".join(dict.fromkeys((o["subtype_label"] or o["op"]) for o in ops))
        else:
            cg = "非变化"
            ct = "非变化"
        nt_sub = v2_nts.get(sub_tp, {})
        ev_prec = _precision_from_time_type(nt_sub.get("time_type"))
        staff_quota = rel["quota_min"] if rel["quota_min"] is not None else rel["quota_max"]
        staff_type = rel["staff_role"] or None
        quantity_kind = "exact" if (rel["quota_min"] is not None and rel["quota_min"] == rel["quota_max"]) else (
            "range" if (rel["quota_min"] is not None or rel["quota_max"] is not None) else None
        )
        dst.execute(
            """
            INSERT INTO Relationships (
                id, subject_id, object_id, relation_type,
                staff_quota, staff_type, relation_subtype, staff_role,
                quota_text, quantity_kind, change_group, change_type, change_review_status,
                edge_action, control_mode, evidence_precision,
                staff_group, quota_min, quota_max, quota_scope
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                rid,
                sub_tp,
                obj_tp,
                rtype,
                staff_quota,
                staff_type,
                r_subtype,
                rel["staff_role"],
                rel["quota_text"],
                quantity_kind,
                cg,
                ct,
                "auto_v2",
                rel["edge_action"],
                rel["control_mode"],
                ev_prec,
                None,
                rel["quota_min"],
                rel["quota_max"],
                rel["quota_scope"],
            ),
        )
        kept_rel_ids.add(rid)
        stats["relationships"] += 1

    # 5. Citations (preserve exact IDs + mirror Event citations onto child Timepoints/Relationships if missing)
    max_cite_id = 0
    existing_target_quotes: set[tuple[str, int, str]] = set()
    for c in v2_cites:
        max_cite_id = max(max_cite_id, c["id"])
        dst.execute(
            """
            INSERT INTO Citations (id, target_table, target_id, citation, quotation, note, conflict_flag, source_tier, source_doc_id)
            VALUES (?, ?, ?, ?, ?, ?, 0, 'dictionary', ?)
            """,
            (
                c["id"],
                c["target_table"],
                c["target_id"],
                c["citation"],
                c["quotation"],
                f"dict_entry_id={c['dict_entry_id']}",
                c["source_doc_id"],
            ),
        )
        existing_target_quotes.add((c["target_table"], c["target_id"], c["quotation"]))
        stats["citations"] += 1

    # Mirror event-level citations onto child Timepoints/Relationships if not already attached
    for tp_id, tp in v2_tps.items():
        if tp["event_id"] is not None:
            for c in cites_by_target.get(("Events", tp["event_id"]), []):
                k = ("Timepoints", tp_id, c["quotation"])
                if k not in existing_target_quotes:
                    max_cite_id += 1
                    dst.execute(
                        """
                        INSERT INTO Citations (id, target_table, target_id, citation, quotation, note, conflict_flag, source_tier, source_doc_id)
                        VALUES (?, 'Timepoints', ?, ?, ?, ?, 0, 'dictionary', ?)
                        """,
                        (max_cite_id, tp_id, c["citation"], c["quotation"], f"dict_entry_id={c['dict_entry_id']}", c["source_doc_id"]),
                    )
                    existing_target_quotes.add(k)
                    stats["mirrored_tp_citations"] += 1
    for rel in v2_rels:
        if rel["id"] in kept_rel_ids and rel["event_id"] is not None:
            for c in cites_by_target.get(("Events", rel["event_id"]), []):
                k = ("Relationships", rel["id"], c["quotation"])
                if k not in existing_target_quotes:
                    max_cite_id += 1
                    dst.execute(
                        """
                        INSERT INTO Citations (id, target_table, target_id, citation, quotation, note, conflict_flag, source_tier, source_doc_id)
                        VALUES (?, 'Relationships', ?, ?, ?, ?, 0, 'dictionary', ?)
                        """,
                        (max_cite_id, rel["id"], c["citation"], c["quotation"], f"dict_entry_id={c['dict_entry_id']}", c["source_doc_id"]),
                    )
                    existing_target_quotes.add(k)
                    stats["mirrored_rel_citations"] += 1

    # 6. Duties, DutyAssignments, DutyEvolutions
    for d in src.execute("SELECT * FROM Duties ORDER BY id").fetchall():
        dst.execute(
            """
            INSERT INTO Duties (id, canonical_name, category, description, parent_duty_id, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
            """,
            (d["id"], d["canonical_name"], d["category"], d["description"], d["parent_duty_id"], NOW_ISO, NOW_ISO),
        )
        stats["duties"] += 1

    for da in src.execute("SELECT * FROM DutyAssignments ORDER BY id").fetchall():
        ent = v2_entities[da["entity_id"]]
        htype = "institution" if ent["type"] == "机构" else "office"
        nt_tp = v2_nts.get(da["timepoint_id"], {}) if da["timepoint_id"] is not None else {}
        prec = _precision_from_time_type(nt_tp.get("time_type"))
        dcites = cites_by_target.get(("DutyAssignments", da["id"]), [])
        if not dcites and da["event_id"] is not None:
            dcites = cites_by_target.get(("Events", da["event_id"]), [])
        cid = dcites[0]["id"] if dcites else None
        dst.execute(
            """
            INSERT INTO DutyAssignments (
                id, duty_id, holder_timepoint_id, holder_entity_id, holder_type,
                edge_action, is_shared, scope_note, evidence_precision, citation_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                da["id"],
                da["duty_id"],
                da["timepoint_id"],
                da["entity_id"],
                htype,
                da["action"],
                da["is_shared"],
                da["scope_note"],
                prec,
                cid,
                NOW_ISO,
            ),
        )
        stats["duty_assignments"] += 1

    for de in src.execute("SELECT * FROM DutyEvolutions ORDER BY id").fetchall():
        decites = cites_by_target.get(("DutyEvolutions", de["id"]), [])
        if not decites and de["event_id"] is not None:
            decites = cites_by_target.get(("Events", de["event_id"]), [])
        cid = decites[0]["id"] if decites else None
        dst.execute(
            """
            INSERT INTO DutyEvolutions (id, source_duty_id, target_duty_id, timepoint_id, op_type, citation_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (de["id"], de["source_duty_id"], de["target_duty_id"], de["timepoint_id"], de["op_type"], cid, NOW_ISO),
        )
        stats["duty_evolutions"] += 1

    # 7. AtomicOperations
    for ao in v2_aos:
        nt_tp = v2_nts.get(ao["timepoint_id"], {}) if ao["timepoint_id"] is not None else {}
        prec = _precision_from_time_type(nt_tp.get("time_type"))
        dst.execute(
            """
            INSERT INTO AtomicOperations (
                id, event_id, timepoint_id, relation_id, axis, op, edge_kind,
                subtype_code, subtype_label, source_ids_json, target_ids_json,
                payload_json, evidence_precision, source_run, review_status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'songkg-v2.0', 'auto_v2', ?)
            """,
            (
                ao["id"],
                ao["event_id"],
                ao["timepoint_id"],
                ao["relation_id"] if ao["relation_id"] in kept_rel_ids else None,
                ao["axis"],
                ao["op"],
                ao["edge_kind"],
                ao["subtype_code"],
                ao["subtype_label"],
                ao["source_ids_json"],
                ao["target_ids_json"],
                ao["payload_json"],
                prec,
                NOW_ISO,
            ),
        )
        stats["atomic_operations"] += 1

    # 8. DataConflicts (attach entity_id if missing and unambiguous from sources_json)
    title_to_eids: dict[str, list[int]] = defaultdict(list)
    for eid, ent in v2_entities.items():
        title_to_eids[ent["title"]].append(eid)
    for dc in src.execute("SELECT * FROM DataConflicts ORDER BY id").fetchall():
        eid = dc["entity_id"]
        if eid is None:
            try:
                sj = json.loads(dc["sources_json"] or "[]")
                if isinstance(sj, dict):
                    deid = sj.get("dict_entry_id")
                    if deid in by_id:
                        cands = title_to_eids.get(by_id[deid]["title"], [])
                        if len(cands) == 1:
                            eid = cands[0]
            except Exception:
                pass
        dst.execute(
            """
            INSERT INTO DataConflicts (
                id, entity_id, timepoint_id, relation_id,
                conflict_type, summary, sources_json, resolution_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                dc["id"],
                eid,
                dc["timepoint_id"],
                dc["relation_id"] if dc["relation_id"] in kept_rel_ids else None,
                dc["conflict_type"],
                dc["summary"],
                dc["sources_json"],
                dc["resolution_status"],
                NOW_ISO,
                NOW_ISO,
            ),
        )
        stats["data_conflicts"] += 1

    # 9. BuildRecords (critical for vis/backend catalog & source_order resolution!)
    for eid, srcs in sorted(entity_build_sources.items()):
        for title, page in sorted(srcs):
            dst.execute(
                "INSERT INTO BuildRecords (target_table, target_id, source_entry, source_page, decision) VALUES ('Entities', ?, ?, ?, 'v2_clean')",
                (eid, title, page),
            )
            stats["build_records"] += 1

    # 10. TimeNormalizationMetadata
    for k, v in [
        ("source_pipeline", "songkg-v2.0"),
        ("source_db", str(v2_db_path.name)),
        ("exported_at", NOW_ISO),
    ]:
        dst.execute("INSERT OR REPLACE INTO TimeNormalizationMetadata (key, value) VALUES (?, ?)", (k, v))

    dst.execute("PRAGMA foreign_keys = ON;")
    dst.commit()

    fk_errs = dst.execute("PRAGMA foreign_key_check").fetchall()
    ic = dst.execute("PRAGMA integrity_check").fetchone()[0]
    src.close()
    dst.close()

    if fk_errs or ic != "ok":
        raise RuntimeError(f"Exported vis DB failed integrity check: integrity={ic}, fk_errors={len(fk_errs)} ({fk_errs[:5]})")

    return {
        "vis_db_path": str(vis_db_path),
        "integrity_ok": True,
        "fk_violations": 0,
        "stats": dict(stats),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Export SongKG-v2 pure 10-table DB to vis-backend-compatible SQLite DB.")
    parser.add_argument("--v2-db", required=True, help="Path to source song_bureaucracy_v2.db (read-only)")
    parser.add_argument("--out-db", required=True, help="Path to output vis-compatible SQLite DB")
    parser.add_argument("--dict-db", default=str(pipeline_v2.DICT_DB_DEFAULT), help="Path to dictionary DB (read-only)")
    args = parser.parse_args()

    res = export_v2_to_vis_db(Path(args.v2_db), Path(args.out_db), dict_db_path=Path(args.dict_db))
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
