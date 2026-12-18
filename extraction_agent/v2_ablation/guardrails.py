#!/usr/bin/env python3
"""Engine 2: 确定性时间规范化与符号护栏引擎（0 LLM 调用，100% 可复现）。

职责：
1. 原文逐字锚定（anchor_verbatim_quote）：将轻微标点/空格漂移的引文回锚到词条原文逐字子串。
2. 时间规范化：复用 `vis/backend/normalize_times.py`。
3. 跨朝隔离护栏：拦截 `pre_song ↔ 宋代` 跨朝连边。
4. 编制隶属类型/方向护栏：修复反转的 `官职→机构`，拦截非法 `官职→官职` / `机构→机构`。
5. 集合并称禁作上级护栏：拦截 `X、Y司 → X司/Y司` 的伪 `上下级机构` 边。
6. 精确同日时间点归并 + 复用 `tools/post_extraction/deduplicate_relationships.py` 合并粗细同日重复边。
7. 同一性谱系重算：复用 `tools/post_extraction/apply_formal_upgrade_v1.py` 的 `recompute_canonical_entities`，
   并叠加 Agent 3 产出的 `non_equivalent_pairs` 断桥约束。
"""

from __future__ import annotations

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

import apply_formal_upgrade_v1 as AFU  # noqa: E402
import deduplicate_relationships as DR  # noqa: E402
import normalize_times as NT  # noqa: E402

PUNCT_RE = re.compile(r'[\s"“”‘’\'「」『』《》（）()\[\]【】、，。；：！？.,;:!?—\-]+')
CLAUSE_SPLIT_RE = re.compile(r"[。！？；\n]+")

EVENT_PRIORITY = {
    "establish": 10,
    "abolish": 10,
    "restore": 9,
    "rename": 8,
    "reorganize": 8,
    "merge": 8,
    "split": 8,
    "incorporate": 8,
    "duty_transfer": 7,
    "affiliation_change": 6,
    "staffing_change": 5,
    "record": 1,
}
LIFE_PRIORITY = {
    "activate": 5,
    "deactivate": 5,
    "attest": 3,
    "preserve": 2,
    "ignore": 1,
}


def anchor_verbatim_quote(quote: str, entry_full_text: str) -> str:
    """Ensure quotation is an exact substring of entry_full_text when possible."""
    q = (quote or "").strip()
    if not q:
        return ""
    if q in entry_full_text:
        return q
    # Try stripping surrounding quotes
    q_strip = q.strip('“”"\'「」『』 ')
    if q_strip and q_strip in entry_full_text:
        return q_strip
    # Try normalized-text match: map back to exact original span in entry_full_text
    q_norm = PUNCT_RE.sub("", q)
    if len(q_norm) >= 4:
        # Build char index mapping from normalized text to raw text
        norm_chars = []
        raw_idx = []
        for idx, ch in enumerate(entry_full_text):
            if not PUNCT_RE.match(ch):
                norm_chars.append(ch)
                raw_idx.append(idx)
        norm_str = "".join(norm_chars)
        pos = norm_str.find(q_norm)
        if pos != -1:
            start = raw_idx[pos]
            end = raw_idx[pos + len(q_norm) - 1] + 1
            return entry_full_text[start:end]
        # Fallback: best matching sentence/clause by longest common overlap
        best_clause = ""
        best_score = 0.0
        for clause in CLAUSE_SPLIT_RE.split(entry_full_text):
            clause = clause.strip()
            if len(clause) < 4:
                continue
            cn = PUNCT_RE.sub("", clause)
            if not cn:
                continue
            # Check substring overlap of 4-grams
            if len(q_norm) >= 6:
                grams = {q_norm[i : i + 4] for i in range(len(q_norm) - 3)}
                hits = sum(1 for g in grams if g in cn)
                score = hits / max(1, len(grams))
                if score > best_score:
                    best_score = score
                    best_clause = clause
        if best_score >= 0.45 and best_clause:
            return best_clause
    return q


def is_collective_member_pair(sub_title: str, obj_title: str) -> bool:
    """Return True if sub_title is a '、' collective title whose member is obj_title."""
    st = re.sub(r"\s+", "", sub_title or "")
    ot = re.sub(r"\s+", "", obj_title or "")
    if "、" not in st or not ot:
        return False
    # Pattern e.g. "东、西八作司" -> members "东八作司", "西八作司"
    m = re.match(r"^([^、]+)([^、])、([^、])(.+)$", st)
    if m:
        prefix, a, b, suffix = m.groups()
        members = {f"{prefix}{a}{suffix}", f"{prefix}{b}{suffix}", f"{a}{suffix}", f"{b}{suffix}"}
        if ot in members:
            return True
    # Pattern e.g. "东、西八作司" where prefix is empty
    m2 = re.match(r"^([^、]+)、([^、]+?)(.{2,})$", st)
    if m2:
        a, b, suffix = m2.groups()
        # Handle "东、西八作司" -> a="东", b="西", suffix="八作司"
        if len(a) == 1 and len(b) == 1:
            if ot in {f"{a}{suffix}", f"{b}{suffix}"}:
                return True
    # Split each character before and after 、
    idx = st.find("、")
    if idx >= 1 and idx + 1 < len(st):
        a = st[:idx]
        rest = st[idx + 1 :]
        if len(a) == 1 and len(rest) >= 2:
            b = rest[0]
            suffix = rest[1:]
            if ot in {f"{a}{suffix}", f"{b}{suffix}"}:
                return True
    return False


def enforce_symbolic_guardrails(
    conn: sqlite3.Connection,
    *,
    non_equivalent_pairs: list[tuple[str, str]] | None = None,
) -> dict[str, int]:
    """Run all deterministic Engine 2 guardrails in-place on the SQLite DB."""
    stats = {
        "dropped_presong_cross": 0,
        "repaired_staff_direction": 0,
        "dropped_invalid_staff": 0,
        "dropped_collective_parent": 0,
        "merged_exact_tps": 0,
        "dedup_rel_clusters": 0,
        "dedup_rel_deleted": 0,
        "canonical_links": 0,
    }

    # Preload entity metadata & normalized times
    ent_meta = {
        r[0]: {"title": r[1] or "", "type": r[2] or ""}
        for r in conn.execute("SELECT id, title, type FROM Entities").fetchall()
    }
    tp_meta = {
        r[0]: {"entity_id": r[1], "time_type": r[2], "year_start": r[3], "month": r[4], "day": r[5], "is_leap": r[6] or 0}
        for r in conn.execute(
            """
            SELECT t.id, t.entity_id, nt.time_type, nt.year_start, nt.month, nt.day, nt.is_leap_month
            FROM Timepoints t
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            """
        ).fetchall()
    }

    # 1. Relationship symbolic guardrails
    rels = conn.execute(
        "SELECT id, subject_id, object_id, relation_type, relation_subtype FROM Relationships"
    ).fetchall()
    drop_rel_ids: list[int] = []
    for rid, sid, oid, rtype, rsub in rels:
        sm = tp_meta.get(sid)
        om = tp_meta.get(oid)
        if not sm or not om:
            drop_rel_ids.append(rid)
            continue
        # Guard 1a: Pre-Song cross-era block
        if (sm["time_type"] == "pre_song") != (om["time_type"] == "pre_song"):
            drop_rel_ids.append(rid)
            stats["dropped_presong_cross"] += 1
            continue
        se = ent_meta.get(sm["entity_id"], {"title": "", "type": ""})
        oe = ent_meta.get(om["entity_id"], {"title": "", "type": ""})
        # Guard 1b: Collective entity as 上下级机构 parent
        if rtype == "上下级机构" and is_collective_member_pair(se["title"], oe["title"]):
            drop_rel_ids.append(rid)
            stats["dropped_collective_parent"] += 1
            continue
        # Guard 1c: 编制隶属 type & direction check (must be 机构 -> 官职)
        if rtype == "编制隶属":
            if se["type"] == "官职" and oe["type"] == "机构":
                conn.execute(
                    "UPDATE Relationships SET subject_id = ?, object_id = ? WHERE id = ?",
                    (oid, sid, rid),
                )
                stats["repaired_staff_direction"] += 1
            elif se["type"] == "官职" or oe["type"] == "机构":
                drop_rel_ids.append(rid)
                stats["dropped_invalid_staff"] += 1
                continue

    if drop_rel_ids:
        ph = ",".join("?" * len(drop_rel_ids))
        conn.execute(f"DELETE FROM Citations WHERE target_table='Relationships' AND target_id IN ({ph})", drop_rel_ids)
        conn.execute(f"DELETE FROM Relationships WHERE id IN ({ph})", drop_rel_ids)
        conn.commit()

    # 2. Exact-date Timepoint consolidation per entity
    stats["merged_exact_tps"] = consolidate_exact_timepoints(conn)

    # 3. Coarse-vs-fine duplicate relationship deduplication (reuse proven deduplicate_relationships.py)
    dedup_res = DR.deduplicate_relationships(conn)
    stats["dedup_rel_clusters"] = dedup_res.get("clusters_found", 0)
    stats["dedup_rel_deleted"] = dedup_res.get("relationships_deleted", 0)

    # 4. Canonical entity lineage recomputation (reuse proven apply_formal_upgrade_v1.py)
    stats["canonical_links"] = recompute_canonical_with_blocks(conn, non_equivalent_pairs or [])
    conn.commit()
    return stats


def consolidate_exact_timepoints(conn: sqlite3.Connection) -> int:
    """Merge duplicate exact-date (entity_id, year, month, day, is_leap) Timepoints."""
    rows = conn.execute(
        """
        SELECT t.id, t.entity_id, t.time, t.event, t.event_type, t.lifecycle_effect,
               nt.time_type, nt.year_start, nt.month, nt.day, nt.is_leap_month
        FROM Timepoints t
        JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
        WHERE nt.time_type = 'exact' AND nt.year_start IS NOT NULL
        ORDER BY t.id
        """
    ).fetchall()
    buckets: dict[tuple, list[tuple]] = defaultdict(list)
    for r in rows:
        key = (r[1], r[7], r[8], r[9], r[10] or 0)
        buckets[key].append(r)

    merged = 0
    for key, group in buckets.items():
        if len(group) < 2:
            continue
        # Pick keeper with highest event_type priority, then longest event text, then smallest id
        group_sorted = sorted(
            group,
            key=lambda x: (
                -EVENT_PRIORITY.get(x[4] or "record", 0),
                -LIFE_PRIORITY.get(x[5] or "preserve", 0),
                -len(x[3] or ""),
                x[0],
            ),
        )
        keeper = group_sorted[0]
        keep_id = keeper[0]
        keep_event = keeper[3] or ""
        drop_ids = [x[0] for x in group_sorted[1:]]

        # Merge event summaries if complementary
        extra_events = [x[3] for x in group_sorted[1:] if x[3] and x[3] not in keep_event]
        if extra_events:
            combined = "；".join([keep_event] + extra_events)[:300]
            conn.execute("UPDATE Timepoints SET event = ? WHERE id = ?", (combined, keep_id))

        for did in drop_ids:
            conn.execute("UPDATE Relationships SET subject_id = ? WHERE subject_id = ?", (keep_id, did))
            conn.execute("UPDATE Relationships SET object_id = ? WHERE object_id = ?", (keep_id, did))
            conn.execute(
                "UPDATE DutyAssignments SET holder_timepoint_id = ? WHERE holder_timepoint_id = ?",
                (keep_id, did),
            )
            conn.execute(
                "UPDATE Citations SET target_id = ? WHERE target_table = 'Timepoints' AND target_id = ?",
                (keep_id, did),
            )
            conn.execute("UPDATE Timepoints SET prev_id = NULL WHERE prev_id = ?", (did,))
            conn.execute("UPDATE Timepoints SET succ_id = NULL WHERE succ_id = ?", (did,))
            conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id = ?", (did,))
            conn.execute("DELETE FROM Timepoints WHERE id = ?", (did,))
            merged += 1

    # Remove exact identical duplicate relationships created after TP merge
    dup_exact_rels = conn.execute(
        """
        SELECT r2.id, r1.id
        FROM Relationships r1
        JOIN Relationships r2
          ON r1.id < r2.id
         AND r1.subject_id = r2.subject_id
         AND r1.object_id = r2.object_id
         AND COALESCE(r1.relation_type,'') = COALESCE(r2.relation_type,'')
         AND COALESCE(r1.relation_subtype,'') = COALESCE(r2.relation_subtype,'')
        """
    ).fetchall()
    seen_drop = set()
    for drop_id, keep_id in dup_exact_rels:
        if drop_id in seen_drop:
            continue
        seen_drop.add(drop_id)
        conn.execute(
            "UPDATE Citations SET target_id = ? WHERE target_table='Relationships' AND target_id=?",
            (keep_id, drop_id),
        )
        conn.execute("DELETE FROM Relationships WHERE id = ?", (drop_id,))

    conn.commit()
    return merged


def recompute_canonical_with_blocks(
    conn: sqlite3.Connection,
    non_equivalent_pairs: list[tuple[str, str]],
) -> int:
    """Run AFU.recompute_canonical_entities(conn), then enforce any Agent 3 non_equivalent_pairs."""
    # Ensure every entity starts with canonical_entity_id = id before AFU runs
    conn.execute("UPDATE Entities SET canonical_entity_id = id")
    links = AFU.recompute_canonical_entities(conn)
    if non_equivalent_pairs:
        title_to_ids: dict[str, list[int]] = defaultdict(list)
        for eid, title in conn.execute("SELECT id, title FROM Entities").fetchall():
            title_to_ids[re.sub(r"\s+", "", title or "")].append(eid)
        for a, b in non_equivalent_pairs:
            a_ids = title_to_ids.get(re.sub(r"\s+", "", a), [])
            b_ids = title_to_ids.get(re.sub(r"\s+", "", b), [])
            for ai in a_ids:
                for bi in b_ids:
                    ca = conn.execute("SELECT canonical_entity_id FROM Entities WHERE id=?", (ai,)).fetchone()
                    cb = conn.execute("SELECT canonical_entity_id FROM Entities WHERE id=?", (bi,)).fetchone()
                    if ca and cb and ca[0] == cb[0]:
                        # Break merge on the newer / target entity
                        conn.execute(
                            "UPDATE Entities SET canonical_entity_id = id, identity_note = COALESCE(identity_note,'') || ';blocked_non_equiv' WHERE id = ?",
                            (bi,),
                        )
    conn.commit()
    return links


def naive_canonical_entities(conn: sqlite3.Connection) -> int:
    """Naive union-find over all 演变·改称 / 演变·改置 edges (no homonym/musical-chairs/jilu guard).

    Used ONLY for B0-Direct and V2-wo-Guardrails to faithfully simulate baseline without Engine 2.
    """
    ents = [r[0] for r in conn.execute("SELECT id FROM Entities").fetchall()]
    parent = {e: e for e in ents}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    for s_eid, o_eid, rsub in conn.execute(
        """
        SELECT ts.entity_id, to_.entity_id, r.relation_subtype
        FROM Relationships r
        JOIN Timepoints ts ON ts.id = r.subject_id
        JOIN Timepoints to_ ON to_.id = r.object_id
        WHERE r.relation_type = '前后演变'
          AND COALESCE(r.relation_subtype, '') IN ('演变·改称', '演变·改置', '演变·复称', '')
        """
    ).fetchall():
        if s_eid in parent and o_eid in parent:
            union(s_eid, o_eid)

    links = 0
    for e in ents:
        r = find(e)
        if r != e:
            links += 1
        conn.execute("UPDATE Entities SET canonical_entity_id = ? WHERE id = ?", (r, e))
    conn.commit()
    return links
