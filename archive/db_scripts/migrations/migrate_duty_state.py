#!/usr/bin/env python3
"""按《名存实废定法》为结果库新增职事状态列与承担方事实类型，并回填干净单职掌初值。

1. `Timepoints` 新增可空列 `duty_state`：
   `CHECK(duty_state IS NULL OR duty_state IN ('none','full','residual','added'))`
2. 重建 `TimepointFacts` 表，放宽 `fact_type` 的 CHECK 约束，加入 `duty_holder`（承担方），
   原样搬运全部行并重建索引。
3. 仅对机构（`Entities.type = '机构'`）且只挂 1 条常规 `duty` 事实、不含“无职事/名存/仅掌/事归”等
   字样的时间点回填 `duty_state = 'full'`；其余（疑似名存实废、多职掌、无职掌及官职时间点）
   保持 `NULL`，留待逐批核对。

运行前提：修订库没有未提交草稿；用 `--backup` 指定在线一致性备份路径。
"""
import argparse
from contextlib import closing
import json
import re
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "vis" / "backend"))

OLD_FACT_VALUES = "'duty','appointment'"
NEW_FACT_VALUES = "'duty','appointment','duty_holder'"
_FACT_CHECK = re.compile(r"CHECK\s*\(\s*fact_type\s+IN\s*\(([^)]*)\)\s*\)", re.IGNORECASE)
FLAGGED_DUTY_PATTERN = re.compile(
    r"无职事|无所掌|名存|空存|空架|有名无实|仅掌|只掌|职事归|事归|分隶|虚设|实废|无实职"
)


def _normalized_values(raw: str) -> str:
    return re.sub(r"\s+", "", raw)


def rebuilt_facts_create_sql(create_sql: str) -> str | None:
    """返回放宽 `TimepointFacts.fact_type` 约束后的建表语句；已含 `duty_holder` 时返回 None。"""
    matches = _FACT_CHECK.findall(create_sql)
    if len(matches) != 1:
        raise RuntimeError(f"TimepointFacts 建表语句中 fact_type 约束数量为 {len(matches)}，拒绝自动改写")
    values = _normalized_values(matches[0])
    if values == NEW_FACT_VALUES:
        return None
    if values != OLD_FACT_VALUES:
        raise RuntimeError(f"TimepointFacts.fact_type 约束取值与预期不符：{matches[0]}")
    return _FACT_CHECK.sub(f"CHECK(fact_type IN ({NEW_FACT_VALUES}))", create_sql, count=1)


def backup(entries_db: Path, target: Path) -> None:
    """用 SQLite 在线备份接口生成一致性备份（含 WAL 中尚未检查点的内容）。"""
    if target.exists():
        raise SystemExit(f"备份文件已存在，拒绝覆盖：{target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(f"file:{entries_db}?mode=ro", uri=True)) as source, \
            closing(sqlite3.connect(target)) as destination:
        source.backup(destination)


def classify_org_duty_timepoints(connection: sqlite3.Connection) -> tuple[list[int], list[dict], list[dict]]:
    """将带 `duty` 事实的机构时间点分为：干净单职掌、含名存/无职事字样、多职掌三类。"""
    rows = connection.execute(
        """
        SELECT t.id, e.id, e.title, t.time, f.id, f.content, f.quotation
        FROM TimepointFacts f
        JOIN Timepoints t ON t.id = f.timepoint_id
        JOIN Entities e ON e.id = t.entity_id
        WHERE f.fact_type = 'duty' AND e.type = '机构'
        ORDER BY t.id, f.id
        """
    ).fetchall()
    by_tp: dict[int, dict] = {}
    for tid, eid, title, raw_time, fid, content, quotation in rows:
        entry = by_tp.setdefault(
            tid,
            {"timepoint_id": tid, "entity_id": eid, "entity_title": title, "time": raw_time or "", "facts": []},
        )
        entry["facts"].append({"fact_id": fid, "content": content or "", "quotation": quotation or ""})

    clean_ids: list[int] = []
    flagged: list[dict] = []
    multi: list[dict] = []
    for tid, entry in by_tp.items():
        facts = entry["facts"]
        is_flagged = any(
            FLAGGED_DUTY_PATTERN.search(f"{f['content']} {f['quotation']}")
            for f in facts
        )
        is_multi = len(facts) > 1
        if is_flagged:
            flagged.append(entry)
        if is_multi:
            multi.append(entry)
        if not is_flagged and not is_multi:
            clean_ids.append(tid)
    return clean_ids, flagged, multi


def migrate(entries_db: Path, *, backfill: bool = True) -> dict:
    """执行表结构迁移与干净单职掌初值回填。"""
    with closing(sqlite3.connect(entries_db, isolation_level=None)) as connection:
        tp_cols = [row[1] for row in connection.execute("PRAGMA table_info(Timepoints)")]
        if not tp_cols:
            raise RuntimeError("结果库中没有 Timepoints 表")
        need_duty_col = "duty_state" not in tp_cols

        facts_sql_row = connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='TimepointFacts'"
        ).fetchone()
        if not facts_sql_row:
            raise RuntimeError("结果库中没有 TimepointFacts 表")
        new_facts_sql = rebuilt_facts_create_sql(facts_sql_row[0])

        if new_facts_sql is not None:
            if connection.execute(
                "SELECT count(*) FROM sqlite_master WHERE type IN ('trigger','view') AND sql LIKE '%TimepointFacts%'"
            ).fetchone()[0]:
                raise RuntimeError("存在引用 TimepointFacts 的触发器或视图，需人工处理后再迁移")
            facts_indexes = [row[0] for row in connection.execute(
                "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='TimepointFacts' AND sql IS NOT NULL"
            )]
            before_facts = connection.execute("SELECT count(*) FROM TimepointFacts").fetchone()[0]
            temp_facts_sql = re.sub(
                r'^CREATE TABLE\s+(IF NOT EXISTS\s+)?("TimepointFacts"|TimepointFacts)',
                'CREATE TABLE "TimepointFacts__duty_holder_new"',
                new_facts_sql,
                count=1,
            )
            if temp_facts_sql == new_facts_sql:
                raise RuntimeError("无法定位 TimepointFacts 建表语句中的表名")
        else:
            facts_indexes = []
            before_facts = 0
            temp_facts_sql = ""

        clean_ids, flagged, multi = classify_org_duty_timepoints(connection)

        connection.execute("PRAGMA foreign_keys=OFF")
        connection.execute("BEGIN IMMEDIATE")
        try:
            if need_duty_col:
                connection.execute(
                    "ALTER TABLE Timepoints ADD COLUMN duty_state TEXT "
                    "CHECK(duty_state IS NULL OR duty_state IN ('none','full','residual','added'))"
                )
            if new_facts_sql is not None:
                connection.execute(temp_facts_sql)
                connection.execute('INSERT INTO "TimepointFacts__duty_holder_new" SELECT * FROM TimepointFacts')
                connection.execute("DROP TABLE TimepointFacts")
                connection.execute('ALTER TABLE "TimepointFacts__duty_holder_new" RENAME TO "TimepointFacts"')
                for sql in facts_indexes:
                    connection.execute(sql)
                after_facts = connection.execute("SELECT count(*) FROM TimepointFacts").fetchone()[0]
                if after_facts != before_facts:
                    raise RuntimeError(f"TimepointFacts 行数不一致：迁移前 {before_facts}，迁移后 {after_facts}")

            backfilled = 0
            if backfill and clean_ids:
                for tid in clean_ids:
                    cur = connection.execute(
                        "UPDATE Timepoints SET duty_state = 'full' WHERE id = ? AND duty_state IS NULL",
                        (tid,),
                    )
                    backfilled += cur.rowcount

            if connection.execute("PRAGMA foreign_key_check").fetchall():
                raise RuntimeError("外键检查未通过")
            connection.execute("COMMIT")
        except Exception:
            connection.execute("ROLLBACK")
            raise
        finally:
            connection.execute("PRAGMA foreign_keys=ON")

        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"完整性检查未通过：{integrity}")

        return {
            "added_duty_state_col": need_duty_col,
            "rebuilt_timepoint_facts": new_facts_sql is not None,
            "backfilled_full": backfilled,
            "clean_org_duty_timepoints": len(clean_ids),
            "flagged_org_duty_timepoints": len(flagged),
            "multi_org_duty_timepoints": len(multi),
            "flagged": flagged,
            "multi": multi,
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--entries-db", type=Path, required=True)
    parser.add_argument("--backup", type=Path, required=True)
    parser.add_argument("--revisions-db", type=Path, default=None)
    parser.add_argument("--export-review", type=Path, default=None, help="导出疑似名存实废与多职掌待核清单（JSON）")
    args = parser.parse_args()
    entries_db = args.entries_db.expanduser().resolve()

    from revision_store import RevisionStore  # noqa: E402

    def no_normalizer(_raw_time: str) -> dict:
        raise RuntimeError("迁移不应新建时间点")

    store = RevisionStore(entries_db, no_normalizer, args.revisions_db)
    if store.state()["draft"]["total_group_count"]:
        raise SystemExit("存在未处理草稿，请先提交或丢弃后再迁移")
    backup(entries_db, args.backup.expanduser().resolve())
    result = migrate(entries_db, backfill=True)
    store.register_schema_baseline("Timepoints 新增 duty_state；TimepointFacts.fact_type 加入 duty_holder")
    if args.export_review:
        out = args.export_review.expanduser().resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            json.dumps(
                {
                    "flagged_org_duty_timepoints": result["flagged"],
                    "multi_org_duty_timepoints": result["multi"],
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    summary = {k: v for k, v in result.items() if k not in ("flagged", "multi")}
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
