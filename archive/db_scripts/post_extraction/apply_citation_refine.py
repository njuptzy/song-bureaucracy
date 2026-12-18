"""把时间点引文精修计划写回结果库：精修片段替换原引文，原条目完整移入 `CitationsArchive`。

输入是 `plan_citations.csv`（每条旧时间点引文的处理）与 `plan_new_citations.csv`（新补出的证据），
由精修批跑（DeepSeek 选句、程序从辞典逐字截取）生成，审核后写回。

处理规则：
- 保留：不动。
- 保留+改出处 / 收窄 / 补足（及 +改出处）：更新 `quotation`、`citation`，原条目入档。
- 撤下：从 `Citations` 删除，原条目及其 `BuildRecords` 一并入档。
- 保留（待人工）：不动。
- 新增：插入 `Citations` 并记入档案（action=新增），便于整批恢复。

写入前逐条做基线检查（库中当前出处、引文、挂靠记载须与计划一致）与逐字检查（新引文须在辞典
所标词条中逐字出现；非辞典出处须是同出处已有引文的连续片段）。任何一条不通过则整批不写。
计划行用 `target_table`/`target_id` 指明挂靠（缺省为 `Timepoints`/`timepoint_id`），时间点与关系引文都可处理；
计划之外的引文不动。所有写入在单个事务中完成。

用法：
    python3 apply_citation_refine.py --db 结果库 --dict-db 辞典库 --plan-dir 计划目录 --batch 批次名 [--dry-run]
    python3 apply_citation_refine.py --db 结果库 --restore 批次名
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from pathlib import Path

WS = re.compile(r"\s+")
DICT_LABEL = re.compile(r'^《宋代官制辞典》第(?P<page>[^页]+)页"(?P<title>[^"]+)"条')
UPDATE_ACTIONS = {"保留+改出处", "收窄", "收窄+改出处", "补足", "补足+改出处"}
NOOP_ACTIONS = {"保留", "保留（待人工）"}

ARCHIVE_DDL = """
CREATE TABLE IF NOT EXISTS CitationsArchive (
    archive_id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch TEXT NOT NULL,
    action TEXT NOT NULL,
    citation_id INTEGER NOT NULL,
    target_table TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    citation TEXT,
    quotation TEXT,
    note TEXT,
    conflict_flag INTEGER,
    new_citation TEXT,
    new_quotation TEXT,
    new_note TEXT,
    reason TEXT,
    model_verdict TEXT,
    model_why TEXT,
    build_records TEXT,
    archived_at TEXT DEFAULT CURRENT_TIMESTAMP
)"""


class PlanError(RuntimeError):
    """计划与库现状不符或引文不逐字，整批拒写。"""


def squeeze(text: str | None) -> str:
    """去掉全部空白，供逐字比对。"""
    return WS.sub("", text or "")


def read_csv(path: Path) -> list[dict]:
    with open(path, encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def load_dictionary(dict_db: Path, table: str = "chapter1t12") -> dict[str, list[str]]:
    """词条名 → 该名下各词条正文与各字段（已去空白）。"""
    con = sqlite3.connect(f"file:{dict_db}?mode=ro", uri=True)
    units: dict[str, list[str]] = defaultdict(list)
    for title, text, fields in con.execute(f'SELECT title, text, fields FROM "{table}"'):
        units[title].append(squeeze(text))
        try:
            parsed = json.loads(fields or "{}")
        except ValueError:
            parsed = {}
        units[title].extend(squeeze(v) for v in parsed.values() if isinstance(v, str))
    con.close()
    return units


def label_entry(label: str) -> tuple[str | None, str | None]:
    """从辞典规范出处解析 (词条名, 页码)；非辞典出处返回 (None, None)。"""
    m = DICT_LABEL.match(label or "")
    return (m.group("title"), m.group("page")) if m else (None, None)


TARGET_TABLES = ("Timepoints", "Relationships")


def target_of(row: dict) -> tuple[str, int]:
    """计划行的挂靠 (表名, 记录 ID)；旧格式只有 timepoint_id 时视为时间点。"""
    table = row.get("target_table") or "Timepoints"
    if table not in TARGET_TABLES:
        raise PlanError(f"不支持的挂靠表 {table}")
    return table, int(row.get("target_id") or row["timepoint_id"])


def note_with_context(note: str | None, context: str | None) -> str | None:
    if not context:
        return note
    tail = f"纪年上下文：{context}"
    return f"{note}；{tail}" if note else tail


class Applier:
    def __init__(self, conn: sqlite3.Connection, dictionary: dict[str, list[str]], batch: str):
        self.conn = conn
        self.dictionary = dictionary
        self.batch = batch
        self.counts: Counter = Counter()

    # ── 校验 ──
    def verbatim(self, label: str, quotation: str, external_pool: dict[str, list[str]]) -> bool:
        q = squeeze(quotation)
        if not q:
            return False
        title, _ = label_entry(label)
        if title is not None:
            return any(q in unit for unit in self.dictionary.get(title, []))
        return any(q in squeeze(x) for x in external_pool.get(label, []))

    def check(self, rows: list[dict], new_rows: list[dict]) -> list[str]:
        """返回全部问题；空列表表示可以写。"""
        problems = []
        external_pool: dict[str, list[str]] = defaultdict(list)
        for label, quotation in self.conn.execute("SELECT citation, quotation FROM Citations"):
            if label_entry(label)[0] is None:
                external_pool[label].append(quotation)
        seen = set()
        for row in rows:
            cid = int(row["citation_id"])
            if cid in seen:
                problems.append(f"引文 {cid} 在计划中重复出现")
            seen.add(cid)
            cur = self.conn.execute(
                "SELECT target_table, target_id, citation, quotation FROM Citations WHERE id=?", (cid,)).fetchone()
            if cur is None:
                problems.append(f"引文 {cid} 已不在库中"); continue
            if (cur[0], cur[1]) != target_of(row):
                problems.append(f"引文 {cid} 挂靠已变（{cur[0]}#{cur[1]}）")
            if (cur[2] or "") != (row["old_citation"] or "") or (cur[3] or "") != (row["old_quotation"] or ""):
                problems.append(f"引文 {cid} 出处或原文已被改动")
            action = row["action"]
            if action in UPDATE_ACTIONS and not self.verbatim(row["new_citation"], row["new_quotation"], external_pool):
                problems.append(f"引文 {cid} 的新片段不是所标出处的逐字原文")
            if action not in UPDATE_ACTIONS | NOOP_ACTIONS | {"撤下"}:
                problems.append(f"引文 {cid} 未知处理“{action}”")
        for row in new_rows:
            table, tid = target_of(row)
            if not self.conn.execute(f'SELECT 1 FROM "{table}" WHERE id=?', (tid,)).fetchone():
                problems.append(f"新增引文挂靠的 {table}#{tid} 不存在")
            if not self.verbatim(row["new_citation"], row["new_quotation"], external_pool):
                problems.append(f"{table}#{tid} 的新增引文不是所标出处的逐字原文")
        if self.conn.execute("SELECT name FROM sqlite_master WHERE name='CitationsArchive'").fetchone():
            if self.conn.execute("SELECT 1 FROM CitationsArchive WHERE batch=?", (self.batch,)).fetchone():
                problems.append(f"批次 {self.batch} 已写过")
        return problems

    # ── 写入 ──
    def archive(self, cid: int, action: str, row: dict | None, new: tuple | None, build_records=None):
        cur = self.conn.execute(
            "SELECT target_table, target_id, citation, quotation, note, conflict_flag FROM Citations WHERE id=?", (cid,)).fetchone()
        self.conn.execute(
            """INSERT INTO CitationsArchive(batch, action, citation_id, target_table, target_id, citation, quotation, note,
                conflict_flag, new_citation, new_quotation, new_note, reason, model_verdict, model_why, build_records)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (self.batch, action, cid, *cur, *(new or (None, None, None)),
             (row or {}).get("drop_reason") or None, (row or {}).get("verdict") or None, (row or {}).get("why") or None,
             json.dumps(build_records, ensure_ascii=False) if build_records else None))

    def build_record(self, cid: int, label: str, decision: str, fallback_entry: str):
        title, page = label_entry(label)
        self.conn.execute(
            "INSERT INTO BuildRecords(target_table, target_id, source_entry, source_page, decision) VALUES ('Citations',?,?,?,?)",
            (cid, title or fallback_entry or "引文精修", page, decision))

    def apply(self, rows: list[dict], new_rows: list[dict]):
        self.conn.execute(ARCHIVE_DDL)
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_citations_archive_batch ON CitationsArchive(batch, citation_id)")
        for row in rows:
            cid, action = int(row["citation_id"]), row["action"]
            if action in NOOP_ACTIONS:
                self.counts[action] += 1
                continue
            if action == "撤下":
                brs = [dict(zip(("id", "target_table", "target_id", "source_entry", "source_page", "decision", "created_at"), r))
                       for r in self.conn.execute("SELECT id, target_table, target_id, source_entry, source_page, decision, created_at"
                                                  " FROM BuildRecords WHERE target_table='Citations' AND target_id=?", (cid,))]
                self.archive(cid, action, row, None, brs)
                self.conn.execute("DELETE FROM BuildRecords WHERE target_table='Citations' AND target_id=?", (cid,))
                self.conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
            else:
                old_note = self.conn.execute("SELECT note FROM Citations WHERE id=?", (cid,)).fetchone()[0]
                new_note = note_with_context(old_note, row.get("new_context"))
                self.archive(cid, action, row, (row["new_citation"], row["new_quotation"], new_note))
                self.conn.execute("UPDATE Citations SET citation=?, quotation=?, note=? WHERE id=?",
                                  (row["new_citation"], row["new_quotation"], new_note, cid))
                self.build_record(cid, row["new_citation"], f"引文精修（{self.batch}）：{action}，原文入档 CitationsArchive", row["entity"])
            self.counts[action] += 1
        for row in new_rows:
            note = note_with_context(f"引文精修新增（{self.batch}）", row.get("context"))
            table, tid = target_of(row)
            cid = self.conn.execute(
                "INSERT INTO Citations(target_table, target_id, citation, quotation, note, conflict_flag) VALUES (?,?,?,?,?,0)",
                (table, tid, row["new_citation"], row["new_quotation"], note)).lastrowid
            self.conn.execute(
                """INSERT INTO CitationsArchive(batch, action, citation_id, target_table, target_id, new_citation, new_quotation, new_note)
                   VALUES (?, '新增', ?, ?, ?, ?, ?, ?)""",
                (self.batch, cid, table, tid, row["new_citation"], row["new_quotation"], note))
            self.build_record(cid, row["new_citation"], f"引文精修（{self.batch}）：新增逐字证据", row["entity"])
            self.counts["新增"] += 1


def restore(conn: sqlite3.Connection, batch: str) -> Counter:
    """按档案整批恢复：删除新增、还原改动、重插撤下（含其 BuildRecords），再删本批档案。"""
    counts: Counter = Counter()
    rows = conn.execute("SELECT * FROM CitationsArchive WHERE batch=? ORDER BY archive_id DESC", (batch,)).fetchall()
    cols = [d[0] for d in conn.execute("SELECT * FROM CitationsArchive LIMIT 0").description]
    for raw in rows:
        r = dict(zip(cols, raw))
        cid = r["citation_id"]
        conn.execute("DELETE FROM BuildRecords WHERE target_table='Citations' AND target_id=? AND decision LIKE ?",
                     (cid, f"引文精修（{batch}）%"))
        if r["action"] == "新增":
            conn.execute("DELETE FROM Citations WHERE id=?", (cid,))
        elif r["action"] == "撤下":
            conn.execute("INSERT INTO Citations(id, target_table, target_id, citation, quotation, note, conflict_flag) VALUES (?,?,?,?,?,?,?)",
                         (cid, r["target_table"], r["target_id"], r["citation"], r["quotation"], r["note"], r["conflict_flag"]))
            for br in json.loads(r["build_records"] or "[]"):
                conn.execute("INSERT INTO BuildRecords(id, target_table, target_id, source_entry, source_page, decision, created_at) VALUES (?,?,?,?,?,?,?)",
                             (br["id"], br["target_table"], br["target_id"], br["source_entry"], br["source_page"], br["decision"], br["created_at"]))
        else:
            conn.execute("UPDATE Citations SET citation=?, quotation=?, note=? WHERE id=?", (r["citation"], r["quotation"], r["note"], cid))
        counts[r["action"]] += 1
    conn.execute("DELETE FROM CitationsArchive WHERE batch=?", (batch,))
    return counts


def health(conn: sqlite3.Connection) -> dict:
    """写后检查：完整性、外键、孤儿引文/构建记录/时间点关系。"""
    return {
        "integrity_check": conn.execute("PRAGMA integrity_check").fetchone()[0],
        "foreign_key_violations": len(conn.execute("PRAGMA foreign_key_check").fetchall()),
        "orphan_timepoint_citations": conn.execute(
            "SELECT count(*) FROM Citations c WHERE target_table='Timepoints' AND NOT EXISTS (SELECT 1 FROM Timepoints t WHERE t.id=c.target_id)").fetchone()[0],
        "orphan_citation_buildrecords": conn.execute(
            "SELECT count(*) FROM BuildRecords b WHERE target_table='Citations' AND NOT EXISTS (SELECT 1 FROM Citations c WHERE c.id=b.target_id)").fetchone()[0],
        "orphan_relationship_citations": conn.execute(
            "SELECT count(*) FROM Citations c WHERE target_table='Relationships' AND NOT EXISTS (SELECT 1 FROM Relationships r WHERE r.id=c.target_id)").fetchone()[0],
        "relationships_without_citation": conn.execute(
            "SELECT count(*) FROM Relationships r WHERE NOT EXISTS (SELECT 1 FROM Citations c WHERE c.target_table='Relationships' AND c.target_id=r.id)").fetchone()[0],
        "timepoints_without_citation": conn.execute(
            "SELECT count(*) FROM Timepoints t WHERE NOT EXISTS (SELECT 1 FROM Citations c WHERE c.target_table='Timepoints' AND c.target_id=t.id)").fetchone()[0],
        "orphan_relationship_endpoints": conn.execute(
            "SELECT count(*) FROM Relationships r WHERE NOT EXISTS (SELECT 1 FROM Timepoints t WHERE t.id=r.subject_id)"
            " OR NOT EXISTS (SELECT 1 FROM Timepoints t WHERE t.id=r.object_id)").fetchone()[0],
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--db", required=True, type=Path)
    ap.add_argument("--dict-db", type=Path)
    ap.add_argument("--dict-table", default="chapter1t12")
    ap.add_argument("--plan-dir", type=Path)
    ap.add_argument("--batch")
    ap.add_argument("--restore")
    ap.add_argument("--dry-run", action="store_true", help="只校验并在事务中试写，最后回滚")
    args = ap.parse_args(argv)
    conn = sqlite3.connect(args.db, timeout=30, isolation_level=None)
    conn.execute("PRAGMA foreign_keys=ON")
    before = health(conn)
    conn.execute("BEGIN IMMEDIATE")
    try:
        if args.restore:
            counts = restore(conn, args.restore)
        else:
            if not (args.dict_db and args.plan_dir and args.batch):
                ap.error("写回需要 --dict-db、--plan-dir、--batch")
            rows = read_csv(args.plan_dir / "plan_citations.csv")
            new_rows = read_csv(args.plan_dir / "plan_new_citations.csv")
            applier = Applier(conn, load_dictionary(args.dict_db, args.dict_table), args.batch)
            problems = applier.check(rows, new_rows)
            if problems:
                raise PlanError(f"{len(problems)} 处不通过，整批未写：\n" + "\n".join(problems[:30]))
            applier.apply(rows, new_rows)
            counts = applier.counts
        after = health(conn)
        if after["integrity_check"] != "ok" or after["foreign_key_violations"] or after["orphan_timepoint_citations"] \
                or after["orphan_relationship_citations"] > before["orphan_relationship_citations"] \
                or after["orphan_citation_buildrecords"] > before["orphan_citation_buildrecords"]:
            raise PlanError(f"写后检查不通过：{after}")
        if args.dry_run:
            conn.execute("ROLLBACK")
        else:
            conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        pass
    print(json.dumps({"dry_run": args.dry_run, "counts": dict(counts), "before": before, "after": after}, ensure_ascii=False, indent=1))
    conn.close()
    return counts


if __name__ == "__main__":
    try:
        main()
    except PlanError as error:
        print(error, file=sys.stderr)
        sys.exit(2)
