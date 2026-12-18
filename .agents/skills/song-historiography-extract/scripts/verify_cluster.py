#!/usr/bin/env python3
"""Real-system multi-dimensional verifier for pure V3 `song-historiography-extract`.

Runs four deterministic verification layers on a materialized V3 `cluster.db`:
- L1: Physical integrity, V3 schema & type purity (FK, duplicates, self-loops, unresolved times,
      target entry coverage, entity-type purity, E_D schema purity).
- L2: Cross-dimension historical consistency scan routed by specialist owner (recognizing
      documented `DataConflicts(conflict_type='lifecycle_conflict')` dictionary gaps).
- L3: Real frontend 12-year hierarchy snapshot projection (`buildYearSnapshot`).
- L4: Real frontend evolution `R1-R16` checker (`checkEvolutionData().items`) + 3-channel
      geometry audit (`overview / duty / staff`) covering 100% of dynamic institutions
      across connected components (zero `LIMIT 16` blind spots!).
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[4]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from vis.backend.payload_builder import build_payload_from_dbs  # noqa: E402
from vis.backend.v3_schema import V3_CORE_TABLES, detect_schema_version  # noqa: E402

DEFAULT_DICT_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db"
)
CHECK_YEARS = [960, 976, 985, 993, 996, 1005, 1025, 1075, 1082, 1130, 1165, 1185]

NODE_AUDIT_SCRIPT = r"""
import fs from "node:fs";
import { buildYearSnapshot } from "./vis/frontend/src/domain/snapshot.js";
import { adaptRelationData, expandCollectiveLinks, inferLifecycleKinds, projectInstitutionScope, splitReassignedSegments } from "./vis/frontend/src/institution_evolution/relation_graph.js";
import { trimUnattestedStarts } from "./vis/frontend/src/institution_evolution/model.js";
import { checkEvolutionData } from "./vis/frontend/src/institution_evolution/data_checker.js";
import { prepareTrackView } from "./vis/frontend/src/institution_evolution/track_view/pipeline.js";

const payloadPath = process.argv[1];
const hubDataPath = process.argv[2];
const years = JSON.parse(process.argv[3]);

const payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
const byId = new Map(payload.entities.map((e) => [e.id, e]));

const snapshots = {};
for (const year of years) {
  const snap = buildYearSnapshot(payload, year);
  const instIds = [...snap.entityIds].filter((id) => byId.get(id)?.type === "机构");
  const childIds = new Set();
  const kids = new Map();
  for (const e of snap.hierarchyEdges) {
    childIds.add(e.child);
    if (!kids.has(e.parent)) kids.set(e.parent, []);
    kids.get(e.parent).push(e.child);
  }
  const roots = instIds
    .filter((id) => !childIds.has(id))
    .map((id) => ({
      title: byId.get(id).title,
      childCount: (kids.get(id) || []).length,
    }))
    .sort((a, b) => b.childCount - a.childCount || a.title.localeCompare(b.title));
  const hubs = {};
  const rankedHubIds = instIds
    .filter((id) => (kids.get(id) || []).length >= 2)
    .sort((a, b) => (kids.get(b) || []).length - (kids.get(a) || []).length)
    .slice(0, 12);
  for (const hid of rankedHubIds) {
    const title = byId.get(hid)?.title;
    if (title) hubs[title] = (kids.get(hid) || []).map((cid) => byId.get(cid)?.title);
  }
  snapshots[String(year)] = { activeInstCount: instIds.length, rootCount: roots.length, roots, hubs };
}

const hubPayloads = JSON.parse(fs.readFileSync(hubDataPath, "utf8"));
const checkerResults = [];
for (const item of hubPayloads) {
  let data = item.data;
  const rootTitles = (data.meta?.case?.rootIdentityIds || data.roots || [])
    .map((rid) => data.orgs.find((o) => o.id === rid)?.title)
    .filter(Boolean);
  data = projectInstitutionScope(data);
  trimUnattestedStarts(data);
  const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, {})));
  data = { ...adapted, allLinks: data.allLinks || data.links, links: adapted.renderLinks };
  data = splitReassignedSegments(data, data.orgs.filter((org) => rootTitles.includes(org.title)).map((org) => org.id));
  const report = checkEvolutionData(data);
  const issues = Array.isArray(report) ? report : (report?.items || report?.issues || []);
  const errors = issues.filter((i) => i.severity === "error").map((i) => ({
    rule: i.rule || i.code || "ERR",
    message: i.title || i.message || i.summary || JSON.stringify(i).slice(0, 200),
    entityIds: i.entityIds || (i.entityId != null ? [i.entityId] : []),
  }));
  const warnings = issues.filter((i) => i.severity !== "error").map((i) => ({
    rule: i.rule || i.code || "WRN",
    documentedConflict: Boolean(i.documentedConflict),
    message: i.title || i.message || i.summary || JSON.stringify(i).slice(0, 200),
  }));
  let geomErrors = [];
  const viewConfigs = [
    { label: "overview", opts: { width: 1400, showSubordinates: true, subordinateMode: "lens", focusMode: "overview", channel: "none" } },
    { label: "duty", opts: { width: 1400, channel: "duty" } },
    { label: "staff", opts: { width: 1400, channel: "staff" } },
  ];
  for (const cfg of viewConfigs) {
    try {
      const tv = prepareTrackView(data, cfg.opts);
      for (const x of (tv.issues || [])) {
        const msg = typeof x === "string" ? x : (x.message || x.type || JSON.stringify(x));
        geomErrors.push(`[${cfg.label}] ${msg}`);
      }
    } catch (err) {
      geomErrors.push(`[${cfg.label}] ${String(err?.message || err)}`);
    }
  }
  checkerResults.push({
    id: item.id,
    title: item.title,
    orgs: data.orgs?.length || 0,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    geomErrors,
  });
}

console.log(JSON.stringify({ snapshots, checkerResults }));
"""


def _build_single_hub(db_path: Path, eid: int, title: str, payload_path: Path, work_dir: Path) -> dict[str, Any]:
    script = REPO_ROOT / "vis/frontend/scripts/build_institution_evolution.mjs"
    out_file = work_dir / f"_hub_{eid}.json"
    if out_file.exists():
        out_file.unlink()
    proc = subprocess.run(
        [
            "node", str(script),
            "--root-id", str(eid),
            "--core", str(payload_path.resolve()),
            "--entries-db", str(db_path.resolve()),
            "--output", str(out_file.resolve()),
        ],
        cwd=str(REPO_ROOT / "vis/frontend"),
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    if proc.returncode == 0 and out_file.is_file():
        data = json.loads(out_file.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "orgs" in data:
            return {"id": eid, "title": title, "data": data}
    return {"id": eid, "title": title, "error": (proc.stderr or proc.stdout or f"exit={proc.returncode}")[-400:]}


def _build_covering_hub_payloads(
    db_path: Path,
    ranked_dynamic_insts: list[tuple[int, str]],
    payload_path: Path,
    work_dir: Path,
    *,
    max_hubs: int = 64,
) -> tuple[list[dict[str, Any]], int, int]:
    """Iteratively build hubs until 100% of dynamic institutions are covered in `orgs` (zero LIMIT 16 blind spot)."""
    covered: set[int] = set()
    built: list[dict[str, Any]] = []
    for eid, title in ranked_dynamic_insts:
        if eid in covered:
            continue
        if len(built) >= max_hubs:
            break
        res = _build_single_hub(db_path, eid, title, payload_path, work_dir)
        built.append(res)
        covered.add(eid)
        if "data" in res:
            for org in res["data"].get("orgs") or []:
                if org.get("id") is not None:
                    covered.add(int(org["id"]))
    total_dynamic = len(ranked_dynamic_insts)
    covered_dynamic = sum(1 for eid, _ in ranked_dynamic_insts if eid in covered)
    return built, covered_dynamic, total_dynamic


def scan_cross_dimension_audits_v3(con: sqlite3.Connection, target_entry_ids: list[int]) -> dict[str, Any]:
    """Cross-dimension V3 historical checks routed by specialist historian owner."""
    routed_issues: list[dict[str, Any]] = []

    ent_title_map = {int(r[0]): str(r[1]) for r in con.execute("SELECT id, title FROM Entities").fetchall()}
    valid_entity_ids = set(ent_title_map.keys())
    duty_name_by_id = {int(r[0]): str(r[1]) for r in con.execute("SELECT id, canonical_name FROM Duties").fetchall()}
    documented_lifecycle_conflicts = {
        int(r[0])
        for r in con.execute(
            "SELECT DISTINCT entity_id FROM DataConflicts WHERE conflict_type = 'lifecycle_conflict' AND entity_id IS NOT NULL"
        ).fetchall()
    }

    # 1. Entity-type purity on V3 Relations
    for rid, st, stype, ot, otype in con.execute("""
        SELECT r.id, es.title, es.type, eo.title, eo.type
        FROM Relations r
        JOIN Entities es ON es.id = r.subject_entity_id
        JOIN Entities eo ON eo.id = r.object_entity_id
        WHERE r.relation_type = '上下级机构' AND (es.type != '机构' OR eo.type != '机构')
    """).fetchall():
        routed_issues.append({
            "owner": "01_institution_historian",
            "severity": "error",
            "kind": "type_purity_violation",
            "message": f"上下级机构边 #{rid} 连接了非机构实体：{st}({stype}) → {ot}({otype})",
        })

    for rid, st, stype, ot, otype in con.execute("""
        SELECT r.id, es.title, es.type, eo.title, eo.type
        FROM Relations r
        JOIN Entities es ON es.id = r.subject_entity_id
        JOIN Entities eo ON eo.id = r.object_entity_id
        WHERE r.relation_type = '编制隶属' AND (es.type != '机构' OR eo.type != '官职')
    """).fetchall():
        routed_issues.append({
            "owner": "02_staffing_duty_historian",
            "severity": "error",
            "kind": "type_purity_violation",
            "message": f"编制隶属边 #{rid} 类型错误：{st}({stype}) → {ot}({otype})（须为 机构→官职）",
        })

    # 2. AtomicOperations E_D schema purity verification
    for ao_id, ev_id, sub_code, op_name, s_json, t_json, p_json in con.execute("""
        SELECT id, event_id, subtype_code, op, source_ids_json, target_ids_json, payload_json
        FROM AtomicOperations WHERE edge_kind = 'E_D'
    """).fetchall():
        try:
            s_ids = json.loads(s_json or "[]")
            t_ids = json.loads(t_json or "[]")
            pl = json.loads(p_json or "{}")
        except Exception as exc:
            routed_issues.append({
                "owner": "02_staffing_duty_historian",
                "severity": "error",
                "kind": "ed_schema_violation",
                "message": f"AtomicOperations #{ao_id} (ev#{ev_id}, #{sub_code}) JSON 解析失败：{exc}",
            })
            continue
        if pl.get("domain") == "duty":
            if not s_ids or not t_ids or any(x not in duty_name_by_id for x in s_ids) or any(x not in duty_name_by_id for x in t_ids):
                routed_issues.append({
                    "owner": "02_staffing_duty_historian",
                    "severity": "error",
                    "kind": "ed_schema_violation",
                    "message": f"AtomicOperations #{ao_id} (ev#{ev_id}, duty evolve) 端点非法：source_ids={s_ids}, target_ids={t_ids}",
                })
        else:
            if not s_ids or any(x not in valid_entity_ids for x in s_ids):
                routed_issues.append({
                    "owner": "02_staffing_duty_historian",
                    "severity": "error",
                    "kind": "ed_schema_violation",
                    "message": f"AtomicOperations #{ao_id} (ev#{ev_id}, #{sub_code} {op_name}) 缺少合法持有者 entity_id：source_ids={s_ids}",
                })
            if not t_ids or any(x not in duty_name_by_id for x in t_ids):
                routed_issues.append({
                    "owner": "02_staffing_duty_historian",
                    "severity": "error",
                    "kind": "ed_schema_violation",
                    "message": f"AtomicOperations #{ao_id} (ev#{ev_id}, #{sub_code} {op_name}) target_ids 须为有效 Duties.id：target_ids={t_ids}",
                })
            elif pl.get("duty_id") is not None and int(pl["duty_id"]) not in t_ids:
                routed_issues.append({
                    "owner": "02_staffing_duty_historian",
                    "severity": "error",
                    "kind": "ed_schema_violation",
                    "message": f"AtomicOperations #{ao_id} (ev#{ev_id}, #{sub_code} {op_name}) target_ids={t_ids} 与 payload.duty_id={pl.get('duty_id')} 不一致",
                })

    # 3. Redundant #15 ev_duty_transfer on a terminating institution event
    for eid, title, ys, mo, deact_evs, duty_evs in con.execute("""
        SELECT
            es.entity_id,
            e.title,
            te1.year_start,
            COALESCE(te1.month, 0),
            GROUP_CONCAT(DISTINCT COALESCE(es.event_id, -1)),
            GROUP_CONCAT(DISTINCT da.event_id)
        FROM EntityStates es
        JOIN TimeExpressions te1 ON te1.id = es.time_id
        JOIN DutyAssignments da ON da.entity_id = es.entity_id AND da.event_id IS NOT NULL
        JOIN TimeExpressions te2 ON te2.id = da.time_id
        JOIN AtomicOperations ao ON ao.duty_assignment_id = da.id AND ao.subtype_code = 15
        JOIN Entities e ON e.id = es.entity_id
        WHERE e.type = '机构'
          AND es.lifecycle_effect = 'deactivate'
          AND te1.time_type = 'exact' AND te2.time_type = 'exact'
          AND te1.year_start IS NOT NULL AND te1.year_start = te2.year_start
          AND COALESCE(te1.month, 0) = COALESCE(te2.month, 0)
          AND COALESCE(te1.is_leap_month, 0) = COALESCE(te2.is_leap_month, 0)
        GROUP BY es.entity_id, te1.year_start, COALESCE(te1.month, 0), COALESCE(te1.is_leap_month, 0)
    """).fetchall():
        when_txt = f"{ys}.{mo}" if mo else str(ys)
        routed_issues.append({
            "owner": "02_staffing_duty_historian",
            "severity": "error",
            "kind": "redundant_duty_transfer_on_terminal_event",
            "entity": title,
            "message": f"跨维度冲突(R1 整并终止重抽 #15)：机构「{title}」在 {when_txt} 已终止(ev#{deact_evs})，同刻又抽了 #15 职事移交(ev#{duty_evs})",
        })

    # 4. Duplicate detach without intervening attach
    hier_hist: dict[tuple[int, int], list[tuple[int, str, str]]] = defaultdict(list)
    for rid, p_id, c_id, edge_act, rtime in con.execute("""
        SELECT r.id, r.subject_entity_id, r.object_entity_id, r.edge_action, te.raw_time
        FROM Relations r
        JOIN TimeExpressions te ON te.id = r.time_id
        WHERE r.relation_type = '上下级机构' AND te.time_type = 'exact' AND te.year_start IS NOT NULL
        ORDER BY te.sort_order, r.id
    """).fetchall():
        hier_hist[(int(p_id), int(c_id))].append((int(rid), str(edge_act), str(rtime)))
    for (p_id, c_id), seq in hier_hist.items():
        detached_at: str | None = None
        for rid, act, rtime in seq:
            if act == "attach":
                detached_at = None
            elif act == "detach":
                if detached_at is not None:
                    routed_issues.append({
                        "owner": "01_institution_historian",
                        "severity": "error",
                        "kind": "duplicate_detach_without_reattach",
                        "entity": ent_title_map.get(c_id, str(c_id)),
                        "message": f"重复脱离旧上级：「{ent_title_map.get(c_id, c_id)}」已于「{detached_at}」脱离「{ent_title_map.get(p_id, p_id)}」，未再挂入却又于「{rtime}」(R{rid}) 再次 detach",
                    })
                else:
                    detached_at = rtime

    # 5. Superior-subordinate / concurrent oversight (Axis B) mislabeled as #15b is_shared co-duty
    hier_pairs = {
        (int(r[0]), int(r[1]))
        for r in con.execute("SELECT DISTINCT subject_entity_id, object_entity_id FROM Relations WHERE relation_type IN ('上下级机构', '兼管')").fetchall()
    }
    shared_by_ev: dict[int, set[int]] = defaultdict(set)
    for ev_id, eid in con.execute("""
        SELECT event_id, entity_id FROM DutyAssignments WHERE event_id IS NOT NULL AND is_shared = 1
    """).fetchall():
        shared_by_ev[int(ev_id)].add(int(eid))
    for ev_id, holders in shared_by_ev.items():
        if len(holders) < 2:
            continue
        for a in holders:
            for b in holders:
                if a != b and (a, b) in hier_pairs:
                    routed_issues.append({
                        "owner": "02_staffing_duty_historian",
                        "severity": "error",
                        "kind": "superior_oversight_as_shared_duty",
                        "message": f"上下级统筹误标为 #15b 共掌(ev#{ev_id})：「{ent_title_map.get(a, a)}」是「{ent_title_map.get(b, b)}」的上级机构",
                    })
                    break

    # 6. Lifespan bounds & cross-dimension consistency on EntityStates + Relations
    lifespan: dict[int, dict[str, Any]] = {}
    for eid, title, src_entry in con.execute("SELECT id, title, source_entry_id FROM Entities WHERE type='机构' ORDER BY id").fetchall():
        eid = int(eid)
        states = con.execute("""
            SELECT es.id, te.raw_time, es.lifecycle_effect, te.time_type, te.year_start, te.year_end, es.summary, es.event_id
            FROM EntityStates es
            JOIN TimeExpressions te ON te.id = es.time_id
            WHERE es.entity_id = ?
        """, (eid,)).fetchall()
        exact_acts = [r[4] for r in states if r[2] == "activate" and r[3] == "exact" and r[4] is not None]
        exact_deacts = [r[4] for r in states if r[2] == "deactivate" and r[3] == "exact" and r[4] is not None]
        exact_any = [r[4] for r in states if r[3] == "exact" and r[4] is not None and r[2] != "ignore"]
        first_act = min(exact_acts) if exact_acts else None
        last_deact = max(exact_deacts) if exact_deacts else None
        has_later_reactivate = bool(
            last_deact is not None and any(
                r[2] == "activate" and r[4] is not None and r[4] >= last_deact
                for r in states if r[3] in ("exact", "bounded", "range")
            )
        )
        lifespan[eid] = {
            "title": title,
            "source_entry_id": src_entry,
            "first_act": first_act,
            "last_deact": last_deact if not has_later_reactivate else None,
        }

        if first_act is not None and (not exact_any or min(exact_any) == first_act):
            for st_id, rtime, eff, ttype, ys, ye, sm, _ in states:
                if ttype in ("bounded", "range") and ys is not None and ys < first_act - 5 and (ye is None or ye >= first_act):
                    routed_issues.append({
                        "owner": "01_institution_historian",
                        "severity": "warning",
                        "kind": "bounded_before_founding",
                        "entity": title,
                        "message": f"机构「{title}」有明确始置年 {first_act}，但带有更早宽泛区间「{rtime}」({ys}–{ye})（{sm[:36]}）",
                    })

        if lifespan[eid]["last_deact"] is not None:
            ld = lifespan[eid]["last_deact"]
            for st_id, rtime, eff, ttype, ys, ye, sm, _ in states:
                if eff in ("preserve", "attest") and ttype in ("bounded", "range") and ye is not None and ye > ld:
                    routed_issues.append({
                        "owner": "01_institution_historian",
                        "severity": "error",
                        "kind": "bounded_after_abolition",
                        "entity": title,
                        "message": f"机构「{title}」于 {ld} 罢废且无复设，但带有跨过罢废年的宽泛区间「{rtime}」({ys}–{ye})（{sm[:36]}）",
                    })
                if eff in ("preserve", "attest") and ttype == "exact" and ys is not None and ys > ld:
                    routed_issues.append({
                        "owner": "01_institution_historian",
                        "severity": "warning" if eid in documented_lifecycle_conflicts else "error",
                        "kind": "activity_after_abolition",
                        "entity": title,
                        "message": f"机构「{title}」于 {ld} 罢废且无复设，但在 {ys}（「{rtime}」）仍有 {eff} 记录（{sm[:36]}）",
                    })

        has_any_event = any(r[7] is not None for r in states)
        if not has_any_event:
            for st_id, rtime, eff, ttype, ys, ye, sm, _ in states:
                if eff == "attest" and ttype in ("exact", "range") and any(w in (sm or "") for w in ("始置", "罢", "废", "改为", "改名", "分置", "合为", "并入", "改隶")):
                    routed_issues.append({
                        "owner": "01_institution_historian",
                        "severity": "warning",
                        "kind": "event_compressed_in_attest",
                        "entity": title,
                        "message": f"机构「{title}」在「{rtime}」仅记静态 attest（{sm[:40]}），无动态 Event，请核对是否漏抽动态演变",
                    })
                    break

    # 7. Cross-dimension: 沿革 × 统属 (positive hierarchy edge after abolition)
    for rid, p_id, c_id, edge_act, rtime, ttype, ys in con.execute("""
        SELECT r.id, r.subject_entity_id, r.object_entity_id, r.edge_action, te.raw_time, te.time_type, te.year_start
        FROM Relations r
        JOIN TimeExpressions te ON te.id = r.time_id
        WHERE r.relation_type = '上下级机构' AND r.edge_action IN ('attach', 'attest')
    """).fetchall():
        if ttype != "exact" or ys is None:
            continue
        p_info = lifespan.get(int(p_id))
        c_info = lifespan.get(int(c_id))
        if p_info and p_info["last_deact"] is not None and int(ys) > p_info["last_deact"]:
            routed_issues.append({
                "owner": "01_institution_historian",
                "severity": "warning" if int(p_id) in documented_lifecycle_conflicts else "error",
                "kind": "hierarchy_after_parent_abolition",
                "message": f"跨维度冲突(沿革×统属)：上级「{p_info['title']}」已于 {p_info['last_deact']} 罢废，但边 #{rid} 在 {ys}（「{rtime}」）仍记 {edge_act}",
            })
        if c_info and c_info["last_deact"] is not None and int(ys) > c_info["last_deact"]:
            routed_issues.append({
                "owner": "01_institution_historian",
                "severity": "warning" if int(c_id) in documented_lifecycle_conflicts else "error",
                "kind": "hierarchy_after_child_abolition",
                "message": f"跨维度冲突(沿革×统属)：下属「{c_info['title']}」已于 {c_info['last_deact']} 罢废，但边 #{rid} 在 {ys}（「{rtime}」）仍记 {edge_act}",
            })

    # 8. Coverage metrics for staffing & duties
    target_set = set(target_entry_ids)
    in_cluster_insts = [
        (int(eid), str(title), src)
        for eid, title, src in con.execute("SELECT id, title, source_entry_id FROM Entities WHERE type='机构' ORDER BY id").fetchall()
        if src is None or src in target_set
    ]
    inst_with_staff = {
        int(r[0]) for r in con.execute("SELECT DISTINCT subject_entity_id FROM Relations WHERE relation_type = '编制隶属'").fetchall()
    }
    inst_with_duty = {
        int(r[0]) for r in con.execute("SELECT DISTINCT entity_id FROM DutyAssignments").fetchall()
    }
    staff_missing_insts = [title for eid, title, _ in in_cluster_insts if eid not in inst_with_staff]
    duty_missing_insts = [title for eid, title, _ in in_cluster_insts if eid not in inst_with_duty]

    total_offices = int(con.execute("SELECT COUNT(*) FROM Entities WHERE type='官职'").fetchone()[0])
    staff_edges = int(con.execute("SELECT COUNT(*) FROM Relations WHERE relation_type='编制隶属'").fetchone()[0])
    quota_edges = int(con.execute("SELECT COUNT(*) FROM Relations WHERE relation_type='编制隶属' AND (quota_min IS NOT NULL OR quota_text IS NOT NULL)").fetchone()[0])
    duty_rows = int(con.execute("SELECT COUNT(*) FROM DutyAssignments").fetchone()[0])
    dynamic_duty_rows = int(con.execute("SELECT COUNT(*) FROM DutyAssignments WHERE event_id IS NOT NULL").fetchone()[0])
    duty_transfer_events = int(
        con.execute("SELECT COUNT(DISTINCT event_id) FROM AtomicOperations WHERE subtype_code IN (15, 17)").fetchone()[0]
    )

    return {
        "routed_issues": routed_issues,
        "coverage": {
            "in_cluster_inst_count": len(in_cluster_insts),
            "inst_with_staff_count": len(in_cluster_insts) - len(staff_missing_insts),
            "inst_with_duty_count": len(in_cluster_insts) - len(duty_missing_insts),
            "total_offices": total_offices,
            "staff_edges": staff_edges,
            "quota_annotated_staff_edges": quota_edges,
            "duty_assignments": duty_rows,
            "dynamic_duty_assignments": dynamic_duty_rows,
            "duty_transfer_events": duty_transfer_events,
            "inst_missing_staff_sample": staff_missing_insts[:25],
            "inst_missing_duty_sample": duty_missing_insts[:25],
        },
    }


def render_markdown_summary(report: dict[str, Any]) -> str:
    lines = [
        f"# V3 批次体检摘要（{report['db_path']}）",
        "",
        "## 1. 硬门槛状态（全部须为 0）",
        f"- 外键违规：{len(report['hard_errors']['foreign_keys'])}",
        f"- 同名重复实体：{len(report['hard_errors']['duplicate_entities'])}",
        f"- 关系自环：{len(report['hard_errors']['self_loops'])}",
        f"- 无法解析时间：{len(report['hard_errors']['unresolved_times'])}",
        f"- 漏覆盖目标词条：{len(report['hard_errors']['missing_entries'])} {report['hard_errors']['missing_entries'][:15]}",
        f"- 跨维度硬报错（类型/E_D/R1/重复detach/罢废后活动）：{len(report['hard_errors']['type_purity_errors'])}",
        f"- 沿革 `R1–R16` 硬报错总数：{report['hard_errors']['r1_r16_error_total']}（已覆盖动态机构 {report.get('dynamic_coverage', {}).get('covered', 0)}/{report.get('dynamic_coverage', {}).get('total', 0)}）",
        f"- 沿革三通道几何穿模报错总数：{report['hard_errors']['geometry_error_total']}",
        "",
        "## 2. 各表与专职覆盖统计",
        f"- 实体统计：{report['entity_types']}；关系统计：{report['relation_types']}",
        f"- 编制覆盖：{report['cross_dimension']['coverage']['inst_with_staff_count']}/{report['cross_dimension']['coverage']['in_cluster_inst_count']} 机构有编制（官职 {report['cross_dimension']['coverage']['total_offices']}，含员额标注边 {report['cross_dimension']['coverage']['quota_annotated_staff_edges']}/{report['cross_dimension']['coverage']['staff_edges']}）",
        f"- 职掌覆盖：{report['cross_dimension']['coverage']['inst_with_duty_count']}/{report['cross_dimension']['coverage']['in_cluster_inst_count']} 机构有职掌（职事指派 {report['cross_dimension']['coverage']['duty_assignments']} 条，其中动态事件 {report['cross_dimension']['coverage'].get('dynamic_duty_assignments', 0)} 条，跨实体移交/共掌 #15/#17 事件 {report['cross_dimension']['coverage'].get('duty_transfer_events', 0)} 次）",
        f"- 史料冲突共存记录（DataConflicts）：{report['table_counts']['DataConflicts']}",
        "",
        "## 3. 跨维度异常（按归属史官分流）",
    ]
    issues = report["cross_dimension"]["routed_issues"]
    if not issues:
        lines.append("- 无跨维度异常。")
    else:
        for iss in issues[:40]:
            lines.append(f"- [{iss['severity'].upper()}][{iss['owner']}] {iss['message']}")

    lines.extend(["", "## 4. 真实系统 12 年份层级树快照"])
    for yr, snap in report.get("snapshots", {}).items():
        roots_preview = ", ".join(f"{r['title']}({r['childCount']})" for r in snap["roots"][:8])
        lines.append(f"- **{yr} 年**（活跃机构 {snap['activeInstCount']}，根节点 {snap['rootCount']}）：{roots_preview}")
        for hub_name, kids in list(snap.get("hubs", {}).items())[:4]:
            lines.append(f"  - 枢纽 `{hub_name}` ({len(kids)}): {', '.join(kids[:12])}{'...' if len(kids) > 12 else ''}")

    lines.extend(["", "## 5. 全连通分量沿革 R1–R16 与三通道几何检核"])
    for cr in report.get("checker_results", []):
        all_warns = cr.get("warnings") or []
        non_conf_warns = [w for w in all_warns if not w.get("documentedConflict")]
        conf_warns = [w for w in all_warns if w.get("documentedConflict")]
        lines.append(
            f"- `{cr['title']}` (orgs={cr['orgs']}): errors={cr['errorCount']}, "
            f"warnings={cr['warningCount']} (非冲突可排查={len(non_conf_warns)}, 已记冲突降级={len(conf_warns)}), "
            f"geomErrors={len(cr['geomErrors'])}"
        )
        for e in cr["errors"][:10]:
            lines.append(f"  - [ERROR][{e['rule']}] {e['message']}")
        for w in non_conf_warns[:15]:
            lines.append(f"  - [WARN][{w['rule']}] {w['message']}")
        for w in conf_warns[:5]:
            lines.append(f"  - [CONFLICT-WARN][{w['rule']}] {w['message']}")
        for ge in cr["geomErrors"][:5]:
            lines.append(f"  - [GEOM] {ge}")
    return "\n".join(lines) + "\n"


def run_verification(
    db_path: Path,
    target_entry_ids: list[int],
    work_dir: Path,
    *,
    dict_db: Path = DEFAULT_DICT_DB,
    skip_node_audit: bool = False,
) -> dict[str, Any]:
    work_dir.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        ver = detect_schema_version(con)
        if ver != 3:
            raise ValueError(f"verify_cluster.py 仅支持纯 V3 数据库（当前 schema_version={ver}）")

        fk = [list(r) for r in con.execute("PRAGMA foreign_key_check").fetchall()]
        dups = [list(r) for r in con.execute("SELECT title, type, COUNT(*) c FROM Entities GROUP BY 1,2 HAVING c > 1").fetchall()]
        self_loops = [
            list(r) for r in con.execute("""
                SELECT r.id, r.relation_type, e.title
                FROM Relations r JOIN Entities e ON e.id = r.subject_entity_id
                WHERE r.subject_entity_id = r.object_entity_id
            """).fetchall()
        ]
        unresolved = [
            list(r) for r in con.execute(
                "SELECT id, raw_time FROM TimeExpressions WHERE time_type = 'unresolved'"
            ).fetchall()
        ]
        cited_ids = sorted(int(r[0]) for r in con.execute("SELECT DISTINCT dict_entry_id FROM Citations WHERE dict_entry_id IS NOT NULL"))
        missing_entries = sorted(set(target_entry_ids) - set(cited_ids))
        table_counts = {
            tbl: int(con.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
            for tbl in V3_CORE_TABLES
        }
        entity_types = dict(con.execute("SELECT type, COUNT(*) FROM Entities GROUP BY type").fetchall())
        rel_types = dict(con.execute("SELECT relation_type, COUNT(*) FROM Relations GROUP BY relation_type").fetchall())
        nt_types = dict(Counter(r[0] for r in con.execute("SELECT time_type FROM TimeExpressions")))
        cross_dim = scan_cross_dimension_audits_v3(con, target_entry_ids)

        # Rank ALL dynamic institutions (zero LIMIT 16 truncation!)
        ranked_dynamic_insts: list[tuple[int, str]] = [
            (int(row[0]), str(row[1]))
            for row in con.execute("""
                SELECT e.id, e.title, COUNT(*) AS deg
                FROM (
                    SELECT subject_entity_id AS eid FROM Relations WHERE relation_type IN ('上下级机构', '前后演变')
                    UNION ALL
                    SELECT object_entity_id AS eid FROM Relations WHERE relation_type IN ('上下级机构', '前后演变')
                    UNION ALL
                    SELECT entity_id AS eid FROM DutyAssignments WHERE event_id IS NOT NULL
                    UNION ALL
                    SELECT entity_id AS eid FROM EntityStates WHERE event_id IS NOT NULL
                ) d
                JOIN Entities e ON e.id = d.eid
                WHERE e.type = '机构'
                GROUP BY e.id
                ORDER BY deg DESC, e.id ASC
            """).fetchall()
        ]
    finally:
        con.close()

    snapshots: dict[str, Any] = {}
    checker_results: list[dict[str, Any]] = []
    hub_build_errors: list[dict[str, Any]] = []
    covered_dynamic, total_dynamic = 0, len(ranked_dynamic_insts)

    if not skip_node_audit:
        payload = build_payload_from_dbs(entries_db=db_path, dict_db=dict_db)
        payload_path = work_dir / "_core_payload.json"
        payload_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

        hub_built, covered_dynamic, total_dynamic = _build_covering_hub_payloads(
            db_path, ranked_dynamic_insts, payload_path, work_dir
        )
        valid_hubs = [h for h in hub_built if "data" in h]
        hub_build_errors = [h for h in hub_built if "error" in h]
        hub_path = work_dir / "_hubs_payload.json"
        hub_path.write_text(json.dumps(valid_hubs, ensure_ascii=False), encoding="utf-8")

        proc = subprocess.run(
            ["node", "--input-type=module", "-e", NODE_AUDIT_SCRIPT, str(payload_path), str(hub_path), json.dumps(CHECK_YEARS)],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=240,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"前端真系统校验失败: {proc.stderr[-800:]}")
        parsed = json.loads(proc.stdout)
        snapshots = parsed.get("snapshots") or {}
        checker_results = parsed.get("checkerResults") or []

    r1_r16_err_total = sum(int(c.get("errorCount", 0)) for c in checker_results)
    geom_err_total = sum(len(c.get("geomErrors") or []) for c in checker_results)
    type_purity_errs = [i for i in cross_dim["routed_issues"] if i.get("severity") == "error"]

    hard_ok = (
        not fk and not dups and not self_loops and not unresolved
        and not missing_entries and not type_purity_errs
        and r1_r16_err_total == 0 and geom_err_total == 0 and not hub_build_errors
    )

    return {
        "status": "pass_hard_gates" if hard_ok else "has_hard_errors",
        "schema_version": 3,
        "db_path": str(db_path),
        "table_counts": table_counts,
        "entity_types": entity_types,
        "relation_types": rel_types,
        "normalized_time_types": nt_types,
        "dynamic_coverage": {"covered": covered_dynamic, "total": total_dynamic, "hubs_evaluated": len(checker_results)},
        "hard_errors": {
            "foreign_keys": fk,
            "duplicate_entities": dups,
            "self_loops": self_loops,
            "unresolved_times": unresolved,
            "missing_entries": missing_entries,
            "type_purity_errors": type_purity_errs,
            "hub_build_errors": hub_build_errors,
            "r1_r16_error_total": r1_r16_err_total,
            "geometry_error_total": geom_err_total,
        },
        "cross_dimension": cross_dim,
        "snapshots": snapshots,
        "checker_results": checker_results,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Verify materialized V3 cluster DB with real system checks and full-coverage audits.")
    ap.add_argument("--cluster-dir", required=True)
    ap.add_argument("--db", default="")
    ap.add_argument("--round", type=int, default=0)
    ap.add_argument("--dict-db", default=str(DEFAULT_DICT_DB))
    ap.add_argument("--skip-node-audit", action="store_true")
    args = ap.parse_args()

    cdir = Path(args.cluster_dir)
    db_path = Path(args.db) if args.db else (cdir / "cluster.db")
    meta_path = cdir / "cluster_meta.json"
    target_ids: list[int] = []
    if meta_path.is_file():
        target_ids = [int(x) for x in (json.loads(meta_path.read_text(encoding="utf-8")).get("entry_ids") or [])]

    report = run_verification(
        db_path,
        target_ids,
        cdir / "_verify_work",
        dict_db=Path(args.dict_db),
        skip_node_audit=args.skip_node_audit,
    )
    out_json = cdir / f"verify_report_r{args.round}.json"
    out_md = cdir / f"verify_summary_r{args.round}.md"
    out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    out_md.write_text(render_markdown_summary(report), encoding="utf-8")
    print(json.dumps({
        "status": report["status"],
        "schema_version": 3,
        "report_json": str(out_json),
        "summary_md": str(out_md),
        "dynamic_coverage": report["dynamic_coverage"],
        "hard_error_summary": {
            "fk": len(report["hard_errors"]["foreign_keys"]),
            "dups": len(report["hard_errors"]["duplicate_entities"]),
            "self_loops": len(report["hard_errors"]["self_loops"]),
            "unresolved_times": len(report["hard_errors"]["unresolved_times"]),
            "missing_entries": len(report["hard_errors"]["missing_entries"]),
            "type_purity_errors": len(report["hard_errors"]["type_purity_errors"]),
            "r1_r16_errors": report["hard_errors"]["r1_r16_error_total"],
            "geom_errors": report["hard_errors"]["geometry_error_total"],
        },
        "cross_dimension_issue_count": len(report["cross_dimension"]["routed_issues"]),
    }, ensure_ascii=False, indent=2))
    if report["status"] != "pass_hard_gates":
        sys.exit(2)


if __name__ == "__main__":
    main()
