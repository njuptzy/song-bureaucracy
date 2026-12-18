"""Real-system verifier for Route A: DB integrity + payload_builder + buildYearSnapshot + R1-R16 data_checker + Gold comparison."""

from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
import sqlite3
import subprocess
from typing import Any

from vis.backend.payload_builder import build_payload_from_dbs

REPO_ROOT = Path(__file__).resolve().parents[2]
DICT_DB = Path("/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db")
GOLD_DB = REPO_ROOT / "output/v5/sansi_97_manual_fresh/final.db"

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
  const issues = Array.isArray(report) ? report : (report?.issues || []);
  const errors = issues.filter((i) => i.severity === "error").map((i) => ({
    rule: i.rule || i.code || "ERR",
    message: i.title || i.message || i.summary || JSON.stringify(i).slice(0, 200),
    entityIds: i.entityIds || (i.entityId != null ? [i.entityId] : []),
  }));
  const warnings = issues.filter((i) => i.severity !== "error").map((i) => ({
    rule: i.rule || i.code || "WRN",
    message: i.title || i.message || i.summary || JSON.stringify(i).slice(0, 200),
  }));
  let geomErrors = [];
  try {
    const tv = prepareTrackView(data, { width: 1400, showSubordinates: true, subordinateMode: "lens", focusMode: "overview", channel: "none" });
    geomErrors = (tv.issues || []).map((x) => typeof x === "string" ? x : (x.message || x.type || JSON.stringify(x)));
  } catch (err) {
    geomErrors = [String(err?.message || err)];
  }
  checkerResults.push({
    id: item.id,
    title: item.title,
    orgs: data.orgs?.length || 0,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    geomErrors,
  });
}

console.log(JSON.stringify({ snapshots, checkerResults }));
"""


def _build_hub_payloads_via_backend(
    db_path: Path,
    hub_ids: list[tuple[int, str]],
    payload_path: Path,
    work_dir: Path,
) -> list[dict[str, Any]]:
    """Run the production build_institution_evolution.mjs script for each hub (exact /api/institution-evolution/<id> data)."""
    script = REPO_ROOT / "vis/frontend/scripts/build_institution_evolution.mjs"
    out: list[dict[str, Any]] = []
    for eid, title in hub_ids:
        out_file = work_dir / f"_hub_{eid}.json"
        if out_file.exists():
            out_file.unlink()
        proc = subprocess.run(
            [
                "node",
                str(script),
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
                out.append({"id": eid, "title": title, "data": data})
        else:
            out.append({
                "id": eid,
                "title": title,
                "error": (proc.stderr or proc.stdout or f"exit={proc.returncode}")[-400:],
            })
    return out


def run_full_verification(db_path: Path, target_entry_ids: list[int], work_dir: Path) -> dict[str, Any]:
    """Run DB integrity, payload build, 12-era buildYearSnapshot, R1-R16 data_checker, and geometry audit."""
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    fk = con.execute("PRAGMA foreign_key_check").fetchall()
    dups = con.execute("SELECT title, type, COUNT(*) c FROM Entities GROUP BY 1,2 HAVING c > 1").fetchall()
    self_loops = con.execute("""
        SELECT r.id, r.relation_type, e.title
        FROM Relationships r
        JOIN Timepoints ts ON ts.id = r.subject_tp_id
        JOIN Timepoints to_ ON to_.id = r.object_tp_id
        JOIN Entities e ON e.id = ts.entity_id
        WHERE ts.entity_id = to_.entity_id
    """).fetchall()
    unresolved = con.execute("""
        SELECT t.id, e.title, t.raw_time FROM Timepoints t
        JOIN Entities e ON e.id = t.entity_id
        JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
        WHERE nt.time_type = 'unresolved'
    """).fetchall()
    cited_ids = sorted(r[0] for r in con.execute("SELECT DISTINCT dict_entry_id FROM Citations WHERE dict_entry_id IS NOT NULL"))
    missing_entries = sorted(set(target_entry_ids) - set(cited_ids))
    table_counts = {}
    for tbl in (
        "Entities", "EntityAliases", "Events", "Timepoints", "NormalizedTimes",
        "Relationships", "Duties", "DutyAssignments", "DutyEvolutions",
        "AtomicOperations", "Citations", "DataConflicts",
    ):
        table_counts[tbl] = int(con.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
    entity_types = dict(con.execute("SELECT type, COUNT(*) FROM Entities GROUP BY type").fetchall())
    rel_types = dict(con.execute("SELECT relation_type, COUNT(*) FROM Relationships GROUP BY relation_type").fetchall())
    nt_types = Counter(r[0] for r in con.execute("SELECT time_type FROM NormalizedTimes"))

    # General hub discovery: top 20 highest-degree institutions in hierarchy + evolution graphs (zero hardcoded names)
    hub_ids: list[tuple[int, str]] = []
    seen_hub_ids: set[int] = set()
    for row in con.execute("""
        SELECT e.id, e.title, COUNT(*) c
        FROM (
            SELECT ts.entity_id AS eid FROM Relationships r JOIN Timepoints ts ON ts.id = r.subject_tp_id
            WHERE r.relation_type IN ('上下级机构', '前后演变')
            UNION ALL
            SELECT to_.entity_id AS eid FROM Relationships r JOIN Timepoints to_ ON to_.id = r.object_tp_id
            WHERE r.relation_type IN ('上下级机构', '前后演变')
        ) deg
        JOIN Entities e ON e.id = deg.eid
        WHERE e.type = '机构'
        GROUP BY e.id
        ORDER BY c DESC, e.id ASC
        LIMIT 20
    """):
        if int(row[0]) not in seen_hub_ids:
            seen_hub_ids.add(int(row[0]))
            hub_ids.append((int(row[0]), str(row[1])))

    # General temporal anomaly scan across ALL institutions (zero entry-specific rules)
    general_anomalies: list[str] = []
    for eid, title in con.execute("SELECT id, title FROM Entities WHERE type='机构' ORDER BY id").fetchall():
        tps = con.execute("""
            SELECT t.id, t.raw_time, t.lifecycle_effect, nt.time_type, nt.year_start, nt.year_end, t.summary
            FROM Timepoints t
            JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            WHERE t.entity_id = ?
        """, (eid,)).fetchall()
        exact_acts = [r[4] for r in tps if r[2] == "activate" and r[3] == "exact" and r[4] is not None]
        exact_any = [r[4] for r in tps if r[3] == "exact" and r[4] is not None and r[2] != "ignore"]
        if exact_acts:
            first_act = min(exact_acts)
            earliest_exact = min(exact_any) if exact_any else first_act
            if earliest_exact == first_act:
                for tid, rtime, eff, ttype, ys, ye, sm in tps:
                    if ttype in ("bounded", "range") and ys is not None and ys < first_act - 5 and (ye is None or ye >= first_act):
                        general_anomalies.append(
                            f"机构「{title}」有明确始置年 {first_act}，但同时带有更早宽泛区间「{rtime}」({ys}–{ye})，会导致该机构提前出现（摘要：{sm[:40]}）"
                        )
        # Check post-deactivation activity when no later activate exists
        exact_deacts = [r[4] for r in tps if r[2] == "deactivate" and r[3] == "exact" and r[4] is not None]
        if exact_deacts:
            last_deact = max(exact_deacts)
            later_act = any(
                r[2] == "activate" and r[4] is not None and r[4] >= last_deact
                for r in tps if r[3] in ("exact", "bounded", "range")
            )
            if not later_act:
                for tid, rtime, eff, ttype, ys, ye, sm in tps:
                    if eff in ("preserve", "attest") and ttype == "exact" and ys is not None and ys > last_deact:
                        general_anomalies.append(
                            f"机构「{title}」于 {last_deact} 罢废且无复设记载，但在 {ys}（「{rtime}」）仍有 {eff} 记录（摘要：{sm[:40]}）"
                        )
        # Check compressed lifecycle inside static attest (100% general: attest summary states explicit founding/abolition/split/merge/reparent without any Event)
        has_any_event = bool(con.execute("SELECT 1 FROM Timepoints WHERE entity_id = ? AND event_id IS NOT NULL LIMIT 1", (eid,)).fetchone())
        if not has_any_event:
            for tid, rtime, eff, ttype, ys, ye, sm in tps:
                if eff == "attest" and ttype in ("exact", "range") and any(w in (sm or "") for w in ("始置", "罢", "废", "改为", "改名", "分置", "合为", "并入", "隶", "改隶")):
                    general_anomalies.append(
                        f"机构「{title}」在「{rtime}」仅写了静态 attest（摘要：{sm[:45]}），且该机构全库没有任何动态事件（ev_add/ev_remove/ev_transform/ev_hierarchy），请检查是否把明确年代的设废/分合/改隶压进了静态 attest"
                    )
                    break
    con.close()

    # Build core frontend payload
    payload = build_payload_from_dbs(
        entries_db=db_path.resolve(),
        dict_db=DICT_DB,
        dict_table="chapter1t12",
        include_details=False,
    )
    payload_path = work_dir / "_verify_payload.json"
    payload_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    # Build evolution subgraphs via production build_institution_evolution.mjs
    hub_payloads = _build_hub_payloads_via_backend(db_path, hub_ids, payload_path, work_dir)
    hub_build_errors = [h for h in hub_payloads if "error" in h]
    valid_hubs = [h for h in hub_payloads if "data" in h]
    hub_path = work_dir / "_verify_hubs.json"
    hub_path.write_text(json.dumps(valid_hubs, ensure_ascii=False), encoding="utf-8")

    # Run Node real snapshot + R1-R16 checker + track_view geometry audit
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", NODE_AUDIT_SCRIPT, str(payload_path), str(hub_path), json.dumps(CHECK_YEARS)],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Node verifier failed (exit {proc.returncode}):\n{proc.stderr[-2000:]}")
    node_out = json.loads(proc.stdout)

    # Deduplicate R1-R16 errors across hubs
    unique_r_errors: list[dict[str, Any]] = []
    seen_err_keys: set[tuple[str, str]] = set()
    total_geom_errors = 0
    for cr in node_out["checkerResults"]:
        total_geom_errors += len(cr["geomErrors"])
        for e in cr["errors"]:
            k = (e["rule"], e["message"])
            if k not in seen_err_keys:
                seen_err_keys.add(k)
                unique_r_errors.append({"hub": cr["title"], **e})

    snaps = node_out["snapshots"]
    snap_anomalies: list[str] = general_anomalies

    return {
        "table_counts": table_counts,
        "entity_types": entity_types,
        "rel_types": rel_types,
        "time_types": dict(nt_types),
        "covered_entries": len(cited_ids),
        "target_entries_count": len(target_entry_ids),
        "missing_entries": missing_entries,
        "fk_violations": fk,
        "duplicate_titles": dups,
        "self_loops": self_loops,
        "unresolved_times": unresolved,
        "snapshots": snaps,
        "snapshot_anomalies": snap_anomalies,
        "checker_results": node_out["checkerResults"],
        "hub_build_errors": hub_build_errors,
        "unique_r_errors": unique_r_errors,
        "total_geom_errors": total_geom_errors,
    }


def render_db_state_for_audit(db_path: Path, report: dict[str, Any]) -> str:
    """Render the actual materialized DB into a concise human-readable state report (era trees + per-org ledger) for semantic read-back auditing."""
    lines: list[str] = []
    lines.append("【一、系统按当前数据库实际渲染出的历年层级树】")
    for y in ("960", "976", "985", "993", "996", "1005", "1025", "1075", "1082", "1130"):
        s = report["snapshots"].get(y)
        if not s:
            continue
        roots_str = ", ".join(f"{r['title']}({r['childCount']})" for r in s["roots"][:30])
        lines.append(f"- {y}年 [活跃机构={s['activeInstCount']}，顶级根={s['rootCount']}]：{roots_str}")
        for hname, hkids in s["hubs"].items():
            if hkids:
                lines.append(f"    └ {hname}({len(hkids)})：{'、'.join(hkids[:25])}")

    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    lines.append("\n【二、逐机构数据库台账（存续/演替/上下级/编制/职掌实态）】")
    orgs = con.execute("SELECT id, title, inst_category, source_entry_id FROM Entities WHERE type='机构' ORDER BY id").fetchall()
    for eid, title, cat, src_id in orgs:
        # Lifecycle events / timepoints
        tps = con.execute("""
            SELECT t.raw_time, t.lifecycle_effect, t.event_id, t.summary
            FROM Timepoints t
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            WHERE t.entity_id = ?
            ORDER BY COALESCE(nt.sort_order, 99999999), t.id
        """, (eid,)).fetchall()
        tp_tags = []
        seen_tp = set()
        for rt, eff, evid, sm in tps:
            tag = f"{rt}:{eff}"
            if tag not in seen_tp:
                seen_tp.add(tag)
                tp_tags.append(tag)
        # Parents
        parents = con.execute("""
            SELECT ep.title, r.edge_action, ts.raw_time
            FROM Relationships r
            JOIN Timepoints ts ON ts.id = r.subject_tp_id
            JOIN Timepoints to_ ON to_.id = r.object_tp_id
            JOIN Entities ep ON ep.id = ts.entity_id
            WHERE to_.entity_id = ? AND r.relation_type = '上下级机构'
            ORDER BY r.id
        """, (eid,)).fetchall()
        p_str = "；".join(f"{p}({act}@{rt})" for p, act, rt in parents[:8]) or "无上级边"
        # Evolutions (in/out)
        evos = con.execute("""
            SELECT e1.title, e2.title, ts.raw_time, ao.subtype_code, ao.subtype_label
            FROM Relationships r
            JOIN Timepoints ts ON ts.id = r.subject_tp_id
            JOIN Timepoints to_ ON to_.id = r.object_tp_id
            JOIN Entities e1 ON e1.id = ts.entity_id
            JOIN Entities e2 ON e2.id = to_.entity_id
            LEFT JOIN AtomicOperations ao ON ao.relation_id = r.id
            WHERE (ts.entity_id = ? OR to_.entity_id = ?) AND r.relation_type = '前后演变'
            ORDER BY r.id
        """, (eid, eid)).fetchall()
        evo_str = "；".join(f"{a}→{b}(#{c or '?'}{lb or ''}@{rt})" for a, b, rt, c, lb in evos[:8]) or "无"
        staff_cnt = con.execute("""
            SELECT COUNT(*) FROM Relationships r
            JOIN Timepoints ts ON ts.id = r.subject_tp_id
            WHERE ts.entity_id = ? AND r.relation_type = '编制隶属'
        """, (eid,)).fetchone()[0]
        duty_cnt = con.execute("SELECT COUNT(*) FROM DutyAssignments WHERE entity_id = ?", (eid,)).fetchone()[0]
        lines.append(
            f"- {title} (dict={src_id or '-'}, {cat or '-'}) | 时间点: {', '.join(tp_tags[:10]) or '无'} "
            f"| 上级: {p_str} | 演变: {evo_str} | 编制={staff_cnt} 职掌={duty_cnt}"
        )
    con.close()
    return "\n".join(lines)


def format_diagnostics_for_llm(report: dict[str, Any], db_path: Path | None = None) -> str:
    lines: list[str] = []
    target_cnt = report.get("target_entries_count") or 97
    lines.append(f"- 覆盖词条：{report['covered_entries']} / {target_cnt}；缺失词条：{report['missing_entries']}")
    lines.append(f"- 重名实体：{report['duplicate_titles']}")
    lines.append(f"- 未解析时间：{report['unresolved_times']}")
    lines.append(f"- 通用时序/结构异常警告（{len(report['snapshot_anomalies'])} 条）：")
    for a in report["snapshot_anomalies"]:
        lines.append(f"  * {a}")
    lines.append(f"- 沿革视图 R1-R16 硬错误（去重共 {len(report['unique_r_errors'])} 条）：")
    for e in report["unique_r_errors"]:
        lines.append(f"  * [{e['rule']}] ({e['hub']}子图) {e['message']}")
    if db_path is not None and db_path.is_file():
        lines.append("")
        lines.append(render_db_state_for_audit(db_path, report))
    else:
        lines.append("- 关键年份截面摘要：")
        for y in ("960", "985", "993", "1005", "1075", "1082", "1130", "1185"):
            s = report["snapshots"].get(y)
            if not s:
                continue
            root_str = ", ".join(f"{r['title']}({r['childCount']})" for r in s["roots"][:18])
            lines.append(f"  * Y{y} [活跃机构={s['activeInstCount']} 根={s['rootCount']}]: {root_str}")
            for hname, hkids in s["hubs"].items():
                if hkids:
                    lines.append(f"      └ {hname}({len(hkids)}): {'、'.join(hkids[:18])}")
    return "\n".join(lines)


def compare_with_gold(route_a_report: dict[str, Any], route_a_db: Path, gold_db: Path = GOLD_DB) -> dict[str, Any]:
    """Produce a transparent quantitative side-by-side comparison vs. the 97-entry manual Gold DB."""
    def _summary(p: Path) -> dict[str, Any]:
        c = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
        d = {
            "entities_org": c.execute("SELECT COUNT(*) FROM Entities WHERE type='机构'").fetchone()[0],
            "entities_office": c.execute("SELECT COUNT(*) FROM Entities WHERE type='官职'").fetchone()[0],
            "aliases": c.execute("SELECT COUNT(*) FROM EntityAliases").fetchone()[0],
            "events": c.execute("SELECT COUNT(*) FROM Events").fetchone()[0],
            "timepoints": c.execute("SELECT COUNT(*) FROM Timepoints").fetchone()[0],
            "rel_hierarchy": c.execute("SELECT COUNT(*) FROM Relationships WHERE relation_type='上下级机构'").fetchone()[0],
            "rel_evolution": c.execute("SELECT COUNT(*) FROM Relationships WHERE relation_type='前后演变'").fetchone()[0],
            "rel_staff": c.execute("SELECT COUNT(*) FROM Relationships WHERE relation_type='编制隶属'").fetchone()[0],
            "rel_staff_quota": c.execute("SELECT COUNT(*) FROM Relationships WHERE relation_type='编制隶属' AND (quota_min IS NOT NULL OR quota_text IS NOT NULL)").fetchone()[0],
            "rel_concurrent": c.execute("SELECT COUNT(*) FROM Relationships WHERE relation_type='兼管'").fetchone()[0],
            "duties": c.execute("SELECT COUNT(*) FROM Duties").fetchone()[0],
            "duty_assignments": c.execute("SELECT COUNT(*) FROM DutyAssignments").fetchone()[0],
            "atomic_ops": c.execute("SELECT COUNT(*) FROM AtomicOperations").fetchone()[0],
            "citations": c.execute("SELECT COUNT(*) FROM Citations").fetchone()[0],
            "conflicts": c.execute("SELECT COUNT(*) FROM DataConflicts").fetchone()[0],
            "covered_entries": c.execute("SELECT COUNT(DISTINCT dict_entry_id) FROM Citations WHERE dict_entry_id IS NOT NULL").fetchone()[0],
        }
        org_titles = set(r[0] for r in c.execute("SELECT title FROM Entities WHERE type='机构'"))
        c.close()
        return {"counts": d, "org_titles": org_titles}

    ra = _summary(route_a_db)
    gd = _summary(gold_db)
    overlap = len(ra["org_titles"] & gd["org_titles"])
    return {
        "route_a": ra["counts"],
        "gold": gd["counts"],
        "org_title_overlap": overlap,
        "route_a_only_sample": sorted(ra["org_titles"] - gd["org_titles"])[:25],
        "gold_only_sample": sorted(gd["org_titles"] - ra["org_titles"])[:25],
        "route_a_r_errors": len(route_a_report["unique_r_errors"]),
        "route_a_geom_errors": route_a_report["total_geom_errors"],
        "route_a_snapshot_anomalies": route_a_report["snapshot_anomalies"],
    }
