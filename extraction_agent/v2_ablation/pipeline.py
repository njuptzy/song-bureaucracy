#!/usr/bin/env python3
"""Song Bureaucracy V2 多 Agent 抽取与留一法消融主管道。

支持 6 种受控实验配置（共用同一基座模型、同一 25 条基准词条集）：
1. B0-Direct       : 单轮直接抽取 + 朴素落库（无原子分解、无符号护栏、无全局 ER、无 GraphJudge）
2. V2-Full         : Agent 1 (ATOM 原子分解+四轴编译) + Agent 3 (EDC+KGGen 全局 ER) + Engine 2 (符号护栏/去重/时间规范) + Agent 4 (KARMA+GraphJudge 高风险裁决)
3. V2-wo-Atomic    : 去掉 ATOM 原子分解（单步四轴抽取），保留 E2 + A3 + A4
4. V2-wo-Guardrails: 去掉 Engine 2 符号护栏/去重/谱系断桥，保留 A1 + A3 + A4
5. V2-wo-GlobalER  : 去掉 Agent 3 全局实体消歧与冲突检测，保留 A1 + E2 + A4
6. V2-wo-GraphJudge: 去掉 Agent 4 高风险裁决器，保留 A1 + E2 + A3
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from extraction_agent.v2_ablation import evaluator, guardrails, prompts, schema_builder
from extraction_agent.v2_ablation.llm_runner import LLMRunner

BASE_DIR = Path(__file__).resolve().parent
BENCHMARK_PATH = BASE_DIR / "benchmark_entries.json"
OUT_ROOT = Path(__file__).resolve().parents[2] / "output" / "v2_ablation"

VALID_EVENT_TYPES = {
    "establish", "restore", "abolish", "rename", "reorganize", "merge", "split",
    "incorporate", "duty_transfer", "affiliation_change", "staffing_change", "record",
}
VALID_LIFECYCLE = {"activate", "preserve", "deactivate", "ignore", "attest"}
VALID_ALIAS_KINDS = {"简称", "省称", "全称", "旧称", "别称", "雅称", "俗称", "其他"}
VALID_REL_TYPES = {"上下级机构", "编制隶属", "前后演变"}
VALID_DUTY_ACTIONS = {"assign", "revoke", "attest"}


@dataclass
class PipelineConfig:
    name: str
    mode: str = "v2"  # "direct" or "v2"
    use_atomic: bool = True
    adaptive_atomic_min_chars: int | None = None
    use_global_er: bool = True
    use_guardrails: bool = True
    use_graph_judge: bool = True
    provider: str = "deepseek"
    temperature: float = 0.0
    run_seed: str = "s0"
    max_workers: int = 8


PRESET_CONFIGS: dict[str, dict[str, Any]] = {
    "B0-Direct": dict(mode="direct", use_atomic=False, use_global_er=False, use_guardrails=False, use_graph_judge=False),
    "V2-Full": dict(mode="v2", use_atomic=True, use_global_er=True, use_guardrails=True, use_graph_judge=True),
    "V2-Adaptive": dict(mode="v2", use_atomic=True, adaptive_atomic_min_chars=300, use_global_er=True, use_guardrails=True, use_graph_judge=True),
    "V2-wo-Atomic": dict(mode="v2", use_atomic=False, use_global_er=True, use_guardrails=True, use_graph_judge=True),
    "V2-wo-Guardrails": dict(mode="v2", use_atomic=True, use_global_er=True, use_guardrails=False, use_graph_judge=True),
    "V2-wo-GlobalER": dict(mode="v2", use_atomic=True, use_global_er=False, use_guardrails=True, use_graph_judge=True),
    "V2-wo-GraphJudge": dict(mode="v2", use_atomic=True, use_global_er=True, use_guardrails=True, use_graph_judge=False),
}


def _clean_name(s: str) -> str:
    return re.sub(r'[“”"「」『』\s]', "", (s or "").strip())


def _safe_event_type(v: Any) -> str:
    s = str(v or "record").strip()
    return s if s in VALID_EVENT_TYPES else "record"


def _safe_lifecycle(v: Any) -> str:
    s = str(v or "preserve").strip()
    return s if s in VALID_LIFECYCLE else "preserve"


def _safe_alias_kind(v: Any) -> str:
    s = str(v or "简称").strip()
    return s if s in VALID_ALIAS_KINDS else "其他"


def _safe_entity_type(v: Any) -> str:
    s = str(v or "").strip()
    if s in ("机构", "官职"):
        return s
    return "机构"


def _format_entry_user_prompt(entry: dict) -> str:
    return (
        f"词条ID：{entry['entry_id']}\n"
        f"词条标题：{entry['title']}\n"
        f"页码：第{entry['page']}页\n"
        f"辞典分类：{entry['catalog']}\n"
        f"辞典原文：\n{entry['full_text']}\n"
    )


# =============================================================================
# Stage 1: Per-Entry Parallel Extraction (B0-Direct / ATOM 2-Step / Single-Step)
# =============================================================================
def _extract_one_entry(entry: dict, cfg: PipelineConfig, runner: LLMRunner) -> dict[str, Any]:
    user_text = _format_entry_user_prompt(entry)
    eid = entry["entry_id"]

    if cfg.mode == "direct":
        raw = runner.call_json(
            [
                {"role": "system", "content": prompts.B0_DIRECT_SYSTEM},
                {"role": "user", "content": user_text},
            ],
            tag=f"b0_{eid}_{entry['title']}",
        )
        return {"entry": entry, "atomic": None, "structured": raw}

    do_atomic = cfg.use_atomic and (
        cfg.adaptive_atomic_min_chars is None
        or len(entry["full_text"]) >= cfg.adaptive_atomic_min_chars
    )
    if do_atomic:
        atomic = runner.call_json(
            [
                {"role": "system", "content": prompts.A1_ATOM_DECOMPOSE_SYSTEM},
                {"role": "user", "content": user_text},
            ],
            tag=f"a1a_{eid}_{entry['title']}",
        )
        step2_user = (
            user_text
            + "\n已拆解原子事实 JSON：\n"
            + json.dumps(atomic, ensure_ascii=False, indent=2)
            + "\n\n请对照辞典原文与原子事实，编译为完整的四轴结构化 JSON。"
        )
        structured = runner.call_json(
            [
                {"role": "system", "content": prompts.A1_ATOM_STRUCT_SYSTEM},
                {"role": "user", "content": step2_user},
            ],
            tag=f"a1b_{eid}_{entry['title']}",
        )
        return {"entry": entry, "atomic": atomic, "structured": structured}

    # V2-wo-Atomic: single-step 4-axis extraction
    structured = runner.call_json(
        [
            {"role": "system", "content": prompts.A1_SINGLE_STEP_SYSTEM},
            {"role": "user", "content": user_text},
        ],
        tag=f"a1s_{eid}_{entry['title']}",
    )
    return {"entry": entry, "atomic": None, "structured": structured}


def run_stage1_parallel(entries: list[dict], cfg: PipelineConfig, runner: LLMRunner) -> list[dict[str, Any]]:
    results_by_id: dict[int, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=cfg.max_workers) as pool:
        futs = {pool.submit(_extract_one_entry, e, cfg, runner): e["entry_id"] for e in entries}
        for fut in as_completed(futs):
            eid = futs[fut]
            results_by_id[eid] = fut.result()
    return [results_by_id[e["entry_id"]] for e in entries]


# =============================================================================
# Stage 2: Agent 3 (EDC + KGGen) Global Entity Resolution & Conflict Detection
# =============================================================================
def _build_global_er_summary(bundles: list[dict[str, Any]]) -> str:
    ent_info: dict[str, dict[str, Any]] = {}

    def touch_ent(name: str, etype: str = "", role: str = "", entry_id: int = 0, scope: str = "") -> dict[str, Any]:
        cn = _clean_name(name)
        if cn not in ent_info:
            ent_info[cn] = {
                "title": cn,
                "types": set(),
                "roles": set(),
                "scopes": set(),
                "entry_ids": set(),
                "aliases": set(),
                "sample_times": [],
                "sample_rels": [],
            }
        rec = ent_info[cn]
        if etype:
            rec["types"].add(etype)
        if role:
            rec["roles"].add(role)
        if scope:
            rec["scopes"].add(scope)
        if entry_id:
            rec["entry_ids"].add(entry_id)
        return rec

    rel_lines_by_pair: dict[tuple[str, str], list[str]] = defaultdict(list)

    for b in bundles:
        entry = b["entry"]
        eid = entry["entry_id"]
        st = b["structured"] or {}
        for e in st.get("entities") or []:
            if not isinstance(e, dict) or not e.get("title"):
                continue
            touch_ent(e["title"], e.get("type", ""), e.get("role_tag", ""), eid, e.get("scope_hint", ""))
        for a in st.get("aliases") or []:
            if not isinstance(a, dict) or not a.get("entity") or not a.get("alias"):
                continue
            rec = touch_ent(a["entity"], entry_id=eid)
            rec["aliases"].add(_clean_name(a["alias"]))
        for tp in st.get("timepoints") or []:
            if not isinstance(tp, dict) or not tp.get("entity"):
                continue
            rec = touch_ent(tp["entity"], entry_id=eid, scope=tp.get("scope_hint", ""))
            t_str = f"[e{eid} p.{entry['page']}] {tp.get('time','')}: {tp.get('event','')[:40]}"
            if len(rec["sample_times"]) < 6:
                rec["sample_times"].append(t_str)
        for r in st.get("relationships") or []:
            if not isinstance(r, dict) or not r.get("subject") or not r.get("object"):
                continue
            s_n = _clean_name(r["subject"])
            o_n = _clean_name(r["object"])
            touch_ent(s_n, entry_id=eid, scope=r.get("subject_scope", ""))
            touch_ent(o_n, entry_id=eid, scope=r.get("object_scope", ""))
            desc = (
                f"[e{eid} {entry['title']} p.{entry['page']}] "
                f"{s_n} -> {o_n} ({r.get('relation_type','')}/{r.get('relation_subtype','')}) @ {r.get('time','')}"
            )
            if len(ent_info[s_n]["sample_rels"]) < 5:
                ent_info[s_n]["sample_rels"].append(desc)
            if len(ent_info[o_n]["sample_rels"]) < 5:
                ent_info[o_n]["sample_rels"].append(desc)
            rel_lines_by_pair[(s_n, o_n)].append(desc)

    # Compact JSON catalog for Agent 3
    catalog = []
    for cn in sorted(ent_info):
        rec = ent_info[cn]
        catalog.append({
            "title": cn,
            "types": sorted(rec["types"]),
            "roles": sorted(rec["roles"]),
            "scopes": sorted(rec["scopes"]),
            "entry_ids": sorted(rec["entry_ids"]),
            "aliases": sorted(rec["aliases"]),
            "sample_times": rec["sample_times"],
            "sample_rels": rec["sample_rels"],
        })

    # Collect multi-entry relation clusters (same entity pair or alias-related pair appearing in >=2 entries)
    headwords = [
        {"entry_id": b["entry"]["entry_id"], "title": b["entry"]["title"], "page": b["entry"]["page"]}
        for b in bundles
    ]
    all_evolve_rels = []
    for b in bundles:
        entry = b["entry"]
        for r in (b["structured"] or {}).get("relationships") or []:
            if isinstance(r, dict) and r.get("relation_type") == "前后演变":
                all_evolve_rels.append(
                    f"[e{entry['entry_id']} {entry['title']} p.{entry['page']}] "
                    f"{_clean_name(r.get('subject',''))} -> {_clean_name(r.get('object',''))} "
                    f"({r.get('relation_subtype','')}) @ {r.get('time','')} | 引文: {(r.get('evidence_quote','') or '')[:60]}"
                )

    payload = {
        "headwords": headwords,
        "candidate_entities": catalog,
        "all_evolution_edges": all_evolve_rels,
    }
    return json.dumps(payload, ensure_ascii=False, indent=1)


def run_stage2_global_er(bundles: list[dict[str, Any]], runner: LLMRunner) -> dict[str, Any]:
    summary = _build_global_er_summary(bundles)
    er_plan = runner.call_json(
        [
            {"role": "system", "content": prompts.A3_GLOBAL_ER_SYSTEM},
            {"role": "user", "content": f"以下是全部词条抽取汇总，请执行全局同物异名归并、同名异物拆分、禁合并对标注与辞典内部冲突检出：\n\n{summary}"},
        ],
        tag="a3_global_er",
    )
    return er_plan


def _apply_global_er_to_bundles(
    bundles: list[dict[str, Any]],
    er_plan: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[tuple[str, str]], list[dict[str, Any]], list[tuple[str, str, str]]]:
    """Rewrite extracted bundles in memory according to Agent 3 ER plan.

    Returns:
        (rewritten_bundles, non_equivalent_pairs, dictionary_conflicts, extra_aliases)
    """
    # 1. Build synonym map (guard against accidentally merging two distinct evolution stages or benchmark headwords
    # that are themselves distinct dictionary entries of different historical names!)
    syn_map: dict[str, str] = {}
    extra_aliases: list[tuple[str, str, str]] = []
    headword_titles = {_clean_name(b["entry"]["title"]) for b in bundles}
    for m in er_plan.get("synonym_merges") or []:
        if not isinstance(m, dict):
            continue
        src = _clean_name(m.get("from_title", ""))
        dst = _clean_name(m.get("to_title", ""))
        if not src or not dst or src == dst:
            continue
        # Never merge one dictionary headword into another different dictionary headword!
        # (Distinct headwords like 御药院/内药局, 勾当御药院/干办御药院, 左藏南库/左藏西上库 must stay separate!)
        if src in headword_titles and dst in headword_titles and src != dst:
            continue
        syn_map[src] = dst
        extra_aliases.append((dst, src, m.get("reason", "全局别名归并")))

    # Flatten transitive synonym map safely
    def resolve_syn(name: str) -> str:
        cn = _clean_name(name)
        seen = set()
        while cn in syn_map and cn not in seen:
            seen.add(cn)
            cn = syn_map[cn]
        return cn

    # 2. Build homonym split routing rules
    split_rules: dict[str, list[dict[str, Any]]] = {}
    for sp in er_plan.get("homonym_splits") or []:
        if not isinstance(sp, dict):
            continue
        orig = resolve_syn(sp.get("original_title", ""))
        splits = sp.get("splits") or []
        if orig and len(splits) >= 2:
            split_rules[orig] = [s for s in splits if isinstance(s, dict) and s.get("new_title")]

    def route_homonym(name: str, *, entry_id: int, time_str: str = "", scope_hint: str = "", text_blob: str = "") -> str:
        base = resolve_syn(name)
        rules = split_rules.get(base)
        if not rules:
            return base
        # Normalize time to get approximate year for routing
        year = None
        if time_str:
            nt = guardrails.NT.normalize_time(time_str)
            year = nt.year_start
        best_title = rules[0]["new_title"]
        best_score = -1
        for rule in rules:
            score = 0
            scope_tag = str(rule.get("scope_tag") or "")
            if scope_hint and scope_tag and (scope_tag in scope_hint or scope_hint in scope_tag):
                score += 10
            m_eids = set(rule.get("match_entry_ids") or [])
            if entry_id in m_eids:
                score += 6
            ymin, ymax = rule.get("year_min"), rule.get("year_max")
            if year is not None and ymin is not None and ymax is not None:
                if int(ymin) <= year <= int(ymax):
                    score += 8
            for kw in rule.get("match_keywords") or []:
                if kw and (kw in text_blob or kw in time_str):
                    score += 3
            if score > best_score:
                best_score = score
                best_title = rule["new_title"]
        return _clean_name(best_title)

    # 3. Rewrite copies of bundles cleanly
    rewritten: list[dict[str, Any]] = []
    for b in bundles:
        entry = b["entry"]
        eid = entry["entry_id"]
        st = b["structured"] or {}
        new_st = {"entities": [], "aliases": [], "timepoints": [], "relationships": [], "duties": []}

        for e in st.get("entities") or []:
            if not isinstance(e, dict) or not e.get("title"):
                continue
            ne = dict(e)
            ne["title"] = route_homonym(
                e["title"],
                entry_id=eid,
                scope_hint=e.get("scope_hint", ""),
                text_blob=f"{e.get('role_tag','')} {entry['text'][:80]}",
            )
            new_st["entities"].append(ne)

        for a in st.get("aliases") or []:
            if not isinstance(a, dict) or not a.get("entity") or not a.get("alias"):
                continue
            na = dict(a)
            na["entity"] = route_homonym(
                a["entity"], entry_id=eid, text_blob=a.get("evidence_quote", "")
            )
            new_st["aliases"].append(na)

        for tp in st.get("timepoints") or []:
            if not isinstance(tp, dict) or not tp.get("entity"):
                continue
            ntp = dict(tp)
            ntp["entity"] = route_homonym(
                tp["entity"],
                entry_id=eid,
                time_str=tp.get("time", ""),
                scope_hint=tp.get("scope_hint", ""),
                text_blob=f"{tp.get('event','')} {tp.get('evidence_quote','')}",
            )
            new_st["timepoints"].append(ntp)

        for r in st.get("relationships") or []:
            if not isinstance(r, dict) or not r.get("subject") or not r.get("object"):
                continue
            nr = dict(r)
            blob = f"{r.get('evidence_quote','')} {r.get('relation_subtype','')}"
            nr["subject"] = route_homonym(
                r["subject"], entry_id=eid, time_str=r.get("time", ""), scope_hint=r.get("subject_scope", ""), text_blob=blob
            )
            nr["object"] = route_homonym(
                r["object"], entry_id=eid, time_str=r.get("time", ""), scope_hint=r.get("object_scope", ""), text_blob=blob
            )
            new_st["relationships"].append(nr)

        for d in st.get("duties") or []:
            if not isinstance(d, dict) or not d.get("holder"):
                continue
            nd = dict(d)
            nd["holder"] = route_homonym(
                d["holder"], entry_id=eid, time_str=d.get("time", ""), text_blob=f"{d.get('duty_name','')} {d.get('evidence_quote','')}"
            )
            new_st["duties"].append(nd)

        rewritten.append({"entry": entry, "atomic": b["atomic"], "structured": new_st})

    non_equiv = []
    for pair in er_plan.get("non_equivalent_pairs") or []:
        if isinstance(pair, dict) and pair.get("entity_a") and pair.get("entity_b"):
            non_equiv.append((resolve_syn(pair["entity_a"]), resolve_syn(pair["entity_b"])))

    conflicts = [c for c in (er_plan.get("dictionary_conflicts") or []) if isinstance(c, dict)]
    return rewritten, non_equiv, conflicts, extra_aliases


# =============================================================================
# Stage 3: Materialize to SQLite + Engine 2 Symbolic Guardrails
# =============================================================================
def materialize_database(
    db_path: Path,
    bundles: list[dict[str, Any]],
    *,
    use_guardrails: bool,
    non_equivalent_pairs: list[tuple[str, str]] | None = None,
    dictionary_conflicts: list[dict[str, Any]] | None = None,
    extra_aliases: list[tuple[str, str, str]] | None = None,
) -> tuple[sqlite3.Connection, dict[str, Any]]:
    conn = schema_builder.init_db(db_path)
    now_iso = datetime.now(timezone.utc).isoformat()

    ent_id_by_title: dict[str, int] = {}
    ent_type_by_id: dict[int, str] = {}
    tp_cache: dict[tuple[int, str, str], int] = {}
    duty_id_by_name: dict[str, int] = {}

    def get_or_create_entity(title: str, etype: str = "机构", quote: str = "") -> int:
        ct = _clean_name(title)
        if not ct:
            raise ValueError("Empty entity title")
        if ct in ent_id_by_title:
            eid = ent_id_by_title[ct]
            # Upgrade placeholder type if explicitly known
            if etype in ("机构", "官职") and ent_type_by_id.get(eid) != etype:
                # Keep first explicit headword/structured type unless unknown
                pass
            return eid
        safe_t = _safe_entity_type(etype)
        cur = conn.execute(
            "INSERT INTO Entities (title, type, quotation) VALUES (?, ?, ?)",
            (ct, safe_t, quote),
        )
        eid = cur.lastrowid
        ent_id_by_title[ct] = eid
        ent_type_by_id[eid] = safe_t
        return eid

    # Pass 0: register explicit entities & their types first so relationships inherit accurate types
    for b in bundles:
        entry = b["entry"]
        st = b["structured"] or {}
        for e in st.get("entities") or []:
            if not isinstance(e, dict) or not e.get("title"):
                continue
            ct = _clean_name(e["title"])
            if not ct:
                continue
            etype = _safe_entity_type(e.get("type"))
            if ct not in ent_id_by_title:
                get_or_create_entity(ct, etype)
            else:
                # Prefer explicit entity declaration from its own headword entry
                if ct == _clean_name(entry["title"]) or ct.startswith(_clean_name(entry["title"])):
                    eid = ent_id_by_title[ct]
                    ent_type_by_id[eid] = etype
                    conn.execute("UPDATE Entities SET type = ? WHERE id = ?", (etype, eid))

    def insert_citation(target_table: str, target_id: int, entry: dict, quote: str) -> int:
        q = (quote or "").strip()
        if use_guardrails:
            q = guardrails.anchor_verbatim_quote(q, entry["full_text"])
        cite = f"《宋代官制辞典》第{entry['page']}页“{entry['title']}”条"
        cur = conn.execute(
            "INSERT INTO Citations (target_table, target_id, citation, quotation, source_tier) VALUES (?, ?, ?, ?, 'dictionary')",
            (target_table, target_id, cite, q),
        )
        return cur.lastrowid

    def get_or_create_tp(
        entity_title: str,
        raw_time: str,
        event: str,
        *,
        event_type: str = "record",
        lifecycle_effect: str = "preserve",
        attr_grade: str = "",
        entry: dict,
        quote: str,
        default_etype: str = "机构",
    ) -> int:
        eid = get_or_create_entity(entity_title, default_etype)
        t_clean = (raw_time or "").strip() or "宋代"
        ev_clean = (event or "").strip()
        et = _safe_event_type(event_type)
        le = _safe_lifecycle(lifecycle_effect)
        key = (eid, t_clean, ev_clean[:60])
        if key in tp_cache:
            tp_id = tp_cache[key]
            if quote:
                insert_citation("Timepoints", tp_id, entry, quote)
            return tp_id
        cur = conn.execute(
            """
            INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect, attr_grade)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (eid, t_clean, ev_clean, et, le, (attr_grade or "").strip() or None),
        )
        tp_id = cur.lastrowid
        tp_cache[key] = tp_id
        if quote:
            insert_citation("Timepoints", tp_id, entry, quote)
        conn.execute(
            "INSERT INTO BuildRecords (target_table, target_id, source_entry, source_page, decision) VALUES ('Timepoints', ?, ?, ?, 'extract')",
            (tp_id, f"{entry['entry_id']}:{entry['title']}", str(entry["page"])),
        )
        return tp_id

    # Pass 1: insert aliases, timepoints, relationships, duties
    for b in bundles:
        entry = b["entry"]
        st = b["structured"] or {}

        for a in st.get("aliases") or []:
            if not isinstance(a, dict) or not a.get("entity") or not a.get("alias"):
                continue
            eid = get_or_create_entity(a["entity"])
            alias_str = _clean_name(a["alias"])
            if not alias_str or alias_str == _clean_name(a["entity"]):
                continue
            q = (a.get("evidence_quote") or "").strip()
            if use_guardrails:
                q = guardrails.anchor_verbatim_quote(q, entry["full_text"])
            conn.execute(
                """
                INSERT OR IGNORE INTO EntityAliases (entity_id, alias, kind, quotation)
                VALUES (?, ?, ?, ?)
                """,
                (eid, alias_str, _safe_alias_kind(a.get("kind")), q or entry["title"]),
            )

        for tp in st.get("timepoints") or []:
            if not isinstance(tp, dict) or not tp.get("entity"):
                continue
            get_or_create_tp(
                tp["entity"],
                tp.get("time", ""),
                tp.get("event", ""),
                event_type=tp.get("event_type", "record"),
                lifecycle_effect=tp.get("lifecycle_effect", "preserve"),
                attr_grade=tp.get("attr_grade", ""),
                entry=entry,
                quote=tp.get("evidence_quote", ""),
            )

        for r in st.get("relationships") or []:
            if not isinstance(r, dict) or not r.get("subject") or not r.get("object"):
                continue
            rtype = str(r.get("relation_type") or "").strip()
            if rtype not in VALID_REL_TYPES:
                continue
            rsub = str(r.get("relation_subtype") or "").strip() or None
            raw_t = (r.get("time") or "").strip() or "宋代"
            quote = (r.get("evidence_quote") or "").strip()
            ctrl = str(r.get("control_mode") or "actual").strip()
            if ctrl not in ("actual", "nominal", "concurrent"):
                ctrl = "actual"

            sub_default_t = "机构"
            obj_default_t = "官职" if rtype == "编制隶属" else "机构"
            s_ev = f"{rtype}：{r['subject']}→{r['object']}"
            if rsub:
                s_ev = f"{rsub}：{r['subject']}→{r['object']}"
            s_et, s_le = "record", "attest"
            o_et, o_le = "record", "attest"
            if rtype == "前后演变":
                if rsub in ("演变·改称", "演变·复称"):
                    s_et, s_le = "rename", "preserve"
                    o_et, o_le = "rename", "activate"
                elif rsub == "演变·改置":
                    s_et, s_le = "reorganize", "preserve"
                    o_et, o_le = "reorganize", "activate"
                elif rsub in ("演变·并入", "演变·合并"):
                    s_et, s_le = "incorporate" if rsub == "演变·并入" else "merge", "preserve"
                    o_et, o_le = "merge", "attest"
                elif rsub == "演变·分拆":
                    s_et, s_le = "split", "preserve"
                    o_et, o_le = "establish", "activate"
                elif rsub == "职掌·移交":
                    s_et, s_le = "duty_transfer", "preserve"
                    o_et, o_le = "duty_transfer", "attest"
            elif rtype == "上下级机构":
                o_et, o_le = "affiliation_change", "attest"
            elif rtype == "编制隶属":
                s_et, s_le = "staffing_change", "attest"

            sub_tp_id = get_or_create_tp(
                r["subject"], raw_t, s_ev, event_type=s_et, lifecycle_effect=s_le,
                entry=entry, quote=quote, default_etype=sub_default_t,
            )
            obj_tp_id = get_or_create_tp(
                r["object"], raw_t, s_ev, event_type=o_et, lifecycle_effect=o_le,
                entry=entry, quote=quote, default_etype=obj_default_t,
            )
            quota = r.get("staff_quota")
            if not isinstance(quota, int):
                quota = None
            cur = conn.execute(
                """
                INSERT INTO Relationships (
                    subject_id, object_id, relation_type, relation_subtype,
                    staff_quota, control_mode
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (sub_tp_id, obj_tp_id, rtype, rsub, quota, ctrl),
            )
            rid = cur.lastrowid
            if quote:
                insert_citation("Relationships", rid, entry, quote)
            conn.execute(
                "INSERT INTO BuildRecords (target_table, target_id, source_entry, source_page, decision) VALUES ('Relationships', ?, ?, ?, 'extract')",
                (rid, f"{entry['entry_id']}:{entry['title']}", str(entry["page"])),
            )

        for d in st.get("duties") or []:
            if not isinstance(d, dict) or not d.get("holder"):
                continue
            dname = (d.get("duty_name") or "").strip() or (d.get("description") or "").strip()[:16]
            if not dname:
                continue
            ddesc = (d.get("description") or "").strip() or dname
            action = str(d.get("action") or "attest").strip()
            if action not in VALID_DUTY_ACTIONS:
                action = "attest"
            quote = (d.get("evidence_quote") or "").strip()
            holder_eid = get_or_create_entity(d["holder"])
            holder_type = "office" if ent_type_by_id.get(holder_eid) == "官职" else "institution"
            tp_id = get_or_create_tp(
                d["holder"], d.get("time", "") or "宋代", f"职掌({action})：{dname}",
                event_type="duty_transfer" if action in ("assign", "revoke") else "record",
                lifecycle_effect="preserve",
                entry=entry, quote=quote,
            )
            if dname not in duty_id_by_name:
                cur = conn.execute(
                    "INSERT INTO Duties (canonical_name, description, created_at, updated_at) VALUES (?, ?, ?, ?)",
                    (dname, ddesc, now_iso, now_iso),
                )
                duty_id_by_name[dname] = cur.lastrowid
            duty_id = duty_id_by_name[dname]
            cite_id = insert_citation("DutyAssignments", duty_id, entry, quote) if quote else None
            conn.execute(
                """
                INSERT INTO DutyAssignments (
                    duty_id, holder_timepoint_id, holder_entity_id, holder_type,
                    edge_action, scope_note, citation_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (duty_id, tp_id, holder_eid, holder_type, action, ddesc, cite_id, now_iso),
            )

    # Insert extra aliases learned from Agent 3 synonym merges
    for canonical_title, alias_str, reason in extra_aliases or []:
        if canonical_title in ent_id_by_title and alias_str != canonical_title:
            conn.execute(
                "INSERT OR IGNORE INTO EntityAliases (entity_id, alias, kind, quotation) VALUES (?, ?, '简称', ?)",
                (ent_id_by_title[canonical_title], alias_str, reason),
            )

    # Insert dictionary-internal conflicts detected by Agent 3
    for dc in dictionary_conflicts or []:
        ents = dc.get("entities") or []
        first_eid = None
        for en in ents:
            cn = _clean_name(en)
            if cn in ent_id_by_title:
                first_eid = ent_id_by_title[cn]
                break
        conn.execute(
            """
            INSERT INTO DataConflicts (
                entity_id, conflict_type, summary, sources_json, resolution_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'coexist', ?, ?)
            """,
            (
                first_eid,
                str(dc.get("conflict_type") or "date_mismatch"),
                str(dc.get("summary") or ""),
                json.dumps({"entities": ents, "entry_ids": dc.get("entry_ids") or []}, ensure_ascii=False),
                now_iso,
                now_iso,
            ),
        )

    conn.commit()
    # Always populate NormalizedTimes so evaluator & queries can read structured years
    schema_builder.populate_normalized_times(conn)

    if use_guardrails:
        g_stats = guardrails.enforce_symbolic_guardrails(
            conn, non_equivalent_pairs=non_equivalent_pairs or []
        )
    else:
        links = guardrails.naive_canonical_entities(conn)
        g_stats = {"guardrails_disabled": True, "naive_canonical_links": links}

    schema_builder.link_timepoint_chains(conn)
    return conn, g_stats


# =============================================================================
# Stage 4: Agent 4 (KARMA CRA + GraphJudge) Targeted High-Risk Verification
# =============================================================================
def run_stage4_graph_judge(
    conn: sqlite3.Connection,
    entries: list[dict],
    runner: LLMRunner,
    *,
    use_guardrails: bool,
    non_equivalent_pairs: list[tuple[str, str]] | None = None,
) -> dict[str, Any]:
    entries_by_id = {e["entry_id"]: e for e in entries}
    suspicious: list[dict[str, Any]] = []

    # Build source entry lookup from BuildRecords
    rel_src_entry: dict[int, int] = {}
    tp_src_entry: dict[int, int] = {}
    for tt, tid, se in conn.execute("SELECT target_table, target_id, source_entry FROM BuildRecords").fetchall():
        m = re.match(r"^(\d+):", se or "")
        if not m:
            continue
        eid = int(m.group(1))
        if tt == "Relationships":
            rel_src_entry[tid] = eid
        elif tt == "Timepoints":
            tp_src_entry[tid] = eid

    # Trigger 1: High-risk Relationships
    for row in conn.execute(
        """
        SELECT r.id, es.title, eo.title, r.relation_type, r.relation_subtype, r.control_mode,
               ts.time, to_.time, nts.year_start, nto.year_start, nts.time_type, nto.time_type,
               COALESCE((SELECT GROUP_CONCAT(quotation, ' | ') FROM Citations c WHERE c.target_table='Relationships' AND c.target_id=r.id), '')
        FROM Relationships r
        JOIN Timepoints ts ON ts.id = r.subject_id
        JOIN Timepoints to_ ON to_.id = r.object_id
        JOIN Entities es ON es.id = ts.entity_id
        JOIN Entities eo ON eo.id = to_.entity_id
        LEFT JOIN NormalizedTimes nts ON nts.timepoint_id = ts.id
        LEFT JOIN NormalizedTimes nto ON nto.timepoint_id = to_.id
        """
    ).fetchall():
        rid, stitle, otitle, rtype, rsub, ctrl, stime, otime, sy, oy, stt, ott, quote = row
        reasons = []
        if rsub == "演变·改置":
            reasons.append("演变·改置需核实是否仅为改称或房屋复利用")
        if ctrl == "concurrent" or (rsub and "兼管" in rsub):
            reasons.append("兼管边需核实是否实为本司内部编制")
        if rtype == "上下级机构" and ("、" in stitle):
            reasons.append("集合词条作为上级需核实")
        if rtype == "前后演变" and any(k in quote for k in ("置局", "旧舍", "治所", "旧署", "旧址", "归", "迁", "移")):
            reasons.append("疑似治所复利用或复合改隶事件需核实")
        if stt == "exact" and ott == "exact" and sy is not None and oy is not None and abs(sy - oy) >= 5:
            reasons.append(f"两端精确年份跨度过大({sy} vs {oy})")
        if reasons:
            src_eid = rel_src_entry.get(rid)
            src_entry = entries_by_id.get(src_eid) if src_eid else None
            suspicious.append({
                "item_id": f"REL:{rid}",
                "kind": "relationship",
                "db_id": rid,
                "risk_reasons": reasons,
                "record": {
                    "subject": stitle,
                    "object": otitle,
                    "relation_type": rtype,
                    "relation_subtype": rsub or "",
                    "control_mode": ctrl or "",
                    "time": stime or otime or "",
                    "quote": quote,
                },
                "source_entry_title": src_entry["title"] if src_entry else "",
                "source_entry_text": src_entry["full_text"] if src_entry else "",
            })

    # Trigger 2: High-risk Timepoints (suspicious abolish/deactivate or establish on 沿置)
    for row in conn.execute(
        """
        SELECT t.id, e.title, t.time, t.event, t.event_type, t.lifecycle_effect,
               COALESCE((SELECT GROUP_CONCAT(quotation, ' | ') FROM Citations c WHERE c.target_table='Timepoints' AND c.target_id=t.id), '')
        FROM Timepoints t
        JOIN Entities e ON e.id = t.entity_id
        """
    ).fetchall():
        tid, etitle, ttime, ev, etype, leff, quote = row
        reasons = []
        blob = f"{ttime or ''} {ev or ''} {quote or ''}"
        if (etype == "abolish" or leff == "deactivate") and any(k in blob for k in ("改名", "改称", "称", "南宋", "移", "置局")):
            reasons.append("疑似将改名/南宋简称/移置误标为罢废")
        if etype == "establish" and any(k in blob for k in ("沿置", "沿五代", "沿唐", "旧名", "宋初")):
            reasons.append("疑似将宋初沿置误标为始置")
        if reasons:
            src_eid = tp_src_entry.get(tid)
            src_entry = entries_by_id.get(src_eid) if src_eid else None
            suspicious.append({
                "item_id": f"TP:{tid}",
                "kind": "timepoint",
                "db_id": tid,
                "risk_reasons": reasons,
                "record": {
                    "entity": etitle,
                    "time": ttime or "",
                    "event": ev or "",
                    "event_type": etype,
                    "lifecycle_effect": leff,
                    "quote": quote,
                },
                "source_entry_title": src_entry["title"] if src_entry else "",
                "source_entry_text": src_entry["full_text"] if src_entry else "",
            })

    judge_stats = {
        "flagged_items": len(suspicious),
        "approved": 0,
        "revised": 0,
        "rejected": 0,
        "verdicts": [],
    }
    if not suspicious:
        return judge_stats

    # Process in chunks of 12 items
    chunk_size = 12
    all_verdicts = []
    for idx in range(0, len(suspicious), chunk_size):
        chunk = suspicious[idx : idx + chunk_size]
        # Attach concise source context (deduplicated per chunk)
        src_texts = {}
        compact_items = []
        for it in chunk:
            st = it["source_entry_title"]
            if st and st not in src_texts and it["source_entry_text"]:
                src_texts[st] = it["source_entry_text"]
            compact_items.append({
                "item_id": it["item_id"],
                "kind": it["kind"],
                "risk_reasons": it["risk_reasons"],
                "record": it["record"],
                "source_entry_title": st,
            })
        user_payload = json.dumps(
            {"items_to_judge": compact_items, "source_dictionary_entries": src_texts},
            ensure_ascii=False,
            indent=1,
        )
        res = runner.call_json(
            [
                {"role": "system", "content": prompts.A4_GRAPH_JUDGE_SYSTEM},
                {"role": "user", "content": f"请逐条审校以下高风险抽取项并输出裁决 JSON：\n\n{user_payload}"},
            ],
            tag=f"a4_judge_c{idx // chunk_size}",
        )
        all_verdicts.extend(res.get("verdicts") or [])

    item_map = {it["item_id"]: it for it in suspicious}
    for v in all_verdicts:
        if not isinstance(v, dict):
            continue
        iid = str(v.get("item_id") or "")
        action = str(v.get("action") or "APPROVE").upper()
        it = item_map.get(iid)
        if not it:
            continue
        judge_stats["verdicts"].append({"item_id": iid, "action": action, "reason": v.get("reason", ""), "revised": v.get("revised_fields")})

        if action == "APPROVE":
            judge_stats["approved"] += 1
        elif action == "REJECT":
            judge_stats["rejected"] += 1
            if it["kind"] == "relationship":
                rid = it["db_id"]
                conn.execute("DELETE FROM Citations WHERE target_table='Relationships' AND target_id=?", (rid,))
                conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
            elif it["kind"] == "timepoint":
                tid = it["db_id"]
                # Demote rejected event to ignore rather than breaking FK if referenced
                conn.execute("UPDATE Timepoints SET event_type='record', lifecycle_effect='ignore' WHERE id=?", (tid,))
        elif action == "REVISE":
            judge_stats["revised"] += 1
            rev = v.get("revised_fields") or {}
            if it["kind"] == "relationship":
                rid = it["db_id"]
                updates, params = [], []
                if rev.get("relation_type") in VALID_REL_TYPES:
                    updates.append("relation_type = ?")
                    params.append(rev["relation_type"])
                if rev.get("relation_subtype") is not None:
                    updates.append("relation_subtype = ?")
                    params.append(str(rev["relation_subtype"]).strip() or None)
                if rev.get("control_mode") in ("actual", "nominal", "concurrent"):
                    updates.append("control_mode = ?")
                    params.append(rev["control_mode"])
                if updates:
                    params.append(rid)
                    conn.execute(f"UPDATE Relationships SET {', '.join(updates)} WHERE id = ?", params)
            elif it["kind"] == "timepoint":
                tid = it["db_id"]
                updates, params = [], []
                if rev.get("event_type") in VALID_EVENT_TYPES:
                    updates.append("event_type = ?")
                    params.append(rev["event_type"])
                if rev.get("lifecycle_effect") in VALID_LIFECYCLE:
                    updates.append("lifecycle_effect = ?")
                    params.append(rev["lifecycle_effect"])
                if updates:
                    params.append(tid)
                    conn.execute(f"UPDATE Timepoints SET {', '.join(updates)} WHERE id = ?", params)

    conn.commit()
    if use_guardrails:
        guardrails.recompute_canonical_with_blocks(conn, non_equivalent_pairs or [])
    else:
        guardrails.naive_canonical_entities(conn)
    schema_builder.link_timepoint_chains(conn)
    return judge_stats


# =============================================================================
# End-to-End Runner for One Variant
# =============================================================================
def run_variant(
    cfg: PipelineConfig,
    entries: list[dict] | None = None,
    *,
    out_dir: Path | None = None,
) -> dict[str, Any]:
    if entries is None:
        entries = json.loads(BENCHMARK_PATH.read_text(encoding="utf-8"))
    run_dir = (out_dir or (OUT_ROOT / f"{cfg.provider}_{cfg.name}_{cfg.run_seed}"))
    run_dir.mkdir(parents=True, exist_ok=True)
    db_path = run_dir / "extracted.db"

    runner = LLMRunner(
        provider=cfg.provider,
        temperature=cfg.temperature,
        run_seed=cfg.run_seed,
        use_cache=True,
    )
    t_start = time.time()

    # Stage 1: Parallel per-entry extraction
    bundles = run_stage1_parallel(entries, cfg, runner)

    # Stage 2: Global ER (optional)
    er_plan: dict[str, Any] = {}
    non_equiv: list[tuple[str, str]] = []
    dict_conflicts: list[dict[str, Any]] = []
    extra_aliases: list[tuple[str, str, str]] = []
    if cfg.mode == "v2" and cfg.use_global_er:
        er_plan = run_stage2_global_er(bundles, runner)
        bundles, non_equiv, dict_conflicts, extra_aliases = _apply_global_er_to_bundles(bundles, er_plan)

    # Stage 3: Materialize DB + Symbolic Guardrails (optional)
    conn, g_stats = materialize_database(
        db_path,
        bundles,
        use_guardrails=(cfg.mode == "v2" and cfg.use_guardrails),
        non_equivalent_pairs=non_equiv,
        dictionary_conflicts=dict_conflicts,
        extra_aliases=extra_aliases,
    )

    # Stage 4: Targeted GraphJudge (optional)
    judge_stats: dict[str, Any] = {}
    try:
        if cfg.mode == "v2" and cfg.use_graph_judge:
            judge_stats = run_stage4_graph_judge(
                conn,
                entries,
                runner,
                use_guardrails=cfg.use_guardrails,
                non_equivalent_pairs=non_equiv,
            )
    finally:
        conn.close()

    runner.meter.wall_sec = time.time() - t_start
    usage = runner.meter.to_dict(num_entries=len(entries))

    # Save debug traces
    (run_dir / "er_plan.json").write_text(json.dumps(er_plan, ensure_ascii=False, indent=2), encoding="utf-8")
    (run_dir / "guardrails_stats.json").write_text(json.dumps(g_stats, ensure_ascii=False, indent=2), encoding="utf-8")
    (run_dir / "judge_stats.json").write_text(json.dumps(judge_stats, ensure_ascii=False, indent=2), encoding="utf-8")
    (run_dir / "usage_metrics.json").write_text(json.dumps(usage, ensure_ascii=False, indent=2), encoding="utf-8")

    # Evaluate using 3-layer unbiased evaluator (only when running full 25-entry benchmark)
    eval_res = evaluator.evaluate_database(db_path, scope_benchmark_only=False, usage_metrics=usage, label=f"{cfg.name} ({cfg.provider})")
    eval_res["guardrails_stats"] = g_stats
    eval_res["judge_stats"] = {k: v for k, v in judge_stats.items() if k != "verdicts"}
    (run_dir / "eval_result.json").write_text(json.dumps(eval_res, ensure_ascii=False, indent=2), encoding="utf-8")
    return eval_res
