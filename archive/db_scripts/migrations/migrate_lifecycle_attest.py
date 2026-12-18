#!/usr/bin/env python3
"""放宽 Timepoints.lifecycle_effect 的 CHECK 约束，加入 attest（见存），并登记修订工作区的字段基线。

attest（见存）：原文证明实体在该时间或区间内存在，但不表示从此开始或到此结束。

SQLite 不能直接修改 CHECK 约束，本脚本按官方建议重建 Timepoints 表：复制原建表语句、
只替换 lifecycle_effect 的取值列表、原样搬运全部行与索引，并在同一事务内完成；
完成后检查外键与完整性，任一检查失败即回滚。约束已含 attest 时只核对、不重建。

运行前提：没有未处理的修订草稿；先用 --backup 指定一份在线一致性备份（脚本用 SQLite
备份接口生成，不直接复制主文件）。本次只交付脚本，是否对正式库执行由用户决定。

用法：
  python3 vis/backend/migrations/migrate_lifecycle_attest.py \
      --entries-db <结果库路径> --backup <备份文件路径> [--revisions-db <修订库路径>]
"""
import argparse
from contextlib import closing
import re
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "vis" / "backend"))

OLD_VALUES = "'activate','preserve','deactivate','ignore'"
NEW_VALUES = "'activate','preserve','deactivate','ignore','attest'"
_CHECK = re.compile(r"CHECK\s*\(\s*lifecycle_effect\s+IN\s*\(([^)]*)\)\s*\)", re.IGNORECASE)


def _normalized_values(raw: str) -> str:
    """去掉取值列表中的空白，便于比较。"""
    return re.sub(r"\s+", "", raw)


def rebuilt_create_sql(create_sql: str) -> str | None:
    """返回放宽约束后的建表语句；约束已含 attest 时返回 None。

    Raises:
        RuntimeError: 建表语句中找不到预期的 lifecycle_effect 约束，或取值与预期不符。
    """
    matches = _CHECK.findall(create_sql)
    if len(matches) != 1:
        raise RuntimeError(f"Timepoints 建表语句中 lifecycle_effect 约束数量为 {len(matches)}，拒绝自动改写")
    values = _normalized_values(matches[0])
    if values == NEW_VALUES:
        return None
    if values != OLD_VALUES:
        raise RuntimeError(f"lifecycle_effect 约束取值与预期不符：{matches[0]}")
    return _CHECK.sub(f"CHECK(lifecycle_effect IN ({NEW_VALUES}))", create_sql, count=1)


def backup(entries_db: Path, target: Path) -> None:
    """用 SQLite 在线备份接口生成一致性备份（含 WAL 中尚未检查点的内容）。"""
    if target.exists():
        raise SystemExit(f"备份文件已存在，拒绝覆盖：{target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(f"file:{entries_db}?mode=ro", uri=True)) as source, \
            closing(sqlite3.connect(target)) as destination:
        source.backup(destination)


def migrate(entries_db: Path) -> bool:
    """重建 Timepoints 表以放宽 lifecycle_effect 约束。

    Returns:
        实际重建时返回 True；约束已含 attest 时返回 False。
    """
    with closing(sqlite3.connect(entries_db, isolation_level=None)) as connection:
        create_sql = connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='Timepoints'"
        ).fetchone()
        if not create_sql:
            raise RuntimeError("结果库中没有 Timepoints 表")
        new_sql = rebuilt_create_sql(create_sql[0])
        if new_sql is None:
            return False
        if connection.execute(
            "SELECT count(*) FROM sqlite_master WHERE type IN ('trigger','view') AND sql LIKE '%Timepoints%'"
        ).fetchone()[0]:
            raise RuntimeError("存在引用 Timepoints 的触发器或视图，需人工处理后再迁移")
        index_sql = [row[0] for row in connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='Timepoints' AND sql IS NOT NULL"
        )]
        before = connection.execute("SELECT count(*) FROM Timepoints").fetchone()[0]
        temp_sql = re.sub(r'^CREATE TABLE\s+(IF NOT EXISTS\s+)?("Timepoints"|Timepoints)',
                          'CREATE TABLE "Timepoints__attest_new"', new_sql, count=1)
        if temp_sql == new_sql:
            raise RuntimeError("无法定位建表语句中的表名")
        connection.execute("PRAGMA foreign_keys=OFF")
        connection.execute("BEGIN IMMEDIATE")
        try:
            connection.execute(temp_sql)
            connection.execute('INSERT INTO "Timepoints__attest_new" SELECT * FROM Timepoints')
            connection.execute("DROP TABLE Timepoints")
            connection.execute('ALTER TABLE "Timepoints__attest_new" RENAME TO "Timepoints"')
            for sql in index_sql:
                connection.execute(sql)
            after = connection.execute("SELECT count(*) FROM Timepoints").fetchone()[0]
            if after != before:
                raise RuntimeError(f"行数不一致：迁移前 {before}，迁移后 {after}")
            if connection.execute("PRAGMA foreign_key_check").fetchall():
                raise RuntimeError("外键检查未通过")
            connection.execute("COMMIT")
        except Exception:
            connection.execute("ROLLBACK")
            raise
        finally:
            connection.execute("PRAGMA foreign_keys=ON")
        result = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if result != "ok":
            raise RuntimeError(f"完整性检查未通过：{result}")
    return True


def main() -> None:
    """命令行入口：检查无未提交草稿、先做在线备份，再放宽约束并登记修订库字段基线。"""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--entries-db", type=Path, required=True)
    parser.add_argument("--backup", type=Path, required=True)
    parser.add_argument("--revisions-db", type=Path, default=None)
    args = parser.parse_args()
    entries_db = args.entries_db.expanduser().resolve()

    from revision_store import RevisionStore  # noqa: E402

    def no_normalizer(_raw_time: str) -> dict:
        raise RuntimeError("迁移不应新建时间点")

    store = RevisionStore(entries_db, no_normalizer, args.revisions_db)
    if store.state()["draft"]["total_group_count"]:
        raise SystemExit("存在未处理草稿，请先提交或丢弃后再迁移")
    backup(entries_db, args.backup.expanduser().resolve())
    changed = migrate(entries_db)
    store.register_schema_baseline("Timepoints.lifecycle_effect 约束加入 attest（见存）")
    print("已重建 Timepoints 并加入 attest；已登记字段基线" if changed
          else "lifecycle_effect 约束已含 attest；已核对字段基线")


if __name__ == "__main__":
    main()
