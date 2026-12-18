#!/usr/bin/env python3
"""P4 形式化建模统一升级与回填管线（P1 Schema + P0/P2a/P2b 原子判定 + P3 职事层）。

安全边界（严格遵循 AGENTS.md）：
- 绝不允许无参数默认修改唯一正式结果库；
- 预演模式（推荐）：`--source-db <正式库> --out-db <独立副本>` 通过 SQLite 在线备份接口
  (`sqlite3.Connection.backup`) 克隆完整一致性副本（不漏 WAL），全部写入仅在副本上执行；
- 原地模式（须显式确认）：`--in-place --target-db <路径>` 强制先执行在线备份，且对正式主库
  禁止跳过备份；
- 全流程严格幂等（可反复重跑）、单事务落盘，并执行外键、孤儿与 `PRAGMA integrity_check` 校验。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import defaultdict
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import change_taxonomy as CT  # noqa: E402
import deduplicate_relationships as DR  # noqa: E402
import migrate_formal_model_v1 as M1  # noqa: E402

CANONICAL_FORMAL_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
).resolve()

VALID_EVENT_TYPES = {
    "establish", "abolish", "restore", "rename", "reorganize",
    "split", "merge", "incorporate", "affiliation_change",
    "duty_transfer", "staffing_change", "record",
}
VALID_LIFECYCLE_EFFECTS = {"activate", "deactivate", "attest", "preserve"}
VALID_DUTY_STATES = {"full", "residual", "none", "added"}
VALID_REL_SUBTYPES = {
    "演变·改称", "演变·改置", "演变·分拆", "演变·合并", "演变·并入", "职掌·移交",
}

# 32 项正式细类 → (subtype_code, axis, edge_kind) 精确编码表（对齐《09_形式化框架与演变分类.md》）
FORMAL_SUBTYPE_META: dict[str, tuple[int, str, str | None]] = {
    "始置": (1, "A", None),
    "罢废": (2, "A", None),
    "复置": (3, "A", None),
    "机构改置": (4, "A", "E_T"),
    "改置": (4, "A", "E_T"),
    "职位改置": (5, "A", "E_T"),
    "分出独立机构": (6, "A", "E_T"),
    "分设下属机构": (7, "A", "E_T"),
    "整体拆分为新机构": (8, "A", "E_T"),
    "职位分拆": (9, "A", "E_T"),
    "职事分掌": (10, "A", "E_T"),
    "并入既有机构": (11, "A", "E_T"),
    "部分并入": (12, "A", "E_T"),
    "合成新机构": (13, "A", "E_T"),
    "职位合并": (14, "A", "E_T"),
    "职事合掌": (15, "A", "E_T"),
    "划为下属": (16, "B", "E_H"),
    "转为独立": (17, "B", "E_H"),
    "改隶": (18, "B", "E_H"),
    "多头统属／兼管": (19, "B", "E_H"),
    "官职内部上下级改隶": (20, "B", "E_H"),
    "机构职事增减": (21, "C", "E_D"),
    "机构职事移交与共掌": (22, "C", "E_D"),
    "官职职事增减": (23, "C", "E_D"),
    "官职职事移交与共掌": (24, "C", "E_D"),
    "增置职位": (25, "C", "E_S"),
    "省罢职位": (26, "C", "E_S"),
    "官职兼领与复专": (27, "C", "E_S"),
    "改为兼领": (27, "C", "E_S"),
    "官职归属变更": (28, "C", "E_S"),
    "机构改名": (29, "D", None),
    "改名": (29, "D", None),
    "官职改称": (30, "D", None),
    "员额增减": (31, "D", None),
    "官职品级与性质类别变更": (32, "D", None),
}

_AXIS_JSON_KEYS = (
    ("A", "axis_a"),
    ("B", "axis_b"),
    ("C", "axis_c"),
    ("D", "axis_d"),
)
_KEEP_ZH_RE = re.compile(r"[㐀-鿿0-9A-Za-z]")


def _norm_duty_name(name: str | None) -> str:
    return "".join(_KEEP_ZH_RE.findall(name or ""))


def _load_precision_map(conn: sqlite3.Connection) -> dict[int, str]:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "NormalizedTimes" not in tables:
        return {}
    out: dict[int, str] = {}
    for tp_id, ttype in conn.execute("SELECT timepoint_id, time_type FROM NormalizedTimes"):
        t = (ttype or "").strip()
        if "exact" in t:
            out[tp_id] = "exact"
        elif "bounded" in t or "range" in t:
            out[tp_id] = "bounded"
        else:
            out[tp_id] = "unknown"
    return out


def _normalize_judgment_change_fields(
    raw_subtypes: str | None,
    review_status: str | None,
    nominal_shell: int = 0,
) -> tuple[str | None, str | None, str]:
    """将旁路库 focal_subtypes / review_status 规范化为与 revision_store 100% 兼容的三元组。"""
    rs = (review_status or "").strip()
    raw = (raw_subtypes or "").strip()
    if rs == "非变化" or raw in ("非变化", "类外"):
        return ("非变化", raw if raw in ("非变化", "类外") else "非变化", "非变化")
    if rs == "待核" or raw == "待核" or not raw:
        if nominal_shell:
            return ("存废变化", "名存实废", "已归类")
        return ("待核", "待核", "待核")
    try:
        grp, ctype, suggested = CT.parse_strict_change_types(raw)
        if grp and ctype:
            final_rs = rs if rs in CT.REVIEW_STATUSES else (suggested or "已归类")
            return (grp, ctype, final_rs)
    except ValueError:
        pass
    return ("待核", "待核", "待核")


def _extract_atomic_op_rows(
    atomic_json_str: str | None,
    focal_subtypes: str | None,
    *,
    timepoint_id: int | None,
    relation_id: int | None,
    evidence_precision: str | None,
    source_run: str,
    review_status: str,
    created_at: str,
) -> list[tuple[Any, ...]]:
    """从旁路库 atomic_json 展开为 AtomicOperations 表标准行列表。"""
    try:
        aj = json.loads(atomic_json_str or "{}")
    except Exception:
        return []
    if not isinstance(aj, dict):
        return []

    subtypes = CT.split_change_tokens(focal_subtypes)
    matched_by_axis: dict[str, list[str]] = defaultdict(list)
    for st in subtypes:
        meta = FORMAL_SUBTYPE_META.get(st)
        if meta:
            matched_by_axis[meta[1]].append(st)

    rows: list[tuple[Any, ...]] = []
    for axis, jkey in _AXIS_JSON_KEYS:
        items = aj.get(jkey) or []
        if not isinstance(items, list):
            continue
        axis_labels = matched_by_axis.get(axis, [])
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                continue
            op = str(item.get("op") or "").strip()
            if not op:
                continue
            # 若聚焦细类中已剔除改名/改称（属于伴随他司改名或串句泄漏），不把该 Rename 写入 AtomicOperations
            if op == "Rename" and not (set(subtypes) & {"机构改名", "官职改称"}):
                continue
            raw_edge = str(item.get("edge_type") or "").strip()
            edge_kind: str | None = raw_edge if raw_edge in ("E_H", "E_S", "E_D", "E_T") else None
            if edge_kind is None:
                if axis == "A" and op in ("Split", "Merge", "Convert"):
                    edge_kind = "E_T"
                elif axis == "B":
                    edge_kind = "E_H"

            # 尝试匹配对应的 32 项细类编码与标准名
            chosen_label: str | None = None
            chosen_code: int | None = None
            if axis_labels:
                cand = axis_labels[min(idx, len(axis_labels) - 1)]
                chosen_label = cand
                meta = FORMAL_SUBTYPE_META.get(cand)
                if meta:
                    chosen_code = meta[0]
                    if edge_kind is None:
                        edge_kind = meta[2]

            if op == "Rename":
                src_val = item.get("from_val") or item.get("old_name") or item.get("from") or item.get("target")
                tgt_val = item.get("to_val") or item.get("new_name") or item.get("to")
            else:
                src_val = item.get("sources") or item.get("source") or item.get("from") or item.get("parent") or item.get("institution")
                tgt_val = item.get("targets") or item.get("target") or item.get("to") or item.get("child") or item.get("office") or item.get("duty")
            src_list = src_val if isinstance(src_val, list) else ([src_val] if src_val else [])
            tgt_list = tgt_val if isinstance(tgt_val, list) else ([tgt_val] if tgt_val else [])

            rows.append((
                timepoint_id,
                relation_id,
                axis,
                op,
                edge_kind,
                chosen_code,
                chosen_label,
                json.dumps(src_list, ensure_ascii=False) if src_list else None,
                json.dumps(tgt_list, ensure_ascii=False) if tgt_list else None,
                json.dumps(item, ensure_ascii=False),
                evidence_precision,
                source_run,
                review_status,
                created_at,
            ))
    return rows


def apply_atomic_judgments(
    conn: sqlite3.Connection,
    atomic_db_path: Path,
    *,
    now: str,
) -> dict[str, Any]:
    """将 P0/P2a/P2b 旁路库写入目标库的 AtomicOperations 及 Timepoints/Relationships 兼容列。"""
    prec_map = _load_precision_map(conn)
    valid_tps = {r[0] for r in conn.execute("SELECT id FROM Timepoints")}
    valid_rels = {
        r[0]: (r[1], r[2])
        for r in conn.execute("SELECT id, subject_id, object_id FROM Relationships")
    }
    existing_conflicts = {
        (r[0], r[1])
        for r in conn.execute("SELECT relation_id, conflict_type FROM DataConflicts WHERE relation_id IS NOT NULL")
    }

    stats: dict[str, int] = {
        "tp_updated": 0,
        "tp_lifecycle_updated": 0,
        "tp_duty_state_updated": 0,
        "tp_event_type_updated": 0,
        "tp_atomic_ops_inserted": 0,
        "rel_updated": 0,
        "rel_subtype_updated": 0,
        "rel_atomic_ops_inserted": 0,
        "dict_conflicts_logged": 0,
    }

    with closing(sqlite3.connect(f"file:{atomic_db_path.resolve()}?mode=ro", uri=True)) as src:
        src.row_factory = sqlite3.Row
        src_tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}

        # ── TimepointJudgments (P0 + P2a) ─────────────────────────────────────
        if "TimepointJudgments" in src_tables:
            conn.execute("DELETE FROM AtomicOperations WHERE source_run LIKE 'atomic-4axis%:tp'")
            cur_tp_state = {
                r[0]: (r[1] or "", r[2] or "", r[3] or "")
                for r in conn.execute("SELECT id, event_type, lifecycle_effect, duty_state FROM Timepoints")
            }
            for r in src.execute("SELECT * FROM TimepointJudgments WHERE error = ''"):
                tp_id = int(r["timepoint_id"])
                if tp_id not in valid_tps:
                    continue
                grp, ctype, rstatus = _normalize_judgment_change_fields(
                    r["focal_subtypes"], r["review_status"], int(r["nominal_empty_shell"] or 0)
                )
                old_et, old_le, old_ds = cur_tp_state.get(tp_id, ("", "", ""))
                updates: dict[str, Any] = {
                    "change_group": grp,
                    "change_type": ctype,
                    "change_review_status": rstatus,
                }
                if rstatus == "已归类" and int(r["quote_verbatim"] or 0) == 1:
                    s_le = (r["suggested_lifecycle_effect"] or "").strip()
                    if s_le in VALID_LIFECYCLE_EFFECTS and s_le != old_le:
                        updates["lifecycle_effect"] = s_le
                        stats["tp_lifecycle_updated"] += 1
                    s_ds = (r["suggested_duty_state"] or "").strip()
                    if s_ds in VALID_DUTY_STATES and s_ds != old_ds:
                        updates["duty_state"] = s_ds
                        stats["tp_duty_state_updated"] += 1
                    elif int(r["nominal_empty_shell"] or 0) == 1 and not old_ds:
                        updates["duty_state"] = "residual"
                        stats["tp_duty_state_updated"] += 1
                    s_et = (r["suggested_event_type"] or "").strip()
                    if s_et in VALID_EVENT_TYPES and s_et != old_et:
                        # 不把有实质事件类型的已归类行轻易降级为 record
                        if s_et != "record" or old_et in ("", "record"):
                            updates["event_type"] = s_et
                            stats["tp_event_type_updated"] += 1

                cols_sql = ", ".join(f"{k}=?" for k in updates)
                conn.execute(f"UPDATE Timepoints SET {cols_sql} WHERE id=?", (*updates.values(), tp_id))
                stats["tp_updated"] += 1

                source_run = f"{r['prompt_version'] or 'atomic-4axis'}:tp"
                op_rows = _extract_atomic_op_rows(
                    r["atomic_json"],
                    r["focal_subtypes"],
                    timepoint_id=tp_id,
                    relation_id=None,
                    evidence_precision=prec_map.get(tp_id, "unknown"),
                    source_run=source_run,
                    review_status=rstatus,
                    created_at=now,
                )
                if op_rows:
                    conn.executemany(
                        """INSERT INTO AtomicOperations
                           (timepoint_id, relation_id, axis, op, edge_kind, subtype_code, subtype_label,
                            source_ids_json, target_ids_json, payload_json, evidence_precision,
                            source_run, review_status, created_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        op_rows,
                    )
                    stats["tp_atomic_ops_inserted"] += len(op_rows)

        # ── RelationJudgments (P2b) ───────────────────────────────────────────
        if "RelationJudgments" in src_tables:
            conn.execute("DELETE FROM AtomicOperations WHERE source_run LIKE 'atomic-4axis%:rel'")
            cur_rel_sub = {
                r[0]: (r[1] or "")
                for r in conn.execute("SELECT id, relation_subtype FROM Relationships")
            }
            for r in src.execute("SELECT * FROM RelationJudgments WHERE error = ''"):
                rid = int(r["relation_id"])
                if rid not in valid_rels:
                    continue
                sub_tp, obj_tp = valid_rels[rid]
                grp, ctype, rstatus = _normalize_judgment_change_fields(
                    r["focal_subtypes"], r["review_status"], 0
                )
                updates = {
                    "change_group": grp,
                    "change_type": ctype,
                    "change_review_status": rstatus,
                }
                if rstatus == "已归类" and int(r["quote_verbatim"] or 0) == 1:
                    s_sub = (r["suggested_relation_subtype"] or "").strip()
                    if s_sub in VALID_REL_SUBTYPES and s_sub != cur_rel_sub.get(rid, ""):
                        updates["relation_subtype"] = s_sub
                        stats["rel_subtype_updated"] += 1
                    elif not s_sub and cur_rel_sub.get(rid, "") == "演变·改称" and not (
                        set(CT.split_change_tokens(r["focal_subtypes"])) & {"机构改名", "官职改称"}
                    ):
                        # 清除此前因伴随改名误写入的脏“演变·改称”，若原值本身是合法非改称子类型则恢复
                        orig_sub = (r["old_relation_subtype"] or "").strip()
                        updates["relation_subtype"] = (
                            orig_sub if (orig_sub in VALID_REL_SUBTYPES and orig_sub != "演变·改称") else None
                        )
                        stats["rel_subtype_updated"] += 1

                cols_sql = ", ".join(f"{k}=?" for k in updates)
                conn.execute(f"UPDATE Relationships SET {cols_sql} WHERE id=?", (*updates.values(), rid))
                stats["rel_updated"] += 1

                p1, p2 = prec_map.get(sub_tp, "unknown"), prec_map.get(obj_tp, "unknown")
                eprec = "exact" if "exact" in (p1, p2) else ("bounded" if "bounded" in (p1, p2) else "unknown")
                source_run = f"{r['prompt_version'] or 'atomic-4axis'}:rel"
                op_rows = _extract_atomic_op_rows(
                    r["atomic_json"],
                    r["focal_subtypes"],
                    timepoint_id=None,
                    relation_id=rid,
                    evidence_precision=eprec,
                    source_run=source_run,
                    review_status=rstatus,
                    created_at=now,
                )
                if op_rows:
                    conn.executemany(
                        """INSERT INTO AtomicOperations
                           (timepoint_id, relation_id, axis, op, edge_kind, subtype_code, subtype_label,
                            source_ids_json, target_ids_json, payload_json, evidence_precision,
                            source_run, review_status, created_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        op_rows,
                    )
                    stats["rel_atomic_ops_inserted"] += len(op_rows)

                # 将辞典明确矛盾的 uncertain 关系写入 DataConflicts（供人工裁决）
                reason = (r["reason"] or "").strip()
                if r["status"] == "uncertain" and any(k in reason for k in ("冲突", "矛盾")) and (rid, "dictionary_conflict") not in existing_conflicts:
                    conn.execute(
                        """INSERT INTO DataConflicts
                           (entity_id, timepoint_id, relation_id, conflict_type, summary, sources_json, resolution_status, created_at, updated_at)
                           VALUES (?, ?, ?, 'dictionary_conflict', ?, ?, 'open', ?, ?)""",
                        (
                            int(r["source_entity_id"]) if r["source_entity_id"] else None,
                            sub_tp,
                            rid,
                            f"关系 R{rid}（{r['source_title']}→{r['target_title']}）：{reason[:180]}",
                            r["quotes_json"],
                            now,
                            now,
                        ),
                    )
                    existing_conflicts.add((rid, "dictionary_conflict"))
                    stats["dict_conflicts_logged"] += 1

    return stats


def _build_citation_matcher(conn: sqlite3.Connection) -> tuple[dict[int, list[tuple[int, str]]], dict[int, list[tuple[int, str]]]]:
    """构建 (tp_id -> [(cit_id, norm_quote)], entity_id -> [(cit_id, norm_quote)]) 索引。"""
    by_tp: dict[int, list[tuple[int, str]]] = defaultdict(list)
    by_ent: dict[int, list[tuple[int, str]]] = defaultdict(list)
    tp_to_ent = {r[0]: r[1] for r in conn.execute("SELECT id, entity_id FROM Timepoints")}
    for cid, ttable, tid, quot in conn.execute("SELECT id, target_table, target_id, quotation FROM Citations"):
        nq = CT.normalize_quote_text(quot)
        if not nq:
            continue
        if ttable == "Timepoints":
            by_tp[tid].append((cid, nq))
            eid = tp_to_ent.get(tid)
            if eid is not None:
                by_ent[eid].append((cid, nq))
        elif ttable == "Entities":
            by_ent[tid].append((cid, nq))
    return by_tp, by_ent


def _match_citation_id(
    quotes_json: str | None,
    tp_id: int | None,
    ent_id: int | None,
    by_tp: dict[int, list[tuple[int, str]]],
    by_ent: dict[int, list[tuple[int, str]]],
) -> int | None:
    try:
        qlist = json.loads(quotes_json or "[]")
    except Exception:
        qlist = []
    norm_qs = [
        CT.normalize_quote_text(q.get("quote") if isinstance(q, dict) else str(q))
        for q in (qlist if isinstance(qlist, list) else [])
    ]
    norm_qs = [q for q in norm_qs if len(q) >= 4]
    if not norm_qs:
        return None
    for pool in (by_tp.get(tp_id, []) if tp_id else [], by_ent.get(ent_id, []) if ent_id else []):
        for nq in norm_qs:
            for cid, hay in pool:
                if nq in hay or hay in nq:
                    return cid
    return None


def apply_duty_layer(
    conn: sqlite3.Connection,
    duty_db_path: Path,
    *,
    now: str,
) -> dict[str, Any]:
    """将 P3 职事层旁路库按跨簇规范去重导入 Duties / DutyAssignments / DutyEvolutions 及空壳状态。"""
    prec_map = _load_precision_map(conn)
    valid_ents = {r[0]: r[1] for r in conn.execute("SELECT id, type FROM Entities")}
    valid_tps = {r[0] for r in conn.execute("SELECT id FROM Timepoints")}
    by_tp_cit, by_ent_cit = _build_citation_matcher(conn)

    # 幂等刷新 P3 职事三表
    conn.execute("DELETE FROM DutyEvolutions")
    conn.execute("DELETE FROM DutyAssignments")
    conn.execute("DELETE FROM Duties")

    stats: dict[str, int] = {
        "clusters_loaded": 0,
        "raw_duties": 0,
        "canonical_duties_inserted": 0,
        "cross_cluster_duties_merged": 0,
        "assignments_inserted": 0,
        "assignments_with_citation": 0,
        "evolutions_inserted": 0,
        "shells_applied_to_timepoints": 0,
    }

    with closing(sqlite3.connect(f"file:{duty_db_path.resolve()}?mode=ro", uri=True)) as src:
        src.row_factory = sqlite3.Row
        ok_clusters = {
            r[0] for r in src.execute("SELECT cluster_key FROM ClusterRuns WHERE error = ''")
        }
        stats["clusters_loaded"] = len(ok_clusters)
        if not ok_clusters:
            return stats

        raw_duties = [
            dict(r)
            for r in src.execute("SELECT * FROM ExtractedDuties ORDER BY cluster_key, id")
            if r["cluster_key"] in ok_clusters
        ]
        raw_assigns = [
            dict(r)
            for r in src.execute("SELECT * FROM ExtractedDutyAssignments ORDER BY cluster_key, id")
            if r["cluster_key"] in ok_clusters
        ]
        raw_evols = [
            dict(r)
            for r in src.execute("SELECT * FROM ExtractedDutyEvolutions ORDER BY cluster_key, id")
            if r["cluster_key"] in ok_clusters
        ]
        raw_shells = [
            dict(r)
            for r in src.execute("SELECT * FROM ExtractedNominalShells ORDER BY cluster_key, id")
            if r["cluster_key"] in ok_clusters
        ]

    stats["raw_duties"] = len(raw_duties)

    # ── 1. 跨簇规范职事并查集去重 ─────────────────────────────────────────────
    # Key = (cluster_key, local_id)
    duty_meta: dict[tuple[str, str], dict[str, Any]] = {}
    for d in raw_duties:
        duty_meta[(d["cluster_key"], d["local_id"])] = d

    assigns_by_key: dict[tuple[str, str], set[tuple[int, int | None, str]]] = defaultdict(set)
    for a in raw_assigns:
        k = (a["cluster_key"], a["duty_local_id"])
        if k in duty_meta:
            assigns_by_key[k].add((int(a["holder_entity_id"]), a["holder_timepoint_id"], a["edge_action"]))

    uf_parent: dict[tuple[str, str], tuple[str, str]] = {}
    uf_clusters: dict[tuple[str, str], set[str]] = {k: {k[0]} for k in duty_meta}

    def uf_find(x: tuple[str, str]) -> tuple[str, str]:
        while uf_parent.get(x, x) != x:
            uf_parent[x] = uf_parent.get(uf_parent[x], uf_parent[x])
            x = uf_parent[x]
        return x

    def uf_union(a: tuple[str, str], b: tuple[str, str]) -> None:
        ra, rb = uf_find(a), uf_find(b)
        if ra == rb:
            return
        # 硬不变式：绝不把同一簇内模型已区分的两项不同职事（含传递合并）压成同一节点
        if uf_clusters[ra] & uf_clusters[rb]:
            return
        if ra < rb:
            uf_parent[rb] = ra
            uf_clusters[ra] |= uf_clusters[rb]
        else:
            uf_parent[ra] = rb
            uf_clusters[rb] |= uf_clusters[ra]

    # 规则 A：同 (规范名, 类别) 跨簇归一
    by_norm_name: dict[tuple[str, str], list[tuple[str, str]]] = defaultdict(list)
    for k, d in duty_meta.items():
        nn = _norm_duty_name(d["canonical_name"])
        if nn:
            by_norm_name[(nn, (d["category"] or "").strip())].append(k)
    for keys in by_norm_name.values():
        if len(keys) >= 2:
            seen_clusters: dict[str, tuple[str, str]] = {}
            for k in keys:
                if k[0] not in seen_clusters:
                    seen_clusters[k[0]] = k
            uniq = list(seen_clusters.values())
            for other in uniq[1:]:
                uf_union(uniq[0], other)

    # 规则 B：不同簇间共享 >= 2 条完全一致的 (holder_entity_id, holder_timepoint_id, edge_action)
    # 且同类别、规范名 Jaccard >= 0.5（或互为包含子串），且满足同簇不碰撞不变式
    sig_to_keys: dict[tuple[int, int, str], list[tuple[str, str]]] = defaultdict(list)
    for k, sigs in assigns_by_key.items():
        for eid, tpid, act in sigs:
            if tpid is not None:
                sig_to_keys[(eid, int(tpid), act)].append(k)
    pair_overlap: dict[tuple[tuple[str, str], tuple[str, str]], int] = defaultdict(int)
    for ks in sig_to_keys.values():
        if len(ks) < 2:
            continue
        for i in range(len(ks)):
            for j in range(i + 1, len(ks)):
                k1, k2 = (ks[i], ks[j]) if ks[i] < ks[j] else (ks[j], ks[i])
                if k1[0] != k2[0]:
                    pair_overlap[(k1, k2)] += 1
    for (k1, k2), ov in sorted(pair_overlap.items(), key=lambda x: (-x[1], x[0])):
        if ov < 2:
            continue
        d1, d2 = duty_meta[k1], duty_meta[k2]
        if (d1["category"] or "") != (d2["category"] or ""):
            continue
        n1, n2 = _norm_duty_name(d1["canonical_name"]), _norm_duty_name(d2["canonical_name"])
        c1, c2 = set(n1), set(n2)
        if not c1 or not c2:
            continue
        jaccard = len(c1 & c2) / len(c1 | c2)
        if jaccard >= 0.5 or (len(min(n1, n2, key=len)) >= 4 and (n1 in n2 or n2 in n1)):
            uf_union(k1, k2)

    groups: dict[tuple[str, str], list[tuple[str, str]]] = defaultdict(list)
    for k in sorted(duty_meta):
        groups[uf_find(k)].append(k)

    # ── 2. 写入 Duties 并解析 parent_duty_id ──────────────────────────────────
    key_to_db_id: dict[tuple[str, str], int] = {}
    root_to_db_id: dict[tuple[str, str], int] = {}
    for root, members in sorted(groups.items()):
        # 选择描述最完整的一条作为主代表
        rep_key = max(members, key=lambda m: (len(duty_meta[m]["description"] or ""), -len(m[0]), m))
        rep = duty_meta[rep_key]
        prov = ",".join(f"{ck}:{lid}" for ck, lid in members)
        cur = conn.execute(
            """INSERT INTO Duties (canonical_name, category, description, parent_duty_id, notes, created_at, updated_at)
               VALUES (?, ?, ?, NULL, ?, ?, ?)""",
            (rep["canonical_name"], rep["category"], rep["description"], f"provenance={prov}", now, now),
        )
        did = int(cur.lastrowid)
        root_to_db_id[root] = did
        for m in members:
            key_to_db_id[m] = did
        stats["canonical_duties_inserted"] += 1
        if len(members) > 1:
            stats["cross_cluster_duties_merged"] += len(members) - 1

    # 二次回填 parent_duty_id（防止循环引用）
    for root, members in sorted(groups.items()):
        child_id = root_to_db_id[root]
        for m in members:
            plid = duty_meta[m].get("parent_local_id")
            if plid and (m[0], plid) in key_to_db_id:
                parent_id = key_to_db_id[(m[0], plid)]
                if parent_id != child_id:
                    conn.execute("UPDATE Duties SET parent_duty_id=? WHERE id=?", (parent_id, child_id))
                    break

    # ── 3. 去重写入 DutyAssignments ───────────────────────────────────────────
    dedup_assigns: dict[tuple[int, int, int | None, str], dict[str, Any]] = {}
    for a in raw_assigns:
        dk = (a["cluster_key"], a["duty_local_id"])
        duty_id = key_to_db_id.get(dk)
        heid = int(a["holder_entity_id"])
        if duty_id is None or heid not in valid_ents:
            continue
        htp = int(a["holder_timepoint_id"]) if a["holder_timepoint_id"] is not None else None
        if htp is not None and htp not in valid_tps:
            htp = None
        act = a["edge_action"] if a["edge_action"] in ("assign", "revoke", "attest") else "attest"
        htype = "office" if valid_ents[heid] == "官职" else "institution"
        dedup_k = (duty_id, heid, htp, act)
        prev = dedup_assigns.get(dedup_k)
        if prev is None:
            dedup_assigns[dedup_k] = {
                "duty_id": duty_id,
                "holder_timepoint_id": htp,
                "holder_entity_id": heid,
                "holder_type": htype,
                "edge_action": act,
                "is_shared": int(bool(a["is_shared"])),
                "scope_note": a["scope_note"] or "",
                "quotes_json": a["quotes_json"],
                "quote_verbatim": int(bool(a["quote_verbatim"])),
            }
        else:
            prev["is_shared"] = max(prev["is_shared"], int(bool(a["is_shared"])))
            if int(bool(a["quote_verbatim"])) > prev["quote_verbatim"]:
                prev["quotes_json"] = a["quotes_json"]
                prev["quote_verbatim"] = 1
                if a["scope_note"]:
                    prev["scope_note"] = a["scope_note"]

    for row in dedup_assigns.values():
        htp = row["holder_timepoint_id"]
        cid = _match_citation_id(row["quotes_json"], htp, row["holder_entity_id"], by_tp_cit, by_ent_cit)
        if cid is not None:
            stats["assignments_with_citation"] += 1
        conn.execute(
            """INSERT INTO DutyAssignments
               (duty_id, holder_timepoint_id, holder_entity_id, holder_type, edge_action,
                is_shared, scope_note, evidence_precision, citation_id, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                row["duty_id"],
                htp,
                row["holder_entity_id"],
                row["holder_type"],
                row["edge_action"],
                row["is_shared"],
                row["scope_note"] or None,
                prec_map.get(htp, "unknown") if htp is not None else "unknown",
                cid,
                now,
            ),
        )
        stats["assignments_inserted"] += 1

    # ── 4. 去重写入 DutyEvolutions ────────────────────────────────────────────
    seen_evols: set[tuple[int, int, int | None, str]] = set()
    for ev in raw_evols:
        ck = ev["cluster_key"]
        op = ev["op_type"]
        if op not in ("split", "merge"):
            continue
        etp = int(ev["timepoint_id"]) if ev["timepoint_id"] is not None else None
        if etp is not None and etp not in valid_tps:
            etp = None
        srcs = json.loads(ev["source_duty_ids_json"] or "[]")
        tgts = json.loads(ev["target_duty_ids_json"] or "[]")
        cid = _match_citation_id(ev["quotes_json"], etp, None, by_tp_cit, by_ent_cit)
        for sl in srcs:
            sid = key_to_db_id.get((ck, sl))
            if sid is None:
                continue
            for tl in tgts:
                tid = key_to_db_id.get((ck, tl))
                if tid is None or tid == sid:
                    continue
                ek = (sid, tid, etp, op)
                if ek in seen_evols:
                    continue
                seen_evols.add(ek)
                conn.execute(
                    """INSERT INTO DutyEvolutions
                       (source_duty_id, target_duty_id, timepoint_id, op_type, citation_id, created_at)
                       VALUES (?,?,?,?,?,?)""",
                    (sid, tid, etp, op, cid, now),
                )
                stats["evolutions_inserted"] += 1

    # ── 5. 将逐字核验通过的 NominalShells 回填至空 duty_state ──────────────────
    for sh in raw_shells:
        if int(sh["quote_verbatim"] or 0) != 1:
            continue
        stp = int(sh["timepoint_id"]) if sh["timepoint_id"] is not None else None
        ds = (sh["duty_state"] or "").strip()
        if stp is None or stp not in valid_tps or ds not in ("none", "residual"):
            continue
        cur = conn.execute("SELECT duty_state FROM Timepoints WHERE id=?", (stp,)).fetchone()
        if cur and not (cur[0] or "").strip():
            conn.execute("UPDATE Timepoints SET duty_state=? WHERE id=?", (ds, stp))
            stats["shells_applied_to_timepoints"] += 1

    return stats


_NON_IDENTITY_EVOL_CT = frozenset({"改为兼领", "官职兼领与复专", "非变化"})
_INST_NON_RENAME_TOKENS = frozenset({"并入既有机构", "合成新机构", "分出独立机构", "整体拆分为新机构", "改置"})
_OFF_NON_RENAME_TOKENS = frozenset({"职位合并", "职位分拆", "职位改置", "改为兼领", "官职兼领与复专"})
_TABOO_OFFICE_PREFIX_RE = re.compile(r"^(勾当|管勾|干办|主管)")
_SAME_INST_OFFICE_PREFIX_RE = re.compile(r"^(判|同判|知|同知|权|管勾|勾当|干办|主管|提举|提点|提领|监|领)")
_AGGREGATE_RANK_GROUP_RE = re.compile(r"[一二三四五六七八九十百千万两诸\d]+阶$")
_RENAME_EVENT_CUE_RE = re.compile(r"(改名|改称|改为|改作|易名|易为|复名|复称|旧名|旧称|更名)")
_MONTH_ZH_RE = re.compile(r"(闰?[正一二三四五六七八九十冬腊]{1,2}月)")
_DAY_ZH_RE = re.compile(r"([初一二三四五六七八九十廿卅]{1,3}日)")
_SEQ_TIME_CUES = ("初", "稍后", "再改", "以后", "之前", "以前")


def _same_taboo_stem(n1: str, n2: str) -> bool:
    if not (_TABOO_OFFICE_PREFIX_RE.match(n1) and _TABOO_OFFICE_PREFIX_RE.match(n2)):
        return False
    s1 = _TABOO_OFFICE_PREFIX_RE.sub("", n1)
    s2 = _TABOO_OFFICE_PREFIX_RE.sub("", n2)
    return len(s1) >= 2 and s1 == s2


def _same_office_stem(n1: str, n2: str) -> bool:
    s1 = _SAME_INST_OFFICE_PREFIX_RE.sub("", n1)
    s2 = _SAME_INST_OFFICE_PREFIX_RE.sub("", n2)
    return len(s1) >= 2 and s1 == s2


def _is_name_variant_pair(a: str, b: str) -> bool:
    if _same_taboo_stem(a, b):
        return True
    if len(a) >= 2 and len(b) >= 2 and (a.endswith(b) or b.endswith(a)):
        return True
    if "宗子" in a and "宗子" in b and "博士" in a and "博士" in b:
        return True
    return False


def _shares_core_bigram(a: str, b: str) -> bool:
    ca = re.sub(r"(公事|官|使)$", "", a)
    cb = re.sub(r"(公事|官|使)$", "", b)
    if len(ca) < 2 or len(cb) < 2:
        return False
    bg = {ca[i:i + 2] for i in range(len(ca) - 1)}
    return any(cb[i:i + 2] in bg for i in range(len(cb) - 1))


def _same_reform_date(
    d1: tuple[int, Any, Any, str] | None,
    d2: tuple[int, Any, Any, str] | None,
) -> bool:
    if d1 is None or d2 is None:
        return False
    y1, m1, day1, raw1 = d1
    y2, m2, day2, raw2 = d2
    if y1 != y2:
        return False
    if raw1 != raw2 and (
        any(c in raw1 for c in _SEQ_TIME_CUES) or any(c in raw2 for c in _SEQ_TIME_CUES)
    ):
        return False
    if m1 is not None and m2 is not None:
        if m1 != m2:
            return False
        if day1 is not None and day2 is not None and day1 != day2:
            return False
        return True
    return raw1 == raw2


def recompute_canonical_entities(conn: sqlite3.Connection) -> int:
    """结合 P2b 回填后的全库改名/改称边，重算 Entities.canonical_entity_id 并查集。

    核心规则：
    1. 出入度去噪：排除 `职掌·移交`、`改为兼领`、`非变化` 等非主体演变边后再判定 1:1 改名；
       同时放行南宋避讳冠词同词干 1→N 官职改称（如 `勾当御药院 → 干办/主管御药院`）。
    2. 复合标签兼容与阶官隔离：
       - 允许机构 `改名、机构职事移交与共掌` 等无分合/改置的 1:1 改名（如 `御药院 ↔ 内药局`）；
       - 允许非寄禄官 1:1 `官职改称、官职品级与性质类别变更` 与同机构词干 `官职职事移交与共掌`；
       - 严格隔离职事/差遣官与纯寄禄阶官换阶（如 `给事中` vs `通议大夫`、`吏部尚书` vs `金紫光禄大夫`）、
         勋爵降封与总称阶组（如 `翰林医官局大夫七阶`），但放行因母机构改名连带的同尾官名（如 `司天监X → 太史局X`）。
    3. 断桥防串并（通用图结构检测）：
       - 拦截纯寄禄阶官同日「名号递补」（如政和六年 `假承务郎→登仕郎→修职郎`、政和二年内侍借用武阶名 `西头供奉官→左侍禁→忠训郎`）；
       - 拦截跨时间点同日多目标/多来源非变体碰撞（如 `左、右备征 → 教骏营 / 云骑军`）；
       - 拦截跨朝代无回环的同名复用桥节点（如 `E3207 左藏南库`、`E692 端明殿学士`），并为未标注的跨期同名桥自动补记 `identity_note`。
    """
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    tp_cols = {r[1] for r in conn.execute("PRAGMA table_info(Timepoints)")}
    ent_cols = {r[1] for r in conn.execute("PRAGMA table_info(Entities)")}
    has_oc = "attr_officer_class" in tp_cols
    has_id_note = "identity_note" in ent_cols

    ent_earliest: dict[int, tuple[int, int]] = {}
    tp_nt: dict[int, tuple[str, int | None, Any, Any]] = {}
    if "NormalizedTimes" in tables:
        nt_cols = {r[1] for r in conn.execute("PRAGMA table_info(NormalizedTimes)")}
        for eid, min_y in conn.execute("""
            SELECT t.entity_id, MIN(COALESCE(nt.year_start, 9999))
            FROM Timepoints t LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            GROUP BY t.entity_id
        """):
            ent_earliest[eid] = (min_y, eid)
        if "month" in nt_cols and "day" in nt_cols:
            for tid, ttype, ys, mo, dy in conn.execute(
                "SELECT timepoint_id, time_type, year_start, month, day FROM NormalizedTimes"
            ):
                tp_nt[tid] = (ttype or "", ys, mo, dy)
        else:
            for tid, ttype, ys in conn.execute(
                "SELECT timepoint_id, time_type, year_start FROM NormalizedTimes"
            ):
                tp_nt[tid] = (ttype or "", ys, None, None)

    tp_meta: dict[int, tuple[str, str, str]] = {}
    for tid, tm, ev, et in conn.execute("SELECT id, time, event, event_type FROM Timepoints"):
        tp_meta[tid] = (tm or "", ev or "", et or "")

    ent_ocs: dict[int, set[str]] = defaultdict(set)
    if has_oc:
        for eid, oc in conn.execute("""
            SELECT DISTINCT entity_id, attr_officer_class
            FROM Timepoints
            WHERE attr_officer_class IS NOT NULL AND attr_officer_class != ''
        """):
            ent_ocs[eid].add(oc)

    def is_pure_jilu(eid: int) -> bool:
        return ent_ocs.get(eid, set()) == {"jilu"}

    def is_functional_office(eid: int) -> bool:
        return bool(ent_ocs.get(eid, set()) & {"zhishi", "chaiqian", "clerk"})

    def tp_exact_ymd(tid: int) -> tuple[int, Any, Any, str] | None:
        nt = tp_nt.get(tid)
        if not nt or nt[0] != "exact" or nt[1] is None:
            return None
        raw = tp_meta.get(tid, ("", "", ""))[0]
        mo, dy = nt[2], nt[3]
        if mo is None:
            m = _MONTH_ZH_RE.search(raw)
            mo = m.group(1) if m else None
        if dy is None:
            d = _DAY_ZH_RE.search(raw)
            dy = d.group(1) if d else None
        return (nt[1], mo, dy, raw)

    # 统计去噪后的前后演变出入度 + 全演变邻接表（用于回环判断）
    all_evol_adj: dict[int, set[int]] = defaultdict(set)
    tp_out: dict[int, set[int]] = defaultdict(set)
    tp_in: dict[int, set[int]] = defaultdict(set)
    for stp, otp, se, oe, rs, ct in conn.execute("""
        SELECT r.subject_id, r.object_id, t1.entity_id, t2.entity_id, r.relation_subtype, r.change_type
        FROM Relationships r
        JOIN Timepoints t1 ON r.subject_id = t1.id
        JOIN Timepoints t2 ON r.object_id = t2.id
        WHERE r.relation_type = '前后演变' AND t1.entity_id != t2.entity_id
    """):
        all_evol_adj[se].add(oe)
        if (rs or "") == "职掌·移交" or (ct or "").strip() in _NON_IDENTITY_EVOL_CT:
            continue
        tp_out[stp].add(oe)
        tp_in[otp].add(se)

    def can_return_all(start: int, target: int) -> bool:
        vis = {start}
        stack = [start]
        while stack:
            cur = stack.pop()
            if cur == target:
                return True
            for nxt in all_evol_adj[cur]:
                if nxt not in vis:
                    vis.add(nxt)
                    stack.append(nxt)
        return False

    oc_select = "t1.attr_officer_class, t2.attr_officer_class" if has_oc else "NULL, NULL"
    raw_rows = list(conn.execute(f"""
        SELECT r.id, r.subject_id, r.object_id, r.relation_subtype, r.change_type,
               e1.id, e1.title, e1.type, e2.id, e2.title, {oc_select}
        FROM Relationships r
        JOIN Timepoints t1 ON r.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
        JOIN Timepoints t2 ON r.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
        WHERE r.relation_type = '前后演变'
          AND e1.type = e2.type AND e1.id != e2.id
          AND (r.relation_subtype = '演变·改称' OR r.change_type IN ('改名', '机构改名', '官职改称'))
    """))

    # 先收集 1:1 机构改名名对，用于识别母机构改名连带的同尾官名（如 司天监X → 太史局X）
    inst_rename_title_pairs: set[tuple[str, str]] = set()
    for _rid, stp, otp, _rs, ct, _id1, n1, ty, _id2, n2, _oc1, _oc2 in raw_rows:
        if ty != "机构":
            continue
        tokens = [t.strip() for t in (ct or "").split("、") if t.strip()]
        if any(t in ("改名", "机构改名") for t in tokens) and not any(t in _INST_NON_RENAME_TOKENS for t in tokens):
            if len(tp_out[stp]) == 1 and len(tp_in[otp]) == 1:
                inst_rename_title_pairs.add((n1, n2))
                inst_rename_title_pairs.add((n2, n1))

    def is_inst_prefix_office_rename(n1: str, n2: str) -> bool:
        for p1, p2 in inst_rename_title_pairs:
            if len(p1) >= 2 and len(p2) >= 2 and n1.startswith(p1) and n2.startswith(p2):
                s1, s2 = n1[len(p1):], n2[len(p2):]
                if s1 and s1 == s2:
                    return True
        return False

    cand_edges: list[dict[str, Any]] = []
    for rid, stp, otp, rs, ct, id1, n1, ty, id2, n2, oc1, oc2 in raw_rows:
        ct_s = (ct or "").strip()
        rs_s = (rs or "").strip()
        if rs_s and rs_s != "演变·改称":
            continue
        out_d, in_d = len(tp_out[stp]), len(tp_in[otp])
        deg_ok = (out_d == 1 and in_d == 1)
        if not deg_ok:
            if ty == "官职" and ct_s == "官职改称" and out_d >= 2 and in_d == 1 and _same_taboo_stem(n1, n2):
                deg_ok = True
        if not deg_ok:
            continue

        tokens = [t.strip() for t in ct_s.split("、") if t.strip()]
        if ty == "机构":
            if not any(t in ("改名", "机构改名") for t in tokens):
                continue
            if any(t in _INST_NON_RENAME_TOKENS for t in tokens):
                continue
        else:
            if "官职改称" not in tokens:
                continue
            if any(t in _OFF_NON_RENAME_TOKENS for t in tokens):
                continue
            if "官职职事移交与共掌" in tokens and not _same_office_stem(n1, n2):
                continue
            if _AGGREGATE_RANK_GROUP_RE.search(n1) or _AGGREGATE_RANK_GROUP_RE.search(n2):
                continue
            if oc1 == "xunjue" or oc2 == "xunjue":
                continue
            if not is_inst_prefix_office_rename(n1, n2):
                if "官职品级与性质类别变更" in tokens and (oc1 == "jilu" or oc2 == "jilu"):
                    continue
                if (is_functional_office(id1) and is_pure_jilu(id2)) or (is_pure_jilu(id1) and is_functional_office(id2)):
                    continue
            nt1, nt2 = tp_nt.get(stp), tp_nt.get(otp)
            tm2, ev2, et2 = tp_meta.get(otp, ("", "", ""))
            if (
                nt1 and nt1[0] == "exact"
                and nt2 and nt2[0] != "exact"
                and "未载具体年月" in tm2
                and et2 == "record"
                and not _RENAME_EVENT_CUE_RE.search(ev2)
                and not _shares_core_bigram(n1, n2)
            ):
                continue

        cand_edges.append({
            "rid": rid, "id1": id1, "id2": id2, "n1": n1, "n2": n2,
            "ty": ty, "ymd": tp_exact_ymd(otp),
        })

    # 图结构断桥检测：名号递补 / 同日多出多入 / 跨期同名复用
    out_edges: dict[int, list[dict[str, Any]]] = defaultdict(list)
    in_edges: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for e in cand_edges:
        out_edges[e["id1"]].append(e)
        in_edges[e["id2"]].append(e)

    blocked_pairs: set[frozenset[int]] = set()
    cross_era_notes: dict[int, list[str]] = defaultdict(list)

    for x in set(list(out_edges.keys()) + list(in_edges.keys())):
        outs = out_edges[x]
        ins = in_edges[x]
        # (a) 纯寄禄阶官同日名号递补（无回环）
        if is_pure_jilu(x):
            for ei in ins:
                for eo in outs:
                    if ei["id1"] == eo["id2"] or can_return_all(eo["id2"], x):
                        continue
                    if _same_reform_date(ei["ymd"], eo["ymd"]):
                        e1_has_other_out = any(
                            o["id2"] != x and _same_reform_date(o["ymd"], ei["ymd"])
                            for o in out_edges[ei["id1"]]
                        )
                        if e1_has_other_out:
                            blocked_pairs.add(frozenset((ei["id1"], x)))
                        else:
                            blocked_pairs.add(frozenset((ei["id1"], x)))
                            blocked_pairs.add(frozenset((x, eo["id2"])))
        # (b) 跨 TP 同日多目标非变体改名碰撞
        for i in range(len(outs)):
            for j in range(i + 1, len(outs)):
                e1, e2 = outs[i], outs[j]
                if e1["id2"] == e2["id2"]:
                    continue
                if _same_reform_date(e1["ymd"], e2["ymd"]) and not _is_name_variant_pair(e1["n2"], e2["n2"]):
                    t1_mc = any(
                        o["id2"] != x and _same_reform_date(o["ymd"], e1["ymd"]) and not can_return_all(o["id2"], e1["id2"])
                        for o in out_edges[e1["id2"]]
                    )
                    t2_mc = any(
                        o["id2"] != x and _same_reform_date(o["ymd"], e2["ymd"]) and not can_return_all(o["id2"], e2["id2"])
                        for o in out_edges[e2["id2"]]
                    )
                    if t1_mc and not t2_mc:
                        blocked_pairs.add(frozenset((x, e1["id2"])))
                    elif t2_mc and not t1_mc:
                        blocked_pairs.add(frozenset((x, e2["id2"])))
                    else:
                        blocked_pairs.add(frozenset((x, e1["id2"])))
                        blocked_pairs.add(frozenset((x, e2["id2"])))
        # (c) 跨 TP 同日多来源非变体改名碰撞
        for i in range(len(ins)):
            for j in range(i + 1, len(ins)):
                e1, e2 = ins[i], ins[j]
                if e1["id1"] == e2["id1"]:
                    continue
                if _same_reform_date(e1["ymd"], e2["ymd"]) and not _is_name_variant_pair(e1["n1"], e2["n1"]):
                    blocked_pairs.add(frozenset((e1["id1"], x)))
                    blocked_pairs.add(frozenset((e2["id1"], x)))
        # (d) 跨期同名复用桥节点（早年已无回环改走，后期另名迁入或分叉改出）
        for eo in outs:
            if eo["ymd"] is None or can_return_all(eo["id2"], x):
                continue
            y_out = eo["ymd"][0]
            for ei in ins:
                if ei["id1"] != eo["id2"] and ei["ymd"] is not None and ei["ymd"][0] > y_out + 1:
                    blocked_pairs.add(frozenset((x, eo["id2"])))
                    if not can_return_all(x, ei["id1"]):
                        blocked_pairs.add(frozenset((ei["id1"], x)))
                    cross_era_notes[x].append(f"{y_out}改称{eo['n2']}，{ei['ymd'][0]}另由{ei['n1']}改称复用")
            for eo2 in outs:
                if eo2["id2"] != eo["id2"] and eo2["ymd"] is not None and eo2["ymd"][0] > y_out + 1:
                    if not _is_name_variant_pair(eo["n2"], eo2["n2"]):
                        blocked_pairs.add(frozenset((x, eo["id2"])))
                        if not can_return_all(eo2["id2"], x):
                            blocked_pairs.add(frozenset((x, eo2["id2"])))
                        cross_era_notes[x].append(f"{y_out}改称{eo['n2']}，{eo2['ymd'][0]}另改称{eo2['n2']}")

    parent_uf: dict[int, int] = {}

    def uf_find(a: int) -> int:
        while parent_uf.get(a, a) != a:
            parent_uf[a] = parent_uf.get(parent_uf[a], parent_uf[a])
            a = parent_uf[a]
        return a

    def uf_union(a: int, b: int) -> None:
        ra, rb = uf_find(a), uf_find(b)
        if ra == rb:
            return
        if ent_earliest.get(ra, (9999, ra)) <= ent_earliest.get(rb, (9999, rb)):
            parent_uf[rb] = ra
        else:
            parent_uf[ra] = rb

    for e in cand_edges:
        if frozenset((e["id1"], e["id2"])) in blocked_pairs:
            continue
        uf_union(e["id1"], e["id2"])

    links = 0
    for (eid,) in conn.execute("SELECT id FROM Entities"):
        root = uf_find(eid)
        conn.execute("UPDATE Entities SET canonical_entity_id=? WHERE id=?", (root, eid))
        if root != eid:
            links += 1

    if has_id_note and cross_era_notes:
        for eid, reasons in cross_era_notes.items():
            cur = conn.execute("SELECT identity_note FROM Entities WHERE id=?", (eid,)).fetchone()
            if cur and not (cur[0] or "").strip():
                dedup = "；".join(dict.fromkeys(reasons))
                note = f"跨期同名异体（不可传递误并）：{dedup}"
                conn.execute("UPDATE Entities SET identity_note=? WHERE id=?", (note, eid))
    return links


def verify_upgraded_db(conn: sqlite3.Connection) -> dict[str, Any]:
    """执行全库结构完整性、外键、非法边与分类词表合规性验收。"""
    integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
    fk_violations = [tuple(r) for r in conn.execute("PRAGMA foreign_key_check")]
    rem_invalid_staff = conn.execute("""
        SELECT COUNT(*) FROM Relationships r
        JOIN Timepoints t1 ON r.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
        JOIN Timepoints t2 ON r.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
        WHERE r.relation_type = '编制隶属' AND NOT (e1.type = '机构' AND e2.type = '官职')
    """).fetchone()[0]
    orphan_tps = conn.execute(
        "SELECT COUNT(*) FROM Timepoints t LEFT JOIN Entities e ON t.entity_id = e.id WHERE e.id IS NULL"
    ).fetchone()[0]
    orphan_rels = conn.execute(
        """SELECT COUNT(*) FROM Relationships r
           LEFT JOIN Timepoints t1 ON r.subject_id = t1.id
           LEFT JOIN Timepoints t2 ON r.object_id = t2.id
           WHERE t1.id IS NULL OR t2.id IS NULL"""
    ).fetchone()[0]

    # 校验所有非空 change_group / change_review_status 均符合 revision_store 约束
    invalid_groups = 0
    invalid_statuses = 0
    for tbl in ("Timepoints", "Relationships"):
        for grp, st in conn.execute(f"SELECT change_group, change_review_status FROM {tbl}"):
            if grp:
                for tok in CT.split_change_tokens(grp):
                    if tok not in CT.ALLOWED_CHANGE_GROUPS:
                        invalid_groups += 1
            if st and st not in CT.REVIEW_STATUSES:
                invalid_statuses += 1

    counts = {
        tbl: conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
        for tbl in ("Entities", "Timepoints", "Relationships", "Citations",
                    "Duties", "DutyAssignments", "DutyEvolutions", "AtomicOperations", "DataConflicts")
    }
    report = {
        "integrity_check": integrity,
        "foreign_key_violations": len(fk_violations),
        "remaining_invalid_staff_edges": rem_invalid_staff,
        "orphan_timepoints": orphan_tps,
        "orphan_relationships": orphan_rels,
        "invalid_change_groups": invalid_groups,
        "invalid_review_statuses": invalid_statuses,
        "table_counts": counts,
    }
    if (
        integrity != ["ok"]
        or fk_violations
        or rem_invalid_staff != 0
        or orphan_tps != 0
        or orphan_rels != 0
        or invalid_groups != 0
        or invalid_statuses != 0
    ):
        raise RuntimeError(f"P4 升级后完整性校验失败：{json.dumps(report, ensure_ascii=False)}")
    return report


def run_formal_upgrade(
    work_db: Path,
    *,
    atomic_db: Path | None = None,
    duty_db: Path | None = None,
    create_backup: bool = False,
    backup_dir: Path | None = None,
) -> dict[str, Any]:
    """在指定目标库上执行完整 P1 → P2 → P3 → 规范实体重算 → 完整性验证流水线。"""
    now = datetime.now().isoformat(timespec="seconds")
    backup_path = M1.create_online_backup(work_db, backup_dir=backup_dir) if create_backup else None

    p1_summary = M1.migrate_database(work_db, create_backup=False)
    p2_summary: dict[str, Any] = {}
    p3_summary: dict[str, Any] = {}

    with closing(sqlite3.connect(work_db)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        with conn:
            if atomic_db is not None:
                p2_summary = apply_atomic_judgments(conn, atomic_db, now=now)
            if duty_db is not None:
                p3_summary = apply_duty_layer(conn, duty_db, now=now)
            dedup_summary = DR.deduplicate_relationships(conn)
            canon_links = recompute_canonical_entities(conn)
        verification = verify_upgraded_db(conn)

    return {
        "work_db": str(work_db),
        "backup_path": str(backup_path) if backup_path else None,
        "p1_schema": p1_summary,
        "p2_atomic_backfill": p2_summary,
        "p3_duty_import": p3_summary,
        "deduplicated_relationships": dedup_summary,
        "canonical_entity_links_after_p2b": canon_links,
        "verification": verification,
    }


def clone_online_copy(source_db: Path, out_db: Path) -> Path:
    """通过 SQLite 在线备份接口克隆一致性工作副本，不触碰源库。"""
    src_res = source_db.resolve()
    out_res = out_db.resolve()
    if src_res == out_res or out_res == CANONICAL_FORMAL_DB:
        raise ValueError(f"安全拦截：预演输出路径 {out_res} 不能与源库或正式主库重合")
    out_res.parent.mkdir(parents=True, exist_ok=True)
    if out_res.exists():
        out_res.unlink()
    for suf in ("-wal", "-shm"):
        side = Path(str(out_res) + suf)
        if side.exists():
            side.unlink()
    with closing(sqlite3.connect(f"file:{src_res}?mode=ro", uri=True)) as src:
        with closing(sqlite3.connect(out_res)) as dst:
            src.backup(dst)
    return out_res


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="P4 形式化建模统一升级与回填脚本（默认在线克隆副本预演）")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--out-db", type=Path, help="预演模式：从 --source-db 在线备份到此独立副本后执行升级")
    mode.add_argument("--in-place", action="store_true", help="原地模式：直接升级 --target-db（强制先做在线备份）")
    ap.add_argument("--source-db", type=Path, default=CANONICAL_FORMAL_DB, help="预演模式的只读源库路径")
    ap.add_argument("--target-db", type=Path, help="原地模式的目标库路径")
    ap.add_argument("--atomic-db", type=Path, help="P0/P2a/P2b 旁路判定库（如 output/atomic_change_judgments_6sol.db）")
    ap.add_argument("--duty-db", type=Path, help="P3 职事层旁路库（如 output/duty_layer_full_6sol.db）")
    ap.add_argument("--backup-dir", type=Path, help="原地模式备份存放目录")
    ap.add_argument("--no-backup", action="store_true", help="仅限测试临时库跳过备份（禁止对正式主库生效）")
    args = ap.parse_args(argv)

    if args.atomic_db and not args.atomic_db.exists():
        raise FileNotFoundError(f"旁路判定库不存在：{args.atomic_db}")
    if args.duty_db and not args.duty_db.exists():
        raise FileNotFoundError(f"职事层旁路库不存在：{args.duty_db}")

    if args.out_db is not None:
        if not args.source_db.exists():
            raise FileNotFoundError(f"只读源库不存在：{args.source_db}")
        work_db = clone_online_copy(args.source_db, args.out_db)
        res = run_formal_upgrade(work_db, atomic_db=args.atomic_db, duty_db=args.duty_db, create_backup=False)
    else:
        if args.target_db is None or not args.target_db.exists():
            raise FileNotFoundError(f"原地目标库不存在：{args.target_db}")
        target_res = args.target_db.resolve()
        if args.no_backup and target_res == CANONICAL_FORMAL_DB:
            raise ValueError("安全拦截：严禁对正式主库使用 --no-backup")
        res = run_formal_upgrade(
            target_res,
            atomic_db=args.atomic_db,
            duty_db=args.duty_db,
            create_backup=not args.no_backup,
            backup_dir=args.backup_dir,
        )

    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
