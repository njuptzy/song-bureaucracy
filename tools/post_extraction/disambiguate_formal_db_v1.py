#!/usr/bin/env python3
"""正式库前期数据模糊项确定性消歧脚本（模块 1、2、3、5）。

严格遵循 `AGENTS.md` 安全边界：
- 仅作用于传入的副本库（`--out-db`）或在在线备份保护下的目标库（`--in-place`）；
- 所有写操作均幂等，重跑第二遍修改计数归零；
- 不改写任何引文原文（逐字保留），不虚构史料未载的精确年份或员额；
- 真实史料矛盾（如《受纳衣服库》咸平四年 vs 《新衣库》咸平元年、《算学》元祐元年罢 vs 崇宁三年始建）
  不强行抹平，而是显式登记至 `DataConflicts(resolution_status='coexist')`。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parents[1]
sys.path.insert(0, str(TOOLS_DIR))
sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import apply_formal_upgrade_v1 as A_UP  # noqa: E402
import normalize_times as NT  # noqa: E402
import polish_formal_db_v1 as POLISH  # noqa: E402

DEFAULT_ENTRIES_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
)

# 官职名前若紧邻下列修饰字，不把短官职名误匹配为另一官职（如“大学士一人”不匹配“学士”）
_TITLE_PREFIX_BLOCKERS = set("大副同权直知监判管勾领兼正从左右前后内外中上下督提总检参署守试检校签书提点提举")

# 借用早期创设锚点、导致来源机构缺少合并终止时间点的机构并入/合并关系
BORROWED_ANCHOR_MERGE_REL_IDS: tuple[int, ...] = (
    2521,   # 刑部制勘案 -> 刑部制勘体量案 (元祐四年)
    2523,   # 刑部体量案 -> 刑部制勘体量案 (元祐四年)
    4157,   # 绍兴府大宗正行司 -> 行在大宗正司 (乾道七年十月十六日)
    4387,   # 南乳酪院 -> 乳酪院 (景德二年)
    4388,   # 北乳酪院 -> 乳酪院 (景德二年)
    4395,   # 油库 -> 油醋库 (大中祥符二年)
    4396,   # 醋库 -> 油醋库 (大中祥符二年)
    5567,   # 宜圣殿内库 -> 奉宸库 (康定元年九月)
    5568,   # 穆清殿库 -> 奉宸库 (康定元年九月)
    5569,   # 崇圣殿库 -> 奉宸库 (康定元年九月)
    5570,   # 崇圣殿受纳真珠库 -> 奉宸库 (康定元年九月)
    5571,   # 崇圣乐器库 -> 奉宸库 (康定元年九月)
    10071,  # 都大提举成都府、利州、陕西等路茶事司 -> 都大提举茶马司 (绍兴七年正月二十八日)
)

# 同年已建终止事件点、但 lifecycle_effect 仍为 attest 的并入/合司来源时间点
SAME_YEAR_MERGE_DEACTIVATE_TP_IDS: tuple[int, ...] = (
    390,   # 编修诸司敕式所(令式所) 熙宁八年九月 并入详定一司敕令所
    9329,  # 御前忠佐军头司 真宗朝后 合为一司
    9330,  # 御前忠佐引见司 真宗朝后 合为一司
)

# 母体存续的析出分拆被误标为“整体拆分为新机构”的演变边
LIVING_PARENT_SPLIT_REL_IDS: tuple[int, ...] = (
    14462,  # 左藏库 -> 右藏库（淳化三年十一月分左藏库为左藏库、右藏库，左藏库延续至南宋）
    5790,   # 香药库 -> 外香药库（天禧五年六月十七日原库延续并称内香药库，另置外香药库）
)

# 崇宁四年已入三卫府编制、却误标为 record/preserve 导致先罢后立的官职首置时间点
MISSING_INITIAL_ESTABLISH_TP_IDS: tuple[int, ...] = (
    9660,  # 亲卫郎 崇宁四年二月十日 列入三卫府宿卫编制
    9664,  # 翊卫郎 崇宁四年二月十日 列入三卫府宿卫编制
)

_PAREN_SOURCE_RE = re.compile(r"[（(][^）)]*(?:《|同前|同上|卷|之\d)[^）)]*[）)]")
_NUM_TOKEN = r"[一二三四五六七八九十百千万两\d]+"
_SINGLE_OR_RANGE_QUOTA_RE = re.compile(
    rf"^(?:各|约|凡|共)?({_NUM_TOKEN})(?:(?:[员人名])?\s*(?:[、至到—\-~～]|或|（或|\(或)\s*({_NUM_TOKEN})\s*[员人名][）)]?|\s*[员人名])$"
)

_PER_SUB_UNIT_RE = re.compile(r"(?:^|[^不无])(?:每[仓军都指挥栈色州县路府司局院坊监库房案队营屯厢铺]|逐[房司州县路仓]|各置)")
_INDETERMINATE_RE = re.compile(
    r"(?:无定员|不定额|若干|罕置|不常置|临时|特置|非常员|因人|视.+而定|或置或否|多不除人|无常员|多少不等|随事)"
)


def parse_chinese_or_arabic_int(token: str) -> int | None:
    """将常见阿拉伯数字或中文计数词（含百/千/万/两）解析为正整数。"""
    s = (token or "").strip().replace("两", "二")
    if not s:
        return None
    if s.isdigit():
        return int(s)
    digits = {"零": 0, "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
    units = {"十": 10, "百": 100, "千": 1000, "万": 10000}
    total = 0
    section = 0
    num = 0
    for ch in s:
        if ch in digits:
            num = digits[ch]
        elif ch in units:
            unit = units[ch]
            if unit == 10000:
                section = (section + num) * unit
                total += section
                section = 0
            else:
                if num == 0 and unit == 10 and section == 0:
                    num = 1
                section += num * unit
            num = 0
        else:
            return None
    val = total + section + num
    return val if val > 0 else None


def _strip_source_parens(text: str) -> str:
    return _PAREN_SOURCE_RE.sub("", text or "")


def _extract_song_years_from_quote(quote: str) -> set[int]:
    """仅从非书名出处括号内的正文提取明确的宋代公元年份。"""
    clean = _strip_source_parens(quote)
    years: set[int] = set()
    for m in NT.ERA_PATTERN.finditer(clean):
        ep = NT.parse_endpoint(clean[m.start():m.start() + 14])
        if ep and 960 <= ep.year <= 1279:
            years.add(ep.year)
    if any(k in clean for k in ("元丰新制", "元丰改制", "元丰官制")):
        years.add(1082)
    return years


def _upsert_coexist_conflict(
    conn: sqlite3.Connection,
    *,
    entity_id: int | None,
    timepoint_id: int | None,
    relation_id: int | None,
    conflict_type: str,
    summary: str,
    sources: list[dict[str, Any]],
    now: str,
) -> bool:
    """幂等写入一条 `DataConflicts(resolution_status='coexist')` 史料异文记录。"""
    exists = conn.execute(
        """SELECT 1 FROM DataConflicts
           WHERE conflict_type = ?
             AND COALESCE(entity_id, -1) = COALESCE(?, -1)
             AND COALESCE(timepoint_id, -1) = COALESCE(?, -1)
             AND COALESCE(relation_id, -1) = COALESCE(?, -1)
           LIMIT 1""",
        (conflict_type, entity_id, timepoint_id, relation_id),
    ).fetchone()
    if exists:
        return False
    conn.execute(
        """INSERT INTO DataConflicts (
               entity_id, timepoint_id, relation_id, conflict_type, summary,
               sources_json, resolution_status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'coexist', ?, ?)""",
        (
            entity_id,
            timepoint_id,
            relation_id,
            conflict_type,
            summary,
            json.dumps(sources, ensure_ascii=False),
            now,
            now,
        ),
    )
    return True


def fix_ungrounded_and_special_evolutions(conn: sqlite3.Connection, now: str) -> dict[str, int]:
    """模块 1A/1B/1D：补齐 3 条零引文记录、修复逆时演变与 3 条未分类跨类型演变。"""
    stats = {
        "citations_filled": 0,
        "reverse_reanchored": 0,
        "reverse_marked_non_change": 0,
        "conflicts_logged": 0,
        "cross_type_classified": 0,
    }

    # 1) 补齐 3 条淳化四年十月十六日零引文记录（逐字取自同日左计司/盐铁辞典引文）
    sib_youji = conn.execute(
        """SELECT c.citation, c.quotation, c.source_doc_id
           FROM Citations c JOIN Timepoints t ON c.target_table='Timepoints' AND c.target_id=t.id
           JOIN Entities e ON e.id=t.entity_id
           WHERE e.title='右计司' AND c.citation LIKE '%右计司%'
           LIMIT 1"""
    ).fetchone()
    sib_zuoji = conn.execute(
        """SELECT c.citation, c.quotation, c.source_doc_id
           FROM Citations c JOIN Timepoints t ON c.target_table='Timepoints' AND c.target_id=t.id
           WHERE t.time LIKE '%淳化四年十月十六日%' AND c.quotation LIKE '%置左、右计司%'
           LIMIT 1"""
    ).fetchone()

    def _fill_if_empty(target_table: str, target_id: int, citation: str, quotation: str, source_doc_id: int | None) -> None:
        row_exists = conn.execute(f"SELECT 1 FROM {target_table} WHERE id=?", (target_id,)).fetchone()
        if not row_exists:
            return
        cnt = conn.execute(
            "SELECT COUNT(*) FROM Citations WHERE target_table=? AND target_id=?",
            (target_table, target_id),
        ).fetchone()[0]
        if cnt == 0:
            conn.execute(
                "INSERT INTO Citations (target_table, target_id, citation, quotation, source_tier, source_doc_id) VALUES (?, ?, ?, ?, 'dictionary', ?)",
                (target_table, target_id, citation, quotation, source_doc_id),
            )
            stats["citations_filled"] += 1

    if sib_youji:
        _fill_if_empty("Timepoints", 15877, sib_youji[0], sib_youji[1], sib_youji[2])
    else:
        _fill_if_empty(
            "Timepoints", 15877,
            '《宋代官制辞典》第126页"右计司"条',
            "右计置司于西京（今河南洛阳），与左计分管十道财谷事。",
            None,
        )
    if sib_zuoji:
        _fill_if_empty("Relationships", 12928, sib_zuoji[0], sib_zuoji[1], sib_zuoji[2])
        _fill_if_empty("Relationships", 12929, sib_zuoji[0], sib_zuoji[1], sib_zuoji[2])
    else:
        _fill_if_empty(
            "Relationships", 12928,
            '《宋代官制辞典》第126页"左计司"条（简称与别名字段）',
            "（淳化四年）十月置左、右计司。",
            None,
        )
        _fill_if_empty(
            "Relationships", 12929,
            '《宋代官制辞典》第126页"左计司"条（简称与别名字段）',
            "（淳化四年）十月置左、右计司。",
            None,
        )

    # 2) R10064 提举茶盐司(1145) -> 提举常平茶盐司：将借用的 1135 目标锚点 T12064 改锚至同年 1145 的 T13031
    r10064 = conn.execute("SELECT subject_id, object_id FROM Relationships WHERE id=10064").fetchone()
    t13031 = conn.execute("SELECT 1 FROM Timepoints WHERE id=13031").fetchone()
    if r10064 and t13031 and r10064[1] == 12064:
        dup = conn.execute(
            "SELECT 1 FROM Relationships WHERE subject_id=? AND object_id=13031 AND relation_type='前后演变' AND id!=10064",
            (r10064[0],),
        ).fetchone()
        if not dup:
            conn.execute("UPDATE Relationships SET object_id=13031 WHERE id=10064")
            stats["reverse_reanchored"] += 1

    # 3) R3281 受纳衣服库(咸平四年 1001) -> 新衣库(咸平元年十月 998)：真实辞典异文，登记 DataConflicts(coexist)
    if conn.execute("SELECT 1 FROM Relationships WHERE id=3281").fetchone():
        inserted = _upsert_coexist_conflict(
            conn,
            entity_id=1964,
            timepoint_id=3951,
            relation_id=3281,
            conflict_type="date_conflict",
            summary="受纳衣服库并入新衣库年份存在辞典异文：《受纳衣服库》条作咸平四年(1001)，《新衣库》条作咸平元年十月(998)，并存备考。",
            sources=[
                {"entry": "受纳衣服库", "page": "294", "text": "咸平四年并入新衣库（《宋会要·食货》52之24）。"},
                {"entry": "新衣库", "page": "294", "text": "咸平元年十月，受纳衣服库并入。"},
            ],
            now=now,
        )
        if inserted:
            stats["conflicts_logged"] += 1

    # 4) R3062 权实录院同修撰(1176) -> 实录院同修撰(1157)：引文仅载权同修撰始置，非逆时演变
    r3062 = conn.execute(
        "SELECT change_review_status FROM Relationships WHERE id=3062"
    ).fetchone()
    if r3062 and r3062[0] != "非变化":
        conn.execute(
            """UPDATE Relationships
               SET change_group='非变化', change_type='非变化',
                   change_review_status='非变化', relation_subtype=NULL, edge_action='attest'
               WHERE id=3062"""
        )
        conn.execute("DELETE FROM AtomicOperations WHERE relation_id=3062")
        stats["reverse_marked_non_change"] += 1

    # 5) 3 条未分类跨类型演变：R4665 (隋->唐 非变化)，R9762/R9763 (并入合成宣总司)
    r4665 = conn.execute("SELECT change_review_status FROM Relationships WHERE id=4665").fetchone()
    if r4665 and r4665[0] != "非变化":
        conn.execute(
            """UPDATE Relationships
               SET change_group='非变化', change_type='非变化',
                   change_review_status='非变化', edge_action='attest'
               WHERE id=4665"""
        )
        stats["cross_type_classified"] += 1

    for rid in (9762, 9763):
        row = conn.execute(
            """SELECT r.change_review_status, t1.entity_id, t2.entity_id
               FROM Relationships r
               JOIN Timepoints t1 ON t1.id=r.subject_id
               JOIN Timepoints t2 ON t2.id=r.object_id
               WHERE r.id=?""",
            (rid,),
        ).fetchone()
        if not row:
            continue
        if row[0] != "已归类":
            conn.execute(
                """UPDATE Relationships
                   SET relation_subtype='演变·合并', change_group='存废变化',
                       change_type='合成新机构', change_review_status='已归类',
                       edge_action='evolve'
                   WHERE id=?""",
                (rid,),
            )
            stats["cross_type_classified"] += 1
        ao_exists = conn.execute("SELECT 1 FROM AtomicOperations WHERE relation_id=? LIMIT 1", (rid,)).fetchone()
        if not ao_exists:
            conn.execute(
                """INSERT INTO AtomicOperations (
                       timepoint_id, relation_id, axis, op, edge_kind,
                       subtype_code, subtype_label, source_ids_json, target_ids_json,
                       payload_json, evidence_precision, source_run, review_status, created_at
                   ) VALUES (NULL, ?, 'A', 'Merge', 'E_T', 13, '合成新机构', ?, ?, ?, 'exact', 'disambig-v1:rel', '已归类', ?)""",
                (
                    rid,
                    json.dumps([row[1]]),
                    json.dumps([row[2]]),
                    json.dumps({"note": "北宋靖康元年十二月合并号宣总司"}, ensure_ascii=False),
                    now,
                ),
            )

    return stats


def clean_self_loop_evolutions(conn: sqlite3.Connection) -> dict[str, int]:
    """模块 1C：清理同实体自环 `前后演变`（先无损迁移引文至目标时间点，保证 E_T 严格无自环）。"""
    stats = {
        "self_loops_removed": 0,
        "citations_migrated": 0,
        "citations_deduped": 0,
        "aos_removed": 0,
        "timeline_events_deactivated": 0,
    }
    loops = list(
        conn.execute(
            """SELECT r.id, r.subject_id, r.object_id
               FROM Relationships r
               JOIN Timepoints t1 ON t1.id=r.subject_id
               JOIN Timepoints t2 ON t2.id=r.object_id
               WHERE r.relation_type='前后演变' AND t1.entity_id = t2.entity_id
               ORDER BY r.id"""
        )
    )
    has_te = bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone())
    for rid, _sid, oid in loops:
        existing_tp_cites = {
            (r[0] or "", r[1] or "")
            for r in conn.execute(
                "SELECT citation, quotation FROM Citations WHERE target_table='Timepoints' AND target_id=?",
                (oid,),
            )
        }
        rel_cites = list(
            conn.execute(
                "SELECT id, citation, quotation FROM Citations WHERE target_table='Relationships' AND target_id=?",
                (rid,),
            )
        )
        for cid, cite, quote in rel_cites:
            key = (cite or "", quote or "")
            if key in existing_tp_cites:
                conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
                stats["citations_deduped"] += 1
            else:
                conn.execute(
                    "UPDATE Citations SET target_table='Timepoints', target_id=? WHERE id=?",
                    (oid, cid),
                )
                existing_tp_cites.add(key)
                stats["citations_migrated"] += 1

        cur = conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
        stats["aos_removed"] += cur.rowcount

        if has_te:
            cur_te = conn.execute(
                "UPDATE TimelineEvents SET active=0 WHERE source_key=? AND active=1",
                (f"R{rid}",),
            )
            stats["timeline_events_deactivated"] += cur_te.rowcount

        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
        stats["self_loops_removed"] += 1

    return stats


def fix_lifecycle_and_zombie_institutions(conn: sqlite3.Connection, now: str) -> dict[str, int]:
    """模块 3：修复先罢后立、母体存续误标、借锚僵尸并入机构，并将静态/非变化 preserve 消歧为 attest。"""
    stats = {
        "initial_establish_fixed": 0,
        "suanxue_conflict_logged": 0,
        "living_split_fixed": 0,
        "same_year_zombie_deactivated": 0,
        "borrowed_merge_deact_tps_created": 0,
        "preserve_to_attest": 0,
    }

    # 1) 亲卫郎(T9660)、翊卫郎(T9664)：崇宁四年入三卫府编制改为 establish/activate
    for tid in MISSING_INITIAL_ESTABLISH_TP_IDS:
        row = conn.execute(
            "SELECT event_type, lifecycle_effect FROM Timepoints WHERE id=?",
            (tid,),
        ).fetchone()
        if row and (row[0] != "establish" or row[1] != "activate"):
            conn.execute(
                "UPDATE Timepoints SET event_type='establish', lifecycle_effect='activate' WHERE id=?",
                (tid,),
            )
            stats["initial_establish_fixed"] += 1

    # 2) 算学(E1816)：《国子监》条“元祐元年罢” vs 《算学》条“元丰未及建置，崇宁三年始建”
    if conn.execute("SELECT 1 FROM Entities WHERE id=1816").fetchone():
        inserted = _upsert_coexist_conflict(
            conn,
            entity_id=1816,
            timepoint_id=17074,
            relation_id=None,
            conflict_type="lifecycle_conflict",
            summary="算学首建与元祐罢废存在辞典跨条异文：《国子监》条载“算学(元祐元年罢)”，《算学》条载元丰未及建置、崇宁三年六月始建学，并存备考。",
            sources=[
                {"entry": "国子监", "page": "380", "text": "所隶学有国子、太学、律学、武学、小学、算学(元祐元年罢)"},
                {"entry": "算学", "page": "279", "text": "算学，在《元丰官制格目》中，列为五学（国子、太学、武学、律学、算学）之一。但未及建置。崇宁三年六月始建学。"},
            ],
            now=now,
        )
        if inserted:
            stats["suanxue_conflict_logged"] += 1

    # 3) 母体存续的析出分拆（左藏库->右藏库、香药库->外香药库）：由“整体拆分为新机构”改回“分出独立机构”
    for rid in LIVING_PARENT_SPLIT_REL_IDS:
        row = conn.execute("SELECT change_type, edge_action FROM Relationships WHERE id=?", (rid,)).fetchone()
        if row and (row[0] == "整体拆分为新机构" or row[1] != "evolve"):
            conn.execute(
                """UPDATE Relationships
                   SET change_type='分出独立机构', edge_action='evolve'
                   WHERE id=?""",
                (rid,),
            )
            conn.execute(
                """UPDATE AtomicOperations
                   SET subtype_code=6, subtype_label='分出独立机构'
                   WHERE relation_id=? AND subtype_label='整体拆分为新机构'""",
                (rid,),
            )
            stats["living_split_fixed"] += 1

    # 4) 同年已建并入/合司事件点，但 lifecycle_effect 仍为 attest -> deactivate
    for tid in SAME_YEAR_MERGE_DEACTIVATE_TP_IDS:
        row = conn.execute("SELECT lifecycle_effect FROM Timepoints WHERE id=?", (tid,)).fetchone()
        if row and row[0] != "deactivate":
            conn.execute("UPDATE Timepoints SET lifecycle_effect='deactivate' WHERE id=?", (tid,))
            stats["same_year_zombie_deactivated"] += 1

    # 5) 借用早期创设锚点的并入/合建关系：在来源机构合并年份新建 deactivate 终止时间点并改锚（绝不覆盖原创设时间点）
    for rid in BORROWED_ANCHOR_MERGE_REL_IDS:
        row = conn.execute(
            """SELECT r.subject_id, r.object_id, r.change_group, r.change_type,
                      t1.entity_id AS e1, t1.time AS tm1, t1.lifecycle_effect AS le1,
                      e2.title AS e2_title, t2.time AS tm2
               FROM Relationships r
               JOIN Timepoints t1 ON t1.id=r.subject_id
               JOIN Timepoints t2 ON t2.id=r.object_id
               JOIN Entities e2 ON e2.id=t2.entity_id
               WHERE r.id=?""",
            (rid,),
        ).fetchone()
        if not row:
            continue
        sid, oid, cgroup, ctype, e1, tm1, le1, e2_title, tm2 = row
        # 幂等保护：若已锚定至同日 deactivate 节点，跳过
        if le1 == "deactivate" and (tm1 or "") == (tm2 or ""):
            continue
        if not tm2:
            continue
        # 检查该来源机构在该合并时间是否已有 deactivate 时间点
        existing_deact = conn.execute(
            """SELECT id FROM Timepoints
               WHERE entity_id=? AND time=? AND lifecycle_effect='deactivate'
               LIMIT 1""",
            (e1, tm2),
        ).fetchone()
        if existing_deact:
            new_tp_id = existing_deact[0]
        else:
            ev_type = "incorporate" if ctype and "并入" in ctype else "merge"
            ev_desc = f"并入{e2_title}" if ev_type == "incorporate" else f"合并为{e2_title}"
            cur = conn.execute(
                """INSERT INTO Timepoints (
                       entity_id, time, event, event_type, lifecycle_effect,
                       change_group, change_type, change_review_status
                   ) VALUES (?, ?, ?, ?, 'deactivate', ?, ?, '已归类')""",
                (e1, tm2, ev_desc, ev_type, cgroup or "存废变化", ctype or "合成新机构"),
            )
            new_tp_id = cur.lastrowid
            # 复制关系的逐字引文（含 source_doc_id）到新终止时间点，确保 100% 有出处
            rel_cites = list(
                conn.execute(
                    "SELECT citation, quotation, source_doc_id FROM Citations WHERE target_table='Relationships' AND target_id=?",
                    (rid,),
                )
            )
            for cite, quote, sdoc in rel_cites:
                conn.execute(
                    "INSERT INTO Citations (target_table, target_id, citation, quotation, source_tier, source_doc_id) VALUES ('Timepoints', ?, ?, ?, 'dictionary', ?)",
                    (new_tp_id, cite, quote, sdoc),
                )
            sub_code = 11 if ev_type == "incorporate" else 13
            sub_label = "并入既有机构" if ev_type == "incorporate" else "合成新机构"
            conn.execute(
                """INSERT INTO AtomicOperations (
                       timepoint_id, relation_id, axis, op, edge_kind,
                       subtype_code, subtype_label, source_ids_json, target_ids_json,
                       payload_json, evidence_precision, source_run, review_status, created_at
                   ) VALUES (?, NULL, 'A', 'Merge', 'E_T', ?, ?, ?, ?, ?, 'exact', 'disambig-v1:tp', '已归类', ?)""",
                (
                    new_tp_id,
                    sub_code,
                    sub_label,
                    json.dumps([e1]),
                    json.dumps([e2_title], ensure_ascii=False),
                    json.dumps({"note": ev_desc, "from_relation_id": rid}, ensure_ascii=False),
                    now,
                ),
            )
            stats["borrowed_merge_deact_tps_created"] += 1

        dup = conn.execute(
            "SELECT 1 FROM Relationships WHERE subject_id=? AND object_id=? AND relation_type='前后演变' AND id!=?",
            (new_tp_id, oid, rid),
        ).fetchone()
        if not dup:
            conn.execute("UPDATE Relationships SET subject_id=? WHERE id=?", (new_tp_id, rid))

    # 6) 将静态 record 与 非变化 上的模糊 preserve 消歧为明确的 attest（见存，不表示起止）
    cur = conn.execute(
        """UPDATE Timepoints
           SET lifecycle_effect='attest'
           WHERE lifecycle_effect='preserve'
             AND (event_type='record' OR change_review_status='非变化')"""
    )
    stats["preserve_to_attest"] = cur.rowcount

    return stats


def refresh_normalized_times(conn: sqlite3.Connection) -> dict[str, int]:
    """模块 2：用最新 `vis/backend/normalize_times.py` 全量刷新 `NormalizedTimes`（含新建时间点）。"""
    rows = list(conn.execute("SELECT id, time FROM Timepoints ORDER BY id"))
    old_map = {
        r[0]: (r[1], r[2], r[3], r[4])
        for r in conn.execute(
            "SELECT timepoint_id, raw_time, year_start, year_end, time_type FROM NormalizedTimes"
        )
    }
    inserted = 0
    updated = 0
    unresolved_before = sum(1 for v in old_map.values() if v[3] == "unresolved")
    unresolved_after = 0

    for tid, raw_time in rows:
        raw = raw_time or ""
        item = NT.normalize_time(raw)
        if item.time_type == "unresolved":
            unresolved_after += 1
        prev = old_map.get(tid)
        if prev is None:
            inserted += 1
            conn.execute(NT._UPSERT_NORMALIZED_SQL, NT.normalized_values(tid, raw, item))
        elif prev != (raw, item.year_start, item.year_end, item.time_type):
            updated += 1
            conn.execute(NT._UPSERT_NORMALIZED_SQL, NT.normalized_values(tid, raw, item))

    # 清理已不存在的孤儿 NormalizedTimes 行（防御性检查）
    orphan_cur = conn.execute(
        "DELETE FROM NormalizedTimes WHERE timepoint_id NOT IN (SELECT id FROM Timepoints)"
    )
    return {
        "normalized_inserted": inserted,
        "normalized_updated": updated,
        "normalized_orphans_removed": orphan_cur.rowcount,
        "unresolved_before": unresolved_before,
        "unresolved_after": unresolved_after,
    }


def reanchor_exact_borrowed_relationships(conn: sqlite3.Connection) -> dict[str, int]:
    """模块 1E：对精确年跨度 ≥20 年的借锚关系，仅当同实体已有精确同年(Δ=0)时间点且不违背关系引文时安全改锚。"""
    stats = {
        "reanchored_subject": 0,
        "reanchored_object": 0,
    }
    existing_edges = {
        (r[0], r[1], r[2])
        for r in conn.execute("SELECT subject_id, object_id, relation_type FROM Relationships")
    }
    # 预加载所有实体的 exact 时间点索引（含 lifecycle_effect，避免把存续关系或演变目标改锚至 deactivate/ignore 节点）
    exact_by_entity: dict[int, list[tuple[int, int, str]]] = {}
    for tid, eid, ys, le in conn.execute(
        """SELECT t.id, t.entity_id, n.year_start, t.lifecycle_effect
           FROM Timepoints t JOIN NormalizedTimes n ON n.timepoint_id=t.id
           WHERE n.time_type='exact' AND n.year_start IS NOT NULL
           ORDER BY t.id"""
    ):
        exact_by_entity.setdefault(eid, []).append((tid, ys, le or ""))

    cands = list(
        conn.execute(
            """SELECT r.id, r.relation_type, r.subject_id, r.object_id,
                      t1.entity_id AS e1, n1.year_start AS y1,
                      t2.entity_id AS e2, n2.year_start AS y2,
                      GROUP_CONCAT(c.quotation, ' || ') AS quotes
               FROM Relationships r
               JOIN Timepoints t1 ON t1.id=r.subject_id JOIN NormalizedTimes n1 ON n1.timepoint_id=t1.id
               JOIN Timepoints t2 ON t2.id=r.object_id JOIN NormalizedTimes n2 ON n2.timepoint_id=t2.id
               LEFT JOIN Citations c ON c.target_table='Relationships' AND c.target_id=r.id
               WHERE t1.entity_id != t2.entity_id
                 AND n1.time_type='exact' AND n2.time_type='exact'
                 AND ABS(n1.year_start - n2.year_start) >= 20
               GROUP BY r.id
               ORDER BY r.id"""
        )
    )

    for rid, rtype, sid, oid, e1, y1, e2, y2, quotes in cands:
        q_years = _extract_song_years_from_quote(quotes or "")
        # 非演变关系两端均不得改锚至 deactivate/ignore 终止点；前后演变目标端亦不得改锚至 deactivate/ignore
        allow_subj_deact = (rtype == "前后演变")
        e1_same_y2 = [
            tid for tid, yr, le in exact_by_entity.get(e1, [])
            if yr == y2 and tid != sid and le != "ignore" and (allow_subj_deact or le != "deactivate")
        ]
        e2_same_y1 = [
            tid for tid, yr, le in exact_by_entity.get(e2, [])
            if yr == y1 and tid != oid and le not in ("deactivate", "ignore")
        ]

        new_sid, new_oid = sid, oid
        # 规则 A：隶属类关系（上级旧锚点 y1 < 下级/官职新建年 y2），且上级已有精确同年 y2 节点
        if rtype in ("编制隶属", "上下级机构", "官职上下级") and y1 < y2:
            if e1_same_y2 and (y2 in q_years or y1 not in q_years):
                cand_s = e1_same_y2[0]
                if (cand_s, oid, rtype) not in existing_edges:
                    new_sid = cand_s
        # 规则 B：逆向借锚（y2 < y1），且目标已有精确同年 y1 节点并获引文支持（或演变边不违背 y2）
        if new_sid == sid and y2 < y1:
            if e2_same_y1 and (y1 in q_years or (rtype == "前后演变" and y2 not in q_years)):
                cand_o = e2_same_y1[0]
                if (sid, cand_o, rtype) not in existing_edges:
                    new_oid = cand_o
        # 规则 C：演变/统称/兼管，引文明确支持其中一端年份且对端已有精确同年节点
        if new_sid == sid and new_oid == oid and rtype in ("前后演变", "统称与实例", "兼管"):
            if y2 in q_years and y1 not in q_years and e1_same_y2:
                cand_s = e1_same_y2[0]
                if (cand_s, oid, rtype) not in existing_edges:
                    new_sid = cand_s
            elif y1 in q_years and y2 not in q_years and e2_same_y1:
                cand_o = e2_same_y1[0]
                if (sid, cand_o, rtype) not in existing_edges:
                    new_oid = cand_o

        if new_sid != sid:
            existing_edges.discard((sid, oid, rtype))
            conn.execute("UPDATE Relationships SET subject_id=? WHERE id=?", (new_sid, rid))
            existing_edges.add((new_sid, oid, rtype))
            stats["reanchored_subject"] += 1
        elif new_oid != oid:
            existing_edges.discard((sid, oid, rtype))
            conn.execute("UPDATE Relationships SET object_id=? WHERE id=?", (new_oid, rid))
            existing_edges.add((sid, new_oid, rtype))
            stats["reanchored_object"] += 1

    return stats


def extract_unambiguous_office_quota(
    inst_title: str,
    off_title: str,
    quote: str,
) -> tuple[int, int, str, str] | None:
    """高精度提取单官职无歧义员额：返回 `(qmin, qmax, matched_text, kind)` 或 `None`。

    严格规避误提取：
    - 剔除书名出处括号（如 `（同前书2之26）`）；
    - 短官职名匹配时前面不得紧邻修饰字（防 `大学士一人` 误配 `学士`）；
    - 前面紧邻顿号 `、` 的合计数不判为单官 `individual`（防 `副知、杂役、斗子八人` 误算为斗子独有 8 人）。
    """
    clean = _strip_source_parens(quote).strip()
    if not clean:
        return None

    # 模式 1：整条引文仅为极短纯员额（如 "二人。" / "一员。"）
    bare_body = clean.rstrip("。；，,.; \t")
    m_bare = _SINGLE_OR_RANGE_QUOTA_RE.match(bare_body)
    if m_bare:
        v1 = parse_chinese_or_arabic_int(m_bare.group(1))
        v2 = parse_chinese_or_arabic_int(m_bare.group(2)) if m_bare.group(2) else v1
        if v1 and v2 and v1 <= v2 <= 50000:
            return v1, v2, bare_body, "individual"

    # 模式 2：完整官职名或去机构前缀后的短官职名（>=2字）紧接数值+员/人/名
    candidates = [off_title]
    if inst_title and off_title.startswith(inst_title) and len(off_title) - len(inst_title) >= 2:
        candidates.append(off_title[len(inst_title):])
    # 亦支持 "X司/局/院/寺/监/省 + 官名" 的去前缀匹配
    pat_num = rf"(?:各)?({_NUM_TOKEN})(?:(?:[员人名])?\s*(?:[至到—\-~～]|或|（或|\(或)\s*({_NUM_TOKEN})\s*[员人名][）)]?|\s*[员人名])"
    for name in candidates:
        if len(name) < 2:
            continue
        pat = re.compile(rf"({re.escape(name)}){pat_num}")
        for m in pat.finditer(clean):
            start = m.start()
            prev_ch = clean[start - 1] if start > 0 else ""
            # 防“大学士一人”误匹配“学士”
            if prev_ch in _TITLE_PREFIX_BLOCKERS:
                continue
            # 防“副知、杂役、斗子八人”将合计数误当单职员额（除非显式带“各”）
            matched_full = m.group(0)
            if prev_ch in ("、", "与", "及", "并") and "各" not in matched_full:
                continue
            v1 = parse_chinese_or_arabic_int(m.group(2))
            v2 = parse_chinese_or_arabic_int(m.group(3)) if m.group(3) else v1
            if v1 and v2 and v1 <= v2 <= 50000:
                return v1, v2, matched_full, "individual"
    return None


def disambiguate_staffing_quotas(conn: sqlite3.Connection) -> dict[str, int]:
    """模块 5：修正 24 条非法 quantity_kind、显式标注非数字定额语义、高精度补全无歧义员额并消除 NULL 歧义。"""
    stats = {
        "bad_quantity_kind_fixed": 0,
        "non_numeric_scope_tagged": 0,
        "numeric_quota_rescued": 0,
        "empty_marked_unrecorded": 0,
    }

    # 1) 修正 R4280 quota_text 错抄（“专、副二人，副知一员” -> quota_text='副知一员'）
    r4280 = conn.execute(
        "SELECT quota_text, quota_min FROM Relationships WHERE id=4280 AND relation_type='编制隶属'"
    ).fetchone()
    if r4280 and r4280[0] == "二人" and r4280[1] == 1:
        conn.execute("UPDATE Relationships SET quota_text='副知一员' WHERE id=4280")

    # 2) 修复全部 quantity_kind IN ('increase', 'decrease')
    bad_rows = list(
        conn.execute(
            """SELECT id, staff_quota, quota_min, quota_max, quota_text, quota_scope
               FROM Relationships
               WHERE relation_type='编制隶属' AND quantity_kind IN ('increase', 'decrease')"""
        )
    )
    for rid, sq, qmin, qmax, qtext, _qscope in bad_rows:
        has_num = (qmin is not None) or (sq is not None)
        if has_num:
            qt = qtext or ""
            is_total = bool(re.search(r"(?:共|合计?|通置).*[员人名]", qt))
            new_kind = "total" if is_total else "individual"
            new_scope = "institution_total" if is_total else "per_office"
            conn.execute(
                "UPDATE Relationships SET quantity_kind=?, quota_scope=? WHERE id=?",
                (new_kind, new_scope, rid),
            )
        else:
            conn.execute(
                "UPDATE Relationships SET quantity_kind='unspecified', quota_scope=COALESCE(quota_scope, 'unrecorded') WHERE id=?",
                (rid,),
            )
        stats["bad_quantity_kind_fixed"] += 1

    # 3) 对有非数字 quota_text 但无数字员额的记录，明确写入 quota_scope（per_sub_unit / indeterminate / unrecorded）
    non_num_rows = list(
        conn.execute(
            """SELECT id, quota_text, quota_scope, quantity_kind
               FROM Relationships
               WHERE relation_type='编制隶属'
                 AND quota_min IS NULL AND staff_quota IS NULL
                 AND quota_text IS NOT NULL AND TRIM(quota_text) != ''"""
        )
    )
    for rid, qtext, qscope, qkind in non_num_rows:
        qt = qtext.strip()
        if _PER_SUB_UNIT_RE.search(qt):
            target_scope = "per_sub_unit"
        elif _INDETERMINATE_RE.search(qt):
            target_scope = "indeterminate"
        else:
            target_scope = "unrecorded"
        if qscope != target_scope or qkind != "unspecified":
            conn.execute(
                "UPDATE Relationships SET quota_scope=?, quantity_kind='unspecified' WHERE id=?",
                (target_scope, rid),
            )
            stats["non_numeric_scope_tagged"] += 1

    # 4) 从引文高精度补全“无员额且无 quota_text”的单一无歧义官职数字定额
    empty_rows = list(
        conn.execute(
            """SELECT r.id, e1.title AS inst, e2.title AS off,
                      (SELECT quotation FROM Citations c WHERE c.target_table='Relationships' AND c.target_id=r.id ORDER BY c.id LIMIT 1) AS q
               FROM Relationships r
               JOIN Timepoints t1 ON t1.id=r.subject_id JOIN Entities e1 ON e1.id=t1.entity_id
               JOIN Timepoints t2 ON t2.id=r.object_id JOIN Entities e2 ON e2.id=t2.entity_id
               WHERE r.relation_type='编制隶属'
                 AND r.quota_min IS NULL AND r.staff_quota IS NULL
                 AND (r.quota_text IS NULL OR TRIM(r.quota_text)='')"""
        )
    )
    for rid, inst, off, quote in empty_rows:
        res = extract_unambiguous_office_quota(inst or "", off or "", quote or "")
        if res is None:
            continue
        qmin, qmax, matched_text, kind = res
        conn.execute(
            """UPDATE Relationships
               SET staff_quota=?, quota_min=?, quota_max=?, quota_text=?,
                   quantity_kind=?, quota_scope='per_office'
               WHERE id=?""",
            (qmin if qmin == qmax else None, qmin, qmax, matched_text, kind, rid),
        )
        stats["numeric_quota_rescued"] += 1

    # 5) 剩余确实未载定额的编制隶属行，显式标明 quota_scope='unrecorded' 与 quantity_kind='unspecified'
    cur = conn.execute(
        """UPDATE Relationships
           SET quota_scope='unrecorded',
               quantity_kind=COALESCE(NULLIF(TRIM(quantity_kind), ''), 'unspecified')
           WHERE relation_type='编制隶属'
             AND quota_min IS NULL AND staff_quota IS NULL
             AND (quota_scope IS NULL OR TRIM(quota_scope)='')"""
    )
    stats["empty_marked_unrecorded"] = cur.rowcount

    # 顺带补齐有数字但 quantity_kind / quota_scope 为 NULL 的行
    conn.execute(
        """UPDATE Relationships
           SET quantity_kind=COALESCE(NULLIF(TRIM(quantity_kind), ''), 'individual'),
               quota_scope=COALESCE(NULLIF(TRIM(quota_scope), ''),
                   CASE WHEN quantity_kind='total' THEN 'institution_total' ELSE 'per_office' END)
           WHERE relation_type='编制隶属'
             AND (quota_min IS NOT NULL OR staff_quota IS NOT NULL)
             AND (quantity_kind IS NULL OR TRIM(quantity_kind)='' OR quota_scope IS NULL OR TRIM(quota_scope)='')"""
    )

    return stats


def sync_timeline_events_after_disambig(conn: sqlite3.Connection) -> dict[str, int]:
    """按 TimelineEvents 契约同步明确变更事件类型（不把 record 覆写到 unclassified）。"""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone():
        return {"te_event_type_synced": 0}
    cur = conn.execute(
        """UPDATE TimelineEvents
           SET event_type = (
               SELECT t.event_type FROM Timepoints t WHERE 'T' || t.id = TimelineEvents.source_key
           )
           WHERE source_key LIKE 'T%'
             AND EXISTS (
                 SELECT 1 FROM Timepoints t
                 WHERE 'T' || t.id = TimelineEvents.source_key
                   AND t.event_type != 'record'
                   AND t.event_type != TimelineEvents.event_type
             )"""
    )
    return {"te_event_type_synced": cur.rowcount}


def create_online_backup(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        dst.unlink()
    with closing(sqlite3.connect(f"file:{src.resolve()}?mode=ro", uri=True)) as sconn:
        with closing(sqlite3.connect(dst)) as dconn:
            sconn.backup(dconn)


def apply_mod4_incremental(
    conn: sqlite3.Connection,
    mod4_db_path: Path,
    now: str,
) -> dict[str, int]:
    """模块 4：按 ID 增量合入 `bigdata` `atomic-4axis-v2.5` 旁路库（绝不清空其他记录既有 AO）。"""
    stats = {
        "tp_processed": 0,
        "tp_upgraded_from_record": 0,
        "tp_resolved_from_pending": 0,
        "tp_legacy_inst_unified_v25": 0,
        "tp_became_non_change": 0,
        "tp_still_pending": 0,
        "tp_atomic_ops_inserted": 0,
        "rel_processed": 0,
        "rel_resolved_from_pending": 0,
        "rel_atomic_ops_inserted": 0,
    }
    prec_map = A_UP._load_precision_map(conn)
    cur_tp = {
        r[0]: (r[1] or "", r[2] or "", r[3] or "", r[4] or "", r[5] or "")
        for r in conn.execute(
            "SELECT id, event_type, lifecycle_effect, duty_state, change_type, change_review_status FROM Timepoints"
        )
    }
    legacy_inst_tps = {
        r[0]
        for r in conn.execute(
            "SELECT DISTINCT timepoint_id FROM AtomicOperations WHERE source_run='deterministic-backfill:inst' AND timepoint_id IS NOT NULL"
        )
    }
    cur_rel = {
        r[0]: (r[1], r[2], r[3] or "", r[4] or "")
        for r in conn.execute(
            "SELECT id, subject_id, object_id, relation_subtype, change_review_status FROM Relationships"
        )
    }

    with closing(sqlite3.connect(f"file:{mod4_db_path.resolve()}?mode=ro", uri=True)) as src:
        src.row_factory = sqlite3.Row
        src_tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}

        if "TimepointJudgments" in src_tables:
            for r in src.execute("SELECT * FROM TimepointJudgments WHERE error = ''"):
                tp_id = int(r["timepoint_id"])
                if tp_id not in cur_tp:
                    continue
                old_et, old_le, old_ds, _old_ct, old_rs = cur_tp[tp_id]
                grp, ctype, rstatus = A_UP._normalize_judgment_change_fields(
                    r["focal_subtypes"], r["review_status"], int(r["nominal_empty_shell"] or 0)
                )
                quote_ok = int(r["quote_verbatim"] or 0) == 1

                # 保护：若原本为“已归类”旧机构时间点，而新跑结果仅因引文空格/格式未逐字命中掉入待核、且原子操作已给出明确细类，不降级其已归类状态
                if old_rs == "已归类" and rstatus == "待核" and not quote_ok:
                    continue

                updates: dict[str, Any] = {
                    "change_group": grp,
                    "change_type": ctype,
                    "change_review_status": rstatus,
                }
                if rstatus == "已归类" and quote_ok:
                    s_le = (r["suggested_lifecycle_effect"] or "").strip()
                    if s_le in A_UP.VALID_LIFECYCLE_EFFECTS and s_le != old_le:
                        # 若当前已有明确 activate/deactivate，除非模型也明确给出，不轻易覆盖为 preserve
                        if not (old_le in ("activate", "deactivate") and s_le == "preserve"):
                            updates["lifecycle_effect"] = s_le
                    s_ds = (r["suggested_duty_state"] or "").strip()
                    if s_ds in A_UP.VALID_DUTY_STATES and s_ds != old_ds:
                        updates["duty_state"] = s_ds
                    elif int(r["nominal_empty_shell"] or 0) == 1 and not old_ds:
                        updates["duty_state"] = "residual"
                    s_et = (r["suggested_event_type"] or "").strip()
                    if s_et in A_UP.VALID_EVENT_TYPES and s_et != old_et:
                        if s_et != "record" or old_et in ("", "record"):
                            updates["event_type"] = s_et
                elif rstatus == "非变化":
                    if old_le == "preserve":
                        updates["lifecycle_effect"] = "attest"

                cols_sql = ", ".join(f"{k}=?" for k in updates)
                conn.execute(f"UPDATE Timepoints SET {cols_sql} WHERE id=?", (*updates.values(), tp_id))
                stats["tp_processed"] += 1
                if old_et == "record" and old_rs == "" and rstatus == "已归类":
                    stats["tp_upgraded_from_record"] += 1
                if old_rs == "待核" and rstatus in ("已归类", "非变化"):
                    stats["tp_resolved_from_pending"] += 1
                if tp_id in legacy_inst_tps:
                    stats["tp_legacy_inst_unified_v25"] += 1
                if rstatus == "非变化":
                    stats["tp_became_non_change"] += 1
                elif rstatus == "待核":
                    stats["tp_still_pending"] += 1

                # 仅替换当前 tp_id 的 AtomicOperations 行，保留其余时间点不动
                conn.execute("DELETE FROM AtomicOperations WHERE timepoint_id=?", (tp_id,))
                source_run = f"{r['prompt_version'] or 'atomic-4axis-v2.5'}:tp"
                op_rows = A_UP._extract_atomic_op_rows(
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

        if "RelationJudgments" in src_tables:
            for r in src.execute("SELECT * FROM RelationJudgments WHERE error = ''"):
                rid = int(r["relation_id"])
                if rid not in cur_rel:
                    continue
                sub_tp, obj_tp, old_sub, old_rs = cur_rel[rid]
                grp, ctype, rstatus = A_UP._normalize_judgment_change_fields(
                    r["focal_subtypes"], r["review_status"], 0
                )
                quote_ok = int(r["quote_verbatim"] or 0) == 1
                reason_txt = (r["reason"] or "").strip()
                if old_rs == "已归类" and rstatus == "待核" and not quote_ok:
                    continue
                # 防护：若模型理由明确指出条目抵牾或非直接承接，不强行标记为已归类；属辞典抵牾者登记 DataConflicts(coexist)
                if rstatus == "已归类" and any(k in reason_txt for k in ("相互抵牾", "非直接承接", "不能据关系引文径判")):
                    grp, ctype, rstatus = "待核", "待核", "待核"
                    if "抵牾" in reason_txt:
                        _upsert_coexist_conflict(
                            conn,
                            entity_id=int(r["source_entity_id"]) if r["source_entity_id"] else None,
                            timepoint_id=sub_tp,
                            relation_id=rid,
                            conflict_type="dictionary_conflict",
                            summary=f"关系 R{rid}（{r['source_title']}→{r['target_title']}）：{reason_txt[:180]}",
                            sources=json.loads(r["quotes_json"] or "[]"),
                            now=now,
                        )

                updates = {
                    "change_group": grp,
                    "change_type": ctype,
                    "change_review_status": rstatus,
                }
                if rstatus == "已归类" and quote_ok:
                    s_sub = (r["suggested_relation_subtype"] or "").strip()
                    if s_sub in A_UP.VALID_REL_SUBTYPES and s_sub != old_sub:
                        updates["relation_subtype"] = s_sub

                cols_sql = ", ".join(f"{k}=?" for k in updates)
                conn.execute(f"UPDATE Relationships SET {cols_sql} WHERE id=?", (*updates.values(), rid))
                stats["rel_processed"] += 1
                if old_rs == "待核" and rstatus in ("已归类", "非变化"):
                    stats["rel_resolved_from_pending"] += 1

                conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
                p1, p2 = prec_map.get(sub_tp, "unknown"), prec_map.get(obj_tp, "unknown")
                eprec = "exact" if "exact" in (p1, p2) else ("bounded" if "bounded" in (p1, p2) else "unknown")
                source_run = f"{r['prompt_version'] or 'atomic-4axis-v2.5'}:rel"
                op_rows = A_UP._extract_atomic_op_rows(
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

    return stats


def run_disambiguation(db_path: Path, *, mod4_db_path: Path | None = None) -> dict[str, Any]:
    now = datetime.now().isoformat(timespec="seconds")
    report: dict[str, Any] = {"db_path": str(db_path), "timestamp": now}
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        with conn:
            if mod4_db_path is not None:
                report["module4_llm_merge"] = apply_mod4_incremental(conn, mod4_db_path, now)
            report["module1_special"] = fix_ungrounded_and_special_evolutions(conn, now)
            report["module1_self_loops"] = clean_self_loop_evolutions(conn)
            report["module3_lifecycle"] = fix_lifecycle_and_zombie_institutions(conn, now)
            report["module2_times"] = refresh_normalized_times(conn)
            report["module1_reanchor"] = reanchor_exact_borrowed_relationships(conn)
            report["module5_staffing"] = disambiguate_staffing_quotas(conn)
            report["timeline_sync"] = sync_timeline_events_after_disambig(conn)
            if mod4_db_path is not None:
                report["polish_edge_actions"] = POLISH.backfill_relationship_edge_actions(conn)
                report["polish_timeline_sync"] = POLISH.sync_timeline_events(conn)

        fk_errors = list(conn.execute("PRAGMA foreign_key_check"))
        integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
        report["integrity"] = {
            "foreign_key_errors": len(fk_errors),
            "integrity_check": integrity,
        }
        if fk_errors:
            raise RuntimeError(f"外键完整性校验失败：{fk_errors[:5]}")
        if integrity != ["ok"]:
            raise RuntimeError(f"SQLite 完整性校验失败：{integrity}")
    return report


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES_DB)
    ap.add_argument("--mod4-db", type=Path, help="可选：bigdata 模块四 atomic-4axis-v2.5 旁路库路径，增量合入")
    ap.add_argument("--out-db", type=Path, help="复制到该新路径并在副本上执行演练，不改源库")
    ap.add_argument("--in-place", action="store_true", help="直接写入源库（自动先创建 SQLite 在线备份）")
    ap.add_argument("--backup-dir", type=Path, help="与 --in-place 配合指定在线备份目录（默认源库同目录）")
    args = ap.parse_args(argv)

    if bool(args.out_db) == bool(args.in_place):
        ap.error("必须二选一指定 --out-db（副本演练）或 --in-place（在线备份后就地更新）")

    if args.out_db:
        create_online_backup(args.entries_db, args.out_db)
        target_db = args.out_db
    else:
        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        bdir = args.backup_dir or args.entries_db.parent
        backup_path = bdir / f"{args.entries_db.stem}.pre_disambig_v1_{ts}.db"
        create_online_backup(args.entries_db, backup_path)
        print(f"[在线备份] {backup_path}", flush=True)
        target_db = args.entries_db

    report = run_disambiguation(target_db, mod4_db_path=args.mod4_db)
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
