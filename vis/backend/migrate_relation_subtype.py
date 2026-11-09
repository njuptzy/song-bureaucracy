#!/usr/bin/env python3
"""给 Relationships 加 relation_subtype 列（前后演变的变化类型），并登记修订工作区的字段基线。

已有该列时只核对、不重复添加。须在没有未处理草稿时运行；运行前请先备份主库与 .revisions.db。

用法：python3 vis/backend/migrate_relation_subtype.py --entries-db <主库路径>
"""
import argparse
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ch1t12-design-vis"))
from revision_store import RevisionStore  # noqa: E402


def migrate(entries_db: Path) -> bool:
    with sqlite3.connect(entries_db) as connection:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(Relationships)")}
        if "relation_subtype" in columns:
            return False
        connection.execute("ALTER TABLE Relationships ADD COLUMN relation_subtype TEXT")
    return True


def main() -> None:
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
