import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from extraction_agent.v4.__main__ import run
from .edits import apply_edits
from .fusion import conflicts


class RevisionTest(TestCase):
    def setUp(self):
        self.entities = {k: dict(title=k, type="机构") for k in "甲乙"}
        self.entries = [dict(id=1, title="甲", page=1, fields={}, text="乙独立。甲归新乙。")]
        self.edge = dict(a="甲", b="乙", kind="上下级机构", time="宋初", summary="隶属",
                         action="attach", evidence=[dict(id=1, quote="乙独立。")])

    def test_opposite_actions_and_scope(self):
        facts = {0: self.edge, 1: dict(self.edge, action="detach")}
        self.assertEqual(list(conflicts(facts)), [("乙", [0, 1])])
        for edit in [dict(tool="withdraw", id=1), dict(tool="split", id=0, side="b", title="新乙", ids=[1]),
                     dict(tool="patch", id=0, set=dict(evidence=[dict(id=1, quote="伪引")]))]:
            with self.assertRaises(ValueError):
                apply_edits([0], facts, self.entities, dict(edits=[dict(edit, reason="复核")], pending=[]),
                            self.entries, "trial")
        self.assertEqual(facts[0]["b"], "乙")

    def test_pending_reaches_review_and_database(self):
        replies = iter([
            dict(entities={"a": ["甲", "机构"], "b": ["乙", "机构"]}, facts=[
                ["a", "上下级机构", "b", "宋初", None, None, "归属", "乙独立。", {"action":"attach"}],
                ["a", "前后演变", "b", "元丰五年", 1082, 1082, "甲归乙", "甲归新乙。",
                 {"action":"evolve", "a_effect":"deactivate", "b_effect":"attest"}],
                ["a", "实体状态", "", "宋初", None, None, "误记", "乙独立。", {"event_type":"record", "effect":"attest"}]]),
            dict(groups=[], pending=["乙身份"]),
            dict(edits=[
                dict(tool="patch", id=0, set=dict(action="detach", summary="独立"), reason="独立"),
                dict(tool="split", id=1, side="b", title="新乙", reason="承接机构"),
                dict(tool="withdraw", id=2, reason="无据")], pending=[]),
            dict(groups=[], withdraw={}, pending=[])])
        class Model:
            def chat(self, prompt):
                return json.dumps(next(replies))
        with TemporaryDirectory() as t:
            summary = run(self.entries, Path(t), factory=Model)
            with closing(sqlite3.connect(Path(t) / summary["database"])) as db:
                self.assertEqual(db.execute("SELECT edge_action FROM Relationships ORDER BY id").fetchall(),
                                 [("detach",), ("evolve",)])
                self.assertEqual(db.execute("SELECT title FROM Entities ORDER BY id").fetchall(),
                                 [("甲",), ("乙",), ("新乙",)])
            self.assertEqual(summary["final"], 2)
            self.assertEqual(len(json.loads((Path(t) / "edits.json").read_text())), 3)
