#!/usr/bin/env python3
"""全库重复关系边（及孤立冗余时间点）安全合并与去重工具。

核心设计原则（严格遵循 AGENTS.md）：
1. 仅合并**确属同一历史事件**、因不同辞典词条日期写法/粒度差异（如「北宋熙宁五年七月」vs
   「北宋熙宁五年七月五日」、「北宋政和二年九月二十五日」vs「北宋徽宗政和二年九月二十五日」、
   「南宋中兴以来」vs「南宋建炎三年四月十三日」）导致的重复关系边；
2. 严格排除非重复场景：
   - 史源确有异说的不同具体月/日（如政和六年七月二日 vs 八月二日）；
   - 带方向界限差异的时间（如「……以前」vs「……以后」）；
   - `上下级机构` / `编制隶属` 中同年不同月的不同事件（如隆兴元年原额 290 人 vs 隆兴元年八月十四日减半）；
   - 编制员额、角色、类别存在明确冲突的边；
3. 零信息丢失与外键安全：
   - 保留时间粒度更细、拓扑枢纽度更高、元数据更丰富的边 `R_keep`；
   - 将被合并边 `R_drop` 的全部 `Citations`（去重保留全部异源引文）、`BuildRecords`、
     `DataConflicts`、缺失字段与 `TimelineEvents` 证据完整迁入 `R_keep`；
   - 若被合并边的端点 `TP_drop` 在删边后不再被其他任何关系引用且与 `TP_keep` 属同一事件时间点，
     安全拼接 `Timepoints.prev_id/succ_id` 链表、迁移全部关联表后清理该冗余时间点。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import migrate_formal_model_v1 as M1  # noqa: E402

CANONICAL_FORMAL_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
).resolve()

_ERA_NOISE_RE = re.compile(r"(后周|后唐|后晋|后汉|后梁|前蜀|后蜀|太后|皇后|中书|中兴|初年)")
_MONTH_ZH_RE = re.compile(r"(闰?[正一二三四五六七八九十冬腊]{1,2}月)")
_DAY_ZH_RE = re.compile(r"([初一二三四五六七八九十廿卅]{1,3}日)")


def _time_dir_cues(raw: str | None) -> frozenset[str]:
    cleaned = _ERA_NOISE_RE.sub("", raw or "")
    cues: set[str] = set()
    for token in ("以前", "之前", "以后", "之后", "稍后", "再改"):
        if token in cleaned:
            cues.add(token)
    if re.search(r"[^前]前$", cleaned) or re.search(r"前[）\)]$", cleaned):
        cues.add("前")
    if re.search(r"[^后]后$", cleaned) or re.search(r"后[）\)]$", cleaned):
        cues.add("后")
    # 归一化等价词：以前/之前/前 -> BEFORE，以后/之后/后 -> AFTER
    norm: set[str] = set()
    if cues & {"以前", "之前", "前"}:
        norm.add("BEFORE")
    if cues & {"以后", "之后", "后"}:
        norm.add("AFTER")
    if cues & {"稍后", "再改"}:
        norm.add("LATER")
    return frozenset(norm)


def _date_info_tuple(row: dict[str, Any], side: str) -> dict[str, Any]:
    return {
        "tp_id": row[f"{side}_tp_id"],
        "raw": row[f"{side}_time"] or "",
        "time_type": row[f"{side}_tt"] or "",
        "y1": row[f"{side}_y1"],
        "y2": row[f"{side}_y2"],
        "m": row[f"{side}_m"],
        "d": row[f"{side}_d"],
    }


def _exact_dates_compatible(a: dict[str, Any], b: dict[str, Any], *, require_same_month_presence: bool = False) -> bool:
    """判定两个 exact 时间点是否指代同一精确日期（完全一致，或粗粒度为细粒度的前缀）。"""
    if a["tp_id"] == b["tp_id"]:
        return True
    if a["time_type"] != "exact" or b["time_type"] != "exact":
        return False
    if a["y1"] is None or b["y1"] is None or a["y1"] != b["y1"]:
        return False
    if _time_dir_cues(a["raw"]) != _time_dir_cues(b["raw"]):
        return False
    ma, mb = a["m"], b["m"]
    da, db = a["d"], b["d"]
    if require_same_month_presence:
        # 上下级机构/编制隶属：禁止把“仅年份”与“具体月日”当作重复（如隆兴元年原额 vs 八月十四日减半）
        if (ma is None) != (mb is None):
            return False
    if ma is not None and mb is not None and ma != mb:
        return False
    if da is not None and db is not None and da != db:
        return False
    return True


def _bounded_subsumes_exact(coarse: dict[str, Any], fine: dict[str, Any]) -> bool:
    """判定一个粗粒度 bounded 区间（如「政和年间」「南宋中兴以来」「北宋元丰寄禄格」）是否包含精确日期 fine。"""
    if coarse["time_type"] != "bounded" or fine["time_type"] != "exact":
        return False
    if coarse["y1"] is None or fine["y1"] is None:
        return False
    y_end = coarse["y2"] if coarse["y2"] is not None else coarse["y1"]
    if not (coarse["y1"] <= fine["y1"] <= y_end):
        return False
    # 防止过宽且有明确方向语境冲突的区间误并
    if _time_dir_cues(coarse["raw"]) and _time_dir_cues(fine["raw"]):
        if _time_dir_cues(coarse["raw"]) != _time_dir_cues(fine["raw"]):
            return False
    return True


def _dates_compatible_for_evolution(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """前后演变端点日期兼容性：支持 exact 粗/细粒度，也支持 bounded 区间涵盖 exact 日期。"""
    if _exact_dates_compatible(a, b, require_same_month_presence=False):
        return True
    if _bounded_subsumes_exact(a, b) or _bounded_subsumes_exact(b, a):
        return True
    return False


def _evolution_pair_is_duplicate(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """判定同实体对 `(e1, e2)` 的两条 `前后演变` 边是否确为同一历史演变事件的重复建边。"""
    if a["e1"] != b["e1"] or a["e2"] != b["e2"]:
        return False
    # 绝不可将 `非变化` 静态说明边（如叙迁制度）与真实演变边合并
    cta, ctb = (a["ct"] or "").strip(), (b["ct"] or "").strip()
    if (cta == "非变化") != (ctb == "非变化"):
        return False
    # 不同非空 relation_subtype 仅在同类改易（改称/改置）时放行；一空一非空绝不合并
    rsa, rsb = (a["rs"] or "").strip(), (b["rs"] or "").strip()
    if bool(rsa) != bool(rsb):
        return False
    if rsa and rsb and rsa != rsb:
        if not ({rsa, rsb} == {"演变·改称", "演变·改置"}):
            return False

    s_a, s_b = _date_info_tuple(a, "s"), _date_info_tuple(b, "s")
    t_a, t_b = _date_info_tuple(a, "t"), _date_info_tuple(b, "t")

    # 1. 目标端必须兼容（且至少有一侧为 exact，或目标端为同一 TP 且来源端至少一侧为 exact）
    if not _dates_compatible_for_evolution(t_a, t_b):
        return False
    has_exact_target = (t_a["time_type"] == "exact" or t_b["time_type"] == "exact")
    has_exact_source = (s_a["time_type"] == "exact" or s_b["time_type"] == "exact")
    if not has_exact_target and not (t_a["tp_id"] == t_b["tp_id"] and has_exact_source):
        return False

    # 2. 来源端兼容
    if _dates_compatible_for_evolution(s_a, s_b):
        return True

    # 共享同一 target_tp（如 R9051/R9099 均指向 TP11035、R9170/R9216 均指向 TP11172）
    if t_a["tp_id"] == t_b["tp_id"] and t_a["time_type"] == "exact" and t_a["y1"] is not None:
        if s_a["y1"] is not None and s_b["y1"] is not None:
            if s_a["y1"] <= t_a["y1"] and s_b["y1"] <= t_a["y1"]:
                if s_a["y1"] == s_b["y1"] == t_a["y1"]:
                    if s_a["m"] is not None and s_b["m"] is not None and s_a["m"] != s_b["m"]:
                        return False
                    if s_a["d"] is not None and s_b["d"] is not None and s_a["d"] != s_b["d"]:
                        return False
                return True

    # 特殊：目标端 exact 粗细粒度一致（如 994 vs 994.8.14），且一侧来源端是该实体更早的 bounded 节点、另一侧来源端是 exact 目标年
    if _exact_dates_compatible(t_a, t_b) and t_a["y1"] is not None:
        for coarse_s, fine_s in ((s_a, s_b), (s_b, s_a)):
            if coarse_s["time_type"] == "bounded" and fine_s["time_type"] == "exact":
                if coarse_s["y1"] is not None and fine_s["y1"] == t_a["y1"] and coarse_s["y1"] <= fine_s["y1"]:
                    if rsa == rsb == "演变·改称":
                        return True
    return False


def _structural_pair_is_duplicate(a: dict[str, Any], b: dict[str, Any], rtype: str) -> bool:
    """判定 `上下级机构` / `编制隶属` 的两条边是否确为同一时刻的重复建边。"""
    if a["e1"] != b["e1"] or a["e2"] != b["e2"]:
        return False
    s_a, s_b = _date_info_tuple(a, "s"), _date_info_tuple(b, "s")
    t_a, t_b = _date_info_tuple(a, "t"), _date_info_tuple(b, "t")
    if not (
        _exact_dates_compatible(s_a, s_b, require_same_month_presence=True)
        and _exact_dates_compatible(t_a, t_b, require_same_month_presence=True)
    ):
        return False
    if rtype == "编制隶属":
        sqa, sqb = ("" if a["sq"] is None else str(a["sq"])), ("" if b["sq"] is None else str(b["sq"]))
        if sqa and sqb and sqa != sqb:
            return False
        sra, srb = (a["sr"] or "").strip(), (b["sr"] or "").strip()
        if sra and srb and sra != srb:
            return False
        sta, stb = (a["st"] or "").strip(), (b["st"] or "").strip()
        if sta and stb and sta != stb:
            return False
    elif rtype == "上下级机构":
        cma, cmb = (a["cm"] or "").strip(), (b["cm"] or "").strip()
        if cma and cmb and cma != cmb:
            return False
    return True


def _edge_keep_score(
    row: dict[str, Any],
    tp_degree: dict[int, int],
    tp_da_count: dict[int, int],
) -> tuple[int, int, int, int, int, int, int]:
    """为候选重复边打分，分数高者保留为 `R_keep`。"""
    def prec(side: str) -> int:
        tt = row[f"{side}_tt"] or ""
        if tt != "exact":
            return 0
        base = 1
        if row[f"{side}_m"] is not None:
            base += 2
        if row[f"{side}_d"] is not None:
            base += 4
        # 优先无模糊前/后方向词的精确时间
        if not _time_dir_cues(row[f"{side}_time"]):
            base += 1
        return base

    date_prec = prec("t") * 10 + prec("s")
    same_year_as_target = 1 if (row["s_y1"] is not None and row["s_y1"] == row["t_y1"]) else 0
    # 对于同为 exact 同日期的边，优先保留端点枢纽度更高（连着其他关系或职事）的边
    hub_score = (
        (tp_degree.get(row["s_tp_id"], 0) - 1)
        + (tp_degree.get(row["t_tp_id"], 0) - 1)
        + tp_da_count.get(row["s_tp_id"], 0)
        + tp_da_count.get(row["t_tp_id"], 0)
    )
    has_quota = 1 if row["sq"] is not None or (row["qt"] or "").strip() else 0
    has_role = 1 if (row["sr"] or "").strip() or (row["st"] or "").strip() else 0
    has_sub = 1 if (row["rs"] or "").strip() else 0
    ev_len = len((row["s_event"] or "")) + len((row["t_event"] or ""))
    return (date_prec, same_year_as_target, hub_score, has_quota, has_role, has_sub, ev_len, -row["id"])


def find_duplicate_relationship_clusters(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """扫描全库并返回经严格过滤的重复关系边簇清单（每个簇含 `keep` 与 `drops`）。"""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    nt_cols = {r[1] for r in conn.execute("PRAGMA table_info(NormalizedTimes)")} if "NormalizedTimes" in tables else set()
    rel_cols = {r[1] for r in conn.execute("PRAGMA table_info(Relationships)")}

    has_nt = "NormalizedTimes" in tables
    has_md = "month" in nt_cols and "day" in nt_cols
    has_cm = "control_mode" in rel_cols
    has_sq = "staff_quota" in rel_cols
    has_st = "staff_type" in rel_cols
    has_sr = "staff_role" in rel_cols
    has_qt = "quota_text" in rel_cols
    has_rs = "relation_subtype" in rel_cols
    has_ct = "change_type" in rel_cols

    tp_degree: dict[int, int] = defaultdict(int)
    for stp, otp in conn.execute("SELECT subject_id, object_id FROM Relationships"):
        tp_degree[stp] += 1
        tp_degree[otp] += 1

    tp_da_count: dict[int, int] = defaultdict(int)
    if "DutyAssignments" in tables:
        for tid, cnt in conn.execute(
            "SELECT holder_timepoint_id, COUNT(*) FROM DutyAssignments WHERE holder_timepoint_id IS NOT NULL GROUP BY holder_timepoint_id"
        ):
            tp_da_count[tid] = cnt

    if not has_nt:
        return []

    nt1_md = "nt1.month AS s_m, nt1.day AS s_d" if has_md else "NULL AS s_m, NULL AS s_d"
    nt2_md = "nt2.month AS t_m, nt2.day AS t_d" if has_md else "NULL AS t_m, NULL AS t_d"
    nt1_y2 = "nt1.year_end AS s_y2" if "year_end" in nt_cols else "nt1.year_start AS s_y2"
    nt2_y2 = "nt2.year_end AS t_y2" if "year_end" in nt_cols else "nt2.year_start AS t_y2"

    sql = f"""
        SELECT r.id, r.relation_type AS rt,
               {"r.relation_subtype" if has_rs else "NULL"} AS rs,
               {"r.change_type" if has_ct else "NULL"} AS ct,
               {"r.staff_quota" if has_sq else "NULL"} AS sq,
               {"r.staff_type" if has_st else "NULL"} AS st,
               {"r.staff_role" if has_sr else "NULL"} AS sr,
               {"r.quota_text" if has_qt else "NULL"} AS qt,
               {"r.control_mode" if has_cm else "NULL"} AS cm,
               t1.id AS s_tp_id, t1.entity_id AS e1, e1.title AS n1, t1.time AS s_time, t1.event AS s_event,
               t2.id AS t_tp_id, t2.entity_id AS e2, e2.title AS n2, t2.time AS t_time, t2.event AS t_event,
               nt1.time_type AS s_tt, nt1.year_start AS s_y1, {nt1_y2}, {nt1_md},
               nt2.time_type AS t_tt, nt2.year_start AS t_y1, {nt2_y2}, {nt2_md}
        FROM Relationships r
        JOIN Timepoints t1 ON r.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
        JOIN Timepoints t2 ON r.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
        LEFT JOIN NormalizedTimes nt1 ON nt1.timepoint_id = t1.id
        LEFT JOIN NormalizedTimes nt2 ON nt2.timepoint_id = t2.id
        WHERE r.relation_type IN ('前后演变', '上下级机构', '编制隶属')
        ORDER BY r.id
    """
    old_rf = conn.row_factory
    conn.row_factory = sqlite3.Row
    rows_by_pair: dict[tuple[str, int, int], list[dict[str, Any]]] = defaultdict(list)
    try:
        for r in conn.execute(sql):
            d = dict(r)
            # 若 NormalizedTimes 缺 month/day，尝试从中文时间补提取
            for side in ("s", "t"):
                if d[f"{side}_m"] is None and d[f"{side}_tt"] == "exact":
                    m = _MONTH_ZH_RE.search(d[f"{side}_time"] or "")
                    if m:
                        d[f"{side}_m"] = m.group(1)
                if d[f"{side}_d"] is None and d[f"{side}_tt"] == "exact":
                    dy = _DAY_ZH_RE.search(d[f"{side}_time"] or "")
                    if dy:
                        d[f"{side}_d"] = dy.group(1)
            rows_by_pair[(d["rt"], d["e1"], d["e2"])].append(d)
    finally:
        conn.row_factory = old_rf

    clusters: list[dict[str, Any]] = []
    for (rtype, e1, e2), items in sorted(rows_by_pair.items()):
        if len(items) < 2:
            continue
        # 按成对兼容性构图并取连通分量（保守聚类）
        n = len(items)
        adj: dict[int, set[int]] = defaultdict(set)
        for i in range(n):
            for j in range(i + 1, n):
                is_dup = (
                    _evolution_pair_is_duplicate(items[i], items[j])
                    if rtype == "前后演变"
                    else _structural_pair_is_duplicate(items[i], items[j], rtype)
                )
                if is_dup:
                    adj[i].add(j)
                    adj[j].add(i)
        visited: set[int] = set()
        for i in range(n):
            if i in visited or not adj[i]:
                continue
            comp_idx: list[int] = []
            stack = [i]
            visited.add(i)
            while stack:
                u = stack.pop()
                comp_idx.append(u)
                for v in adj[u]:
                    if v not in visited:
                        visited.add(v)
                        stack.append(v)
            comp = [items[idx] for idx in comp_idx]
            comp.sort(key=lambda x: _edge_keep_score(x, tp_degree, tp_da_count), reverse=True)
            clusters.append({
                "relation_type": rtype,
                "e1": e1,
                "n1": comp[0]["n1"],
                "e2": e2,
                "n2": comp[0]["n2"],
                "keep": comp[0],
                "drops": comp[1:],
            })
    return clusters


def _merge_citations(conn: sqlite3.Connection, target_table: str, drop_id: int, keep_id: int) -> tuple[int, int]:
    """将 `(target_table, drop_id)` 的引文迁移至 `keep_id`（同 citation+quotation 去重，异源全部保留）。"""
    existing = {
        ((r[0] or "").strip(), (r[1] or "").strip())
        for r in conn.execute(
            "SELECT citation, quotation FROM Citations WHERE target_table=? AND target_id=?",
            (target_table, keep_id),
        )
    }
    moved = 0
    deduped = 0
    for cid, cit, quot in conn.execute(
        "SELECT id, citation, quotation FROM Citations WHERE target_table=? AND target_id=? ORDER BY id",
        (target_table, drop_id),
    ).fetchall():
        key = ((cit or "").strip(), (quot or "").strip())
        if key in existing:
            # 将 DutyAssignments / DutyEvolutions 若引用到该重复 citation_id，先改指 keep 侧同源 citation
            keep_cid_row = conn.execute(
                "SELECT id FROM Citations WHERE target_table=? AND target_id=? AND COALESCE(citation,'')=? AND COALESCE(quotation,'')=? ORDER BY id LIMIT 1",
                (target_table, keep_id, cit or "", quot or ""),
            ).fetchone()
            keep_cid = keep_cid_row[0] if keep_cid_row else None
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if keep_cid is not None:
                if "DutyAssignments" in tables:
                    conn.execute("UPDATE DutyAssignments SET citation_id=? WHERE citation_id=?", (keep_cid, cid))
                if "DutyEvolutions" in tables:
                    conn.execute("UPDATE DutyEvolutions SET citation_id=? WHERE citation_id=?", (keep_cid, cid))
            conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
            deduped += 1
        else:
            conn.execute("UPDATE Citations SET target_id=? WHERE id=?", (keep_id, cid))
            existing.add(key)
            moved += 1
    return moved, deduped


def _merge_timeline_events_for_key(
    conn: sqlite3.Connection,
    drop_key: str,
    keep_key: str,
    table_name: str,
    drop_id: int,
    keep_id: int,
) -> int:
    """合并 TimelineEvents 中的冗余事件行，并更新剩余事件里的 source_record_ids 引用。"""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "TimelineEvents" not in tables:
        return 0
    removed = 0
    drop_row = conn.execute(
        "SELECT id, event_evidence_ids FROM TimelineEvents WHERE source_key=?",
        (drop_key,),
    ).fetchone()
    if drop_row is not None:
        keep_row = conn.execute(
            "SELECT id, event_evidence_ids FROM TimelineEvents WHERE source_key=?",
            (keep_key,),
        ).fetchone()
        if keep_row is not None:
            try:
                k_ev = json.loads(keep_row[1] or "[]")
                d_ev = json.loads(drop_row[1] or "[]")
                merged_ev = list(dict.fromkeys([*k_ev, *d_ev]))
                conn.execute(
                    "UPDATE TimelineEvents SET event_evidence_ids=? WHERE id=?",
                    (json.dumps(merged_ev, ensure_ascii=False), keep_row[0]),
                )
            except Exception:
                pass
        conn.execute("DELETE FROM TimelineEvents WHERE id=?", (drop_row[0],))
        removed += 1

    # 替换其他 TimelineEvents 行中 source_record_ids 里的 drop_id -> keep_id
    needle = f'"id": {drop_id}'
    for te_id, sr_json in conn.execute(
        "SELECT id, source_record_ids FROM TimelineEvents WHERE source_record_ids LIKE ?",
        (f"%{needle}%",),
    ).fetchall():
        try:
            recs = json.loads(sr_json or "[]")
        except Exception:
            continue
        changed = False
        new_recs = []
        seen = set()
        for item in recs:
            if isinstance(item, dict) and item.get("table") == table_name and item.get("id") == drop_id:
                item = {"id": keep_id, "table": table_name}
                changed = True
            k = (item.get("table"), item.get("id")) if isinstance(item, dict) else repr(item)
            if k not in seen:
                seen.add(k)
                new_recs.append(item)
        if changed:
            conn.execute(
                "UPDATE TimelineEvents SET source_record_ids=? WHERE id=?",
                (json.dumps(new_recs, ensure_ascii=False), te_id),
            )
    return removed


def _merge_isolated_timepoint(
    conn: sqlite3.Connection,
    tp_drop: int,
    tp_keep: int,
    tables: set[str],
) -> bool:
    """若 `tp_drop` 已无任何剩余关系边引用且与 `tp_keep` 属同实体，将其安全合并至 `tp_keep` 并删除。"""
    if tp_drop == tp_keep:
        return False
    # 确认两条 TP 确实存在且属于同一实体
    r_drop = conn.execute("SELECT entity_id, prev_id, succ_id FROM Timepoints WHERE id=?", (tp_drop,)).fetchone()
    r_keep = conn.execute("SELECT entity_id FROM Timepoints WHERE id=?", (tp_keep,)).fetchone()
    if r_drop is None or r_keep is None or r_drop[0] != r_keep[0]:
        return False

    # 确认没有任何剩余 Relationships 指向 tp_drop
    rem_rels = conn.execute(
        "SELECT COUNT(*) FROM Relationships WHERE subject_id=? OR object_id=?",
        (tp_drop, tp_drop),
    ).fetchone()[0]
    if rem_rels > 0:
        return False

    # 1. 安全拼接 prev_id / succ_id 链表（先解开 tp_drop 前后节点）
    prev_id, succ_id = r_drop[1], r_drop[2]
    conn.execute("UPDATE Timepoints SET prev_id=NULL, succ_id=NULL WHERE id=?", (tp_drop,))
    if prev_id is not None:
        conn.execute("UPDATE Timepoints SET succ_id=? WHERE id=? AND succ_id=?", (succ_id, prev_id, tp_drop))
    if succ_id is not None:
        conn.execute("UPDATE Timepoints SET prev_id=? WHERE id=? AND prev_id=?", (prev_id, succ_id, tp_drop))
    # 兜底清理任意指向 tp_drop 的 prev_id/succ_id
    conn.execute("UPDATE Timepoints SET prev_id=NULL WHERE prev_id=?", (tp_drop,))
    conn.execute("UPDATE Timepoints SET succ_id=NULL WHERE succ_id=?", (tp_drop,))

    # 2. 迁移 Citations（异源全部保留，完全一致的去重）
    _merge_citations(conn, "Timepoints", tp_drop, tp_keep)

    # 3. 迁移 TimepointFacts / DutyAssignments / DutyEvolutions / AtomicOperations / DataConflicts / BuildRecords
    if "TimepointFacts" in tables:
        conn.execute("UPDATE TimepointFacts SET timepoint_id=? WHERE timepoint_id=?", (tp_keep, tp_drop))
    if "DutyAssignments" in tables:
        existing_da = {
            (r[0], r[1], r[2])
            for r in conn.execute(
                "SELECT duty_id, holder_entity_id, edge_action FROM DutyAssignments WHERE holder_timepoint_id=?",
                (tp_keep,),
            )
        }
        for da_id, did, heid, ea in conn.execute(
            "SELECT id, duty_id, holder_entity_id, edge_action FROM DutyAssignments WHERE holder_timepoint_id=?",
            (tp_drop,),
        ).fetchall():
            if (did, heid, ea) in existing_da:
                conn.execute("DELETE FROM DutyAssignments WHERE id=?", (da_id,))
            else:
                conn.execute("UPDATE DutyAssignments SET holder_timepoint_id=? WHERE id=?", (tp_keep, da_id))
                existing_da.add((did, heid, ea))
    if "DutyEvolutions" in tables:
        conn.execute("UPDATE DutyEvolutions SET timepoint_id=? WHERE timepoint_id=?", (tp_keep, tp_drop))
    if "AtomicOperations" in tables:
        keep_has_ops = conn.execute(
            "SELECT COUNT(*) FROM AtomicOperations WHERE timepoint_id=?", (tp_keep,)
        ).fetchone()[0]
        if keep_has_ops:
            conn.execute("DELETE FROM AtomicOperations WHERE timepoint_id=?", (tp_drop,))
        else:
            conn.execute("UPDATE AtomicOperations SET timepoint_id=? WHERE timepoint_id=?", (tp_keep, tp_drop))
    if "DataConflicts" in tables:
        conn.execute("UPDATE DataConflicts SET timepoint_id=? WHERE timepoint_id=?", (tp_keep, tp_drop))
    if "BuildRecords" in tables:
        conn.execute(
            "UPDATE BuildRecords SET target_id=? WHERE target_table='Timepoints' AND target_id=?",
            (tp_keep, tp_drop),
        )
    _merge_timeline_events_for_key(conn, f"T{tp_drop}", f"T{tp_keep}", "Timepoints", tp_drop, tp_keep)

    # 4. 删除 NormalizedTimes & Timepoints
    if "NormalizedTimes" in tables:
        conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id=?", (tp_drop,))
    conn.execute("DELETE FROM Timepoints WHERE id=?", (tp_drop,))
    return True


def deduplicate_relationships(
    conn: sqlite3.Connection,
    *,
    merge_isolated_timepoints: bool = True,
) -> dict[str, Any]:
    """在当前连接上原地去重全部严格确认的重复关系边（调用方负责事务与备份）。"""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    rel_cols = {r[1] for r in conn.execute("PRAGMA table_info(Relationships)")}
    clusters = find_duplicate_relationship_clusters(conn)

    stats: dict[str, Any] = {
        "clusters_found": len(clusters),
        "relationships_deleted": 0,
        "citations_moved": 0,
        "citations_deduped": 0,
        "timepoints_merged": 0,
        "timeline_events_removed": 0,
        "merged_pairs": [],
    }

    fillable_cols = [
        c for c in ("staff_quota", "staff_type", "relation_subtype", "staff_role", "quota_text", "quantity_kind", "control_mode")
        if c in rel_cols
    ]

    for cl in clusters:
        rk = cl["keep"]["id"]
        keep_stp = cl["keep"]["s_tp_id"]
        keep_otp = cl["keep"]["t_tp_id"]

        for drop in cl["drops"]:
            rd = drop["id"]
            drop_stp = drop["s_tp_id"]
            drop_otp = drop["t_tp_id"]

            # 1. 将 drop 边上缺失字段补填到 keep 边
            if fillable_cols:
                cols_sql = ", ".join(fillable_cols)
                k_vals = conn.execute(f"SELECT {cols_sql} FROM Relationships WHERE id=?", (rk,)).fetchone()
                d_vals = conn.execute(f"SELECT {cols_sql} FROM Relationships WHERE id=?", (rd,)).fetchone()
                if k_vals and d_vals:
                    for idx, col in enumerate(fillable_cols):
                        kv, dv = k_vals[idx], d_vals[idx]
                        if (kv is None or (isinstance(kv, str) and not kv.strip())) and dv is not None and (not isinstance(dv, str) or dv.strip()):
                            conn.execute(f"UPDATE Relationships SET {col}=? WHERE id=?", (dv, rk))

            # 2. 迁移 Citations / BuildRecords / DataConflicts / AtomicOperations / TimelineEvents
            moved, deduped = _merge_citations(conn, "Relationships", rd, rk)
            stats["citations_moved"] += moved
            stats["citations_deduped"] += deduped

            if "BuildRecords" in tables:
                conn.execute(
                    "UPDATE BuildRecords SET target_id=? WHERE target_table='Relationships' AND target_id=?",
                    (rk, rd),
                )
            if "DataConflicts" in tables:
                conn.execute("UPDATE DataConflicts SET relation_id=? WHERE relation_id=?", (rk, rd))
            if "AtomicOperations" in tables:
                keep_has = conn.execute("SELECT COUNT(*) FROM AtomicOperations WHERE relation_id=?", (rk,)).fetchone()[0]
                if keep_has:
                    conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rd,))
                else:
                    conn.execute("UPDATE AtomicOperations SET relation_id=? WHERE relation_id=?", (rk, rd))
            stats["timeline_events_removed"] += _merge_timeline_events_for_key(
                conn, f"R{rd}", f"R{rk}", "Relationships", rd, rk
            )

            # 3. 删除重复关系边
            conn.execute("DELETE FROM Relationships WHERE id=?", (rd,))
            stats["relationships_deleted"] += 1

            # 4. 可选：清理因删边而孤立、且确与 keep 端属同一事件时间的冗余 Timepoint
            merged_tps: list[tuple[int, int]] = []
            if merge_isolated_timepoints:
                for tp_d, tp_k, side in ((drop_stp, keep_stp, "s"), (drop_otp, keep_otp, "t")):
                    if tp_d == tp_k:
                        continue
                    d_info = _date_info_tuple(drop, side)
                    k_info = _date_info_tuple(cl["keep"], side)
                    if _dates_compatible_for_evolution(d_info, k_info):
                        if _merge_isolated_timepoint(conn, tp_d, tp_k, tables):
                            stats["timepoints_merged"] += 1
                            merged_tps.append((tp_d, tp_k))

            stats["merged_pairs"].append({
                "relation_type": cl["relation_type"],
                "e1": cl["e1"],
                "n1": cl["n1"],
                "e2": cl["e2"],
                "n2": cl["n2"],
                "keep_rel": rk,
                "drop_rel": rd,
                "keep_times": (cl["keep"]["s_time"], cl["keep"]["t_time"]),
                "drop_times": (drop["s_time"], drop["t_time"]),
                "merged_tps": merged_tps,
            })

    return stats


def main() -> int:
    ap = argparse.ArgumentParser(description="全库重复关系边安全合并与去重工具")
    ap.add_argument("--target-db", type=Path, required=True, help="目标 SQLite 数据库路径")
    ap.add_argument("--in-place", action="store_true", help="显式确认原地修改目标库（默认仅 dry-run 报告）")
    ap.add_argument("--no-merge-tps", action="store_true", help="仅合并重复关系边，不清理孤立冗余时间点")
    args = ap.parse_args()

    target = args.target_db.resolve()
    if not target.exists():
        raise FileNotFoundError(f"Database not found: {target}")

    if not args.in_place:
        with closing(sqlite3.connect(f"file:{target}?mode=ro", uri=True)) as conn:
            clusters = find_duplicate_relationship_clusters(conn)
        print(f"[DRY-RUN] target={target} clusters={len(clusters)}")
        for idx, cl in enumerate(clusters, 1):
            k = cl["keep"]
            drops_str = ", ".join(f"R{d['id']}({d['s_time']}->{d['t_time']})" for d in cl["drops"])
            print(f"  [{idx:02d}] [{cl['relation_type']}] E{cl['e1']}({cl['n1']})->E{cl['e2']}({cl['n2']}): "
                  f"KEEP R{k['id']}({k['s_time']}->{k['t_time']}) | DROP {drops_str}")
        return 0

    if target == CANONICAL_FORMAL_DB:
        backup_path = M1.create_online_backup(target)
        print(f"[BACKUP] {backup_path}")

    with closing(sqlite3.connect(target)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        with conn:
            stats = deduplicate_relationships(conn, merge_isolated_timepoints=not args.no_merge_tps)
        fk_err = conn.execute("PRAGMA foreign_key_check").fetchall()
        ic = [r[0] for r in conn.execute("PRAGMA integrity_check")]
        if fk_err or ic != ["ok"]:
            raise RuntimeError(f"Integrity failure after dedup: ic={ic} fk={fk_err[:5]}")
        print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
