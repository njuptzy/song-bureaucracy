from copy import deepcopy
import unittest

from extraction_agent.v3.candidate_index import CandidateIndex


def fixture(eid, title, quote, kind="机构"):
    return {"entry": {"entry_id": eid, "title": title, "full_text": quote},
            "compiled": {"entities": [{"title": title, "type": kind, "quote": quote}]}}


class CandidateIndexTests(unittest.TestCase):
    def test_canonical_names_and_verbatim_routes(self):
        src = fixture(1, "甲院", "甲院掌簿书。")
        alias, relation = "甲院亦称内府。", "乙司辖甲院。"
        src["entry"]["full_text"] += alias + relation + "勘核粮籍。"
        src["compiled"]["entities"].append({"title": "乙司", "type": "机构", "quote": relation})
        src["compiled"]["aliases"] = [{"entity": "甲院", "alias": "内府", "kind": "别称", "quote": alias}]
        edge = {"subject": "乙司", "object": "甲院", "relation_type": "上下级机构", "quote": relation}
        src["compiled"]["static_attestations"] = {"relations_attest": [edge]}
        current = deepcopy(src)
        current["compiled"]["entities"][0]["title"] = "甲院(京师)"
        current["compiled"]["aliases"][0]["entity"] = "甲院(京师)"
        current["compiled"]["static_attestations"]["relations_attest"][0]["object"] = "甲院(京师)"
        snapshot = deepcopy(current)
        index = CandidateIndex([src], [current])
        for term, via, proof in [("甲院", "original", "甲院掌簿书。"), ("内府", "alias", alias),
                                 ("乙司", "relation", relation), ("粮籍", "text", "粮籍")]:
            with self.subTest(term=term):
                item, = [r for r in index.search(term, "机构") if r["title"] == "甲院(京师)"]
                self.assertEqual(item["via"], via)
                self.assertIn(proof, item["quotation"])
                self.assertIn(item["quotation"], src["entry"]["full_text"])
        self.assertEqual(current, snapshot)

    def test_reject_ambiguous_and_pending(self):
        rows = [fixture(1, "甲院", "甲院掌簿书。"), fixture(2, "甲院", "设甲院一员。", "官职"),
                fixture(3, "乙院", "乙院所掌未详。"), fixture(4, "丙院", "丙院掌祭祀。")]
        current = deepcopy(rows)
        current[2]["compiled"]["entities"][0]["title"] = "乙院(待考 3:entities.0.title)"
        current[2]["identity_decisions"] = [{"path": ["entities", 0, "title"], "status": "unresolved",
                                             "requires_resolution": True}]
        current[3]["compiled"]["entities"][0]["quote"] = "非原文。"
        index = CandidateIndex(rows, current)
        self.assertFalse(index.search("院", "机构"))
        self.assertFalse(index.search("甲院", "官职"))

    def test_limit_and_immutable_results(self):
        rows = [fixture(i, t, t + "掌簿书。") for i, t in enumerate(("甲院", "乙院"))]
        index = CandidateIndex(rows, rows)
        top, = index.search("院", "机构", limit=1)
        top["title"] = "人为修改"
        self.assertEqual(index.search("院", "机构", limit=1)[0]["title"], "甲院")
        self.assertEqual(len(index.search("院", "机构")), 2)
        self.assertFalse(index.search("院", "机构", limit=0))
