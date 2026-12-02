#!/usr/bin/env python3
"""正式库边角残余确定性收尾清理脚本（v2）。

幂等、零模型调用，支持 `--out-db` 副本演练与 `--in-place`（自动 SQLite 在线备份）：
1. 补齐 `Citations.source_tier='dictionary'` 并无损去重同目标完全重复引文；
2. 为孤立职事 `D1529 课利窠课利事务` 补挂缺失的 `DutyAssignments`；
3. 修正 `T12446 管勾学事` 漏标精确纪年并刷新 `NormalizedTimes`；
4. 清空 6 条非品级脏 `attr_grade`（俸禄/任职资格句）；
5. 将 `R10315`（西京留守司→西京守）与 `R10318`（南京留守司→守南京）由 `统称与实例` 改为 `编制隶属`；
6. 无损合并 12 组已人工核实的同日同事件重复时间点（19 条冗余点 -> 12 条主点），同步重挂全部外键并重建 `prev_id/succ_id`；
7. 刷新 `TimeNormalizationMetadata` 至 `1.7.0`；
8. 按契约同步 `TimelineEvents`（清理失效行、补全所有新增时间点与关系）与 `edge_action`。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parents[1]
sys.path.insert(0, str(TOOLS_DIR))
sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import normalize_times as NT  # noqa: E402
import polish_formal_db_v1 as POLISH  # noqa: E402
import timeline_contract as TC  # noqa: E402

DEFAULT_ENTRIES_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
)

# 已逐条核实的同实体同日同事件类型真实重复时间点：(保留主 ID, 待并入冗余 ID 元组)
VERIFIED_DUPLICATE_TP_MERGES: tuple[tuple[int, tuple[int, ...]], ...] = (
    (458, (5315, 6625, 7833, 7913, 7979, 8022, 8092, 8120)),  # E227 都大提举在京诸司库务司 景德二年十月十五日 establish x9
    (825, (806,)),      # E410 总计司 淳化四年十月十六日 rename x2
    (993, (1030,)),     # E533 颗盐案 宋初 record x2
    (1143, (817,)),     # E565 发放司 宋代 record x2
    (1144, (818,)),     # E566 勾凿司 宋代 record x2
    (1145, (819,)),     # E567 催驱司 宋代 record x2
    (1146, (820,)),     # E568 受事司 宋代 record x2
    (8165, (8169,)),    # E3844 东西退材场 太平兴国七年 establish x2
    (11864, (12935,)),  # E5755 权签书经略安抚司判官公事 宋代 record x2
    (13015, (13012,)),  # E5936 提举常平广惠仓兼管勾农田水利差役事 绍圣元年闰四月二日 restore x2
    (12731, (12733,)),  # E6164 司户参军事 庆元 record x2
    (12361, (13425,)),  # E6240 通判某州军州事 乾德元年四月四日 establish x2
)

# 误将俸禄或资历写入品级栏的 6 条记录
NON_GRADE_ATTR_GRADE_TP_IDS: tuple[int, ...] = (4746, 4747, 4749, 4750, 4751, 4704)

# 机构→长官官职被误标为“统称与实例”的 2 条关系
MISLABELED_STAFFING_REL_IDS: tuple[int, ...] = (10315, 10318)


def create_online_backup(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        dst.unlink()
    with closing(sqlite3.connect(f"file:{src.resolve()}?mode=ro", uri=True)) as sconn:
        with closing(sqlite3.connect(dst)) as dconn:
            sconn.backup(dconn)


def fix_citations_tier_and_dups(conn: sqlite3.Connection) -> dict[str, int]:
    """C1：补齐空 source_tier 并无损去重同目标完全重复引文。"""
    stats = {"source_tier_filled": 0, "duplicate_citations_removed": 0}
    cols = {r[1] for r in conn.execute("PRAGMA table_info(Citations)")}
    if "source_tier" in cols:
        cur = conn.execute(
            """UPDATE Citations
               SET source_tier = CASE
                   WHEN citation LIKE '%《宋代官制辞典》%' THEN 'dictionary'
                   ELSE 'primary_source'
               END
               WHERE source_tier IS NULL OR TRIM(source_tier) = ''"""
        )
        stats["source_tier_filled"] = cur.rowcount

    has_da = bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DutyAssignments'").fetchone())
    has_de = bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DutyEvolutions'").fetchone())

    dup_groups = list(
        conn.execute(
            """SELECT target_table, target_id, COALESCE(citation,''), COALESCE(quotation,''),
                      MIN(id) AS keep_id, COUNT(*) AS cnt
               FROM Citations
               GROUP BY target_table, target_id, COALESCE(citation,''), COALESCE(quotation,'')
               HAVING cnt > 1"""
        )
    )
    for ttable, tid, cite, quot, keep_id, _cnt in dup_groups:
        dup_ids = [
            r[0]
            for r in conn.execute(
                """SELECT id FROM Citations
                   WHERE target_table=? AND target_id=?
                     AND COALESCE(citation,'')=? AND COALESCE(quotation,'')=?
                     AND id != ?""",
                (ttable, tid, cite, quot, keep_id),
            )
        ]
        for did in dup_ids:
            if has_da:
                conn.execute("UPDATE DutyAssignments SET citation_id=? WHERE citation_id=?", (keep_id, did))
            if has_de:
                conn.execute("UPDATE DutyEvolutions SET citation_id=? WHERE citation_id=?", (keep_id, did))
            conn.execute("DELETE FROM Citations WHERE id=?", (did,))
            stats["duplicate_citations_removed"] += 1

    return stats


def fix_orphan_duty_1529(conn: sqlite3.Connection, now: str) -> dict[str, int]:
    """C2：为分拆产生的 D1529 课利窠课利事务补挂缺失的 DutyAssignments。"""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DutyAssignments'").fetchone():
        return {"duty_assignments_added": 0}
    has_duty = conn.execute("SELECT 1 FROM Duties WHERE id=1529").fetchone()
    has_tp = conn.execute("SELECT 1 FROM Timepoints WHERE id=2781").fetchone()
    has_ent = conn.execute("SELECT 1 FROM Entities WHERE id=1377").fetchone()
    if not (has_duty and has_tp and has_ent):
        return {"duty_assignments_added": 0}
    exists = conn.execute(
        "SELECT 1 FROM DutyAssignments WHERE duty_id=1529 AND holder_timepoint_id=2781 AND edge_action='assign' LIMIT 1"
    ).fetchone()
    if exists:
        return {"duty_assignments_added": 0}
    cit_id = 6745 if conn.execute("SELECT 1 FROM Citations WHERE id=6745").fetchone() else None
    conn.execute(
        """INSERT INTO DutyAssignments (
               duty_id, holder_timepoint_id, holder_entity_id, holder_type,
               edge_action, is_shared, scope_note, evidence_precision, citation_id, created_at
           ) VALUES (1529, 2781, 1377, 'institution', 'assign', 0, ?, 'bounded', ?, ?)""",
        ("税赋案分设三窠之一，分掌课利事务。", cit_id, now),
    )
    return {"duty_assignments_added": 1}


def fix_t12446_and_dirty_attrs(conn: sqlite3.Connection) -> dict[str, int]:
    """C3/C4/C5：修正 T12446 精确纪年、清空 6 条非品级脏 attr_grade、修正 2 条跨类统称边。"""
    stats = {
        "t12446_time_fixed": 0,
        "dirty_attr_grade_cleared": 0,
        "cross_type_staffing_fixed": 0,
    }

    # C3: T12446 管勾学事 精确日期“南宋绍兴十三年九月二十日”
    row = conn.execute("SELECT time FROM Timepoints WHERE id=12446").fetchone()
    if row and row[0] != "南宋绍兴十三年九月二十日":
        new_time = "南宋绍兴十三年九月二十日"
        conn.execute("UPDATE Timepoints SET time=? WHERE id=12446", (new_time,))
        norm = NT.normalize_time(new_time)
        conn.execute(NT._UPSERT_NORMALIZED_SQL, NT.normalized_values(12446, new_time, norm))
        stats["t12446_time_fixed"] = 1

    # C4: 清空 6 条非品级脏 attr_grade
    for tid in NON_GRADE_ATTR_GRADE_TP_IDS:
        cur = conn.execute(
            "UPDATE Timepoints SET attr_grade=NULL WHERE id=? AND attr_grade IS NOT NULL AND TRIM(attr_grade)!=''",
            (tid,),
        )
        stats["dirty_attr_grade_cleared"] += cur.rowcount

    # C5: R10315 西京留守司->西京守、R10318 南京留守司->守南京 改为编制隶属
    for rid in MISLABELED_STAFFING_REL_IDS:
        r = conn.execute("SELECT relation_type FROM Relationships WHERE id=?", (rid,)).fetchone()
        if r and r[0] == "统称与实例":
            conn.execute(
                """UPDATE Relationships
                   SET relation_type='编制隶属',
                       staff_role=COALESCE(NULLIF(TRIM(staff_role),''), '长官'),
                       staff_group=COALESCE(NULLIF(TRIM(staff_group),''), 'official'),
                       quantity_kind=COALESCE(NULLIF(TRIM(quantity_kind),''), 'unspecified'),
                       quota_scope=COALESCE(NULLIF(TRIM(quota_scope),''), 'unrecorded'),
                       edge_action='attest'
                   WHERE id=?""",
                (rid,),
            )
            stats["cross_type_staffing_fixed"] += 1

    return stats


def _relink_entity_tp_chain(conn: sqlite3.Connection, entity_id: int) -> None:
    """按 NormalizedTimes.sort_order 与 id 重建单个实体的 prev_id / succ_id 链。"""
    tps = [
        r[0]
        for r in conn.execute(
            """SELECT t.id FROM Timepoints t
               LEFT JOIN NormalizedTimes n ON n.timepoint_id=t.id
               WHERE t.entity_id=?
               ORDER BY COALESCE(n.sort_order, 999999999), t.id""",
            (entity_id,),
        )
    ]
    for idx, tid in enumerate(tps):
        prev_id = tps[idx - 1] if idx > 0 else None
        succ_id = tps[idx + 1] if idx + 1 < len(tps) else None
        conn.execute("UPDATE Timepoints SET prev_id=?, succ_id=? WHERE id=?", (prev_id, succ_id, tid))


def merge_verified_duplicate_timepoints(conn: sqlite3.Connection) -> dict[str, int]:
    """C6：无损合并 12 组同实体同日同事件重复时间点，完整迁移全部外键并避免重复关系/引文。"""
    stats = {
        "duplicate_tps_merged": 0,
        "rels_repointed": 0,
        "rels_deduped": 0,
        "citations_repointed": 0,
        "citations_deduped": 0,
        "facts_repointed": 0,
        "facts_deduped": 0,
    }
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    affected_entities: set[int] = set()

    for keep_id, dup_ids in VERIFIED_DUPLICATE_TP_MERGES:
        keep_row = conn.execute("SELECT entity_id FROM Timepoints WHERE id=?", (keep_id,)).fetchone()
        if not keep_row:
            continue
        keep_eid = keep_row[0]

        for dup_id in dup_ids:
            dup_row = conn.execute("SELECT entity_id FROM Timepoints WHERE id=?", (dup_id,)).fetchone()
            if not dup_row or dup_row[0] != keep_eid:
                continue
            affected_entities.add(keep_eid)

            # 1) 先断开指向 dup_id 的 prev_id / succ_id（稍后按实体统一重建）
            conn.execute("UPDATE Timepoints SET prev_id=NULL WHERE prev_id=?", (dup_id,))
            conn.execute("UPDATE Timepoints SET succ_id=NULL WHERE succ_id=?", (dup_id,))
            conn.execute("UPDATE Timepoints SET prev_id=NULL, succ_id=NULL WHERE id=?", (dup_id,))

            # 2) 重挂 Relationships.subject_id / object_id（如产生重复三元组或自环，先迁移引文再删重）
            for col in ("subject_id", "object_id"):
                rels = list(
                    conn.execute(
                        f"SELECT id, subject_id, object_id, relation_type FROM Relationships WHERE {col}=?",
                        (dup_id,),
                    )
                )
                for rid, sid, oid, rtype in rels:
                    new_s = keep_id if col == "subject_id" else sid
                    new_o = keep_id if col == "object_id" else oid
                    if new_s == new_o:
                        # 极端防御：合并后形成同点自环，迁引文到 keep_id 并删除该边
                        for cid, ctxt, qtxt in list(
                            conn.execute(
                                "SELECT id, citation, quotation FROM Citations WHERE target_table='Relationships' AND target_id=?",
                                (rid,),
                            )
                        ):
                            dup_c = conn.execute(
                                "SELECT 1 FROM Citations WHERE target_table='Timepoints' AND target_id=? AND COALESCE(citation,'')=? AND COALESCE(quotation,'')=?",
                                (keep_id, ctxt or "", qtxt or ""),
                            ).fetchone()
                            if dup_c:
                                conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
                            else:
                                conn.execute("UPDATE Citations SET target_table='Timepoints', target_id=? WHERE id=?", (keep_id, cid))
                        if "AtomicOperations" in tables:
                            conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
                        if "DataConflicts" in tables:
                            conn.execute("UPDATE DataConflicts SET relation_id=NULL WHERE relation_id=?", (rid,))
                        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
                        stats["rels_deduped"] += 1
                        continue

                    existing_rel = conn.execute(
                        "SELECT id FROM Relationships WHERE subject_id=? AND object_id=? AND relation_type=? AND id!=? LIMIT 1",
                        (new_s, new_o, rtype, rid),
                    ).fetchone()
                    if existing_rel:
                        surv_rid = existing_rel[0]
                        for cid, ctxt, qtxt in list(
                            conn.execute(
                                "SELECT id, citation, quotation FROM Citations WHERE target_table='Relationships' AND target_id=?",
                                (rid,),
                            )
                        ):
                            dup_c = conn.execute(
                                "SELECT 1 FROM Citations WHERE target_table='Relationships' AND target_id=? AND COALESCE(citation,'')=? AND COALESCE(quotation,'')=?",
                                (surv_rid, ctxt or "", qtxt or ""),
                            ).fetchone()
                            if dup_c:
                                conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
                            else:
                                conn.execute("UPDATE Citations SET target_id=? WHERE id=?", (surv_rid, cid))
                        if "AtomicOperations" in tables:
                            conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
                        if "DataConflicts" in tables:
                            conn.execute("UPDATE DataConflicts SET relation_id=? WHERE relation_id=?", (surv_rid, rid))
                        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
                        stats["rels_deduped"] += 1
                    else:
                        conn.execute(f"UPDATE Relationships SET {col}=? WHERE id=?", (keep_id, rid))
                        stats["rels_repointed"] += 1

            # 3) 迁移 Citations（去重完全相同引文，并同步更新 DutyAssignments/DutyEvolutions.citation_id）
            has_da = "DutyAssignments" in tables
            has_de = "DutyEvolutions" in tables
            for cid, ctxt, qtxt in list(
                conn.execute(
                    "SELECT id, citation, quotation FROM Citations WHERE target_table='Timepoints' AND target_id=?",
                    (dup_id,),
                )
            ):
                surv_c = conn.execute(
                    "SELECT id FROM Citations WHERE target_table='Timepoints' AND target_id=? AND COALESCE(citation,'')=? AND COALESCE(quotation,'')=? LIMIT 1",
                    (keep_id, ctxt or "", qtxt or ""),
                ).fetchone()
                if surv_c:
                    if has_da:
                        conn.execute("UPDATE DutyAssignments SET citation_id=? WHERE citation_id=?", (surv_c[0], cid))
                    if has_de:
                        conn.execute("UPDATE DutyEvolutions SET citation_id=? WHERE citation_id=?", (surv_c[0], cid))
                    conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
                    stats["citations_deduped"] += 1
                else:
                    conn.execute("UPDATE Citations SET target_id=? WHERE id=?", (keep_id, cid))
                    stats["citations_repointed"] += 1

            # 4) 迁移 TimepointFacts（去重相同 fact_type + content + quotation）
            if "TimepointFacts" in tables:
                for fid, ft, cont, quot in list(
                    conn.execute("SELECT id, fact_type, content, quotation FROM TimepointFacts WHERE timepoint_id=?", (dup_id,))
                ):
                    dup_f = conn.execute(
                        "SELECT 1 FROM TimepointFacts WHERE timepoint_id=? AND fact_type=? AND content=? AND quotation=? LIMIT 1",
                        (keep_id, ft, cont, quot),
                    ).fetchone()
                    if dup_f:
                        conn.execute("DELETE FROM TimepointFacts WHERE id=?", (fid,))
                        stats["facts_deduped"] += 1
                    else:
                        conn.execute("UPDATE TimepointFacts SET timepoint_id=? WHERE id=?", (keep_id, fid))
                        stats["facts_repointed"] += 1

            # 5) 处理 AtomicOperations（保留主点已有 AO；仅当主点无 AO 时迁入）
            if "AtomicOperations" in tables:
                keep_has_ao = conn.execute(
                    "SELECT 1 FROM AtomicOperations WHERE timepoint_id=? LIMIT 1", (keep_id,)
                ).fetchone()
                if keep_has_ao:
                    conn.execute("DELETE FROM AtomicOperations WHERE timepoint_id=?", (dup_id,))
                else:
                    conn.execute("UPDATE AtomicOperations SET timepoint_id=? WHERE timepoint_id=?", (keep_id, dup_id))

            # 6) 迁移 DutyAssignments / DutyEvolutions / DataConflicts / BuildRecords
            if has_da:
                conn.execute("UPDATE DutyAssignments SET holder_timepoint_id=? WHERE holder_timepoint_id=?", (keep_id, dup_id))
            if has_de:
                conn.execute("UPDATE DutyEvolutions SET timepoint_id=? WHERE timepoint_id=?", (keep_id, dup_id))
            if "DataConflicts" in tables:
                conn.execute("UPDATE DataConflicts SET timepoint_id=? WHERE timepoint_id=?", (keep_id, dup_id))
            if "BuildRecords" in tables:
                conn.execute(
                    "UPDATE BuildRecords SET target_id=? WHERE target_table='Timepoints' AND target_id=?",
                    (keep_id, dup_id),
                )

            # 7) 删除冗余 NormalizedTimes 与 Timepoints 行
            if "NormalizedTimes" in tables:
                conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id=?", (dup_id,))
            conn.execute("DELETE FROM Timepoints WHERE id=?", (dup_id,))
            stats["duplicate_tps_merged"] += 1

    for eid in sorted(affected_entities):
        _relink_entity_tp_chain(conn, eid)

    return stats


def refresh_time_normalization_metadata(conn: sqlite3.Connection) -> dict[str, Any]:
    """C7：同步 TimeNormalizationMetadata 至当前时间规范化引擎版本。"""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimeNormalizationMetadata'").fetchone():
        return {"metadata_updated": 0}
    cur_ver = conn.execute(
        "SELECT value FROM TimeNormalizationMetadata WHERE key='normalization_version'"
    ).fetchone()
    if cur_ver and cur_ver[0] == NT.NORMALIZATION_VERSION:
        return {"metadata_updated": 0, "version": NT.NORMALIZATION_VERSION}
    now_utc = datetime.now(timezone.utc).isoformat(timespec="seconds")
    updates = {
        "normalization_version": NT.NORMALIZATION_VERSION,
        "generated_at_utc": now_utc,
        "source_database": "song_bureaucracy_entries_ch1t12.db",
        "rule_summary": NT.RULE_SUMMARY,
    }
    for k, v in updates.items():
        conn.execute(
            "INSERT INTO TimeNormalizationMetadata (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (k, v),
        )
    return {"metadata_updated": len(updates), "version": NT.NORMALIZATION_VERSION}


def run_cleanup(db_path: Path) -> dict[str, Any]:
    now = datetime.now().isoformat(timespec="seconds")
    report: dict[str, Any] = {"db_path": str(db_path), "timestamp": now}
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        with conn:
            report["c1_citations"] = fix_citations_tier_and_dups(conn)
            report["c2_orphan_duty"] = fix_orphan_duty_1529(conn, now)
            report["c3_c5_attrs_and_rels"] = fix_t12446_and_dirty_attrs(conn)
            report["c6_dup_timepoints"] = merge_verified_duplicate_timepoints(conn)
            report["c7_time_meta"] = refresh_time_normalization_metadata(conn)
            report["c8_timeline_migrate"] = TC.migrate(conn)
            report["c8_timeline_sync"] = POLISH.sync_timeline_events(conn)
            report["c8_edge_actions"] = POLISH.backfill_relationship_edge_actions(conn)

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
    ap.add_argument("--out-db", type=Path, help="复制到新路径在副本上执行演练")
    ap.add_argument("--in-place", action="store_true", help="在线备份后就地更新目标库")
    ap.add_argument("--backup-dir", type=Path, help="与 --in-place 配合指定在线备份目录")
    args = ap.parse_args(argv)

    if bool(args.out_db) == bool(args.in_place):
        ap.error("必须二选一指定 --out-db 或 --in-place")

    if args.out_db:
        create_online_backup(args.entries_db, args.out_db)
        target_db = args.out_db
    else:
        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        bdir = args.backup_dir or args.entries_db.parent
        backup_path = bdir / f"{args.entries_db.stem}.pre_cleanup_v2_{ts}.db"
        create_online_backup(args.entries_db, backup_path)
        print(f"[在线备份] {backup_path}", flush=True)
        target_db = args.entries_db

    report = run_cleanup(target_db)
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
