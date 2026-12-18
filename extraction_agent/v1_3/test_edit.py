from contextlib import closing
from copy import deepcopy
from pathlib import Path
import unittest

from extraction_agent.v3.pipeline_v3 import materialize_v3_db
from .edit import edit_bundle


class EditTest(unittest.TestCase):
    def setUp(self):
        self.q = "乙局隶甲院。"
        self.job = "元丰三年，乙局置丙官二员。"
        self.bundle = {
            "entry": {"entry_id": 1, "title": "乙局", "catalog": "", "page": "1",
                      "full_text": self.q + self.job},
            "compiled": {"entities": [
                dict(local_id="L1", title="甲院", type="机构", quote=self.q),
                dict(local_id="L2", title="乙局", type="机构", quote=self.q)],
                "events": [], "static_attestations": {}},
        }
        self.edge = self.change("relations_attest", dict(subject="L1", object="L2",
                                relation_type="上下级机构", quote=self.q))
        self.office = self.change("entities", dict(local_id="L3", title="丙官", type="官职", quote=self.job))
        self.event = self.change("events", dict(quote=self.job, raw_time="元丰三年", summary="置丙官",
            atomic_ops=[dict(op="Assign", inst="L2", office="L3", edge_kind="E_S", use_event_quote=True)]))

    def change(self, group, row, index=None):
        return dict(group=group, index=index, row=row, quote=row["quote"], reason="据原文补记")

    def test_edits_materialize_with_exact_provenance(self):
        first = edit_bundle(self.bundle, [self.edge])
        updated = edit_bundle(first, [self.event, self.office])
        self.assertEqual(self.bundle["compiled"]["static_attestations"], {})
        self.assertEqual(first["compiled"]["events"], [])
        self.assertNotIn("quote", self.event["row"]["atomic_ops"][0])
        db, _ = materialize_v3_db(Path(":memory:"), [updated], {}, blocked_pairs=[],
                                  conflicts=[], extra_aliases=[])
        with closing(db):
            rows = db.execute("""SELECT r.relation_type,r.edge_action,t.raw_time,c.quotation
                FROM Relationships r JOIN Timepoints t ON t.id=r.subject_tp_id
                JOIN Citations c ON c.target_table='Relationships' AND c.target_id=r.id""")
            self.assertCountEqual(rows.fetchall(), [
                ("上下级机构", "attest", "原文未载", self.q), ("编制隶属", "assign", "元丰三年", self.job)])

    def test_invalid_changes_atomic(self):
        original = deepcopy(self.bundle)
        for invalid in [dict(self.edge, row=None), dict(self.edge, quote="捏造"),
                        dict(self.edge, row=dict(self.edge["row"], quote="乙局隶甲院！")),
                        dict(self.edge, row=dict(self.edge["row"], subject="L7")),
                        dict(self.edge, row=dict(self.edge["row"], object="L1")),
                        dict(self.edge, row=dict(self.edge["row"], object="L3")),
                        dict(self.event, row=dict(self.event["row"], raw_time="元丰四年")),
                        dict(self.event, row=dict(self.event["row"], supporting_quotes=["假引文"])),
                        dict(self.event, row=dict(self.event["row"], atomic_ops=[{"op": "Add", "target": "L1"}]))]:
            with self.subTest(change=invalid), self.assertRaises(ValueError):
                edit_bundle(self.bundle, [self.office, invalid])
            self.assertEqual(self.bundle, original)

    def test_replace_retains_evidence(self):
        first = edit_bundle(self.bundle, [self.edge])
        updated = edit_bundle(first, [dict(self.edge, index=0,
            row=dict(self.edge["row"], supporting_quotes=[self.job]))])
        with self.assertRaises(ValueError):
            edit_bundle(updated, [dict(self.edge, index=0)])
        with self.assertRaises(ValueError):
            edit_bundle(first, [dict(self.edge, index=0, row=dict(self.edge["row"], quote=self.job))])

    def test_staffing_cannot_invent_quota_or_treat_office_as_department(self):
        edge = dict(subject="L2", object="L3", relation_type="编制隶属",
                    quota_text="二员", quote=self.job)
        for candidate in (dict(edge, relation_type="上下级机构"), dict(edge, quota_text="三员")):
            with self.assertRaises(ValueError):
                edit_bundle(self.bundle, [self.office, self.change("relations_attest", candidate)])
        edited = edit_bundle(self.bundle, [self.office, self.change("relations_attest", edge)])
        row, = edited["compiled"]["static_attestations"]["relations_attest"]
        self.assertEqual((row["subject"], row["object"], row["quota_text"]), ("乙局", "丙官", "二员"))

    def test_archived_bundle_without_local_ids_can_be_edited(self):
        archived = {
            "entry": dict(self.bundle["entry"]),
            "compiled": {
                "entities": [
                    dict(title="甲院", type="机构", quote=self.q),
                    dict(title="乙局", type="机构", quote=self.q),
                ],
                "events": [],
                "static_attestations": {
                    "entities_attest": [dict(entity="乙局", summary="乙局见存", quote=self.q)],
                },
            },
        }
        updated = edit_bundle(archived, [self.edge])
        self.assertNotIn("local_id", archived["compiled"]["entities"][0])
        self.assertEqual(updated["compiled"]["entities"][0]["local_id"], "L1")
        self.assertEqual(updated["compiled"]["entities"][1]["local_id"], "L2")
        rel, = updated["compiled"]["static_attestations"]["relations_attest"]
        self.assertEqual((rel["subject"], rel["object"]), ("甲院", "乙局"))
