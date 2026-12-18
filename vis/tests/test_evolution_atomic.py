import json
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from evolution_atomic import (
    derive_relation_classification,
    derive_timepoint_classification,
    duty_transfers,
    format_v2_quota,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
    read_atomic_operations,
    synthetic_undated_institution_timepoint,
)


def duty_action(aid, event, op, holder, duty, *, code=20, tp=None):
    return dict(id=aid, eventId=event, timepointId=tp or holder, relationId=None, subtypeCode=code,
                subtypeLabel="机构职事移交", axis="C", op=op, edgeKind="E_D", sourceIds=[holder],
                targetIds=[duty], payload={"duty": str(duty)})


class EvolutionAtomicTests(unittest.TestCase):
    def test_duty_and_attribute_events_preserve_the_distinction(self):
        for code, payload, expected in [
            (14, {}, "duty_change"), (16, {}, "duty_change"),
            (15, {"is_shared": True}, "duty_shared"),
            (17, {"sub_variant": "17b_shared"}, "duty_shared"),
            (15, {"sub_variant": "15a_transfer"}, "duty_transfer"),
            (25, {"grade_after": "正五品"}, "grade_change"),
            (25, {"role_after": "职事官"}, "nature_change"),
            (24, {"quota_after": "二员"}, "staffing_change"),
        ]:
            row = dict(subtypeCode=code, op="Assign" if code < 18 else "UpdateAttr",
                       edgeKind="E_D" if code < 18 else None, payload=payload)
            self.assertEqual(derive_timepoint_classification([row], "preserve")[0], expected)

    def test_different_events_are_not_paired_and_distinct_duties_survive(self):
        actions = [duty_action(1, 5, "Revoke", 10, 1), duty_action(2, 5, "Assign", 11, 1),
                   duty_action(3, 5, "Revoke", 10, 2), duty_action(4, 5, "Assign", 11, 2),
                   duty_action(5, 6, "Revoke", 12, 1), duty_action(6, 7, "Assign", 13, 1),
                   duty_action(7, None, "Revoke", 14, 1), duty_action(8, None, "Assign", 15, 1)]
        pairs = list(duty_transfers(actions))
        self.assertEqual([(p["eventId"], p["dutyId"], p["source"], p["target"]) for p in pairs],
                         [(5, 1, 10, 11), (5, 2, 10, 11)])
        self.assertEqual({p["id"] for p in pairs}, {p["id"] for p in duty_transfers(actions[::-1])})
        self.assertNotEqual(pairs[0]["id"], pairs[1]["id"])

    def test_no_fabricated_cartesian_pairs(self):
        actions = [duty_action(i, 1, op, i, 99) for i, op in enumerate(["Revoke", "Revoke", "Assign", "Assign"], 1)]
        self.assertEqual(list(duty_transfers(actions)), [])

    def test_v2_atomic_operations_read_and_multi_edge_disambiguation(self):
        with sqlite3.connect(":memory:") as con:
            con.executescript("""
              CREATE TABLE AtomicOperations(
                  id INTEGER PRIMARY KEY,
                  event_id INTEGER NOT NULL,
                  timepoint_id INTEGER,
                  relation_id INTEGER,
                  axis TEXT NOT NULL,
                  op TEXT NOT NULL,
                  edge_kind TEXT,
                  subtype_code INTEGER,
                  subtype_label TEXT,
                  source_ids_json TEXT NOT NULL,
                  target_ids_json TEXT NOT NULL,
                  payload_json TEXT NOT NULL
              );
            """)
            con.executemany(
                "INSERT INTO AtomicOperations VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (4700, 3246, 26557, 8090, "A", "Transform", "E_T", 12, "合成新机构",
                     "[5169, 5170]", "[9912]", json.dumps({"op": "Transform"})),
                    (4701, 3246, 26560, 8092, "A", "Transform", "E_T", 5, "分出独立机构",
                     "[1860]", "[9912, 5171]", json.dumps({"op": "Transform"})),
                ],
            )
            ops = read_atomic_operations(con)
            self.assertEqual([a["eventId"] for a in ops], [3246, 3246])
            by_rel, by_tp, by_ev = index_atomic_operations(ops)

            # R8089 (5169 -> 9912) matches Transform #12; R8091 (1860 -> 9912) matches Transform #5 with zero cross-pollution
            m_8089 = match_relation_atomic_ops(8089, 3246, "前后演变", 5169, 9912, by_rel, by_ev)
            m_8091 = match_relation_atomic_ops(8091, 3246, "前后演变", 1860, 9912, by_rel, by_ev)
            self.assertEqual([o["subtypeCode"] for o in m_8089], [12])
            self.assertEqual([o["subtypeCode"] for o in m_8091], [5])
            self.assertEqual(
                derive_relation_classification("前后演变", m_8091)[:4],
                ("演变·分拆", 5, "分拆", "分出独立机构"),
            )

            tp_ops = match_timepoint_atomic_ops(26560, 1860, 3246, by_tp, by_ev)
            self.assertEqual([o["subtypeCode"] for o in tp_ops], [5])
            self.assertEqual(derive_timepoint_classification(tp_ops, "attest")[:3], ("split", "分拆", "分出独立机构"))

    def test_synthetic_timepoint_and_v2_quota_helpers(self):
        syn = synthetic_undated_institution_timepoint(102, "司赞事", "内廷机构")
        self.assertEqual(syn["id"], 8_000_102)
        self.assertEqual(syn["time_type"], "undated")
        self.assertEqual(syn["attr_category"], "内廷机构")
        self.assertEqual(format_v2_quota(2, 2, "二员"), (2, "exact"))
        self.assertEqual(format_v2_quota(2, 4, "二至四人"), (2, "range"))
        self.assertEqual(format_v2_quota(None, None, "无常员"), (None, None))


if __name__ == "__main__":
    unittest.main()
