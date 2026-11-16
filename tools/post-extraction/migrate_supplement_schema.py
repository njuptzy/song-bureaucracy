#!/usr/bin/env python3
"""补抽信息所需的库结构：只加不改，可重复执行。

用法：python3 tools/post-extraction/migrate_supplement_schema.py <结果库路径>

新增内容与 tools/post-extraction/supplement_contract.py 的候选字段一一对应：
- Timepoints.attr_nature 任用性质（寄禄官/职事官/差遣/职名/加衔/吏职，随时期）
- Timepoints.attr_system 人员系统（文官/武官/内侍/女官/内命妇/吏人/军职/技术官/宗室/僧道）
- Relationships.staff_role 地位（长官/副贰/属官/吏人/兵匠）
- Relationships.quota_text 员额原文（含“不定员”等无法化成整数的写法）
- Relationships.quantity_kind 员额性质（total/individual/increase/decrease/unspecified）
- TimepointFacts：职掌（duty）与任职形态（appointment），挂在时间点上；raw_time 记原文时间，原文无时间为空
- EntityAliases：别称，按实体存
- 关系类型“官职上下级”（上级官职→下级官职）与“兼管”（官职/机构→被兼管机构）不需要改结构；
  原先借用“上下级机构”存的官职↔官职关系改为“官职上下级”。
- BuildRecords 的 target_table 检查放开到两张新表。
"""
from __future__ import annotations

import sqlite3
import sys

NEW_TABLES = ("TimepointFacts", "EntityAliases")
NATURE_VALUES = ("寄禄官", "职事官", "差遣", "职名", "加衔", "吏职")
SYSTEM_VALUES = ("文官", "武官", "内侍", "女官", "内命妇", "吏人", "军职", "技术官", "宗室", "僧道")
STAFF_ROLES = ("长官", "副贰", "属官", "吏人", "兵匠")
ALIAS_KINDS = ("简称", "省称", "全称", "旧称", "别称", "雅称", "俗称", "其他")


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    """读取指定 SQLite 数据表当前的全部列名集合。

    Args:
        conn: SQLite 数据库连接。
        table: 目标表名。

    Returns:
        该表现有列名组成的字符串集合。
    """
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def migrate(conn: sqlite3.Connection) -> dict[str, int]:
    """在调用方事务内幂等执行补抽所需的库结构升级（新增列、创建事实与别称表、放宽 BuildRecords 约束并修正官职上下级关系类型）。

    Args:
        conn: 已开启事务的 SQLite 数据库连接。

    Returns:
        记录新增列数、修正官职关系行数与重建审计表标记的统计字典。
    """
    report = {"added_columns": 0, "moved_official_hierarchy": 0, "rebuilt_build_records": 0}
    for table, column in (("Timepoints", "attr_nature"), ("Timepoints", "attr_system"),
                          ("Relationships", "staff_role"), ("Relationships", "quota_text"),
                          ("Relationships", "quantity_kind")):
        if column not in _columns(conn, table):
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT")
            report["added_columns"] += 1
    conn.execute("""CREATE TABLE IF NOT EXISTS TimepointFacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timepoint_id INTEGER NOT NULL REFERENCES Timepoints(id),
        fact_type TEXT NOT NULL CHECK(fact_type IN ('duty','appointment')),
        content TEXT NOT NULL,
        holder TEXT,
        held_office TEXT,
        ref_entity_id INTEGER REFERENCES Entities(id),
        raw_time TEXT,
        quotation TEXT NOT NULL)""")
    if "raw_time" not in _columns(conn, "TimepointFacts"):
        # 原文时间：无时间事实按规则挂在首个时间点上，展示时不能借用那个点的时间
        conn.execute("ALTER TABLE TimepointFacts ADD COLUMN raw_time TEXT")
        report["added_columns"] += 1
    conn.execute("CREATE INDEX IF NOT EXISTS idx_timepoint_facts_tp ON TimepointFacts(timepoint_id)")
    conn.execute(f"""CREATE TABLE IF NOT EXISTS EntityAliases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_id INTEGER NOT NULL REFERENCES Entities(id),
        alias TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ({','.join(repr(k) for k in ALIAS_KINDS)})),
        period TEXT,
        time_role TEXT,
        scope TEXT,
        quotation TEXT NOT NULL,
        UNIQUE(entity_id, alias))""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_entity_aliases_alias ON EntityAliases(alias)")
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='BuildRecords'").fetchone()
    if sql and "TimepointFacts" not in sql[0]:
        conn.execute("ALTER TABLE BuildRecords RENAME TO BuildRecords_before_supplement")
        conn.execute("""CREATE TABLE BuildRecords (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL CHECK(target_table IN ('Entities','Timepoints','Relationships','Citations','TimepointFacts','EntityAliases')),
            target_id INTEGER NOT NULL,
            source_entry TEXT NOT NULL,
            source_page TEXT,
            decision TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)""")
        conn.execute("INSERT INTO BuildRecords SELECT * FROM BuildRecords_before_supplement")
        conn.execute("DROP TABLE BuildRecords_before_supplement")
        conn.execute('CREATE INDEX IF NOT EXISTS "idx_song_build_records_target" ON "BuildRecords" ("target_table","target_id")')
        report["rebuilt_build_records"] = 1
    report["moved_official_hierarchy"] = conn.execute("""
        UPDATE Relationships SET relation_type='官职上下级'
        WHERE relation_type='上下级机构' AND id IN (
            SELECT r.id FROM Relationships r
            JOIN Timepoints a ON a.id=r.subject_id JOIN Timepoints b ON b.id=r.object_id
            JOIN Entities ea ON ea.id=a.entity_id JOIN Entities eb ON eb.id=b.entity_id
            WHERE ea.type='官职' AND eb.type='官职')""").rowcount
    return report


def main() -> None:
    """命令行入口：对指定 SQLite 结果库执行事务性补抽表结构迁移并打印变更报告。"""
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    conn = sqlite3.connect(sys.argv[1])
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        report = migrate(conn)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    print(report)


if __name__ == "__main__":
    main()
