import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from .materialize import materialize


class GraphTest(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.path = Path(work.name) / "candidate.db"
        self.entries = [
            dict(id=1, title="甲", page=1, text="甲辖乙。", fields={"职掌": "掌文书。"}),
            dict(id=2, title="乙", page=2, text="乙隶甲。", fields={}),
        ]
        self.entities = {k: dict(title=name, type="机构")
                         for k, name in (("a", "甲"), ("b", "乙"), ("c", "甲"), ("unused", "丙"))}
        self.edge = dict(a="a", b="b", kind="上下级机构", time="原文未载", summary="甲辖乙",
                         evidence=[dict(id=1, quote="甲辖乙。"), dict(id=2, quote="乙隶甲。")])

    def run_graph(self, facts):
        errors = materialize(self.path, self.entries, self.entities, facts)
        self.assertFalse(any(errors.values()))
        db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        return db

    def test_distinct_periods_and_evidence(self):
        db = self.run_graph([
            dict(self.edge, time="宋初至太平兴国八年（960—983）三月", start=960, end=983),
            dict(self.edge, time="咸平六年六月至元丰五年五月（1003—1082）", start=1003, end=1082),
        ])
        rows = db.execute("""SELECT time_type,year_start,year_end,month,end_month FROM Relationships
                             JOIN NormalizedTimes ON subject_tp_id=timepoint_id ORDER BY year_start""")
        self.assertEqual(rows.fetchall(), [("range", 960, 983, None, 3), ("range", 1003, 1082, 6, 5)])
        self.assertEqual(db.execute("SELECT count(*) FROM Citations WHERE target_table='Relationships'").fetchone()[0], 4)
        self.assertEqual(db.execute("SELECT count(*) FROM Events").fetchone()[0], 0)

    def test_homonyms_and_actions(self):
        db = self.run_graph([
            dict(self.edge, action="attach", time="次年十二月二十四日", start=994, end=994),
            dict(self.edge, a="c", time="宋初", start=960, end=960),
            dict(a="c", kind="职事", time="原文未载", summary="掌文书", evidence=[dict(id=1, quote="掌文书。")]),
        ])
        self.assertEqual(db.execute("SELECT count(*) FROM Entities").fetchone()[0], 3)
        self.assertEqual(db.execute("SELECT op FROM AtomicOperations").fetchall(), [("Attach",)])
        self.assertEqual(db.execute("SELECT DISTINCT month,day FROM NormalizedTimes WHERE year_start=994").fetchall(),
                         [(12, 24)])
        self.assertEqual(db.execute("SELECT count(*) FROM NormalizedTimes WHERE time_type='bounded'").fetchone()[0], 2)
        self.assertEqual(db.execute("SELECT count(*) FROM DutyAssignments").fetchone()[0], 1)

    def test_bounded_start_does_not_collapse_to_exact_end(self):
        db = self.run_graph([
            dict(self.edge, time="宋初至太平兴国八年三月七日"),
            dict(self.edge, time="建炎初至绍兴二年闰四月五日", start=1132, end=1132),
            dict(self.edge, time="北宋初至至道二年四月七日"),
            dict(self.edge, time="建炎初至绍兴末"),
        ])
        rows = db.execute("""SELECT time_type,year_start,year_end,month,end_month,end_day,
                             end_is_leap_month,parse_note FROM Relationships
                             JOIN NormalizedTimes ON subject_tp_id=timepoint_id ORDER BY id""").fetchall()
        self.assertEqual([row[:-1] for row in rows], [
            ("bounded", 960, 983, None, 3, 7, 0),
            ("bounded", 1127, 1132, None, 4, 5, 1),
            ("bounded", 960, 996, None, 4, 7, 0),
            ("bounded", 1127, 1162, None, None, None, 0),
        ])
        self.assertTrue(all("计算边界" in row[-1] for row in rows))
        self.assertFalse(any("None" in row[-1] for row in rows))

    def test_reject_wrong_entry_and_rollback(self):
        bad = dict(self.edge, evidence=[dict(id=1, quote="乙隶甲。")])
        with self.assertRaisesRegex(ValueError, "逐字定位"):
            materialize(self.path, self.entries, self.entities, [self.edge, bad])
        db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT count(*) FROM Entities").fetchone()[0], 0)
        with self.assertRaises(FileExistsError):
            materialize(self.path, self.entries, self.entities, [])

    def test_continuous_rename(self):
        self.entries[0]["text"] = "元丰二年甲改名甲署。"
        point = dict(kind="实体状态", a="a", time="元丰二年", event_type="rename",
                     effect="preserve", summary="甲改名甲署",
                     evidence=[dict(id=1, quote=self.entries[0]["text"])])
        db = self.run_graph([point])
        self.assertEqual(db.execute("SELECT op,subtype_code,source_ids_json,target_ids_json FROM AtomicOperations").fetchall(),
                         [("UpdateAttr", 22, "[1]", "[1]")])
        self.assertEqual(db.execute("SELECT count(*) FROM Relationships").fetchone()[0], 0)

    def test_grouped_actions(self):
        from .fusion import reconcile
        self.entries[0]["text"] = "甲辖乙、丙。"
        self.entities["c"]["title"] = "丙"
        edge = dict(self.edge, action="attach", time="元丰二年三月",
                    evidence=[dict(id=1, quote="甲辖乙、丙。")])
        rows = {1: edge, 2: dict(edge, b="c"), 3: dict(edge, time="元丰二年三月一日",
                evidence=[dict(id=2, quote="乙隶甲。")]), 4: dict(edge, action="detach")}
        def group(*args):
            return {"groups": [[1, 2, 3]]}
        group.entries = self.entries
        result = reconcile(rows, self.entities, group)
        db = self.run_graph(list(result["rows"].values()))
        self.assertEqual(db.execute("SELECT count(*) FROM Events").fetchone()[0], 2)
        self.assertEqual(db.execute("SELECT count(*),count(distinct event_id) FROM Relationships WHERE edge_action='attach'").fetchone(),
                         (2, 1))
        self.assertEqual(db.execute("SELECT count(*) FROM Citations WHERE target_table='Relationships'").fetchone()[0], 4)

    def paired(self, left, right):
        from .fusion import reconcile
        def group(*args):
            return {"groups": [[1, 2]]}
        group.entries = self.entries
        return reconcile({1: left, 2: right}, self.entities, group)["rows"]

    def test_rename_two_sources(self):
        self.entities["a"]["type"] = "官职"
        self.entries[0]["text"] = "元丰二年甲改称乙。"
        self.entries[1]["text"] = "元丰二年三月甲改称乙。"
        points = [dict(a="a", kind="实体状态", effect="preserve", event_type="rename",
                       summary="甲改称乙", time=e["text"].split("甲")[0],
                       evidence=[dict(id=e["id"], quote=e["text"])]) for e in self.entries]
        rows = self.paired(*points)
        self.assertEqual([(f["time"], len(f["evidence"])) for f in rows.values()], [("元丰二年三月", 2)])
        db = self.run_graph(list(rows.values()))
        self.assertEqual(db.execute("SELECT subtype_code FROM AtomicOperations").fetchall(), [(23,)])

    def test_transfer_and_leap_month(self):
        from .fusion import conflicts
        self.entities["c"]["title"] = "丙"
        self.entries[0]["text"] = "乙自甲改隶丙。"
        left = dict(self.edge, action="detach", time="元丰二年四月",
                    evidence=[dict(id=1, quote=self.entries[0]["text"])], summary="乙离甲")
        right = dict(left, a="c", action="attach", summary="乙隶丙")
        self.assertFalse(list(conflicts({1: left, 2: right}, before_grouping=True)))
        self.assertTrue(list(conflicts({1: left, 2: right})))
        self.assertTrue(list(conflicts({1: dict(left, action="attach"), 2: right}, before_grouping=True)))
        with self.assertRaisesRegex(ValueError, "纪年不同"):
            self.paired(left, dict(right, time="元丰二年闰四月"))
        rows = self.paired(left, right)
        self.assertFalse(list(conflicts(rows)))
        db = self.run_graph(list(rows.values()))
        self.assertEqual(db.execute("SELECT DISTINCT subtype_code FROM AtomicOperations").fetchall(), [(12,)])

    def test_relative_year_keeps_raw_and_own_month(self):
        from .materialize import _normalized
        anchor = dict(id="1.q0", time="元丰二年闰四月")
        f = dict(self.edge, time="次年五月", time_anchor=anchor)
        db = self.run_graph([f])
        row = db.execute("""SELECT raw_time,year_start,month,is_leap_month,parse_note
            FROM Timepoints t JOIN NormalizedTimes n ON n.timepoint_id=t.id LIMIT 1""").fetchone()
        self.assertEqual(row[:4], ("次年五月", 1080, 5, 0))
        self.assertIn("1.q0", row[4])
        self.assertEqual(_normalized(dict(f, time="五年"))[1], 1082)
        self.assertNotEqual(_normalized(dict(f, time="寻"))[0], "exact")
        self.assertNotEqual(_normalized(dict(f, time_anchor=dict(anchor, time="宋初")))[0], "exact")

    def test_incomplete_changes_must_not_become_attestations(self):
        from .agents import check
        for delta in (dict(kind="前后演变", a_effect="deactivate", b_effect="activate"),
                      dict(kind="前后演变", action="evolve", a_effect="deactivate"),
                      dict(kind="实体状态", b=None, effect="activate"),
                      dict(kind="实体状态", b=None, event_type="abolish", effect="attest")):
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                check(dict(self.edge, **delta), self.entities)

    def test_collective_is_attested_without_a_separate_child(self):
        from .fusion import reconcile
        self.entries[0]["text"] = "甲辖两院共十人，东院居左。"
        self.entities["b"]["title"] = "两院"
        self.entities["c"]["title"] = "东院"
        edge = dict(self.edge, summary="两院", quota="十人",
                    evidence=[dict(id=1, quote=self.entries[0]["text"])])
        def review(prompt, data):
            self.assertEqual(data["definitions"][0][:3], [3, "两院", "东西二院合称。"])
            return dict(groups=[], aggregate={"1": "专条3明确为合称"})
        review.entries = self.entries
        review.references = [dict(id=3, title="两院", text="东西二院合称。")]
        rows = reconcile({1: edge, 2: dict(edge, b="c", summary="东院居左", quota=None)},
                         self.entities, review)["rows"]
        db = self.run_graph(list(rows.values()))
        self.assertEqual(db.execute("SELECT title FROM Entities ORDER BY id").fetchall(), [("甲",), ("东院",)])
        self.assertEqual(db.execute("SELECT count(*) FROM Relationships").fetchone(), (1,))
        self.assertIn("十人", db.execute("SELECT summary FROM Timepoints WHERE id=1").fetchone()[0])
        self.assertEqual(db.execute("SELECT DISTINCT dict_entry_id FROM Citations").fetchall(), [(1,)])

    def test_event_overview_and_action(self):
        rows = self.paired(dict(self.edge, action="detach", time="元丰二年"),
                           dict(a="a", kind="实体状态", event_type="record", effect="preserve", time="元丰二年",
                                summary="甲分治", evidence=self.edge["evidence"]))
        db = self.run_graph(list(rows.values()))
        self.assertEqual(db.execute("SELECT event_id, count(*) FROM Timepoints GROUP BY event_id").fetchall(), [(1, 3)])
