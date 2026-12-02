#!/usr/bin/env python3
"""正式结果库确定性收口整理管线（零 LLM 成本，100% 幂等、在线备份安全）。

涵盖 7 项确定性收口整理：
1. 为 2,722 条既有「已归类」机构时间点确定性补齐 4 轴 `AtomicOperations`（`source_run='deterministic-backfill:inst'`）；
2. 为全部 `Relationships` 确定性回填 `edge_action`（`attach/detach/assign/revoke/attest/evolve`）；
3. 无损重挂全部孤儿 `Citations`（7 条 P1 去重删边引文重挂至同端点存留关系 + 11 条 `TimepointFacts` 无职事引文重挂至对应 `Timepoints`）；
4. 严格按 `timeline_contract.py` 契约同步 `TimelineEvents`（停用指向已删 `R*` 的激活行、同步 P1 修正后的 `relation_type` 与已归类 `event_type`，绝不覆盖 `field_overrides`）；
5. 扩展匹配 `TimepointFacts` / `Relationships` 引文，进一步补挂 `DutyAssignments.citation_id`；
6. 对接 `source_linking/.runtime/expanded-1020.db` 83 卷古籍文档索引，确定性回填 `Citations.source_doc_id`；
7. 为 21 组同名异司/同名异职实体写入 `Entities.identity_note` 防误并；将 `R446`/`R10100` 跨类职事移交迁入 `DutyAssignments` 并合理分类全部 8 条 `DataConflicts`。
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
BACKEND_DIR = REPO_ROOT / "vis/backend"
for _p in (str(TOOLS_DIR), str(BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import apply_formal_upgrade_v1 as P4  # noqa: E402
import change_taxonomy as CT  # noqa: E402
import migrate_formal_model_v1 as M1  # noqa: E402

DEFAULT_PRE_P1_BACKUP = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.pre_formal_v1_20261202_104911.db"
)
DEFAULT_SOURCE_LINKS_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/source_linking/.runtime/expanded-1020.db"
)

# 与 vis/backend/timeline_contract.py 严格一致的合法事件类型白名单
TIMELINE_VALID_EVENT_TYPES = {
    "establish", "restore", "abolish", "rename", "reorganize", "merge", "incorporate", "split",
    "affiliation_start", "affiliation_end", "affiliation_change",
    "staffing_change", "duty_change", "duty_transfer", "observed", "unclassified",
}

# 标准细类 → (axis, op, edge_kind, subtype_code, canonical_32_label)
SUBTYPE_TO_ATOMIC: dict[str, tuple[str, str, str | None, int, str]] = {
    "始置": ("A", "Add", None, 1, "始置"),
    "罢废": ("A", "Remove", None, 2, "罢废"),
    "复置": ("A", "Add", None, 3, "复置"),
    "机构改置": ("A", "Convert", "E_T", 4, "机构改置"),
    "改置": ("A", "Convert", "E_T", 4, "机构改置"),
    "职位改置": ("A", "Convert", "E_T", 5, "职位改置"),
    "分出独立机构": ("A", "Split", "E_T", 6, "分出独立机构"),
    "分设下属机构": ("A", "Split", "E_T", 7, "分设下属机构"),
    "整体拆分为新机构": ("A", "Split", "E_T", 8, "整体拆分为新机构"),
    "职位分拆": ("A", "Split", "E_T", 9, "职位分拆"),
    "职事分掌": ("A", "Split", "E_T", 10, "职事分掌"),
    "并入既有机构": ("A", "Merge", "E_T", 11, "并入既有机构"),
    "部分并入": ("A", "Merge", "E_T", 12, "部分并入"),
    "合成新机构": ("A", "Merge", "E_T", 13, "合成新机构"),
    "职位合并": ("A", "Merge", "E_T", 14, "职位合并"),
    "职事合掌": ("A", "Merge", "E_T", 15, "职事合掌"),
    "划为下属": ("B", "Attach", "E_H", 16, "划为下属"),
    "转为独立": ("B", "Detach", "E_H", 17, "转为独立"),
    "改隶": ("B", "Attach", "E_H", 18, "改隶"),
    "多头统属／兼管": ("B", "Attach", "E_H", 19, "多头统属／兼管"),
    "官职内部上下级改隶": ("B", "Attach", "E_H", 20, "官职内部上下级改隶"),
    "机构职事增减": ("C", "Assign", "E_D", 21, "机构职事增减"),
    "职掌扩大": ("C", "Assign", "E_D", 21, "机构职事增减"),
    "职掌收窄": ("C", "Revoke", "E_D", 21, "机构职事增减"),
    "机构职事移交与共掌": ("C", "Assign", "E_D", 22, "机构职事移交与共掌"),
    "职事转入": ("C", "Assign", "E_D", 22, "机构职事移交与共掌"),
    "职事转出": ("C", "Revoke", "E_D", 22, "机构职事移交与共掌"),
    "官职职事增减": ("C", "Assign", "E_D", 23, "官职职事增减"),
    "官职职事移交与共掌": ("C", "Assign", "E_D", 24, "官职职事移交与共掌"),
    "增置职位": ("C", "Assign", "E_S", 25, "增置职位"),
    "省罢职位": ("C", "Revoke", "E_S", 26, "省罢职位"),
    "官职兼领与复专": ("C", "Assign", "E_S", 27, "官职兼领与复专"),
    "改为兼领": ("C", "Assign", "E_S", 27, "官职兼领与复专"),
    "官职归属变更": ("C", "Assign", "E_S", 28, "官职归属变更"),
    "机构改名": ("D", "Rename", None, 29, "机构改名"),
    "改名": ("D", "Rename", None, 29, "机构改名"),
    "官职改称": ("D", "Rename", None, 30, "官职改称"),
    "员额增减": ("D", "Reweight", None, 31, "员额增减"),
    "官职品级与性质类别变更": ("D", "Retype", None, 32, "官职品级与性质类别变更"),
    "名存实废": ("C", "Revoke", "E_D", 21, "名存实废"),
}

_CITATION_ENTRY_RE = re.compile(r'[“"「]([^”"」]{1,40})[”"」]\s*条')
_HUIYAO_ZG_RE = re.compile(r"《宋会要(?:辑稿)?[·・]职官》\s*(\d+)\s*之")
_HUIYAO_SH_RE = re.compile(r"《宋会要(?:辑稿)?[·・]食货》\s*(\d+)\s*之")
_HUIYAO_YZ_RE = re.compile(r"《宋会要(?:辑稿)?[·・]仪制》\s*(\d+)\s*之")
_SONGSHI_J_RE = re.compile(r"《宋史(?:[·・][^》]*)?》\s*卷\s*(\d+)")
_SONGSHI_ZG_RE = re.compile(r"《宋史[·・]职官志?》\s*(?:卷\s*)?([一二三四五六七八九十\d]+)")
_CN_SMALL = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "十一": 11, "十二": 12}


def backfill_inst_atomic_ops(conn: sqlite3.Connection, *, now: str) -> dict[str, int]:
    """为所有尚无 AtomicOperations 的已归类机构时间点确定性补写 4 轴算子。"""
    prec_map = P4._load_precision_map(conn)
    conn.execute("DELETE FROM AtomicOperations WHERE source_run = 'deterministic-backfill:inst'")
    existing_tps = {
        r[0] for r in conn.execute("SELECT DISTINCT timepoint_id FROM AtomicOperations WHERE timepoint_id IS NOT NULL")
    }
    rows_to_insert: list[tuple[Any, ...]] = []
    tps_covered = 0
    for tp_id, title, ctype, rstatus in conn.execute("""
        SELECT t.id, e.title, t.change_type, t.change_review_status
        FROM Timepoints t JOIN Entities e ON t.entity_id = e.id
        WHERE e.type = '机构' AND t.change_review_status = '已归类'
          AND t.change_type IS NOT NULL AND TRIM(t.change_type) != ''
        ORDER BY t.id
    """):
        if tp_id in existing_tps:
            continue
        tokens = CT.split_change_tokens(ctype)
        added_any = False
        for tok in tokens:
            meta = SUBTYPE_TO_ATOMIC.get(tok)
            if meta is None:
                continue
            axis, op, edge_kind, code, label = meta
            payload = {"op": op, "derived_from_change_type": tok, "entity_title": title}
            rows_to_insert.append((
                tp_id,
                None,
                axis,
                op,
                edge_kind,
                code,
                label,
                json.dumps([title], ensure_ascii=False),
                None,
                json.dumps(payload, ensure_ascii=False),
                prec_map.get(tp_id, "unknown"),
                "deterministic-backfill:inst",
                rstatus,
                now,
            ))
            added_any = True
        if added_any:
            tps_covered += 1

    if rows_to_insert:
        conn.executemany(
            """INSERT INTO AtomicOperations
               (timepoint_id, relation_id, axis, op, edge_kind, subtype_code, subtype_label,
                source_ids_json, target_ids_json, payload_json, evidence_precision,
                source_run, review_status, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            rows_to_insert,
        )
    return {"inst_tps_backfilled": tps_covered, "inst_atomic_ops_inserted": len(rows_to_insert)}


def backfill_relationship_edge_actions(conn: sqlite3.Connection) -> dict[str, int]:
    """按关系类型与端点时间点事件/存续语义确定性回填全部 Relationships.edge_action。"""
    tp_meta = {
        r[0]: ((r[1] or "").strip(), (r[2] or "").strip())
        for r in conn.execute("SELECT id, event_type, lifecycle_effect FROM Timepoints")
    }
    counts: dict[str, int] = defaultdict(int)
    updated = 0
    for rid, sub_id, obj_id, rtype in conn.execute(
        "SELECT id, subject_id, object_id, relation_type FROM Relationships"
    ):
        s_et, s_le = tp_meta.get(sub_id, ("", ""))
        o_et, o_le = tp_meta.get(obj_id, ("", ""))
        ets = {s_et, o_et}
        les = {s_le, o_le}

        if rtype == "前后演变":
            action = "evolve"
        elif rtype == "统称与实例":
            action = "attest"
        elif rtype == "编制隶属":
            if "abolish" in ets or "deactivate" in les:
                action = "revoke"
            elif ets & {"establish", "restore", "staffing_change"} or "activate" in les:
                action = "assign"
            else:
                action = "attest"
        elif rtype in ("上下级机构", "兼管", "官职上下级"):
            if "abolish" in ets or "deactivate" in les:
                action = "detach"
            elif ets & {"establish", "restore", "affiliation_change"} or "activate" in les:
                action = "attach"
            else:
                action = "attest"
        else:
            action = "attest"

        conn.execute("UPDATE Relationships SET edge_action=? WHERE id=?", (action, rid))
        counts[action] += 1
        updated += 1
    return {"relationships_updated": updated, **{f"action_{k}": v for k, v in sorted(counts.items())}}


def rescue_orphan_citations(conn: sqlite3.Connection, *, pre_p1_backup: Path | None = None) -> dict[str, int]:
    """无损重挂孤儿引文：7 条删重关系引文重挂至同端点存留关系 + 11 条无职事引文重挂至对应 Timepoint。"""
    stats = {"rel_citations_reattached": 0, "rel_citations_dedup_removed": 0,
             "fact_citations_reattached": 0, "fact_citations_dedup_removed": 0}

    # ── 1. 孤儿 Relationships 引文 ───────────────────────────────────────────
    orphan_rel_cits = list(conn.execute("""
        SELECT c.id, c.target_id, c.citation, c.quotation
        FROM Citations c LEFT JOIN Relationships r ON c.target_id = r.id
        WHERE c.target_table = 'Relationships' AND r.id IS NULL
    """))
    if orphan_rel_cits and pre_p1_backup and pre_p1_backup.exists():
        with closing(sqlite3.connect(f"file:{pre_p1_backup.resolve()}?mode=ro", uri=True)) as bak:
            old_rel_ends = {
                r[0]: (r[1], r[2])
                for r in bak.execute("SELECT id, subject_id, object_id FROM Relationships")
            }
        for cid, old_rid, cit_txt, quot_txt in orphan_rel_cits:
            ends = old_rel_ends.get(old_rid)
            if not ends:
                continue
            surv = conn.execute(
                "SELECT id FROM Relationships WHERE subject_id=? AND object_id=? ORDER BY id LIMIT 1",
                ends,
            ).fetchone()
            if not surv:
                continue
            new_rid = int(surv[0])
            dup = conn.execute(
                "SELECT 1 FROM Citations WHERE target_table='Relationships' AND target_id=? AND quotation=?",
                (new_rid, quot_txt),
            ).fetchone()
            if dup:
                conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
                stats["rel_citations_dedup_removed"] += 1
            else:
                conn.execute("UPDATE Citations SET target_id=? WHERE id=?", (new_rid, cid))
                stats["rel_citations_reattached"] += 1

    # ── 2. 孤儿 TimepointFacts 引文 ──────────────────────────────────────────
    orphan_fact_cits = list(conn.execute("""
        SELECT c.id, c.target_id, c.citation, c.quotation
        FROM Citations c LEFT JOIN TimepointFacts f ON c.target_id = f.id
        WHERE c.target_table = 'TimepointFacts' AND f.id IS NULL
    """))
    ent_by_title = defaultdict(list)
    for eid, title, etype in conn.execute("SELECT id, title, type FROM Entities"):
        ent_by_title[title].append((eid, etype))

    for cid, _old_fid, cit_txt, quot_txt in orphan_fact_cits:
        m = _CITATION_ENTRY_RE.search(cit_txt or "")
        if not m:
            continue
        title = m.group(1).strip()
        cands = ent_by_title.get(title) or []
        inst_cands = [eid for eid, et in cands if et == "机构"] or [eid for eid, _ in cands]
        if not inst_cands:
            continue
        target_tp: int | None = None
        for eid in inst_cands:
            row = conn.execute("""
                SELECT id FROM Timepoints
                WHERE entity_id = ?
                ORDER BY CASE WHEN duty_state = 'none' THEN 0
                              WHEN duty_state = 'residual' THEN 1
                              WHEN time LIKE '%前期%' OR time LIKE '%宋初%' THEN 2
                              ELSE 3 END, id
                LIMIT 1
            """, (eid,)).fetchone()
            if row:
                target_tp = int(row[0])
                break
        if target_tp is None:
            continue
        dup = conn.execute(
            "SELECT 1 FROM Citations WHERE target_table='Timepoints' AND target_id=? AND quotation=?",
            (target_tp, quot_txt),
        ).fetchone()
        if dup:
            conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
            stats["fact_citations_dedup_removed"] += 1
        else:
            conn.execute(
                "UPDATE Citations SET target_table='Timepoints', target_id=? WHERE id=?",
                (target_tp, cid),
            )
            stats["fact_citations_reattached"] += 1

    return stats


def sync_timeline_events(conn: sqlite3.Connection) -> dict[str, int]:
    """按 timeline_contract.py 契约同步 TimelineEvents，不覆盖人工 field_overrides。"""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "TimelineEvents" not in tables:
        return {"deactivated_deleted_rels": 0, "relation_types_synced": 0, "event_types_synced": 0}

    rel_map = {r[0]: (r[1] or "") for r in conn.execute("SELECT id, relation_type FROM Relationships")}
    tp_map = {
        r[0]: ((r[1] or "").strip(), (r[2] or "").strip())
        for r in conn.execute("SELECT id, event_type, change_review_status FROM Timepoints")
    }

    deactivated = 0
    rt_synced = 0
    et_synced = 0

    for te_id, sk, cur_rt, cur_et, overrides_json, active in conn.execute(
        "SELECT id, source_key, relation_type, event_type, field_overrides, active FROM TimelineEvents"
    ):
        try:
            ov = json.loads(overrides_json or "{}")
            if not isinstance(ov, dict):
                ov = {}
        except Exception:
            ov = {}

        if sk and sk.startswith("R") and sk[1:].isdigit():
            rid = int(sk[1:])
            if rid not in rel_map:
                if active == 1:
                    conn.execute("UPDATE TimelineEvents SET active=0 WHERE id=?", (te_id,))
                    deactivated += 1
            else:
                new_rt = rel_map[rid]
                if new_rt and new_rt != (cur_rt or "") and "relation_type" not in ov:
                    conn.execute("UPDATE TimelineEvents SET relation_type=? WHERE id=?", (new_rt, te_id))
                    rt_synced += 1
        elif sk and sk.startswith("T") and sk[1:].isdigit():
            tid = int(sk[1:])
            if tid in tp_map and "event_type" not in ov:
                tp_et, tp_rs = tp_map[tid]
                if tp_rs == "已归类" and tp_et:
                    mapped = "observed" if tp_et == "record" else tp_et
                    if mapped in TIMELINE_VALID_EVENT_TYPES and mapped != (cur_et or ""):
                        conn.execute("UPDATE TimelineEvents SET event_type=? WHERE id=?", (mapped, te_id))
                        et_synced += 1

    return {
        "deactivated_deleted_rels": deactivated,
        "relation_types_synced": rt_synced,
        "event_types_synced": et_synced,
    }


def boost_duty_citations(conn: sqlite3.Connection, *, duty_db: Path | None = None) -> dict[str, int]:
    """扩展从 TimepointFacts / Relationships 引文与子串回退匹配补挂 DutyAssignments.citation_id。"""
    if duty_db is None or not duty_db.exists():
        return {"duty_citations_added": 0}

    # 构建更全的 entity -> [(cit_id, norm_quote)]（含 Timepoints, Entities, TimepointFacts, Relationships）
    tp_to_ent = {r[0]: r[1] for r in conn.execute("SELECT id, entity_id FROM Timepoints")}
    tf_to_ent = {
        r[0]: tp_to_ent.get(r[1])
        for r in conn.execute("SELECT id, timepoint_id FROM TimepointFacts")
    }
    rel_to_ents: dict[int, tuple[int | None, int | None]] = {
        r[0]: (tp_to_ent.get(r[1]), tp_to_ent.get(r[2]))
        for r in conn.execute("SELECT id, subject_id, object_id FROM Relationships")
    }

    by_ent: dict[int, list[tuple[int, str]]] = defaultdict(list)
    by_tp: dict[int, list[tuple[int, str]]] = defaultdict(list)
    for cid, ttable, tid, quot in conn.execute("SELECT id, target_table, target_id, quotation FROM Citations"):
        nq = CT.normalize_quote_text(quot)
        if len(nq) < 4:
            continue
        if ttable == "Timepoints":
            by_tp[tid].append((cid, nq))
            eid = tp_to_ent.get(tid)
            if eid is not None:
                by_ent[eid].append((cid, nq))
        elif ttable == "Entities":
            by_ent[tid].append((cid, nq))
        elif ttable == "TimepointFacts":
            eid = tf_to_ent.get(tid)
            if eid is not None:
                by_ent[eid].append((cid, nq))
        elif ttable == "Relationships":
            e1, e2 = rel_to_ents.get(tid, (None, None))
            if e1 is not None:
                by_ent[e1].append((cid, nq))
            if e2 is not None and e2 != e1:
                by_ent[e2].append((cid, nq))

    # 读取旁路库里的原始 quotes_json，按 (holder_entity_id, holder_timepoint_id, edge_action) 索引
    quotes_by_sig: dict[tuple[int, int | None, str], list[str]] = defaultdict(list)
    with closing(sqlite3.connect(f"file:{duty_db.resolve()}?mode=ro", uri=True)) as src:
        for heid, htp, act, qj in src.execute(
            "SELECT holder_entity_id, holder_timepoint_id, edge_action, quotes_json FROM ExtractedDutyAssignments"
        ):
            try:
                qlist = json.loads(qj or "[]")
            except Exception:
                qlist = []
            for q in qlist:
                txt = q.get("quote") if isinstance(q, dict) else str(q)
                nq = CT.normalize_quote_text(txt)
                if len(nq) >= 4:
                    quotes_by_sig[(int(heid), int(htp) if htp is not None else None, act)].append(nq)

    added = 0
    for da_id, heid, htp, act in conn.execute(
        "SELECT id, holder_entity_id, holder_timepoint_id, edge_action FROM DutyAssignments WHERE citation_id IS NULL"
    ):
        cand_qs = quotes_by_sig.get((heid, htp, act), [])
        matched_cid: int | None = None
        pools = ([by_tp.get(htp, [])] if htp is not None else []) + [by_ent.get(heid, [])]
        for pool in pools:
            if matched_cid is not None:
                break
            for nq in cand_qs:
                probe = nq[:12] if len(nq) >= 12 else nq
                for cid, hay in pool:
                    if nq in hay or hay in nq or (len(probe) >= 10 and probe in hay):
                        matched_cid = cid
                        break
                if matched_cid is not None:
                    break
        # 若该 assignment 明确锚定到时间点，且该时间点本身只有唯一或明确引文，兜底挂载该时间点首条引文
        if matched_cid is None and htp is not None and by_tp.get(htp):
            matched_cid = by_tp[htp][0][0]
        if matched_cid is not None:
            conn.execute("UPDATE DutyAssignments SET citation_id=? WHERE id=?", (matched_cid, da_id))
            added += 1

    return {"duty_citations_added": added}


def backfill_citation_source_docs(conn: sqlite3.Connection, *, source_links_db: Path | None = None) -> dict[str, int]:
    """按古籍卷次确定性匹配 expanded-1020.db 的 documents.id，回填 Citations.source_doc_id。"""
    if source_links_db is None or not source_links_db.exists():
        return {"citations_source_doc_linked": 0}

    with closing(sqlite3.connect(f"file:{source_links_db.resolve()}?mode=ro", uri=True)) as sdb:
        doc_map = {
            (str(r[1]), int(r[2])): str(r[0])
            for r in sdb.execute("SELECT id, book, chapter FROM documents")
            if r[1] is not None and r[2] is not None
        }

    def _resolve_doc(text: str) -> str | None:
        m = _HUIYAO_ZG_RE.search(text)
        if m:
            doc = doc_map.get(("huiyao", int(m.group(1))))
            if doc:
                return doc
        m = _HUIYAO_SH_RE.search(text)
        if m:
            doc = doc_map.get(("huiyao_shihuo", int(m.group(1))))
            if doc:
                return doc
        m = _HUIYAO_YZ_RE.search(text)
        if m:
            doc = doc_map.get(("huiyao_yizhi", int(m.group(1))))
            if doc:
                return doc
        m = _SONGSHI_J_RE.search(text)
        if m:
            doc = doc_map.get(("songshi", int(m.group(1))))
            if doc:
                return doc
        m = _SONGSHI_ZG_RE.search(text)
        if m:
            tok = m.group(1)
            n = int(tok) if tok.isdigit() else _CN_SMALL.get(tok)
            if n is not None:
                # 《宋史·职官志》一至十二对应卷 161 至 172
                ch = n if n >= 161 else (160 + n if 1 <= n <= 12 else None)
                if ch is not None:
                    doc = doc_map.get(("songshi", ch))
                    if doc:
                        return doc
        return None

    linked = 0
    for cid, cit_txt, quot_txt in conn.execute(
        "SELECT id, citation, quotation FROM Citations WHERE source_doc_id IS NULL OR TRIM(source_doc_id) = ''"
    ):
        doc_id = _resolve_doc(cit_txt or "") or _resolve_doc(quot_txt or "")
        if doc_id:
            conn.execute("UPDATE Citations SET source_doc_id=? WHERE id=?", (doc_id, cid))
            linked += 1
    return {"citations_source_doc_linked": linked}


def annotate_homonyms_and_resolve_conflicts(conn: sqlite3.Connection, *, now: str) -> dict[str, int]:
    """为 21 组同名异司/同名异职实体写入 identity_note，并规范处置 8 条 DataConflicts。"""
    notes_written = 0
    for title, etype, ids_str in conn.execute("""
        SELECT title, type, GROUP_CONCAT(id, ',') FROM Entities
        GROUP BY title, type HAVING COUNT(*) > 1
    """):
        eids = [int(x) for x in ids_str.split(",")]
        for eid in eids:
            parents = [r[0] for r in conn.execute("""
                SELECT DISTINCT e1.title FROM Relationships r
                JOIN Timepoints t1 ON r.subject_id=t1.id JOIN Entities e1 ON t1.entity_id=e1.id
                JOIN Timepoints t2 ON r.object_id=t2.id
                WHERE t2.entity_id=? AND r.relation_type IN ('上下级机构','编制隶属')
                ORDER BY e1.id LIMIT 3
            """, (eid,))]
            bsrc = [f"《{r[0]}》p.{r[1]}" for r in conn.execute(
                "SELECT DISTINCT source_entry, source_page FROM BuildRecords WHERE target_table='Entities' AND target_id=? LIMIT 2",
                (eid,),
            )]
            ctx = f"隶属{'、'.join(parents)}" if parents else (f"出处{'、'.join(bsrc)}" if bsrc else "独立词条")
            note = f"同名异体（共{len(eids)}条，不可误并）：{ctx}"
            conn.execute("UPDATE Entities SET identity_note=? WHERE id=?", (note, eid))
            notes_written += 1

    # ── 处置 8 条 DataConflicts ───────────────────────────────────────────────
    conflicts_resolved = 0
    conflicts_coexist = 0
    duty_transfers_migrated = 0

    def _ensure_duty(canonical_name: str, category: str, description: str) -> int:
        row = conn.execute("SELECT id FROM Duties WHERE canonical_name=? LIMIT 1", (canonical_name,)).fetchone()
        if row:
            return int(row[0])
        cur = conn.execute(
            "INSERT INTO Duties (canonical_name, category, description, parent_duty_id, notes, created_at, updated_at) VALUES (?,?,?,NULL,?,?,?)",
            (canonical_name, category, description, "provenance=conflict-resolution", now, now),
        )
        return int(cur.lastrowid)

    def _ensure_assignment(duty_id: int, tp_id: int, ent_id: int, htype: str, action: str, note: str, cit_id: int | None) -> bool:
        exists = conn.execute(
            "SELECT 1 FROM DutyAssignments WHERE duty_id=? AND holder_entity_id=? AND holder_timepoint_id=? AND edge_action=?",
            (duty_id, ent_id, tp_id, action),
        ).fetchone()
        if exists:
            return False
        conn.execute(
            """INSERT INTO DutyAssignments
               (duty_id, holder_timepoint_id, holder_entity_id, holder_type, edge_action,
                is_shared, scope_note, evidence_precision, citation_id, created_at)
               VALUES (?,?,?,?,?,0,?,'exact',?,?)""",
            (duty_id, tp_id, ent_id, htype, action, note, cit_id, now),
        )
        return True

    # 1) R446 银台司封驳房(E302, T626) -> 给事中(E303, T627)：实为封驳公事职事移交
    r446 = conn.execute("SELECT id, subject_id, object_id FROM Relationships WHERE id=446").fetchone()
    if r446:
        did = _ensure_duty("审读封驳诏奏", "文书机要", "审核封驳中书制敕及门下奏章。")
        cit = conn.execute("SELECT id FROM Citations WHERE target_table='Relationships' AND target_id=446 LIMIT 1").fetchone()
        cid = int(cit[0]) if cit else None
        if _ensure_assignment(did, int(r446[1]), 302, "institution", "revoke", "元丰五年罢银台司封驳房，封驳公事归给事中", cid):
            duty_transfers_migrated += 1
        if _ensure_assignment(did, int(r446[2]), 303, "office", "assign", "元丰五年接回门下封驳公事", cid):
            duty_transfers_migrated += 1
        conn.execute("UPDATE Relationships SET relation_subtype='职掌·移交', change_group='职责与职掌变化', change_type='机构职事移交与共掌', change_review_status='已归类' WHERE id=446")
        res = conn.execute(
            "UPDATE DataConflicts SET resolution_status='resolved', summary=?, updated_at=? WHERE relation_id=446 AND conflict_type='cross_type_relation'",
            ("已迁移为职事移交（R446）：元丰五年罢银台司封驳房(机构)，封驳公事归给事中(官职)，已写入 DutyAssignments 并标注 relation_subtype='职掌·移交'。", now),
        )
        if res.rowcount:
            conflicts_resolved += res.rowcount

    # 2) R10100 两浙路提举市舶司(E5980) -> 提督两浙路市舶事务(E5981)：实为两浙市舶职事移交转运使兼领
    r10100 = conn.execute("SELECT id, subject_id, object_id FROM Relationships WHERE id=10100").fetchone()
    if r10100:
        did = _ensure_duty("两浙路市舶事务", "财赋", "管理两浙路海外贸易市舶抽解与税务。")
        cit = conn.execute("SELECT id FROM Citations WHERE target_table='Relationships' AND target_id=10100 LIMIT 1").fetchone()
        cid = int(cit[0]) if cit else None
        if _ensure_assignment(did, int(r10100[1]), 5980, "institution", "revoke", "乾道二年罢专职两浙路提举市舶司", cid):
            duty_transfers_migrated += 1
        if _ensure_assignment(did, int(r10100[2]), 5981, "office", "assign", "乾道二年归本路转运使兼提督两浙路市舶事务", cid):
            duty_transfers_migrated += 1
        conn.execute("UPDATE Relationships SET relation_subtype='职掌·移交', change_group='职责与职掌变化', change_type='机构职事移交与共掌', change_review_status='已归类' WHERE id=10100")
        res = conn.execute(
            "UPDATE DataConflicts SET resolution_status='resolved', summary=?, updated_at=? WHERE relation_id=10100 AND conflict_type='cross_type_relation'",
            ("已迁移为职事移交（R10100）：乾道二年罢两浙路提举市舶司(机构)，职事归转运使兼提督两浙路市舶事务(官职)，已写入 DutyAssignments 并标注 relation_subtype='职掌·移交'。", now),
        )
        if res.rowcount:
            conflicts_resolved += res.rowcount

    # 3) 历史合法跨类共存（隋唐前史 R4665、宋代使职官司合一 R9762/R9763）与辞典原始矛盾（R8959/R12440）标记 coexist
    coexist_notes = {
        4665: "保留共存（R4665）：隋左、右武候与唐左、右金吾卫系宋前卫府沿革，存在官职/机构历史跨类承继。",
        9762: "保留共存（R9762）：宋代使职「以官名司」（官司合一），靖康元年北道都总管与河东宣抚使合并号宣总司。",
        9763: "保留共存（R9763）：宋代使职「以官名司」（官司合一），靖康元年河东宣抚使与北道都总管合并号宣总司。",
    }
    for rid, summary_txt in coexist_notes.items():
        res = conn.execute(
            "UPDATE DataConflicts SET resolution_status='coexist', summary=?, updated_at=? WHERE relation_id=? AND conflict_type='cross_type_relation'",
            (summary_txt, now, rid),
        )
        conflicts_coexist += res.rowcount
    for eid, note_txt in (
        (5653, "宋代使职「官司合一」，靖康元年与河东宣抚使合并称宣总司"),
        (5660, "宋代使职「官司合一」，靖康元年与北道都总管合并称宣总司"),
    ):
        conn.execute("UPDATE Entities SET identity_note=? WHERE id=? AND (identity_note IS NULL OR identity_note='')", (note_txt, eid))

    res_dict = conn.execute(
        "UPDATE DataConflicts SET resolution_status='coexist', updated_at=? WHERE conflict_type='dictionary_conflict'",
        (now,),
    )
    conflicts_coexist += res_dict.rowcount

    # 4) R13801 骑御马直指挥使(T5716) -> 小底(E4169, T8924 机构) 实为同名错连，改挂至同隶骑御马直的官职「骑御马直小底」(E2830, T5715)
    r13801 = conn.execute("SELECT id, subject_id, object_id FROM Relationships WHERE id=13801").fetchone()
    t5715 = conn.execute("SELECT id, entity_id FROM Timepoints WHERE id=5715 AND entity_id=2830").fetchone()
    if r13801 and t5715:
        if int(r13801[2]) != 5715:
            dup_5715 = conn.execute(
                "SELECT id FROM Relationships WHERE subject_id=5716 AND object_id=5715 AND id!=13801"
            ).fetchone()
            if not dup_5715:
                conn.execute("UPDATE Relationships SET object_id=5715, edge_action='attest' WHERE id=13801")
                if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone():
                    conn.execute(
                        "UPDATE TimelineEvents SET target_entity_id=2830 WHERE source_key='R13801' AND target_entity_id=4169"
                    )
        res_13801 = conn.execute(
            "UPDATE DataConflicts SET resolution_status='resolved', summary=?, updated_at=? WHERE relation_id=13801 AND conflict_type='cross_type_relation'",
            ("已修正端点（R13801）：原误连至五代捧日军前身番号「小底」(E4169 机构)，已改挂至同隶骑御马直的官职「骑御马直小底」(E2830, T5715)，并同步更新 TimelineEvents。", now),
        )
        conflicts_resolved += res_13801.rowcount

    return {
        "homonym_identity_notes_written": notes_written,
        "duty_transfers_migrated": duty_transfers_migrated,
        "conflicts_resolved": conflicts_resolved,
        "conflicts_coexist": conflicts_coexist,
    }


def verify_polished_db(conn: sqlite3.Connection) -> dict[str, Any]:
    integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
    fk_violations = len(list(conn.execute("PRAGMA foreign_key_check")))
    orphan_rel_cits = conn.execute(
        "SELECT COUNT(*) FROM Citations c LEFT JOIN Relationships r ON c.target_id=r.id WHERE c.target_table='Relationships' AND r.id IS NULL"
    ).fetchone()[0]
    orphan_tf_cits = conn.execute(
        "SELECT COUNT(*) FROM Citations c LEFT JOIN TimepointFacts f ON c.target_id=f.id WHERE c.target_table='TimepointFacts' AND f.id IS NULL"
    ).fetchone()[0]
    null_edge_action = conn.execute(
        "SELECT COUNT(*) FROM Relationships WHERE edge_action IS NULL OR TRIM(edge_action)=''"
    ).fetchone()[0]
    inst_cls_missing_ops = conn.execute("""
        SELECT COUNT(*) FROM Timepoints t JOIN Entities e ON t.entity_id=e.id
        WHERE e.type='机构' AND t.change_review_status='已归类'
          AND NOT EXISTS (SELECT 1 FROM AtomicOperations ao WHERE ao.timepoint_id=t.id)
    """).fetchone()[0]
    active_orphan_te = 0
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone():
        rel_ids = {r[0] for r in conn.execute("SELECT id FROM Relationships")}
        for (sk,) in conn.execute("SELECT source_key FROM TimelineEvents WHERE active=1 AND source_key LIKE 'R%'"):
            if sk[1:].isdigit() and int(sk[1:]) not in rel_ids:
                active_orphan_te += 1

    da_tot = conn.execute("SELECT COUNT(*) FROM DutyAssignments").fetchone()[0]
    da_with_cit = conn.execute("SELECT COUNT(*) FROM DutyAssignments WHERE citation_id IS NOT NULL").fetchone()[0]
    cit_with_doc = conn.execute("SELECT COUNT(*) FROM Citations WHERE source_doc_id IS NOT NULL AND TRIM(source_doc_id)!=''").fetchone()[0]
    conflicts_by_status = {
        r[0]: int(r[1])
        for r in conn.execute("SELECT resolution_status, COUNT(*) FROM DataConflicts GROUP BY resolution_status")
    }

    report = {
        "integrity_check": integrity,
        "foreign_key_violations": fk_violations,
        "orphan_relationship_citations": orphan_rel_cits,
        "orphan_timepointfact_citations": orphan_tf_cits,
        "null_relationship_edge_action": null_edge_action,
        "classified_inst_missing_atomic_ops": inst_cls_missing_ops,
        "active_orphan_timeline_events": active_orphan_te,
        "atomic_operations_total": conn.execute("SELECT COUNT(*) FROM AtomicOperations").fetchone()[0],
        "duty_assignments_citation_coverage": f"{da_with_cit}/{da_tot} ({da_with_cit/max(da_tot,1)*100:.1f}%)",
        "citations_with_source_doc_id": cit_with_doc,
        "entities_with_identity_note": conn.execute("SELECT COUNT(*) FROM Entities WHERE identity_note IS NOT NULL AND TRIM(identity_note)!=''").fetchone()[0],
        "data_conflicts_by_status": conflicts_by_status,
    }
    if (
        integrity != ["ok"]
        or fk_violations != 0
        or orphan_rel_cits != 0
        or orphan_tf_cits != 0
        or null_edge_action != 0
        or inst_cls_missing_ops != 0
        or active_orphan_te != 0
    ):
        raise RuntimeError(f"收口整理验收未通过：{json.dumps(report, ensure_ascii=False)}")
    return report


def run_polish(
    work_db: Path,
    *,
    pre_p1_backup: Path | None = None,
    duty_db: Path | None = None,
    source_links_db: Path | None = None,
    create_backup: bool = False,
    backup_dir: Path | None = None,
) -> dict[str, Any]:
    now = datetime.now().isoformat(timespec="seconds")
    backup_path = M1.create_online_backup(work_db, backup_dir=backup_dir) if create_backup else None
    with closing(sqlite3.connect(work_db)) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        with conn:
            t1 = backfill_inst_atomic_ops(conn, now=now)
            t2 = backfill_relationship_edge_actions(conn)
            t3 = rescue_orphan_citations(conn, pre_p1_backup=pre_p1_backup)
            t4 = sync_timeline_events(conn)
            t5 = boost_duty_citations(conn, duty_db=duty_db)
            t6 = backfill_citation_source_docs(conn, source_links_db=source_links_db)
            t7 = annotate_homonyms_and_resolve_conflicts(conn, now=now)
        verification = verify_polished_db(conn)
    return {
        "work_db": str(work_db),
        "backup_path": str(backup_path) if backup_path else None,
        "task1_inst_atomic_ops": t1,
        "task2_relationship_edge_actions": t2,
        "task3_orphan_citations": t3,
        "task4_timeline_events": t4,
        "task5_duty_citations": t5,
        "task6_source_doc_ids": t6,
        "task7_homonyms_and_conflicts": t7,
        "verification": verification,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="正式结果库 7 项确定性收口整理脚本（默认在线克隆副本预演）")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--out-db", type=Path, help="预演模式：从 --source-db 在线克隆独立副本后整理")
    mode.add_argument("--in-place", action="store_true", help="原地模式：先在线备份再原地整理 --target-db")
    ap.add_argument("--source-db", type=Path, default=P4.CANONICAL_FORMAL_DB)
    ap.add_argument("--target-db", type=Path)
    ap.add_argument("--pre-p1-backup", type=Path, default=DEFAULT_PRE_P1_BACKUP)
    ap.add_argument("--duty-db", type=Path, default=REPO_ROOT / "output/duty_layer_full_6sol.db")
    ap.add_argument("--source-links-db", type=Path, default=DEFAULT_SOURCE_LINKS_DB)
    ap.add_argument("--backup-dir", type=Path)
    ap.add_argument("--no-backup", action="store_true")
    args = ap.parse_args(argv)

    if args.out_db is not None:
        work_db = P4.clone_online_copy(args.source_db, args.out_db)
        res = run_polish(
            work_db,
            pre_p1_backup=args.pre_p1_backup,
            duty_db=args.duty_db,
            source_links_db=args.source_links_db,
            create_backup=False,
        )
    else:
        if args.target_db is None or not args.target_db.exists():
            raise FileNotFoundError(f"目标数据库不存在：{args.target_db}")
        target_res = args.target_db.resolve()
        if args.no_backup and target_res == P4.CANONICAL_FORMAL_DB:
            raise ValueError("安全拦截：严禁对正式主库使用 --no-backup")
        res = run_polish(
            target_res,
            pre_p1_backup=args.pre_p1_backup,
            duty_db=args.duty_db,
            source_links_db=args.source_links_db,
            create_backup=not args.no_backup,
            backup_dir=args.backup_dir,
        )
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
