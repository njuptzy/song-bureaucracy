#!/usr/bin/env python3
"""P1 数据库 Schema 升级与确定性脏边清洗脚本（对齐《09_形式化框架与演变分类.md》）。

安全边界：
- 必须显式指定 `--db <路径>`，禁止无参数默认写入正式库；
- 执行写入前强制使用 SQLite 在线备份接口（`sqlite3.Connection.backup`）生成一致性文件级备份；
- 全部 DDL 与确定性回填均幂等（可重复执行），不删除任何既有表或旧列，保证前后端 100% 向后兼容。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

# ── 中文数字与区间员额解析 ────────────────────────────────────────────────────
_CN_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_NUM_RE = re.compile(r"[一二两三四五六七八九十百千万零〇]+")
_ARABIC_RANGE_RE = re.compile(r"(\d+)\s*(?:[-—~～至到或及]|至)\s*(\d+)")
_CN_RANGE_RE = re.compile(r"([一二两三四五六七八九十百千万]+)\s*(?:[至到或]|人或|员或|名或)\s*([一二两三四五六七八九十百千万]+)")
_ARABIC_SINGLE_RE = re.compile(r"(\d+)")

_CLERK_KEYWORDS = ("吏", "贴书", "手分", "书令史", "典事", "守当官", "专知官", "副知", "库子", "秤子", "书史", "局史", "攒司", "贴司", "胥")
_ARTISAN_KEYWORDS = ("匠", "药童", "乐工", "绣工", "作坊", "杂役")
_SOLDIER_KEYWORDS = ("兵", "军", "指挥", "厢军", "禁军", "校", "卒")
_COLLECTIVE_CLASS_SUFFIXES = ("班",)

_PRIMARY_SOURCE_MARKERS = (
    "《宋史", "《宋会要", "《长编", "《续资治通鉴长编", "《要录", "《建炎以来系年要录",
    "《朝野杂记", "《建炎以来朝野杂记", "《玉海", "《通考", "《文献通考", "《咸淳临安志",
    "《十朝纲要", "《合璧", "《职官分纪", "《分纪", "《春明退朝录", "《事物纪原",
)


def parse_cn_number(token: str) -> int | None:
    """将常见宋代官制中文数字（1–99999）转为整数。"""
    s = (token or "").strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    total = 0
    section = 0
    num = 0
    for ch in s:
        if ch in _CN_DIGIT:
            num = _CN_DIGIT[ch]
        elif ch == "十":
            section += (num if num else 1) * 10
            num = 0
        elif ch == "百":
            section += (num if num else 1) * 100
            num = 0
        elif ch == "千":
            section += (num if num else 1) * 1000
            num = 0
        elif ch == "万":
            section = (section + num) * 10000
            total += section
            section = 0
            num = 0
        else:
            return None
    val = total + section + num
    return val if val > 0 else None


def parse_quota_bounds(staff_quota: Any, quota_text: str | None) -> tuple[int | None, int | None]:
    """从 staff_quota 与 quota_text 确定性解析 (quota_min, quota_max)；无常员/不定员返回 (None, None)。"""
    qt = (quota_text or "").strip()
    if any(k in qt for k in ("无常员", "不定员", "无定员", "无定数", "不限员")):
        return (None, None)

    m_ar = _ARABIC_RANGE_RE.search(qt)
    if m_ar:
        a, b = int(m_ar.group(1)), int(m_ar.group(2))
        return (min(a, b), max(a, b))

    m_cn = _CN_RANGE_RE.search(qt)
    if m_cn:
        a, b = parse_cn_number(m_cn.group(1)), parse_cn_number(m_cn.group(2))
        if a is not None and b is not None:
            return (min(a, b), max(a, b))

    if staff_quota is not None:
        try:
            q_int = int(staff_quota)
            if q_int > 0:
                return (q_int, q_int)
        except (TypeError, ValueError):
            pass

    if qt:
        m_single = _ARABIC_SINGLE_RE.search(qt)
        if m_single:
            val = int(m_single.group(1))
            if val > 0:
                return (val, val)
        m_cn_single = _CN_NUM_RE.search(qt)
        if m_cn_single:
            val = parse_cn_number(m_cn_single.group(0))
            if val is not None:
                return (val, val)
    return (None, None)


def infer_staff_group(staff_role: str | None, staff_type: str | None, office_title: str | None) -> str:
    """将编制关系人员口径归一到 4 个互斥分层：official | clerk | artisan | soldier。"""
    role = (staff_role or "").strip()
    stype = (staff_type or "").strip()
    title = (office_title or "").strip()
    if role == "吏人" or any(k in stype for k in _CLERK_KEYWORDS):
        return "clerk"
    if role == "兵匠":
        if any(k in (stype + title) for k in ("兵", "指挥", "厢军")) and "匠" not in (stype + title):
            return "soldier"
        return "artisan"
    if any(k in stype for k in _ARTISAN_KEYWORDS):
        return "artisan"
    if any(k in stype for k in _SOLDIER_KEYWORDS) and "使" not in stype and "官" not in stype:
        return "soldier"
    if not role and not stype:
        if any(k in title for k in _CLERK_KEYWORDS) and "官" not in title and "使" not in title:
            return "clerk"
        if any(k in title for k in _ARTISAN_KEYWORDS):
            return "artisan"
    return "official"


def infer_officer_class(
    officer_type: str | None,
    nature: str | None,
    category: str | None,
) -> str | None:
    """将官职零散属性归一为规范类别：zhishi | chaiqian | jilu | xunjue | clerk | artisan | soldier。"""
    blob = " ".join(x for x in (officer_type, nature, category) if x)
    if not blob:
        return None
    if any(k in blob for k in ("寄禄", "阶官", "散官", "文阶", "武阶", "环卫")):
        return "jilu"
    if any(k in blob for k in ("勋官", "封爵", "爵号", "功臣", "加官")):
        return "xunjue"
    if "差遣" in blob:
        return "chaiqian"
    if any(k in blob for k in ("职事官", "正官", "本官")):
        return "zhishi"
    if any(k in blob for k in _CLERK_KEYWORDS):
        return "clerk"
    if any(k in blob for k in _ARTISAN_KEYWORDS):
        return "artisan"
    if any(k in blob for k in ("军职", "军官", "禁军", "厢军")):
        return "soldier"
    return None


def infer_source_tier(citation: str | None) -> str:
    """区分现代辞典词条（dictionary）与宋代一手原典（primary_source）。"""
    c = (citation or "").strip()
    if not c:
        return "dictionary"
    if "宋代官制辞典" in c or re.search(r"第\s*\d+\s*页", c) or re.match(r"^[^《]+(?:·|—|-)\d+", c):
        return "dictionary"
    if any(m in c for m in _PRIMARY_SOURCE_MARKERS):
        return "primary_source"
    return "dictionary"


def create_online_backup(db_path: Path, backup_dir: Path | None = None) -> Path:
    """使用 SQLite 在线备份接口创建一致性文件级备份（不会漏掉 WAL）。"""
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    target_dir = backup_dir or db_path.parent
    target_dir.mkdir(parents=True, exist_ok=True)
    backup_path = target_dir / f"{db_path.stem}.pre_formal_v1_{ts}{db_path.suffix}"
    with closing(sqlite3.connect(f"file:{db_path.resolve()}?mode=ro", uri=True)) as src:
        with closing(sqlite3.connect(backup_path)) as dst:
            src.backup(dst)
    return backup_path


def _ensure_column(conn: sqlite3.Connection, table: str, col: str, col_def: str) -> bool:
    existing = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
    if col in existing:
        return False
    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")
    return True


def migrate_database(db_path: Path, *, create_backup: bool = True, backup_dir: Path | None = None) -> dict[str, Any]:
    """对目标数据库执行幂等 P1 Schema 升级、确定性回填与脏边清洗。"""
    backup_path = create_online_backup(db_path, backup_dir=backup_dir) if create_backup else None
    now = datetime.now().isoformat(timespec="seconds")
    summary: dict[str, Any] = {
        "db_path": str(db_path),
        "backup_path": str(backup_path) if backup_path else None,
        "added_columns": [],
        "created_tables": [],
        "dirty_edges_fixed": {},
        "conflicts_logged": 0,
        "canonical_entity_links": 0,
        "backfill_counts": {},
    }

    with closing(sqlite3.connect(db_path)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=OFF")

        existing_tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}

        # ── 1. 新增 5 张形式化模型核心表 ─────────────────────────────────────
        new_tables_ddl = {
            "Duties": """
                CREATE TABLE IF NOT EXISTS Duties (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    canonical_name TEXT NOT NULL,
                    category TEXT,
                    description TEXT,
                    parent_duty_id INTEGER REFERENCES Duties(id),
                    notes TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
            """,
            "DutyAssignments": """
                CREATE TABLE IF NOT EXISTS DutyAssignments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    duty_id INTEGER NOT NULL REFERENCES Duties(id),
                    holder_timepoint_id INTEGER REFERENCES Timepoints(id),
                    holder_entity_id INTEGER NOT NULL REFERENCES Entities(id),
                    holder_type TEXT NOT NULL CHECK (holder_type IN ('institution', 'office')),
                    edge_action TEXT NOT NULL CHECK (edge_action IN ('assign', 'revoke', 'attest')),
                    is_shared INTEGER NOT NULL DEFAULT 0,
                    scope_note TEXT,
                    evidence_precision TEXT CHECK (evidence_precision IN ('exact', 'bounded', 'unknown')),
                    citation_id INTEGER REFERENCES Citations(id),
                    created_at TEXT NOT NULL
                )
            """,
            "DutyEvolutions": """
                CREATE TABLE IF NOT EXISTS DutyEvolutions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source_duty_id INTEGER NOT NULL REFERENCES Duties(id),
                    target_duty_id INTEGER NOT NULL REFERENCES Duties(id),
                    timepoint_id INTEGER REFERENCES Timepoints(id),
                    op_type TEXT NOT NULL CHECK (op_type IN ('split', 'merge')),
                    citation_id INTEGER REFERENCES Citations(id),
                    created_at TEXT NOT NULL
                )
            """,
            "AtomicOperations": """
                CREATE TABLE IF NOT EXISTS AtomicOperations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timepoint_id INTEGER REFERENCES Timepoints(id),
                    relation_id INTEGER REFERENCES Relationships(id),
                    axis TEXT NOT NULL CHECK (axis IN ('A', 'B', 'C', 'D')),
                    op TEXT NOT NULL,
                    edge_kind TEXT CHECK (edge_kind IN ('E_H', 'E_S', 'E_D', 'E_T') OR edge_kind IS NULL),
                    subtype_code INTEGER,
                    subtype_label TEXT,
                    source_ids_json TEXT,
                    target_ids_json TEXT,
                    payload_json TEXT,
                    evidence_precision TEXT CHECK (evidence_precision IN ('exact', 'bounded', 'unknown') OR evidence_precision IS NULL),
                    source_run TEXT,
                    review_status TEXT,
                    created_at TEXT NOT NULL
                )
            """,
            "DataConflicts": """
                CREATE TABLE IF NOT EXISTS DataConflicts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entity_id INTEGER REFERENCES Entities(id),
                    timepoint_id INTEGER REFERENCES Timepoints(id),
                    relation_id INTEGER REFERENCES Relationships(id),
                    conflict_type TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    sources_json TEXT,
                    resolution_status TEXT NOT NULL DEFAULT 'open' CHECK (resolution_status IN ('open', 'resolved', 'coexist')),
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
            """,
        }
        with conn:
            for tbl, ddl in new_tables_ddl.items():
                conn.execute(ddl)
                if tbl not in existing_tables:
                    summary["created_tables"].append(tbl)

            # 索引
            for idx_ddl in (
                "CREATE INDEX IF NOT EXISTS idx_duty_assign_duty ON DutyAssignments(duty_id)",
                "CREATE INDEX IF NOT EXISTS idx_duty_assign_holder ON DutyAssignments(holder_entity_id, holder_timepoint_id)",
                "CREATE INDEX IF NOT EXISTS idx_duty_evol_src ON DutyEvolutions(source_duty_id, target_duty_id)",
                "CREATE INDEX IF NOT EXISTS idx_atomic_ops_tp ON AtomicOperations(timepoint_id)",
                "CREATE INDEX IF NOT EXISTS idx_atomic_ops_rel ON AtomicOperations(relation_id)",
                "CREATE INDEX IF NOT EXISTS idx_atomic_ops_axis ON AtomicOperations(axis, op, subtype_code)",
                "CREATE INDEX IF NOT EXISTS idx_data_conflicts_rel ON DataConflicts(relation_id, conflict_type)",
                "CREATE INDEX IF NOT EXISTS idx_data_conflicts_ent ON DataConflicts(entity_id, resolution_status)",
            ):
                conn.execute(idx_ddl)

            # ── 2. 扩展既有 4 张主表列（只增不删，向后兼容） ──────────────────
            col_specs = [
                ("Entities", "canonical_entity_id", "INTEGER"),
                ("Entities", "identity_note", "TEXT"),
                ("Timepoints", "attr_officer_class", "TEXT"),
                ("Relationships", "edge_action", "TEXT"),
                ("Relationships", "control_mode", "TEXT"),
                ("Relationships", "evidence_precision", "TEXT"),
                ("Relationships", "staff_group", "TEXT"),
                ("Relationships", "quota_min", "INTEGER"),
                ("Relationships", "quota_max", "INTEGER"),
                ("Relationships", "quota_scope", "TEXT"),
                ("Citations", "source_tier", "TEXT"),
                ("Citations", "source_doc_id", "TEXT"),
            ]
            for tbl, col, cdef in col_specs:
                if _ensure_column(conn, tbl, col, cdef):
                    summary["added_columns"].append(f"{tbl}.{col}")

            # ── 3. 清理确定性跨类型脏边（91 条违背图域约束边） ────────────────
            dirty_rows = list(conn.execute("""
                SELECT r.id, r.subject_id, r.object_id, r.relation_type, r.relation_subtype,
                       e1.id AS s_eid, e1.title AS s_title, e1.type AS s_type,
                       e2.id AS o_eid, e2.title AS o_title, e2.type AS o_type
                FROM Relationships r
                JOIN Timepoints t1 ON r.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
                JOIN Timepoints t2 ON r.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
                WHERE (r.relation_type = '编制隶属' AND NOT (e1.type = '机构' AND e2.type = '官职'))
                   OR (r.relation_type = '官职上下级' AND NOT (e1.type = '官职' AND e2.type = '官职'))
                   OR (r.relation_type = '上下级机构' AND NOT (e1.type = '机构' AND e2.type = '机构'))
                   OR (r.relation_type = '前后演变' AND e1.type != e2.type)
                ORDER BY r.id
            """))

            fixed_counts: dict[str, int] = {}
            conflicts_logged = 0
            existing_conflicts = {
                (r[0], r[1])
                for r in conn.execute("SELECT relation_id, conflict_type FROM DataConflicts WHERE relation_id IS NOT NULL")
            }

            for r in dirty_rows:
                rid = r["id"]
                rt, st, ot = r["relation_type"], r["s_type"], r["o_type"]
                if rt == "编制隶属" and st == "机构" and ot == "机构":
                    # 机构 → 机构 误标为编制隶属，改为上下级机构（若完全同端点已存在则删除重复）
                    dup = conn.execute(
                        "SELECT id FROM Relationships WHERE subject_id=? AND object_id=? AND relation_type='上下级机构' AND id!=?",
                        (r["subject_id"], r["object_id"], rid),
                    ).fetchone()
                    if dup:
                        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
                        fixed_counts["inst_inst_staff_dedup_deleted"] = fixed_counts.get("inst_inst_staff_dedup_deleted", 0) + 1
                    else:
                        conn.execute("UPDATE Relationships SET relation_type='上下级机构' WHERE id=?", (rid,))
                        fixed_counts["inst_inst_staff_to_hierarchy"] = fixed_counts.get("inst_inst_staff_to_hierarchy", 0) + 1
                elif rt == "编制隶属" and st == "官职" and ot == "官职":
                    # 内侍省内侍班/祗候班/寄班等统称班类 → 统称与实例；其余具体高下官职 → 官职上下级
                    is_collective = str(r["s_title"] or "").endswith(_COLLECTIVE_CLASS_SUFFIXES)
                    new_rt = "统称与实例" if is_collective else "官职上下级"
                    dup = conn.execute(
                        "SELECT id FROM Relationships WHERE subject_id=? AND object_id=? AND relation_type=? AND id!=?",
                        (r["subject_id"], r["object_id"], new_rt, rid),
                    ).fetchone()
                    if dup:
                        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
                        fixed_counts["off_off_staff_dedup_deleted"] = fixed_counts.get("off_off_staff_dedup_deleted", 0) + 1
                    else:
                        conn.execute("UPDATE Relationships SET relation_type=? WHERE id=?", (new_rt, rid))
                        key = "off_off_staff_to_collective" if is_collective else "off_off_staff_to_hierarchy"
                        fixed_counts[key] = fixed_counts.get(key, 0) + 1
                else:
                    # 跨实体类型的前后演变（如银台司封驳房→给事中，实为职事移交）或官职上下级指向机构：登记至 DataConflicts 待 P3/P4 语义迁移
                    if (rid, "cross_type_relation") not in existing_conflicts:
                        conn.execute(
                            """INSERT INTO DataConflicts
                               (entity_id, timepoint_id, relation_id, conflict_type, summary, sources_json, resolution_status, created_at, updated_at)
                               VALUES (?, ?, ?, 'cross_type_relation', ?, ?, 'open', ?, ?)""",
                            (
                                r["s_eid"],
                                r["subject_id"],
                                rid,
                                f"跨类型关系 R{rid}：{r['s_title']}({st}) --[{rt}]--> {r['o_title']}({ot})，需按职事移交或端点修正处理",
                                json.dumps({"subject_id": r["subject_id"], "object_id": r["object_id"], "relation_type": rt}, ensure_ascii=False),
                                now,
                                now,
                            ),
                        )
                        existing_conflicts.add((rid, "cross_type_relation"))
                        conflicts_logged += 1

            summary["dirty_edges_fixed"] = fixed_counts
            summary["conflicts_logged"] = conflicts_logged

            # ── 4. 确定性回填 Citations.source_tier ───────────────────────────
            cit_updated = 0
            for r in conn.execute("SELECT id, citation FROM Citations WHERE source_tier IS NULL"):
                tier = infer_source_tier(r["citation"])
                conn.execute("UPDATE Citations SET source_tier=? WHERE id=?", (tier, r["id"]))
                cit_updated += 1
            summary["backfill_counts"]["citations_source_tier"] = cit_updated

            # ── 5. 确定性回填 Timepoints.attr_officer_class ───────────────────
            oc_updated = 0
            for r in conn.execute("""
                SELECT t.id, t.attr_officer_type, t.attr_nature, t.attr_category
                FROM Timepoints t JOIN Entities e ON t.entity_id = e.id
                WHERE e.type = '官职' AND t.attr_officer_class IS NULL
            """):
                oc = infer_officer_class(r["attr_officer_type"], r["attr_nature"], r["attr_category"])
                if oc:
                    conn.execute("UPDATE Timepoints SET attr_officer_class=? WHERE id=?", (oc, r["id"]))
                    oc_updated += 1
            summary["backfill_counts"]["timepoints_officer_class"] = oc_updated

            # ── 6. 确定性回填 Relationships 编制分组、区间员额、控制模式与证据精度 ──
            nt_map: dict[int, str] = {}
            if "NormalizedTimes" in existing_tables:
                for r in conn.execute("SELECT timepoint_id, time_type FROM NormalizedTimes"):
                    nt_map[r["timepoint_id"]] = r["time_type"] or ""

            def _prec(tp1: int, tp2: int) -> str:
                t1, t2 = nt_map.get(tp1, ""), nt_map.get(tp2, "")
                if "exact" in (t1, t2):
                    return "exact"
                if "bounded" in (t1, t2) or "range" in (t1, t2):
                    return "bounded"
                return "unknown"

            rel_prec_updated = 0
            rel_staff_updated = 0
            rel_mode_updated = 0
            for r in conn.execute("""
                SELECT r.id, r.subject_id, r.object_id, r.relation_type, r.staff_role, r.staff_type,
                       r.staff_quota, r.quota_text, r.quantity_kind, r.evidence_precision,
                       r.control_mode, r.staff_group, r.quota_min, r.quota_max,
                       e2.title AS o_title
                FROM Relationships r
                JOIN Timepoints t2 ON r.object_id = t2.id
                JOIN Entities e2 ON t2.entity_id = e2.id
            """):
                updates: dict[str, Any] = {}
                if r["evidence_precision"] is None:
                    updates["evidence_precision"] = _prec(r["subject_id"], r["object_id"])
                    rel_prec_updated += 1
                if r["control_mode"] is None:
                    if r["relation_type"] == "上下级机构":
                        updates["control_mode"] = "actual"
                        rel_mode_updated += 1
                    elif r["relation_type"] == "兼管":
                        updates["control_mode"] = "dual"
                        rel_mode_updated += 1
                if r["relation_type"] == "编制隶属":
                    if r["staff_group"] is None:
                        updates["staff_group"] = infer_staff_group(r["staff_role"], r["staff_type"], r["o_title"])
                        rel_staff_updated += 1
                    if r["quota_min"] is None and r["quota_max"] is None:
                        qmin, qmax = parse_quota_bounds(r["staff_quota"], r["quota_text"])
                        if qmin is not None:
                            updates["quota_min"] = qmin
                            updates["quota_max"] = qmax
                    if r["quantity_kind"] == "total" and r["quota_min"] is not None:
                        updates["quota_scope"] = "institution_total"
                    elif r["quantity_kind"] == "individual":
                        updates["quota_scope"] = "per_office"
                if updates:
                    cols_sql = ", ".join(f"{k}=?" for k in updates)
                    conn.execute(f"UPDATE Relationships SET {cols_sql} WHERE id=?", (*updates.values(), r["id"]))

            summary["backfill_counts"]["relationships_evidence_precision"] = rel_prec_updated
            summary["backfill_counts"]["relationships_control_mode"] = rel_mode_updated
            summary["backfill_counts"]["relationships_staff_group"] = rel_staff_updated

            # ── 7. 确定性回填 Entities.canonical_entity_id（纯改名双实体同体归并） ──
            # 仅合并同类型、无其他分合冲突的纯改名边（change_type='改名' 或 relation_subtype='演变·改称'）
            ent_earliest: dict[int, tuple[int, int]] = {}
            if "NormalizedTimes" in existing_tables:
                for r in conn.execute("""
                    SELECT t.entity_id, MIN(COALESCE(nt.year_start, 9999)) AS min_y
                    FROM Timepoints t LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
                    GROUP BY t.entity_id
                """):
                    ent_earliest[r["entity_id"]] = (r["min_y"], r["entity_id"])

            parent_uf: dict[int, int] = {}

            def uf_find(x: int) -> int:
                while parent_uf.get(x, x) != x:
                    parent_uf[x] = parent_uf.get(parent_uf[x], parent_uf[x])
                    x = parent_uf[x]
                return x

            def uf_union(a: int, b: int) -> None:
                ra, rb = uf_find(a), uf_find(b)
                if ra == rb:
                    return
                ka = ent_earliest.get(ra, (9999, ra))
                kb = ent_earliest.get(rb, (9999, rb))
                if ka <= kb:
                    parent_uf[rb] = ra
                else:
                    parent_uf[ra] = rb

            for r in conn.execute("""
                SELECT e1.id AS id1, e2.id AS id2
                FROM Relationships r
                JOIN Timepoints t1 ON r.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
                JOIN Timepoints t2 ON r.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
                WHERE r.relation_type = '前后演变'
                  AND e1.type = e2.type AND e1.id != e2.id
                  AND (r.change_type IN ('改名', '机构改名', '官职改称') OR r.relation_subtype = '演变·改称')
            """):
                uf_union(r["id1"], r["id2"])

            canon_links = 0
            for r in conn.execute("SELECT id FROM Entities WHERE canonical_entity_id IS NULL"):
                eid = r["id"]
                root = uf_find(eid)
                conn.execute("UPDATE Entities SET canonical_entity_id=? WHERE id=?", (root, eid))
                if root != eid:
                    canon_links += 1
            summary["canonical_entity_links"] = canon_links

        # ── 8. 迁移后一致性自检 ──────────────────────────────────────────────
        integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
        rem_inst_staff = conn.execute("""
            SELECT COUNT(*) FROM Relationships r
            JOIN Timepoints t1 ON r.subject_id = t1.id JOIN Entities e1 ON t1.entity_id = e1.id
            JOIN Timepoints t2 ON r.object_id = t2.id JOIN Entities e2 ON t2.entity_id = e2.id
            WHERE r.relation_type = '编制隶属' AND NOT (e1.type = '机构' AND e2.type = '官职')
        """).fetchone()[0]
        summary["integrity_check"] = integrity
        summary["remaining_invalid_staff_edges"] = rem_inst_staff
        if integrity != ["ok"] or rem_inst_staff != 0:
            raise RuntimeError(f"迁移校验失败：integrity={integrity}, remaining_invalid_staff_edges={rem_inst_staff}")

    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="P1 形式化建模 Schema 升级与确定性脏边清洗脚本")
    ap.add_argument("--db", type=Path, required=True, help="目标 SQLite 数据库路径（禁止默认指向正式库）")
    ap.add_argument("--no-backup", action="store_true", help="仅限测试临时库：跳过备份")
    ap.add_argument("--backup-dir", type=Path, help="备份输出目录（默认与目标库同目录）")
    args = ap.parse_args(argv)
    if not args.db.exists():
        raise FileNotFoundError(f"目标数据库不存在：{args.db}")
    res = migrate_database(args.db, create_backup=not args.no_backup, backup_dir=args.backup_dir)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
