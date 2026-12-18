#!/usr/bin/env python3
"""将正式主库中 0 引用的历史审计/归档表剥离至独立归档库，并清理主库空间（DROP + VACUUM）。

剥离范围（vis/backend 与 vis/frontend 均 0 引用）：
  - CitationsArchive
  - QuotationArchive
  - EventTypeJudgments

安全保障：
  1. 写入前使用 SQLite 在线备份接口生成主库一致性备份；
  2. 将三张表的建表语句、索引与全部数据完整导出至 --archive-db，并逐表比对行数 100% 一致；
  3. 验证归档库 PRAGMA integrity_check = ok 后，才在主库 DROP TABLE 并 VACUUM；
  4. 完成后检查主库 PRAGMA integrity_check = ok 与 PRAGMA foreign_key_check = 0。
"""

from __future__ import annotations

import argparse
from contextlib import closing
import json
import sqlite3
import sys
from pathlib import Path

ARCHIVE_TABLES = ("CitationsArchive", "QuotationArchive", "EventTypeJudgments", "MergeSources")

DEFAULT_ENTRIES_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
)
DEFAULT_ARCHIVE_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_audit_archive.db"
)


def online_backup(src_db: Path, backup_path: Path) -> None:
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    if backup_path.exists():
        raise FileExistsError(f"备份文件已存在，拒绝覆盖：{backup_path}")
    with closing(sqlite3.connect(f"file:{src_db.resolve()}?mode=ro", uri=True)) as src, \
         closing(sqlite3.connect(str(backup_path))) as dst:
        src.backup(dst)


def archive_and_clean(
    entries_db: Path,
    archive_db: Path,
    *,
    backup_path: Path | None = None,
    dry_run: bool = False,
) -> dict:
    entries_db = entries_db.resolve(strict=True)
    before_bytes = entries_db.stat().st_size

    with closing(sqlite3.connect(f"file:{entries_db}?mode=ro", uri=True)) as ro:
        existing_tables = {
            r[0] for r in ro.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        present = [t for t in ARCHIVE_TABLES if t in existing_tables]
        counts = {
            t: ro.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
            for t in present
        }
        table_ddls = {
            t: ro.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (t,)
            ).fetchone()[0]
            for t in present
        }
        index_ddls = {
            t: [
                r[0] for r in ro.execute(
                    "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
                    (t,),
                )
            ]
            for t in present
        }

    if dry_run or not present:
        return {
            "dry_run": dry_run,
            "archived_tables": counts,
            "before_mb": round(before_bytes / 1024 / 1024, 2),
            "after_mb": round(before_bytes / 1024 / 1024, 2),
            "archive_integrity": "skipped" if not present else "dry_run",
            "main_integrity": "skipped" if not present else "dry_run",
        }

    if backup_path is None:
        raise ValueError("正式执行前必须指定 --backup 一致性备份路径")
    online_backup(entries_db, backup_path)

    archive_db.parent.mkdir(parents=True, exist_ok=True)

    # 1. 导出到独立归档库（若归档库已存在则追加尚未归档的表，绝不覆盖已有表）并校验行数与完整性
    with closing(sqlite3.connect(str(archive_db))) as dst:
        dst_tables = {
            r[0] for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        overlap = [t for t in present if t in dst_tables]
        if overlap:
            raise FileExistsError(f"归档库中已存在同名表，拒绝覆盖：{overlap}")
        dst.execute("ATTACH DATABASE ? AS src", (str(entries_db),))
        with dst:
            for t in present:
                dst.execute(table_ddls[t])
                dst.execute(f'INSERT INTO main."{t}" SELECT * FROM src."{t}"')
                for idx_sql in index_ddls[t]:
                    dst.execute(idx_sql)
        dst.execute("DETACH DATABASE src")

        for t in present:
            got = dst.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
            if got != counts[t]:
                raise RuntimeError(f"归档表 {t} 行数不匹配：期望 {counts[t]}，实际 {got}")
        archive_integrity = dst.execute("PRAGMA integrity_check").fetchone()[0]
        if archive_integrity != "ok":
            raise RuntimeError(f"归档库完整性校验失败：{archive_integrity}")

    # 2. 从正式主库删除三张表并 VACUUM 回收磁盘空间
    with closing(sqlite3.connect(str(entries_db))) as main_db:
        main_db.execute("PRAGMA foreign_keys = ON")
        with main_db:
            for t in present:
                main_db.execute(f'DROP TABLE "{t}"')
        main_db.execute("VACUUM")
        main_integrity = main_db.execute("PRAGMA integrity_check").fetchone()[0]
        fk_violations = len(main_db.execute("PRAGMA foreign_key_check").fetchall())
        if main_integrity != "ok" or fk_violations != 0:
            raise RuntimeError(f"主库清理后校验失败：integrity={main_integrity}, fk={fk_violations}")

    after_bytes = entries_db.stat().st_size
    archive_bytes = archive_db.stat().st_size
    return {
        "dry_run": False,
        "archived_tables": counts,
        "before_mb": round(before_bytes / 1024 / 1024, 2),
        "after_mb": round(after_bytes / 1024 / 1024, 2),
        "archive_mb": round(archive_bytes / 1024 / 1024, 2),
        "archive_integrity": archive_integrity,
        "main_integrity": main_integrity,
        "foreign_key_violations": fk_violations,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES_DB)
    parser.add_argument("--archive-db", type=Path, default=DEFAULT_ARCHIVE_DB)
    parser.add_argument("--backup", type=Path, help="执行前在线一致性备份路径（非 dry-run 必填）")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    if not args.dry_run and args.backup is None:
        parser.error("正式执行前必须通过 --backup 指定在线一致性备份路径")

    result = archive_and_clean(
        args.entries_db,
        args.archive_db,
        backup_path=args.backup,
        dry_run=args.dry_run,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
