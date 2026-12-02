#!/usr/bin/env python3
"""P3 职事层（V_D / E_D / E_T|_{V_D}）按演进簇跨词条抽取与对齐管线。

设计原则：
- 严格只读正式结果库与《宋代官制辞典》库（SQLite `?mode=ro`），绝不直接写正式库；
- 按「机构演进簇（含关联 `duty_transfer` / 兼管官职）」组织跨词条上下文，避免孤立单时间点无法串接同源职事脉线；
- 一次模型调用同步产出标准化职事节点 `Duties`、归属/移交/共掌边 `DutyAssignments`、分掌/合掌边 `DutyEvolutions` 与空壳代管记录 `NominalShells`；
- 内置确定性 ID 白名单校验、引用完整性校验、分合度校验与逐字引文校验；
- 断点续传写入独立旁路 SQLite 库（默认 `output/duty_layer_6sol.db`，WAL 模式），原生支持 `bigdata` 服务器 `--route-file` IPv6 直连路由。
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import signal
import sqlite3
import ssl
import sys
import threading
import time
from collections import defaultdict
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parents[1]
sys.path.insert(0, str(TOOLS_DIR))
sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import batch_judge_atomic_changes as A  # noqa: E402
import batch_judge_institution_changes as B  # noqa: E402
from evidence_review import _citation_entry_title  # noqa: E402

DEFAULT_ENTRIES_DB = A.DEFAULT_ENTRIES_DB
DEFAULT_DICT_DB = A.DEFAULT_DICT_DB
DEFAULT_OUTPUT_DB = REPO_ROOT / "output/duty_layer_6sol.db"
DEFAULT_MODEL = "gpt-6-sol"
PROMPT_VERSION = "duty-layer-v1.1"

# 12 个复杂案例黄金基准集（对应 doc/宋代官制可视化/02_复杂case.md）
CASES12_SEEDS: tuple[tuple[str, int, str], ...] = (
    ("case01_yuyaoyuan", 1953, "御药院"),
    ("case02_shiyiwu", 3287, "在京市易务"),
    ("case03_sansigouyuan", 411, "三司勾院"),
    ("case04_shumiyuan", 233, "枢密院"),
    ("case05_dianzhongsheng", 1867, "殿中省"),
    ("case06_zuocangku", 3201, "左藏库"),
    ("case07_taichangliyuan", 173, "太常礼院"),
    ("case08_wensiyuan", 3274, "文思院"),
    ("case09_bazuosi", 3334, "东、西八作司"),
    ("case10_shenguanyuan", 115, "审官院"),
    ("case11_jisufang", 252, "枢密院机速房"),
    ("case12_junqisuo", 1561, "制造御前军器所"),
)

_STOP_EVENT = threading.Event()

DUTY_LAYER_SYSTEM_PROMPT = r"""你是宋代官制史料的职事层（Duty Layer: V_D, E_D, E_T|_{V_D}）形式化建模专家。
你将收到一个「宋代机构演进簇」的完整上下文（含簇内机构与关键关联官职的精确 `entity_id`、`timepoint_id`、时间线、库内职事事实、`前后演变 / 上下级 / 兼管` 关系及《宋代官制辞典》原文）。

你的任务是严格依据给定史料与辞典原文，为该簇抽取出**跨时期守恒流动的同源职事脉线**，并严格输出单个合法 JSON 对象（无 Markdown 围栏）。

【核心建模铁律】
1. **一线一职、跨体同 ID（禁止重复造职事）**：
   - 同一项行政职事在不同机构或不同时期移交、回收、共掌时（例如御药院「按验秘方合和御药」→ 尚药局「供御汤药」→ 复归御药院），必须归一为**同一个 `local_id`（如 `D1`）**，用简洁规范的 `canonical_name`（4–16 字，如「供御汤药」「京师内外缮修」「平抑百货贸易」）命名。
   - 若某机构存在多项独立拆分的职事（如御药院的「供御汤药」「供应御衣」「香表国信殿试赐药」），拆为不同的 `D1, D2, D3`。
   - **不要把上下级行政隶属关系（如「统辖某司」）或纯编制管理当作独立职事**；只抽实质政务/财务/礼仪/军政/营造/铨选等具体职能单元。
2. **严格使用输入中给出的真实 ID（严禁编造 ID）**：
   - `holder_entity_id` 必须取自输入【簇内实体清单】里的整数 `E<id>` 的数字部分；
   - `holder_timepoint_id` 优先取自输入对应实体的整数 `T<id>` 的数字部分（若原文未落到具体时间点则填 `null`）。
3. **精确区分三种职事边动作（`edge_action`）与共掌（`is_shared`）**：
   - `assign`：该主体在该时间点**开始承担/接收/扩大/复掌**该职事（含机构始置自带核心职事、职事转入、合并接收）；
   - `revoke`：该主体在该时间点**失去/转出/收窄/随罢废终止**该职事；
   - `attest`：静态见存或阶段性职掌记载（不表示启停或移交）；
   - 若同一职事在同一时期由多个机构或官职共同掌管（如并掌、分任共理），将相关边标记 `is_shared=true`。
4. **职事分掌与合掌（`evolutions`）**：
   - 仅当一项总职事明确拆为多项独立子职事（`op_type="split"`，如「京师内外缮修」拆为「东城缮修」「西城缮修」），或多项分立子职事合回一项综合职事（`op_type="merge"`）时，写入 `evolutions`（`split` 必须 1 源 → ≥2 目标，`merge` 必须 ≥2 源 → 1 目标）。
   - 单纯职事从 A 移交到 B（职事内容未拆合）只写 `revoke(A, D1)` + `assign(B, D1)`，**不要写进 `evolutions`**。
5. **名存实废与跨系统外寄（`nominal_shells`）**：
   - 若簇内机构在某时段明载「名存实亡 / 空架子 / 无职事 / 职事分隶他司」（如北宋前期殿中省、尚书省吏部、太府寺、工部），写入 `nominal_shells`，并注明 `duty_state`（`none` 或 `residual`）及实际代管机构的 `delegated_to_entity_ids`（仅限簇内已有 ID）。
6. **逐字引文铁律**：每条 `assignments`、`evolutions` 与 `nominal_shells` 必须附 1–2 条从给定【辞典原文】或时间点下 `* 引文：` / `* 职事事实：` 中**一字不改**复制的 `quotes`（长度 ≥ 4 字）；**严禁复制 `- T<id>｜...` 行的现代事件概括或整行分隔符格式**。

【输出 JSON Schema】
{
  "duties": [
    {
      "local_id": "D1",
      "canonical_name": "4-16字规范职事名",
      "category": "礼乐|财赋|军政|铨选|营造|宫禁供奉|司法监察|文书机要|综合政务",
      "description": "不超过40字的职能界定",
      "parent_local_id": null
    }
  ],
  "assignments": [
    {
      "duty_local_id": "D1",
      "holder_entity_id": 1953,
      "holder_type": "institution | office",
      "holder_timepoint_id": 11216,
      "edge_action": "assign | revoke | attest",
      "is_shared": false,
      "scope_note": "简明说明（如转入/转出/初始掌管/复归）",
      "quotes": ["逐字原文片段"]
    }
  ],
  "evolutions": [
    {
      "op_type": "split | merge",
      "source_duty_ids": ["D1"],
      "target_duty_ids": ["D2", "D3"],
      "timepoint_id": 12345,
      "quotes": ["逐字原文片段"]
    }
  ],
  "nominal_shells": [
    {
      "entity_id": 1867,
      "timepoint_id": 12345,
      "duty_state": "none | residual",
      "delegated_to_entity_ids": [1953],
      "quotes": ["逐字原文片段"]
    }
  ]
}
"""


# ── 图簇构建（12 复杂案黄金集 / 全库 duty-active 簇）──────────────────────────

def load_graph_snapshot(entries_db: Path) -> dict[str, Any]:
    """只读加载构建职事演进簇所需的实体、时间点、职事事实、引文与关系拓扑。"""
    with closing(sqlite3.connect(f"file:{entries_db.resolve()}?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        entities: dict[int, dict[str, Any]] = {
            r["id"]: {"id": r["id"], "title": r["title"] or "", "type": r["type"] or ""}
            for r in db.execute("SELECT id, title, type FROM Entities")
        }

        norm_times: dict[int, dict[str, Any]] = {}
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "NormalizedTimes" in tables:
            for r in db.execute("SELECT timepoint_id, year_start, year_end, time_type FROM NormalizedTimes"):
                norm_times[r["timepoint_id"]] = {
                    "year_start": r["year_start"],
                    "year_end": r["year_end"],
                    "time_type": r["time_type"] or "unknown",
                }

        cites_by_tp: dict[int, list[dict[str, str]]] = defaultdict(list)
        cites_by_rel: dict[int, list[dict[str, str]]] = defaultdict(list)
        for r in db.execute(
            "SELECT target_table, target_id, citation, quotation FROM Citations "
            "WHERE target_table IN ('Timepoints', 'Relationships') ORDER BY id"
        ):
            item = {"citation": r["citation"] or "", "quotation": r["quotation"] or ""}
            if r["target_table"] == "Timepoints":
                cites_by_tp[r["target_id"]].append(item)
            else:
                cites_by_rel[r["target_id"]].append(item)

        duty_facts_by_tp: dict[int, list[dict[str, str]]] = defaultdict(list)
        duty_facts_by_ent: dict[int, list[dict[str, Any]]] = defaultdict(list)
        if "TimepointFacts" in tables:
            for r in db.execute("""
                SELECT f.timepoint_id, t.entity_id, f.fact_type, f.content, f.quotation
                FROM TimepointFacts f JOIN Timepoints t ON f.timepoint_id = t.id
                WHERE f.fact_type IN ('duty', 'duty_holder')
                ORDER BY f.id
            """):
                fact = {
                    "timepoint_id": r["timepoint_id"],
                    "fact_type": r["fact_type"] or "duty",
                    "content": r["content"] or "",
                    "quotation": r["quotation"] or "",
                }
                duty_facts_by_tp[r["timepoint_id"]].append(fact)
                duty_facts_by_ent[r["entity_id"]].append(fact)

        tps_by_ent: dict[int, list[dict[str, Any]]] = defaultdict(list)
        tp_by_id: dict[int, dict[str, Any]] = {}
        inst_duty_active: set[int] = set()
        off_duty_transfer: set[int] = set()
        for r in db.execute("""
            SELECT id, entity_id, time, event, event_type, lifecycle_effect, duty_state, change_type
            FROM Timepoints ORDER BY entity_id, id
        """):
            eid = r["entity_id"]
            if eid not in entities:
                continue
            nt = norm_times.get(r["id"], {})
            tp = {
                "id": r["id"],
                "entity_id": eid,
                "time": r["time"] or "",
                "year_start": nt.get("year_start"),
                "time_type": nt.get("time_type") or "unknown",
                "event": r["event"] or "",
                "event_type": r["event_type"] or "",
                "lifecycle_effect": r["lifecycle_effect"] or "",
                "duty_state": r["duty_state"] or "",
                "change_type": r["change_type"] or "",
                "citations": cites_by_tp.get(r["id"], []),
                "duty_facts": duty_facts_by_tp.get(r["id"], []),
            }
            tp_by_id[r["id"]] = tp
            tps_by_ent[eid].append(tp)

            etype = entities[eid]["type"]
            if etype == "机构":
                if (
                    tp["event_type"] in ("duty_transfer", "split", "merge", "incorporate", "reorganize")
                    or tp["duty_state"] in ("none", "residual", "added")
                    or any(k in tp["change_type"] for k in ("职事", "职掌", "名存实废", "并入", "合成", "拆分", "分出", "分设", "改置"))
                ):
                    inst_duty_active.add(eid)
            elif etype == "官职" and tp["event_type"] == "duty_transfer":
                off_duty_transfer.add(eid)

        evol_adj: dict[int, set[int]] = defaultdict(set)
        hier_adj: dict[int, set[int]] = defaultdict(set)
        inst_offices: dict[int, set[int]] = defaultdict(set)
        off_insts: dict[int, set[int]] = defaultdict(set)
        rel_list: list[dict[str, Any]] = []

        for r in db.execute("""
            SELECT id, subject_id, object_id, relation_type, relation_subtype, change_type
            FROM Relationships ORDER BY id
        """):
            stp = tp_by_id.get(r["subject_id"])
            ttp = tp_by_id.get(r["object_id"])
            if not stp or not ttp:
                continue
            u, v = stp["entity_id"], ttp["entity_id"]
            rt = r["relation_type"] or ""
            eu, ev = entities[u]["type"], entities[v]["type"]
            rel_list.append({
                "id": r["id"],
                "subject_tp_id": stp["id"],
                "object_tp_id": ttp["id"],
                "subject_eid": u,
                "object_eid": v,
                "relation_type": rt,
                "relation_subtype": r["relation_subtype"] or "",
                "change_type": r["change_type"] or "",
                "citations": cites_by_rel.get(r["id"], []),
            })
            if u == v:
                continue
            if rt == "前后演变" and eu == "机构" and ev == "机构":
                evol_adj[u].add(v)
                evol_adj[v].add(u)
                inst_duty_active.add(u)
                inst_duty_active.add(v)
            elif rt in ("上下级机构", "兼管") and eu == "机构" and ev == "机构":
                hier_adj[u].add(v)
                hier_adj[v].add(u)
            elif rt == "编制隶属" and eu == "机构" and ev == "官职":
                inst_offices[u].add(v)
                off_insts[v].add(u)
            elif rt == "兼管" and eu == "官职" and ev == "机构":
                inst_offices[v].add(u)
                off_insts[u].add(v)

    return {
        "entities": entities,
        "tps_by_ent": tps_by_ent,
        "tp_by_id": tp_by_id,
        "duty_facts_by_ent": duty_facts_by_ent,
        "inst_duty_active": inst_duty_active,
        "off_duty_transfer": off_duty_transfer,
        "evol_adj": evol_adj,
        "hier_adj": hier_adj,
        "inst_offices": inst_offices,
        "off_insts": off_insts,
        "relations": rel_list,
    }


def _attach_relevant_offices(snap: dict[str, Any], inst_ids: set[int], max_offices: int = 8) -> list[int]:
    """只挂接簇内发生过 duty_transfer 或跨机构兼管的关联官职，过滤复述机构职责的普通官职噪音。"""
    candidates: list[tuple[int, int]] = []
    seen: set[int] = set()
    for iid in sorted(inst_ids):
        for oid in snap["inst_offices"].get(iid, set()):
            if oid in seen:
                continue
            seen.add(oid)
            score = 0
            if oid in snap["off_duty_transfer"]:
                score += 10
            if len(snap["off_insts"].get(oid, set()) & inst_ids) >= 2:
                score += 4
            if score > 0:
                candidates.append((score, oid))
    candidates.sort(key=lambda x: (-x[0], x[1]))
    return [oid for _, oid in candidates[:max_offices]]


def build_duty_clusters(
    snap: dict[str, Any],
    *,
    preset: str | None = None,
    scope: str = "duty_active",
    entity_ids: set[int] | None = None,
    max_insts_per_cluster: int = 28,
) -> list[dict[str, Any]]:
    """构造职事抽取演进簇列表（每个簇对应一次跨词条上下文对齐调用）。"""
    entities = snap["entities"]
    evol_adj = snap["evol_adj"]
    hier_adj = snap["hier_adj"]
    duty_facts_by_ent = snap["duty_facts_by_ent"]
    inst_duty_active = snap["inst_duty_active"]

    def make_cluster_obj(cluster_key: str, focal_eid: int, inst_ids: set[int], extra_offices: set[int] | None = None) -> dict[str, Any]:
        off_ids = set(_attach_relevant_offices(snap, inst_ids))
        if extra_offices:
            off_ids |= extra_offices
        all_eids = sorted(inst_ids) + sorted(off_ids)
        return {
            "cluster_key": cluster_key,
            "focal_entity_id": focal_eid,
            "focal_title": entities[focal_eid]["title"],
            "institution_ids": sorted(inst_ids),
            "office_ids": sorted(off_ids),
            "all_entity_ids": all_eids,
        }

    if preset == "cases12":
        clusters: list[dict[str, Any]] = []
        for ckey, seed_id, _ in CASES12_SEEDS:
            if seed_id not in entities:
                continue
            # 2 跳前后演变 + 1 跳带职事/空壳状态的上下级或兼管机构
            inst_set: set[int] = {seed_id}
            frontier = {seed_id}
            for _ in range(2):
                nxt = set()
                for u in frontier:
                    for v in evol_adj.get(u, set()):
                        if v not in inst_set and len(inst_set) < max_insts_per_cluster:
                            inst_set.add(v)
                            nxt.add(v)
                frontier = nxt
            for v in sorted(hier_adj.get(seed_id, set())):
                if len(inst_set) >= max_insts_per_cluster:
                    break
                if v in inst_duty_active or duty_facts_by_ent.get(v):
                    inst_set.add(v)
            clusters.append(make_cluster_obj(ckey, seed_id, inst_set))
        return clusters

    if entity_ids is not None:
        clusters = []
        for eid in sorted(entity_ids):
            if eid not in entities:
                continue
            if entities[eid]["type"] == "机构":
                inst_set = {eid}
                for v in sorted(evol_adj.get(eid, set())):
                    if len(inst_set) < max_insts_per_cluster:
                        inst_set.add(v)
                clusters.append(make_cluster_obj(f"ent_{eid}", eid, inst_set))
            else:
                parent_insts = set(list(snap["off_insts"].get(eid, set()))[:6])
                clusters.append(make_cluster_obj(f"off_{eid}", eid, parent_insts, extra_offices={eid}))
        return clusters

    # 全库 duty_active 连通分量切分
    seen: set[int] = set()
    clusters = []
    for eid in sorted(inst_duty_active):
        if eid in seen:
            continue
        stack = [eid]
        comp: list[int] = []
        seen.add(eid)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nxt in evol_adj.get(cur, set()):
                if nxt in inst_duty_active and nxt not in seen:
                    seen.add(nxt)
                    stack.append(nxt)
        comp.sort()
        # 单体机构若存在直接上下级带职事机构且无前后演变，可带入 1–3 个直接上级作为移交上下文
        if len(comp) == 1:
            inst_set = set(comp)
            for v in sorted(hier_adj.get(comp[0], set()))[:3]:
                if duty_facts_by_ent.get(v) or v in inst_duty_active:
                    inst_set.add(v)
            clusters.append(make_cluster_obj(f"comp_{comp[0]}", comp[0], inst_set))
        elif len(comp) <= max_insts_per_cluster:
            focal = max(comp, key=lambda x: (len(snap["tps_by_ent"].get(x, [])), -x))
            clusters.append(make_cluster_obj(f"comp_{comp[0]}", focal, set(comp)))
        else:
            # 超大连通分量按 max_insts_per_cluster 切片
            for idx in range(0, len(comp), max_insts_per_cluster):
                sub = comp[idx:idx + max_insts_per_cluster]
                clusters.append(make_cluster_obj(f"comp_{comp[0]}_p{idx // max_insts_per_cluster + 1}", sub[0], set(sub)))

    # 独立发生 duty_transfer 但未挂靠任何 duty_active 机构的官职
    if scope == "duty_active":
        covered_offs = {oid for cl in clusters for oid in cl["office_ids"]}
        for oid in sorted(snap["off_duty_transfer"]):
            if oid not in covered_offs:
                parent_insts = set(list(snap["off_insts"].get(oid, set()))[:4])
                clusters.append(make_cluster_obj(f"off_{oid}", oid, parent_insts, extra_offices={oid}))

    return clusters


# ── Prompt 构造与严格确定性校验 ──────────────────────────────────────────────

def build_cluster_messages(
    cluster: dict[str, Any],
    snap: dict[str, Any],
    dict_index: dict[str, Any],
    *,
    max_dict_chars: int = 12000,
) -> tuple[list[dict[str, str]], list[str]]:
    entities = snap["entities"]
    all_eids = set(cluster["all_entity_ids"])
    haystacks: list[str] = []

    ent_lines = [
        f"- E{eid}｜{entities[eid]['title']}（{entities[eid]['type']}）"
        for eid in cluster["all_entity_ids"]
    ]

    tp_blocks: list[str] = []
    titles_pages: list[tuple[str, str | None]] = []
    for eid in cluster["all_entity_ids"]:
        e = entities[eid]
        titles_pages.append((e["title"], None))
        tps = snap["tps_by_ent"].get(eid, [])
        selected_tps = [
            tp for tp in tps
            if tp["duty_facts"]
            or tp["duty_state"] in ("none", "residual", "added")
            or tp["event_type"] in ("establish", "abolish", "restore", "duty_transfer", "split", "merge", "incorporate", "reorganize", "rename", "affiliation_change")
        ]
        if not selected_tps:
            selected_tps = tps[:6]
        lines = [f"### E{eid} {e['title']}（{e['type']}）"]
        for tp in selected_tps[:18]:
            ds = f" [duty_state={tp['duty_state']}]" if tp["duty_state"] else ""
            ct = f" [ct={tp['change_type']}]" if tp["change_type"] else ""
            lines.append(f"- T{tp['id']}｜{tp['time']}｜{tp['event_type']}{ds}{ct}｜{tp['event'][:140]}")
            seen_quotes: set[str] = set()
            for df in tp["duty_facts"][:3]:
                lines.append(f"    * 职事事实：{df['content'][:160]}")
                if df["content"]:
                    haystacks.append(df["content"])
                if df["quotation"]:
                    haystacks.append(df["quotation"])
                    seen_quotes.add(df["quotation"])
            for cit in tp["citations"][:2]:
                qtxt = (cit.get("quotation") or "").strip()
                if qtxt:
                    haystacks.append(qtxt)
                    if qtxt not in seen_quotes:
                        lines.append(f"    * 引文：{qtxt[:160]}")
                        seen_quotes.add(qtxt)
                entry_title = _citation_entry_title(cit.get("citation") or "")
                if entry_title:
                    titles_pages.append((entry_title, B.extract_page(cit.get("citation"))))
        tp_blocks.append("\n".join(lines))

    rel_lines: list[str] = []
    for rel in snap["relations"]:
        if rel["subject_eid"] in all_eids and rel["object_eid"] in all_eids and rel["relation_type"] in ("前后演变", "上下级机构", "兼管"):
            sub = f"/{rel['relation_subtype']}" if rel["relation_subtype"] else ""
            ct = f" ({rel['change_type']})" if rel["change_type"] else ""
            rel_lines.append(
                f"- R{rel['id']}｜E{rel['subject_eid']} {entities[rel['subject_eid']]['title']}(T{rel['subject_tp_id']}) "
                f"--[{rel['relation_type']}{sub}{ct}]--> "
                f"E{rel['object_eid']} {entities[rel['object_eid']]['title']}(T{rel['object_tp_id']})"
            )
            for cit in rel["citations"]:
                if cit["quotation"]:
                    haystacks.append(cit["quotation"])
    rel_block = "\n".join(rel_lines[:45]) if rel_lines else "（簇内无直接演变/隶属边）"

    dict_text = B.format_dict_entries(dict_index, titles_pages, max_chars=max_dict_chars)
    haystacks.append(dict_text)

    user_msg = (
        f"【待抽取职事演进簇】{cluster['cluster_key']}（焦点：E{cluster['focal_entity_id']} {cluster['focal_title']}）\n\n"
        f"【簇内实体清单（仅可使用以下 entity_id）】\n" + "\n".join(ent_lines) + "\n\n"
        f"【簇内演变与隶属关系】\n{rel_block}\n\n"
        f"【簇内各实体时间点与库内职事事实】\n" + "\n\n".join(tp_blocks) + "\n\n"
        f"【相关《宋代官制辞典》原文】\n{dict_text}\n\n"
        f"请严格依据以上文本，抽取该簇的同源职事表 `duties`、归属与移交边 `assignments`、分合边 `evolutions` 与空壳段 `nominal_shells`。"
    )
    return [{"role": "system", "content": DUTY_LAYER_SYSTEM_PROMPT}, {"role": "user", "content": user_msg}], haystacks


def validate_duty_extraction(
    parsed: dict[str, Any],
    *,
    allowed_entity_ids: set[int],
    allowed_tp_ids: set[int],
    entity_types: dict[int, str],
    haystacks: list[str],
) -> dict[str, Any]:
    """对模型产出的职事层 JSON 做严格 ID 白名单、引用完整性、分合度与逐字引文校验。"""
    warnings: list[str] = []
    duties_out: list[dict[str, Any]] = []
    valid_duty_ids: set[str] = set()

    for d in (parsed.get("duties") or []):
        if not isinstance(d, dict):
            continue
        lid = str(d.get("local_id") or "").strip()
        cname = str(d.get("canonical_name") or "").strip()
        if not lid or not cname:
            warnings.append("SKIP_MALFORMED_DUTY")
            continue
        if lid in valid_duty_ids:
            warnings.append(f"DUP_DUTY_ID:{lid}")
            continue
        valid_duty_ids.add(lid)
        duties_out.append({
            "local_id": lid,
            "canonical_name": cname[:60],
            "category": str(d.get("category") or "").strip()[:30],
            "description": str(d.get("description") or "").strip()[:160],
            "parent_local_id": str(d.get("parent_local_id") or "").strip() or None,
        })

    # 校验 parent_local_id
    for d in duties_out:
        if d["parent_local_id"] and d["parent_local_id"] not in valid_duty_ids:
            warnings.append(f"INVALID_PARENT_DUTY:{d['parent_local_id']}")
            d["parent_local_id"] = None

    assignments_out: list[dict[str, Any]] = []
    referenced_duties: set[str] = set()
    quote_ok_count = 0
    quote_total_count = 0

    for a in (parsed.get("assignments") or []):
        if not isinstance(a, dict):
            continue
        did = str(a.get("duty_local_id") or "").strip()
        if did not in valid_duty_ids:
            warnings.append(f"ASSIGN_UNKNOWN_DUTY:{did}")
            continue
        try:
            heid = int(a.get("holder_entity_id"))
        except (TypeError, ValueError):
            warnings.append("ASSIGN_BAD_ENTITY_ID")
            continue
        if heid not in allowed_entity_ids:
            warnings.append(f"ASSIGN_OUT_OF_CLUSTER_ENTITY:{heid}")
            continue

        htp = a.get("holder_timepoint_id")
        htp_int: int | None = None
        if htp is not None and str(htp).strip() != "":
            try:
                cand = int(htp)
                if cand in allowed_tp_ids:
                    htp_int = cand
                else:
                    warnings.append(f"ASSIGN_UNKNOWN_TP:{cand}")
            except (TypeError, ValueError):
                warnings.append("ASSIGN_BAD_TP_ID")

        action = str(a.get("edge_action") or "attest").strip()
        if action not in ("assign", "revoke", "attest"):
            warnings.append(f"ASSIGN_BAD_ACTION:{action}")
            action = "attest"

        htype = "office" if entity_types.get(heid) == "官职" else "institution"
        q_details, any_ok = A.verify_quotes(a.get("quotes") or [], haystacks)
        quote_total_count += 1
        if any_ok:
            quote_ok_count += 1
        else:
            warnings.append(f"ASSIGN_QUOTE_UNVERIFIED:{did}@E{heid}")

        referenced_duties.add(did)
        assignments_out.append({
            "duty_local_id": did,
            "holder_entity_id": heid,
            "holder_type": htype,
            "holder_timepoint_id": htp_int,
            "edge_action": action,
            "is_shared": int(bool(a.get("is_shared"))),
            "scope_note": str(a.get("scope_note") or "").strip()[:120],
            "quotes": q_details,
            "quote_verbatim": int(bool(any_ok)),
        })

    evolutions_out: list[dict[str, Any]] = []
    for ev in (parsed.get("evolutions") or []):
        if not isinstance(ev, dict):
            continue
        op = str(ev.get("op_type") or "").strip()
        if op not in ("split", "merge"):
            warnings.append(f"EVOL_BAD_OP:{op}")
            continue
        srcs = [str(x).strip() for x in (ev.get("source_duty_ids") or []) if str(x).strip() in valid_duty_ids]
        tgts = [str(x).strip() for x in (ev.get("target_duty_ids") or []) if str(x).strip() in valid_duty_ids]
        if (op == "split" and (len(srcs) != 1 or len(tgts) < 2)) or (op == "merge" and (len(srcs) < 2 or len(tgts) != 1)):
            warnings.append(f"EVOL_BAD_ARITY:{op}({len(srcs)}->{len(tgts)})")
            continue
        etp = ev.get("timepoint_id")
        etp_int: int | None = None
        if etp is not None and str(etp).strip() != "":
            try:
                cand = int(etp)
                if cand in allowed_tp_ids:
                    etp_int = cand
            except (TypeError, ValueError):
                pass
        q_details, any_ok = A.verify_quotes(ev.get("quotes") or [], haystacks)
        quote_total_count += 1
        if any_ok:
            quote_ok_count += 1
        else:
            warnings.append(f"EVOL_QUOTE_UNVERIFIED:{op}")
        referenced_duties.update(srcs)
        referenced_duties.update(tgts)
        evolutions_out.append({
            "op_type": op,
            "source_duty_ids": srcs,
            "target_duty_ids": tgts,
            "timepoint_id": etp_int,
            "quotes": q_details,
            "quote_verbatim": int(bool(any_ok)),
        })

    shells_out: list[dict[str, Any]] = []
    for sh in (parsed.get("nominal_shells") or []):
        if not isinstance(sh, dict):
            continue
        try:
            seid = int(sh.get("entity_id"))
        except (TypeError, ValueError):
            continue
        if seid not in allowed_entity_ids:
            warnings.append(f"SHELL_OUT_OF_CLUSTER_ENTITY:{seid}")
            continue
        stp = sh.get("timepoint_id")
        stp_int: int | None = None
        if stp is not None and str(stp).strip() != "":
            try:
                cand = int(stp)
                if cand in allowed_tp_ids:
                    stp_int = cand
            except (TypeError, ValueError):
                pass
        ds = str(sh.get("duty_state") or "residual").strip()
        if ds not in ("none", "residual"):
            ds = "residual"
        delegated = [int(x) for x in (sh.get("delegated_to_entity_ids") or []) if str(x).isdigit() and int(x) in allowed_entity_ids]
        q_details, any_ok = A.verify_quotes(sh.get("quotes") or [], haystacks)
        quote_total_count += 1
        if any_ok:
            quote_ok_count += 1
        else:
            warnings.append(f"SHELL_QUOTE_UNVERIFIED:E{seid}")
        shells_out.append({
            "entity_id": seid,
            "timepoint_id": stp_int,
            "duty_state": ds,
            "delegated_to_entity_ids": delegated,
            "quotes": q_details,
            "quote_verbatim": int(bool(any_ok)),
        })

    for did in sorted(valid_duty_ids - referenced_duties):
        warnings.append(f"ORPHAN_DUTY:{did}")

    return {
        "duties": duties_out,
        "assignments": assignments_out,
        "evolutions": evolutions_out,
        "nominal_shells": shells_out,
        "warnings": warnings,
        "quote_ok_count": quote_ok_count,
        "quote_total_count": quote_total_count,
    }


# ── 旁路 SQLite 存储 ──────────────────────────────────────────────────────────

def open_duty_output_db(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS ClusterRuns (
            cluster_key TEXT PRIMARY KEY,
            focal_entity_id INTEGER NOT NULL,
            focal_title TEXT NOT NULL,
            entity_ids_json TEXT NOT NULL,
            model TEXT NOT NULL,
            prompt_version TEXT NOT NULL,
            request_fingerprint TEXT NOT NULL,
            duties_count INTEGER NOT NULL DEFAULT 0,
            assignments_count INTEGER NOT NULL DEFAULT 0,
            evolutions_count INTEGER NOT NULL DEFAULT 0,
            shells_count INTEGER NOT NULL DEFAULT 0,
            quote_ok_count INTEGER NOT NULL DEFAULT 0,
            quote_total_count INTEGER NOT NULL DEFAULT 0,
            warnings_json TEXT,
            raw_json TEXT,
            prompt_tokens INTEGER DEFAULT 0,
            completion_tokens INTEGER DEFAULT 0,
            elapsed_sec REAL DEFAULT 0,
            error TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ExtractedDuties (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cluster_key TEXT NOT NULL,
            local_id TEXT NOT NULL,
            canonical_name TEXT NOT NULL,
            category TEXT,
            description TEXT,
            parent_local_id TEXT,
            UNIQUE(cluster_key, local_id)
        );
        CREATE TABLE IF NOT EXISTS ExtractedDutyAssignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cluster_key TEXT NOT NULL,
            duty_local_id TEXT NOT NULL,
            holder_entity_id INTEGER NOT NULL,
            holder_type TEXT NOT NULL,
            holder_timepoint_id INTEGER,
            edge_action TEXT NOT NULL,
            is_shared INTEGER NOT NULL DEFAULT 0,
            scope_note TEXT,
            quotes_json TEXT,
            quote_verbatim INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS ExtractedDutyEvolutions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cluster_key TEXT NOT NULL,
            op_type TEXT NOT NULL,
            source_duty_ids_json TEXT NOT NULL,
            target_duty_ids_json TEXT NOT NULL,
            timepoint_id INTEGER,
            quotes_json TEXT,
            quote_verbatim INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS ExtractedNominalShells (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cluster_key TEXT NOT NULL,
            entity_id INTEGER NOT NULL,
            timepoint_id INTEGER,
            duty_state TEXT NOT NULL,
            delegated_to_json TEXT,
            quotes_json TEXT,
            quote_verbatim INTEGER NOT NULL DEFAULT 0
        );
    """)
    conn.commit()
    return conn


def save_cluster_result(
    conn: sqlite3.Connection,
    *,
    cluster: dict[str, Any],
    model: str,
    fingerprint: str,
    validated: dict[str, Any],
    parsed: dict[str, Any],
    usage: dict[str, Any],
    elapsed: float,
    error: str,
) -> None:
    ckey = cluster["cluster_key"]
    now = datetime.now().isoformat(timespec="seconds")
    with conn:
        for tbl in ("ExtractedDuties", "ExtractedDutyAssignments", "ExtractedDutyEvolutions", "ExtractedNominalShells"):
            conn.execute(f"DELETE FROM {tbl} WHERE cluster_key=?", (ckey,))
        conn.execute(
            """INSERT OR REPLACE INTO ClusterRuns (
                cluster_key, focal_entity_id, focal_title, entity_ids_json,
                model, prompt_version, request_fingerprint,
                duties_count, assignments_count, evolutions_count, shells_count,
                quote_ok_count, quote_total_count, warnings_json, raw_json,
                prompt_tokens, completion_tokens, elapsed_sec, error, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                ckey, cluster["focal_entity_id"], cluster["focal_title"],
                json.dumps(cluster["all_entity_ids"]),
                model, PROMPT_VERSION, fingerprint,
                len(validated.get("duties") or []),
                len(validated.get("assignments") or []),
                len(validated.get("evolutions") or []),
                len(validated.get("nominal_shells") or []),
                int(validated.get("quote_ok_count") or 0),
                int(validated.get("quote_total_count") or 0),
                json.dumps(validated.get("warnings") or [], ensure_ascii=False),
                json.dumps(parsed, ensure_ascii=False),
                int(usage.get("prompt_tokens") or 0),
                int(usage.get("completion_tokens") or 0),
                elapsed, error, now,
            ),
        )
        if not error:
            for d in validated["duties"]:
                conn.execute(
                    "INSERT INTO ExtractedDuties (cluster_key, local_id, canonical_name, category, description, parent_local_id) VALUES (?,?,?,?,?,?)",
                    (ckey, d["local_id"], d["canonical_name"], d["category"], d["description"], d["parent_local_id"]),
                )
            for a in validated["assignments"]:
                conn.execute(
                    """INSERT INTO ExtractedDutyAssignments
                       (cluster_key, duty_local_id, holder_entity_id, holder_type, holder_timepoint_id,
                        edge_action, is_shared, scope_note, quotes_json, quote_verbatim)
                       VALUES (?,?,?,?,?,?,?,?,?,?)""",
                    (
                        ckey, a["duty_local_id"], a["holder_entity_id"], a["holder_type"], a["holder_timepoint_id"],
                        a["edge_action"], a["is_shared"], a["scope_note"],
                        json.dumps(a["quotes"], ensure_ascii=False), a["quote_verbatim"],
                    ),
                )
            for ev in validated["evolutions"]:
                conn.execute(
                    """INSERT INTO ExtractedDutyEvolutions
                       (cluster_key, op_type, source_duty_ids_json, target_duty_ids_json, timepoint_id, quotes_json, quote_verbatim)
                       VALUES (?,?,?,?,?,?,?)""",
                    (
                        ckey, ev["op_type"],
                        json.dumps(ev["source_duty_ids"], ensure_ascii=False),
                        json.dumps(ev["target_duty_ids"], ensure_ascii=False),
                        ev["timepoint_id"],
                        json.dumps(ev["quotes"], ensure_ascii=False), ev["quote_verbatim"],
                    ),
                )
            for sh in validated["nominal_shells"]:
                conn.execute(
                    """INSERT INTO ExtractedNominalShells
                       (cluster_key, entity_id, timepoint_id, duty_state, delegated_to_json, quotes_json, quote_verbatim)
                       VALUES (?,?,?,?,?,?,?)""",
                    (
                        ckey, sh["entity_id"], sh["timepoint_id"], sh["duty_state"],
                        json.dumps(sh["delegated_to_entity_ids"]),
                        json.dumps(sh["quotes"], ensure_ascii=False), sh["quote_verbatim"],
                    ),
                )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="P3 职事层（V_D / E_D / E_T|_{V_D}）按演进簇抽取管线")
    ap.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES_DB)
    ap.add_argument("--dictionary-db", type=Path, default=DEFAULT_DICT_DB)
    ap.add_argument("--output-db", type=Path, default=DEFAULT_OUTPUT_DB)
    ap.add_argument("--preset", choices=("cases12",), help="预设黄金测试集（cases12 = 12 个复杂案例）")
    ap.add_argument("--scope", choices=("duty_active",), default="duty_active")
    ap.add_argument("--entity-ids", help="逗号分隔指定焦点实体 ID")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--route-file", type=Path, help="可选路由 JSON（含 url、connect_ip）")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--redo", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    ent_id_set = {int(x) for x in args.entity_ids.split(",") if x.strip()} if args.entity_ids else None
    snap = load_graph_snapshot(args.entries_db)
    dict_index = B.load_dictionary_index(args.dictionary_db)
    clusters = build_duty_clusters(snap, preset=args.preset, scope=args.scope, entity_ids=ent_id_set)

    out_conn = open_duty_output_db(args.output_db)
    done_fp = {
        r[0]: r[1]
        for r in out_conn.execute("SELECT cluster_key, request_fingerprint FROM ClusterRuns WHERE error = ''")
    }

    tasks = []
    skipped = 0
    total_prompt_chars = 0
    for cl in clusters:
        msgs, hays = build_cluster_messages(cl, snap, dict_index)
        fp = hashlib.sha256(
            json.dumps([PROMPT_VERSION, args.model, cl["cluster_key"], msgs], ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
        total_prompt_chars += len(msgs[0]["content"]) + len(msgs[1]["content"])
        if not args.redo and done_fp.get(cl["cluster_key"]) == fp:
            skipped += 1
            continue
        tasks.append((cl, msgs, hays, fp))

    if args.limit > 0:
        tasks = tasks[:args.limit]

    avg_chars = total_prompt_chars // max(len(clusters), 1)
    print(
        f"[P3 职事层] preset={args.preset or args.scope} clusters={len(clusters)} "
        f"已缓存跳过={skipped} 待跑={len(tasks)} 平均prompt字符={avg_chars}",
        flush=True,
    )
    if args.dry_run:
        for cl in clusters[:15]:
            print(
                f"  - {cl['cluster_key']}: 焦点={cl['focal_title']}(E{cl['focal_entity_id']}) "
                f"机构数={len(cl['institution_ids'])} 关联官职数={len(cl['office_ids'])}",
                flush=True,
            )
        out_conn.close()
        return 0
    if not tasks:
        out_conn.close()
        return 0

    route_cfg: dict[str, Any] = {}
    if args.route_file and args.route_file.exists():
        route_cfg = json.loads(args.route_file.read_text(encoding="utf-8"))
    api_key = os.environ.get("SUB2API_API_KEY", "").strip()
    api_url = os.environ.get("SUB2API_API_URL", "").strip() or str(route_cfg.get("url") or "").strip()
    connect_ip = os.environ.get("SUB2API_CONNECT_IP", "").strip() or str(route_cfg.get("connect_ip") or "").strip() or None
    ssl_ctx: Any = None
    if not api_key or not api_url:
        import rejudge_event_types as R
        api_key = api_key or R.read_env_key("SUB2API_API_KEY")
        api_url = api_url or R.DEFAULT_URL
        ssl_ctx = R.SSL_CONTEXT
    if ssl_ctx is None:
        try:
            import certifi
            ssl_ctx = ssl.create_default_context(cafile=certifi.where())
        except ImportError:
            ssl_ctx = ssl.create_default_context()
    if not api_key:
        raise RuntimeError("未找到 SUB2API_API_KEY，无法调用模型")

    def _on_signal(signum, _frame):
        print(f"\n[中断信号 {signum}] 等待在途请求落盘后退出…", flush=True)
        _STOP_EVENT.set()

    signal.signal(signal.SIGINT, _on_signal)
    signal.signal(signal.SIGTERM, _on_signal)

    db_lock = threading.Lock()
    stats = {"done": 0, "ok": 0, "err": 0, "t0": time.time()}
    entity_types = {eid: e["type"] for eid, e in snap["entities"].items()}

    def run_cluster(task: tuple[dict[str, Any], list[dict[str, str]], list[str], str]) -> None:
        if _STOP_EVENT.is_set():
            return
        cl, msgs, hays, fp = task
        t0 = time.time()
        err = ""
        parsed: dict[str, Any] = {}
        validated: dict[str, Any] = {}
        usage: dict[str, Any] = {}
        allowed_eids = set(cl["all_entity_ids"])
        allowed_tps = {tp["id"] for eid in allowed_eids for tp in snap["tps_by_ent"].get(eid, [])}
        try:
            raw, usage = A.call_llm(
                msgs, url=api_url, key=api_key, model=args.model, ssl_ctx=ssl_ctx, connect_ip=connect_ip
            )
            parsed = A.parse_json_obj(raw)
            validated = validate_duty_extraction(
                parsed,
                allowed_entity_ids=allowed_eids,
                allowed_tp_ids=allowed_tps,
                entity_types=entity_types,
                haystacks=hays,
            )
        except Exception as exc:
            err = str(exc)[:400]
        elapsed = round(time.time() - t0, 2)
        with db_lock:
            save_cluster_result(
                out_conn, cluster=cl, model=args.model, fingerprint=fp,
                validated=validated, parsed=parsed, usage=usage, elapsed=elapsed, error=err,
            )
            stats["done"] += 1
            if err:
                stats["err"] += 1
            else:
                stats["ok"] += 1
            print(
                f"[P3进度] {stats['done']}/{len(tasks)} {cl['cluster_key']} "
                f"duties={len(validated.get('duties') or [])} assigns={len(validated.get('assignments') or [])} "
                f"evols={len(validated.get('evolutions') or [])} err={bool(err)}",
                flush=True,
            )

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = [pool.submit(run_cluster, t) for t in tasks]
        for f in concurrent.futures.as_completed(futs):
            f.result()

    out_conn.close()
    print(f"[P3完成] ok={stats['ok']} err={stats['err']} -> {args.output_db}", flush=True)
    return 0 if stats["err"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
