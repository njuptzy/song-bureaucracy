"""引文精修写回：临时 SQLite，无模型调用。"""

import csv
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1] / "post_extraction"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import apply_citation_refine as A  # noqa: E402

LABEL = '《宋代官制辞典》第1页"示例司"条'
FIELD_LABEL = '《宋代官制辞典》第1页"示例司"条（职源与沿革字段）'
SOURCE = "官司名。北宋咸平四年置示例司，隶三司。元丰五年罢。"
FIELD = "咸平四年（1001），置示例司。元丰五年罢（《长编》卷1）。"

PLAN_COLS = ["entity_id", "entity", "timepoint_id", "time", "event", "confidence", "citation_id", "action", "drop_reason",
             "verdict", "why", "old_len", "new_quotation", "new_citation", "new_context", "old_citation", "old_quotation"]
NEW_COLS = ["entity_id", "entity", "timepoint_id", "time", "event", "confidence", "new_quotation", "context", "new_citation", "fix"]


class ApplyCitationRefineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.dict_db = root / "dict.db"
        d = sqlite3.connect(self.dict_db)
        d.execute("CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)")
        d.execute("INSERT INTO chapter1t12 VALUES (1,'示例司','',1,?,?)", (SOURCE, json.dumps({"职源与沿革": FIELD}, ensure_ascii=False)))
        d.commit(); d.close()
        self.db = root / "entries.db"
        c = sqlite3.connect(self.db)
        c.executescript("""
            CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT);
            CREATE TABLE Timepoints (id INTEGER PRIMARY KEY, entity_id INTEGER, time TEXT, event TEXT);
            CREATE TABLE Relationships (id INTEGER PRIMARY KEY, subject_id INTEGER, object_id INTEGER);
            CREATE TABLE Citations (id INTEGER PRIMARY KEY AUTOINCREMENT, target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
                citation TEXT, quotation TEXT, note TEXT, conflict_flag INTEGER DEFAULT 0);
            CREATE TABLE BuildRecords (id INTEGER PRIMARY KEY AUTOINCREMENT, target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
                source_entry TEXT NOT NULL, source_page TEXT, decision TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
            INSERT INTO Entities VALUES (1,'示例司');
            INSERT INTO Timepoints VALUES (10,1,'北宋咸平四年','置'),(11,1,'北宋元丰五年','罢');
            INSERT INTO Relationships VALUES (5,10,11);
        """)
        c.execute("INSERT INTO Citations VALUES (1,'Timepoints',10,?,?,NULL,0)", (FIELD_LABEL, FIELD))           # 整段 → 收窄
        c.execute("INSERT INTO Citations VALUES (2,'Timepoints',10,?,'官司名。',NULL,0)", (LABEL,))             # 泛称 → 撤下
        c.execute("INSERT INTO Citations VALUES (3,'Timepoints',11,?,'元丰五年罢。','旧备注',0)", ('《宋代官制辞典》第9页"别条"条',))  # 改出处
        c.execute("INSERT INTO Citations VALUES (4,'Relationships',5,?,?,NULL,0)", (LABEL, SOURCE))              # 关系引文不动
        c.execute("INSERT INTO BuildRecords(target_table,target_id,source_entry,decision) VALUES ('Citations',2,'示例司','原建')")
        c.commit(); c.close()
        self.snapshot = self.dump()

    def dump(self):
        c = sqlite3.connect(self.db)
        out = (list(c.execute("SELECT * FROM Citations ORDER BY id")),
               list(c.execute("SELECT id,target_table,target_id,source_entry,source_page,decision FROM BuildRecords ORDER BY id")))
        c.close()
        return out

    def plan_row(self, cid, tid, action, old_cit, old_q, new_q="", new_cit="", ctx="", reason=""):
        return dict(entity_id=1, entity="示例司", timepoint_id=tid, time="", event="", confidence="高", citation_id=cid,
                    action=action, drop_reason=reason, verdict="", why="", old_len=len(old_q), new_quotation=new_q,
                    new_citation=new_cit, new_context=ctx, old_citation=old_cit, old_quotation=old_q)

    def write_plan(self, rows, new_rows=(), cols=PLAN_COLS):
        plan = Path(self.tmp.name) / "plan"
        plan.mkdir(exist_ok=True)
        for name, fields, data in (("plan_citations.csv", cols, rows), ("plan_new_citations.csv", NEW_COLS, new_rows)):
            with open(plan / name, "w", encoding="utf-8-sig", newline="") as f:
                w = csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(data)
        return plan

    def good_plan(self):
        return self.write_plan(
            [self.plan_row(1, 10, "收窄", FIELD_LABEL, FIELD, "咸平四年（1001），置示例司", FIELD_LABEL),
             self.plan_row(2, 10, "撤下", LABEL, "官司名。", reason="泛称"),
             self.plan_row(3, 11, "保留+改出处", '《宋代官制辞典》第9页"别条"条', "元丰五年罢。", "元丰五年罢。", LABEL, ctx="北宋咸平四年置示例司")],
            [dict(entity_id=1, entity="示例司", timepoint_id=11, time="", event="", confidence="高",
                  new_quotation="元丰五年罢（《长编》卷1）", context="", new_citation=FIELD_LABEL, fix="")])

    def run_apply(self, plan, *extra):
        return A.main(["--db", str(self.db), "--dict-db", str(self.dict_db), "--plan-dir", str(plan), "--batch", "t1", *extra])

    def test_apply_narrows_drops_relabels_and_archives(self):
        counts = self.run_apply(self.good_plan())
        self.assertEqual(counts, {"收窄": 1, "撤下": 1, "保留+改出处": 1, "新增": 1})
        c = sqlite3.connect(self.db)
        self.assertEqual(c.execute("SELECT quotation FROM Citations WHERE id=1").fetchone()[0], "咸平四年（1001），置示例司")
        self.assertIsNone(c.execute("SELECT 1 FROM Citations WHERE id=2").fetchone())
        self.assertEqual(c.execute("SELECT citation, note FROM Citations WHERE id=3").fetchone(), (LABEL, "旧备注；纪年上下文：北宋咸平四年置示例司"))
        self.assertEqual(c.execute("SELECT quotation FROM Citations WHERE id=4").fetchone()[0], SOURCE)  # 关系引文不动
        archived = {r[0]: r[1:] for r in c.execute("SELECT citation_id, action, quotation, build_records FROM CitationsArchive")}
        self.assertEqual(archived[1][:2], ("收窄", FIELD))  # 原文完整入档
        self.assertEqual(json.loads(archived[2][2])[0]["decision"], "原建")
        self.assertEqual(c.execute("SELECT count(*) FROM BuildRecords WHERE target_id=2").fetchone()[0], 0)  # 无孤儿构建记录
        self.assertEqual(c.execute("SELECT count(*) FROM Citations WHERE note LIKE '引文精修新增%'").fetchone()[0], 1)

    def test_restore_returns_exact_original_state(self):
        self.run_apply(self.good_plan())
        A.main(["--db", str(self.db), "--restore", "t1"])
        self.assertEqual(self.dump(), self.snapshot)

    def test_dry_run_writes_nothing(self):
        self.run_apply(self.good_plan(), "--dry-run")
        self.assertEqual(self.dump(), self.snapshot)
        c = sqlite3.connect(self.db)
        self.assertIsNone(c.execute("SELECT name FROM sqlite_master WHERE name='CitationsArchive'").fetchone())

    def test_baseline_mismatch_rejects_whole_batch(self):
        plan = self.write_plan([self.plan_row(1, 10, "收窄", FIELD_LABEL, "别人改过的原文", "咸平四年（1001），置示例司", FIELD_LABEL),
                                self.plan_row(2, 10, "撤下", LABEL, "官司名。")])
        with self.assertRaises(A.PlanError):
            self.run_apply(plan)
        self.assertEqual(self.dump(), self.snapshot)

    def test_non_verbatim_quotation_rejected(self):
        plan = self.write_plan([self.plan_row(1, 10, "收窄", FIELD_LABEL, FIELD, "咸平四年设示例司", FIELD_LABEL)])
        with self.assertRaises(A.PlanError):
            self.run_apply(plan)
        self.assertEqual(self.dump(), self.snapshot)

    def test_same_batch_cannot_apply_twice(self):
        self.run_apply(self.good_plan())
        with self.assertRaises(A.PlanError):
            self.run_apply(self.good_plan())

    def test_relationship_rows_use_target_columns(self):
        row = self.plan_row(4, 0, "收窄", LABEL, SOURCE, "北宋咸平四年置示例司，隶三司", LABEL)
        row.update(target_table="Relationships", target_id=5)
        plan = self.write_plan([row], cols=PLAN_COLS + ["target_table", "target_id"])
        self.run_apply(plan)
        c = sqlite3.connect(self.db)
        self.assertEqual(c.execute("SELECT quotation FROM Citations WHERE id=4").fetchone()[0], "北宋咸平四年置示例司，隶三司")
        self.assertEqual(c.execute("SELECT target_table, quotation FROM CitationsArchive WHERE citation_id=4").fetchone(), ("Relationships", SOURCE))
        A.main(["--db", str(self.db), "--restore", "t1"])
        self.assertEqual(self.dump(), self.snapshot)

    def test_pending_review_rows_untouched(self):
        plan = self.write_plan([self.plan_row(2, 10, "保留（待人工）", LABEL, "官司名。")])
        self.run_apply(plan)
        self.assertEqual(self.dump()[0], self.snapshot[0])


if __name__ == "__main__":
    unittest.main()
