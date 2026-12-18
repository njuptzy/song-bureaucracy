#!/usr/bin/env python3
"""给 Relationships 加 relation_subtype 列（前后演变的变化类型），并登记修订工作区的字段基线。

已有该列时只核对、不重复添加。须在没有未处理草稿时运行；运行前请先备份主库与 .revisions.db。

用法：python3 vis/backend/migrations/migrate_relation_subtype.py --entries-db <主库路径>
"""
import argparse
from contextlib import closing
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "vis" / "backend"))
from revision_store import RevisionStore  # noqa: E402


def migrate(entries_db: Path) -> bool:
    """向结果库 `Relationships` 表幂等补加 `relation_subtype`（前后演变子类型）列。

    Args:
        entries_db: 目标结果库 SQLite 文件路径。

    Returns:
        本次实际新增了列时返回 True，列已存在时返回 False。
    """
    with closing(sqlite3.connect(entries_db)) as connection, connection:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(Relationships)")}
        if "relation_subtype" in columns:
            return False
        connection.execute("ALTER TABLE Relationships ADD COLUMN relation_subtype TEXT")
    return True


def main() -> None:
    """命令行入口：检查无未提交修订草稿后为 `Relationships` 添加 `relation_subtype` 列，并登记修订库字段基线。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--entries-db", type=Path, required=True)
    parser.add_argument("--revisions-db", type=Path, default=None)
    args = parser.parse_args()
    entries_db = args.entries_db.expanduser().resolve()

    def no_normalizer(_raw_time: str) -> dict:
        raise RuntimeError("迁移不应新建时间点")

    store = RevisionStore(entries_db, no_normalizer, args.revisions_db)
    if store.state()["draft"]["total_group_count"]:
        raise SystemExit("存在未处理草稿，请先提交或丢弃后再迁移")
    added = migrate(entries_db)
    store.register_schema_baseline("Relationships 新增 relation_subtype（前后演变变化类型）")
    print("已添加 relation_subtype 列并登记字段基线" if added else "relation_subtype 列已存在；已核对字段基线")


if __name__ == "__main__":
    main()
