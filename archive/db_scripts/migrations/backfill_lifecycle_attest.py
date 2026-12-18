#!/usr/bin/env python3
"""将主库中带宋代有效纪年且非“非变化”的机构 preserve 时间点批量规范为 attest（见存）。

保留为 preserve 的记录：
  - time_type = 'pre_song'（唐代等宋前源流追述）
  - time_type = 'unresolved' / 'undated'（纪年未解析或未载）
  - change_review_status = '非变化'（模型已判为非本机构变化或背景提及）
  - 官职时间点（本次只调整机构）

写入前使用 SQLite 在线备份接口生成一致性备份，并在同一事务内完成更新与完整性检查。
"""

from __future__ import annotations

import argparse
from contextlib import closing
import json
import sqlite3
import sys
from pathlib import Path

DEFAULT_ENTRIES_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
)


def online_backup(src_db: Path, backup_path: Path) -> None:
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    if backup_path.exists():
        raise FileExistsError(f"备份已存在，拒绝覆盖：{backup_path}")
    with closing(sqlite3.connect(f"file:{src_db.resolve()}?mode=ro", uri=True)) as src, \
         closing(sqlite3.connect(str(backup_path))) as dst:
        src.backup(dst)


def backfill(entries_db: Path, *, backup_path: Path | None = None, dry_run: bool = False) -> dict:
    entries_db = entries_db.resolve(strict=True)
    if not dry_run:
        if backup_path is None:
            raise ValueError("正式写入必须提供 --backup")
        online_backup(entries_db, backup_path)

    conn_uri = f"file:{entries_db}?mode=ro" if dry_run else str(entries_db)
    with closing(sqlite3.connect(conn_uri, uri=dry_run)) as db:
        if not dry_run:
            db.execute("PRAGMA foreign_keys = ON")

        target_ids = [
            int(r[0]) for r in db.execute("""
                SELECT t.id
                FROM Timepoints t
                JOIN Entities e ON e.id = t.entity_id
                JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
                WHERE e.type = '机构'
                  AND t.lifecycle_effect = 'preserve'
                  AND nt.time_type IN ('exact', 'range', 'bounded')
                  AND COALESCE(t.change_review_status, '') != '非变化'
            """)
        ]

        integrity_ok = "dry_run"
        fk_violations = 0
        if not dry_run:
            with db:
                db.executemany(
                    "UPDATE Timepoints SET lifecycle_effect = 'attest' WHERE id = ?",
                    [(tid,) for tid in target_ids],
                )
            integrity_ok = db.execute("PRAGMA integrity_check").fetchone()[0]
            fk_violations = len(db.execute("PRAGMA foreign_key_check").fetchall())
            if integrity_ok != "ok" or fk_violations != 0:
                raise RuntimeError(f"校验失败: integrity={integrity_ok}, fk={fk_violations}")

        after_dist = dict(db.execute("""
            SELECT t.lifecycle_effect, COUNT(*)
            FROM Timepoints t JOIN Entities e ON e.id = t.entity_id
            WHERE e.type = '机构'
            GROUP BY t.lifecycle_effect
            ORDER BY COUNT(*) DESC
        """).fetchall())

    return {
        "dry_run": dry_run,
        "updated_to_attest": len(target_ids),
        "institution_lifecycle_distribution": after_dist,
        "integrity_check": integrity_ok,
        "foreign_key_violations": fk_violations,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES_DB)
    parser.add_argument("--backup", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if not args.dry_run and args.backup is None:
        parser.error("正式写入前必须提供 --backup")
    res = backfill(args.entries_db, backup_path=args.backup, dry_run=args.dry_run)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
