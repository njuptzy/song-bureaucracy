"""V4 materialization into the existing visualization schema, using isolated fixtures."""
import json
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from .materialize import materialize


class AxisProjectionTest(unittest.TestCase):
    def project(self, *facts):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        path = Path(work.name) / "axes.db"
        entities = {name: dict(title=name, type="官职" if name.endswith("官") else "机构")
                    for name in ("甲", "乙", "丙", "甲官", "乙官", "丙官")}
        entries, rows = [], []
        for i, fact in enumerate(facts, 1):
            quote = fact["summary"]
            entries.append(dict(id=i, title=fact["a"], fields={}, page=i, text=quote))
            rows.append(dict(fact, time="元丰二年", evidence=[dict(id=i, quote=quote)]))
        self.assertFalse(any(materialize(path, entries, entities, rows).values()))
        db = sqlite3.connect(path)
        self.addCleanup(db.close)
        return db, [json.loads(r[0]) for r in db.execute("SELECT payload_json FROM AtomicOperations ORDER BY id")]

    def test_establish_restore_and_unknown_detach(self):
        _, ops = self.project(
            dict(a="甲", kind="实体状态", event_type="establish", effect="activate", summary="置甲"),
            dict(a="乙", kind="实体状态", event_type="restore", effect="activate", summary="复置乙"),
            dict(a="甲", kind="实体状态", event_type="abolish", effect="deactivate", summary="罢甲"),
            dict(a="甲", b="乙", kind="上下级机构", action="detach", summary="乙不隶甲"),
            dict(a="甲", b="丙", kind="上下级机构", action="detach", independent=True, summary="丙脱甲独立"))
        self.assertEqual([o["subtype_code"] for o in ops], [1, 1, 2, None, 11])
        self.assertEqual([o["is_restore"] for o in ops[:2]], [False, True])

    def test_split_merge_link_distinct_timepoints_and_retain_quotes(self):
        for source, target, code in [
            (["甲"], ["乙"], 3), (["甲"], ["乙"], 4), (["甲"], ["乙", "丙"], 5),
            (["甲官"], ["乙官", "丙官"], 6), (["甲"], ["乙"], 7),
            (["甲", "乙"], ["丙"], 8), (["甲官", "乙官"], ["丙官"], 9)
        ]:
            with self.subTest(code=code):
                facts = [dict(a=s, b=t, kind="前后演变", action="evolve", event_group=1,
                              a_effect="preserve" if code == 4 else "deactivate",
                              b_effect="preserve" if code == 7 else "activate",
                              summary=f"{s}之事归{t}") for s in source for t in target]
                db, ops = self.project(*facts)
                self.assertEqual([o["subtype_code"] for o in ops], [code])
                self.assertEqual(len(ops[0]["evolution_pairs"]), len(facts))
                self.assertEqual({r[0] for r in db.execute(
                    "SELECT quotation FROM Citations WHERE target_table='AtomicOperations'")},
                    {f["summary"] for f in facts})
        _, ops = self.project(dict(a="甲", b="乙", kind="前后演变", action="evolve",
                                   a_effect="deactivate", b_effect="attest", summary="甲罢归乙，乙始设未详"))
        self.assertEqual(ops, [])

    def test_concurrent_and_staff_changes(self):
        _, ops = self.project(
            dict(a="甲", b="乙", kind="上下级机构", action="attach", control_mode="dual", summary="甲亦辖乙"),
            dict(a="甲", b="丙", kind="兼管", action="assign", summary="甲兼管丙"),
            dict(a="甲官", b="乙", kind="兼管", action="revoke", summary="甲官不复兼领乙"),
            dict(a="甲官", b="乙官", kind="官职兼任", action="assign", summary="甲官兼乙官"),
            dict(a="甲", b="甲官", kind="编制隶属", action="assign", summary="甲增置甲官"),
            dict(a="甲", b="乙官", kind="编制隶属", action="revoke", summary="甲省乙官"),
            dict(a="甲", b="丙官", kind="编制隶属", action="revoke", summary="甲移丙官", event_group=3),
            dict(a="乙", b="丙官", kind="编制隶属", action="assign", summary="丙官改属乙", event_group=3))
        self.assertEqual([o["subtype_code"] for o in ops], [13, 13, 20, 20, 18, 19, 21, 21])
        self.assertEqual([o["sub_variant"][:3] for o in ops[:4]], ["13a", "13b", "20a", "20b"])

    def test_reparent_group_and_continuing_names(self):
        db, ops = self.project(
            dict(a="甲", b="乙", kind="上下级机构", action="attach", summary="乙隶甲"),
            dict(a="甲", b="乙", kind="上下级机构", action="detach", event_group=1, summary="乙自甲转出"),
            dict(a="丙", b="乙", kind="上下级机构", action="attach", event_group=1, summary="乙改隶丙"),
            dict(a="甲", kind="实体状态", event_type="rename", effect="preserve", before="甲", after="甲院", summary="甲改名甲院"),
            dict(a="甲官", kind="实体状态", event_type="rename", effect="preserve", before="甲官", after="甲使", summary="甲官改称甲使"))
        self.assertEqual([o["subtype_code"] for o in ops], [10, 12, 12, 22, 23])
        self.assertEqual([(o["name_before"], o["name_after"]) for o in ops[-2:]], [("甲", "甲院"), ("甲官", "甲使")])
        self.assertEqual(db.execute("SELECT count(*) FROM Events").fetchone(), (4,))

    def test_attribute_payloads_keep_original_readings(self):
        db, ops = self.project(
            dict(a="甲", b="甲官", kind="编制隶属", action="quota_change", before="二员", quota="三员", summary="甲官二员增为三员"),
            dict(a="乙", b="乙官", kind="编制隶属", action="quota_change", before="无常员", quota="一员", summary="乙官旧无常员，今置一员"),
            dict(a="甲官", kind="实体状态", effect="preserve", event_type="grade_change", before="从五品", grade="正五品", summary="甲官升正五品"),
            dict(a="甲官", kind="实体状态", effect="preserve", event_type="nature_change", before="寄禄官", nature="职事官", summary="甲官转职事官"))
        self.assertEqual([o["sub_variant"][:3] for o in ops], ["24a", "24b", "25a", "25b"])
        self.assertEqual([(o["quota_before"], o["quota_after"]) for o in ops[:2]], [("二员", "三员"), ("无常员", "一员")])
        self.assertEqual((ops[2]["grade_before"], ops[2]["grade_after"]), ("从五品", "正五品"))
        self.assertEqual((ops[3]["role_before"], ops[3]["role_after"]), ("寄禄官", "职事官"))
        self.assertEqual(db.execute("SELECT count(*) FROM Relationships WHERE event_id IS NOT NULL").fetchone(), (2,))
