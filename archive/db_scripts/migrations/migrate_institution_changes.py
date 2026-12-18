#!/usr/bin/env python3
"""在主库现有 Timepoints、Relationships 表上新增最新标准分类字段（不新建表、不改表名、不改动原有旧列）。

新增字段（两张表同名，均允许 NULL，只为机构变化时间点与机构前后演变/兼管关系赋值）：
  - change_group         TEXT  7 大类（存废变化/改名与改置/分拆/合并/隶属变化/职责与职掌变化/编制变化）或 待核/非变化
  - change_type          TEXT  23 细类（多动作以“、”连接）或 未细分/待核/非变化/类外
  - change_review_status TEXT  已归类 / 待核 / 未判定 / 非变化

同时清理此前试建的多余 InstitutionChanges 表（如存在）。
写入前使用 SQLite 在线备份接口生成一致性备份，完成后检查完整性与外键。
"""

from __future__ import annotations

import argparse
from collections import Counter
from contextlib import closing
import json
import sqlite3
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tools" / "post_extraction"))
import change_taxonomy as CT  # noqa: E402

DEFAULT_ENTRIES_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
)
DEFAULT_BATCH_JSON = REPO_ROOT / "vis/frontend/src/institution_evolution/batch_change_judgments.json"

NEW_COLUMNS = ("change_group", "change_type", "change_review_status")

# 一对一明确对应文档细类、可直接迁移的机构时间点 event_type
DIRECT_EVENT_MAP: dict[str, tuple[str, str]] = {
    "establish": ("存废变化", "始置"),
    "restore": ("存废变化", "复置"),
    "abolish": ("存废变化", "罢废"),
    "rename": ("改名与改置", "改名"),
}

# 1 拆多或易混标、暂按大类写入待后续模型细分的机构时间点 event_type
COARSE_EVENT_MAP: dict[str, tuple[str, str]] = {
    "reorganize": ("改名与改置", "未细分"),
    "split": ("分拆", "未细分"),
    "merge": ("合并", "未细分"),
    "incorporate": ("合并", "未细分"),
    "affiliation_change": ("隶属变化", "未细分"),
    "duty_transfer": ("职责与职掌变化", "未细分"),
    "duty_change": ("职责与职掌变化", "未细分"),
    "staffing_change": ("编制变化", "未细分"),
}

ALL_CHANGE_EVENT_TYPES = tuple(DIRECT_EVENT_MAP) + tuple(COARSE_EVENT_MAP)


def normalize_model_type(raw_type: str | None) -> tuple[str, str, bool]:
    return CT.normalize_model_type(raw_type)


def summarize_actions(model_row: dict) -> tuple[str, str, str]:
    """将模型返回的一个或多个 actions 汇总为单行字段 (change_group, change_type, change_review_status)。"""
    cat_conflict = bool(model_row.get("modelCategoryConflict"))
    det_conflict = bool(model_row.get("modelDetailConflict"))
    groups: list[str] = []
    types: list[str] = []
    any_pending = cat_conflict or det_conflict
    all_non_change = True

    for action in model_row.get("actions") or []:
        group, ctype, coarse = normalize_model_type(action.get("type"))
        if group not in groups:
            groups.append(group)
        if ctype not in types:
            types.append(ctype)
        if group != "非变化":
            all_non_change = False
        if group == "待核" or coarse or bool(action.get("uncertain")):
            any_pending = True

    if not types:
        return ("待核", "待核", "待核")
    if all_non_change:
        return ("非变化", "、".join(types), "非变化")

    # 存在真实变化时，不再让次要的“非变化”混进主大类/细类
    non_empty_groups = [g for g in groups if g != "非变化"] or groups
    non_empty_types = [t for t in types if t not in {"非变化", "类外"}] or types
    status = "待核" if any_pending else "已归类"
    return ("、".join(non_empty_groups), "、".join(non_empty_types), status)


def online_backup(src_db: Path, backup_path: Path) -> None:
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    if backup_path.exists():
        raise FileExistsError(f"备份文件已存在，拒绝覆盖：{backup_path}")
    with closing(sqlite3.connect(f"file:{src_db.resolve()}?mode=ro", uri=True)) as src, \
         closing(sqlite3.connect(str(backup_path))) as dst:
        src.backup(dst)


def ensure_columns(db: sqlite3.Connection, table: str) -> list[str]:
    existing = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
    added: list[str] = []
    for col in NEW_COLUMNS:
        if col not in existing:
            db.execute(f'ALTER TABLE "{table}" ADD COLUMN "{col}" TEXT')
            added.append(col)
    return added


def existing_classification_columns(db: sqlite3.Connection, table: str, alias: str) -> str:
    columns = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
    return "".join(
        f', {alias}.{column}' if column in columns else f', NULL AS {column}'
        for column in NEW_COLUMNS
    )


def migrate(
    entries_db: Path,
    batch_json: Path | None = None,
    *,
    backup_path: Path | None = None,
    dry_run: bool = False,
) -> dict:
    entries_db = entries_db.resolve(strict=True)
    batch = {"timepoints": {}, "relations": []}
    if batch_json is not None:
        batch = json.loads(batch_json.read_text(encoding="utf-8"))
    batch_tps: dict[int, dict] = {int(k): v for k, v in (batch.get("timepoints") or {}).items()}
    batch_rels: dict[int, dict] = {int(r["id"]): r for r in (batch.get("relations") or [])}
    if not dry_run:
        if backup_path is None:
            raise ValueError("写入前必须提供在线一致性备份路径")
        online_backup(entries_db, backup_path)

    conn_uri = f"file:{entries_db}?mode=ro" if dry_run else str(entries_db)
    with closing(sqlite3.connect(conn_uri, uri=dry_run)) as db:
        db.row_factory = sqlite3.Row
        if not dry_run:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("BEGIN IMMEDIATE")

        tp_updates: list[tuple[str, str, str, int]] = []
        rel_updates: list[tuple[str, str, str, int]] = []
        stats = Counter()

        # 1. Timepoints（仅机构非 record 时间点）
        has_norm_times = bool(
            db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='NormalizedTimes'").fetchone()
        )
        placeholders = ",".join("?" * len(ALL_CHANGE_EVENT_TYPES))
        nt_select = ", nt.time_type" if has_norm_times else ", NULL AS time_type"
        nt_join = "LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id" if has_norm_times else ""
        tp_classification = existing_classification_columns(db, "Timepoints", "t")
        for tp in db.execute(f"""
            SELECT t.id, t.time, t.event, t.event_type{nt_select}{tp_classification}
            FROM Timepoints t
            JOIN Entities e ON e.id = t.entity_id
            {nt_join}
            WHERE e.type = '机构' AND t.event_type IN ({placeholders})
            ORDER BY t.id
        """, ALL_CHANGE_EVENT_TYPES):
            if any(tp[column] for column in NEW_COLUMNS):
                stats[("Timepoints", "保留现值", "未写入")] += 1
                continue
            tid = int(tp["id"])
            model_row = batch_tps.get(tid)
            matched = (
                model_row is not None
                and model_row.get("time") == (tp["time"] or "")
                and model_row.get("summary") == (tp["event"] or "")
                and model_row.get("kind") == (tp["event_type"] or "")
                and bool(model_row.get("actions"))
            )
            if matched:
                group, ctype, rstatus = summarize_actions(model_row)
                tp_updates.append((group, ctype, rstatus, tid))
                stats[("Timepoints", "模型判定", rstatus)] += 1
            elif tp["time_type"] == "pre_song":
                tp_updates.append(("非变化", "非变化", "非变化", tid))
                stats[("Timepoints", "宋前源流排除", "非变化")] += 1
            elif tp["event_type"] in DIRECT_EVENT_MAP:
                group, ctype = DIRECT_EVENT_MAP[tp["event_type"]]
                tp_updates.append((group, ctype, "已归类", tid))
                stats[("Timepoints", "直接迁移", "已归类")] += 1
            else:
                group, ctype = COARSE_EVENT_MAP[tp["event_type"]]
                tp_updates.append((group, ctype, "未判定", tid))
                stats[("Timepoints", "待细分原字段", "未判定")] += 1

        # 2. Relationships（仅机构→机构 前后演变 & 兼管）
        rel_classification = existing_classification_columns(db, "Relationships", "r")
        for rel in db.execute(f"""
            SELECT r.id, r.subject_id, r.object_id, r.relation_type,
                   a.entity_id AS src_ent, b.entity_id AS dst_ent,
                   a.time AS src_time, b.time AS dst_time{rel_classification}
            FROM Relationships r
            JOIN Timepoints a ON a.id = r.subject_id
            JOIN Timepoints b ON b.id = r.object_id
            JOIN Entities ea ON ea.id = a.entity_id
            JOIN Entities eb ON eb.id = b.entity_id
            WHERE ea.type = '机构' AND eb.type = '机构'
              AND r.relation_type IN ('前后演变', '兼管')
            ORDER BY r.id
        """):
            if any(rel[column] for column in NEW_COLUMNS):
                stats[("Relationships", "保留现值", "未写入")] += 1
                continue
            rid = int(rel["id"])
            model_row = batch_rels.get(rid)
            matched = (
                model_row is not None
                and (model_row.get("relationType") or "前后演变") == rel["relation_type"]
                and int(model_row.get("source", -1)) == int(rel["src_ent"])
                and int(model_row.get("target", -1)) == int(rel["dst_ent"])
                and int(model_row.get("sourcePoint", -1)) == int(rel["subject_id"])
                and int(model_row.get("targetPoint", -1)) == int(rel["object_id"])
                and (model_row.get("sourceTime") or "") == (rel["src_time"] or "")
                and (model_row.get("targetTime") or "") == (rel["dst_time"] or "")
                and bool(model_row.get("actions"))
            )
            if matched:
                group, ctype, rstatus = summarize_actions(model_row)
                rel_updates.append((group, ctype, rstatus, rid))
                stats[("Relationships", "模型判定", rstatus)] += 1
            elif rel["relation_type"] == "兼管":
                rel_updates.append(("隶属变化", "多头统属／兼管", "已归类", rid))
                stats[("Relationships", "直接迁移", "已归类")] += 1
            else:
                rel_updates.append(("待核", "未细分", "未判定", rid))
                stats[("Relationships", "待细分原字段", "未判定")] += 1

        integrity_ok = "dry_run"
        fk_violations = 0
        added_cols: dict[str, list[str]] = {}
        dropped_extra_table = False

        if not dry_run:
            with db:
                has_extra = db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='InstitutionChanges'"
                ).fetchone()
                if has_extra:
                    db.execute("DROP TABLE InstitutionChanges")
                    dropped_extra_table = True

                added_cols["Timepoints"] = ensure_columns(db, "Timepoints")
                added_cols["Relationships"] = ensure_columns(db, "Relationships")
                db.executemany(
                    "UPDATE Timepoints SET change_group=?, change_type=?, change_review_status=? WHERE id=?",
                    tp_updates,
                )
                db.executemany(
                    "UPDATE Relationships SET change_group=?, change_type=?, change_review_status=? WHERE id=?",
                    rel_updates,
                )
                integrity_ok = db.execute("PRAGMA integrity_check").fetchone()[0]
                fk_violations = len(db.execute("PRAGMA foreign_key_check").fetchall())
                if integrity_ok != "ok" or fk_violations != 0:
                    raise RuntimeError(f"数据库校验未通过：integrity={integrity_ok}, fk_violations={fk_violations}")

    return {
        "dry_run": dry_run,
        "dropped_extra_table": dropped_extra_table,
        "added_columns": added_cols,
        "updated_timepoints": len(tp_updates),
        "updated_relationships": len(rel_updates),
        "integrity_check": integrity_ok,
        "foreign_key_violations": fk_violations,
        "breakdown": {" / ".join(k): v for k, v in sorted(stats.items())},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES_DB)
    parser.add_argument("--batch-json", type=Path, default=DEFAULT_BATCH_JSON)
    parser.add_argument("--backup", type=Path, help="写入正式库前的在线一致性备份路径（非 dry-run 时必填）")
    parser.add_argument("--dry-run", action="store_true", help="只统计不写库")
    args = parser.parse_args(argv)

    if not args.dry_run and args.backup is None:
        parser.error("正式写入前必须通过 --backup 指定在线一致性备份路径（或使用 --dry-run）")

    summary = migrate(args.entries_db, args.batch_json, backup_path=args.backup, dry_run=args.dry_run)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
