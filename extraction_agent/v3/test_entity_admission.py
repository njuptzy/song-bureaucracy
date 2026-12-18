import json
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from extraction_agent.v3.contract import hard_errors
from extraction_agent.v3.entity_admission import declaration_problems, prepare_entity_admission
from extraction_agent.v3.pipeline_v3 import materialize_v3_db


def _bundle(entry_id, title, text, *, entities=(), aliases=(), attest=(), relations=(), events=(), **compiled):
    return {
        "entry": {"entry_id": entry_id, "title": title, "page": "12", "full_text": text},
        "compiled": {
            "entities": [item if isinstance(item, dict) else {"title": item[0], "type": item[1]} for item in entities],
            "aliases": list(aliases),
            "static_attestations": {"entities_attest": list(attest), "relations_attest": list(relations)},
            "events": list(events),
            **compiled,
        },
    }


def _attest(entity, quote, **fields):
    return {"entity": entity, "quote": quote, **fields}


def _relation(subject, object_, quote, **fields):
    return {"subject": subject, "object": object_, "relation_type": "上下级机构", "quote": quote, **fields}


class TestEntityAdmission(unittest.TestCase):
    def test_resolved_occurrence_retains_only_its_own_entry_type(self):
        lead, q = "甲院掌簿籍。", "甲院后置吏二人。"
        src = _bundle(12, "甲院", lead + q, entities=[{"title": "甲院", "type": "机构", "quote": lead}],
                      attest=[_attest("甲院(京师)", q)])
        path = ["static_attestations", "entities_attest", 0, "entity"]
        for entry, quote, target, accepted in ((12, q, "甲院(京师)", True), (13, q, "甲院(京师)", False),
                                                (12, lead, "甲院(京师)", False), (12, q, "乙院", False)):
            with self.subTest(entry=entry, quote=quote, target=target):
                src["identity_decisions"] = [{
                    "status": "resolved", "source_entry_id": entry, "path": path, "original_name": "甲院",
                    "resolved_name": target, "evidence": [{"entry_id": 12, "quotation": quote}],
                }]
                result = prepare_entity_admission([src], {})
                if accepted:
                    self.assertEqual(result.types["甲院(京师)"], "机构")
                    self.assertEqual(result.decisions, [])
                else:
                    self.assertNotIn("甲院(京师)", result.types)
                    self.assertEqual(result.decisions[0]["reason"], "unknown_entity_type")

    def test_non_entity_does_not_suppress_other_occurrences(self):
        place, institution, office = "旧址在青台。", "青台掌簿籍。", "另设青台一员。"
        src = _bundle(12, "青台", place + institution + office,
                      non_entity_mentions=[{"title": "青台", "type": "地点", "quote": place}],
                      attest=[_attest("青台", q) for q in (place, institution, office)])
        issues = declaration_problems(src["compiled"], src["entry"]["full_text"])
        self.assertEqual([issue["quote"] for issue in issues], [institution, office])
        review = prepare_entity_admission([src], {})
        self.assertEqual(review.stats["unknown_entity_type"], 2)
        self.assertEqual(review.stats["explicit_non_entity_mention"], 1)
        src["compiled"]["entities"] = [
            {"title": "青台", "type": "机构", "quote": institution},
            {"title": "青台", "type": "官职", "quote": office},
        ]
        review = prepare_entity_admission([src], {})
        rows = review.bundles[0]["compiled"]["static_attestations"]["entities_attest"]
        self.assertEqual([(review.types[r["entity"]], r["quote"]) for r in rows],
                         [("机构", institution), ("官职", office)])

    def test_local_refs_bind_homonyms_and_never_fall_back_to_title(self):
        q = "青台置青台一员。"
        declarations = [{"title": "青台", "type": kind, "quote": q, "local_id": key}
                        for kind, key in (("机构", "L1"), ("官职", "L2"))]
        src = _bundle(17, "青台", q, entities=declarations,
                      relations=[_relation("青台", "青台", q, relation_type="编制隶属",
                                           local_refs={"subject": "L1", "object": "L2"}),
                                 _relation("青台", "青台", q, relation_type="编制隶属",
                                           local_refs={"subject": "L1", "object": "L9"}, object_type="官职")])
        result = prepare_entity_admission([src], {})
        row, = result.bundles[0]["compiled"]["static_attestations"]["relations_attest"]
        self.assertEqual((result.types[row["subject"]], result.types[row["object"]]), ("机构", "官职"))
        self.assertEqual(row["local_refs"], {"subject": "L1", "object": "L2"})
        self.assertEqual((result.decisions[0]["reason"], result.decisions[0]["quotation"]),
                         ("unknown_local_reference", q))

    def test_list_refs_keep_order_and_preserve_unresolved_operations(self):
        q = "甲司、乙司并为丙院。"
        declarations = [{"title": title, "type": "机构", "quote": q, "local_id": key}
                        for title, key in (("甲司", "L1"), ("乙司", "L2"), ("丙院", "L3"))]
        op = {"op": "Merge", "sources": ["甲司", "乙司"], "target": "丙院", "quote": q}
        src = _bundle(21, "丙院", q, entities=declarations, events=[{"quote": q, "atomic_ops": [
            {**op, "local_refs": {"sources": order, "target": "L3"}}
            for order in (["L1", "L2"], ["L2", "L1"], ["L1"])]}])
        result = prepare_entity_admission([src], {})
        kept, = result.bundles[0]["compiled"]["events"][0]["atomic_ops"]
        self.assertEqual(kept["sources"], ["甲司", "乙司"])
        self.assertEqual(len(result.decisions), 2)
        self.assertTrue(all(r["quotation"] == q for r in result.decisions))

    def _materialize(self, *bundles):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        by_title = defaultdict(list)
        for bundle in bundles:
            by_title[bundle["entry"]["title"]].append(bundle["entry"])
        conn, _ = materialize_v3_db(Path(tmp.name) / "fixture.db", list(bundles), by_title,
                                   blocked_pairs=[], conflicts=[], extra_aliases=[])
        self.addCleanup(conn.close)
        self.assertFalse({key: n for key, n in hard_errors(conn).items() if n})
        return conn

    def _decisions(self, conn):
        return [json.loads(row[0]) for row in conn.execute("SELECT sources_json FROM DataConflicts")
                if '"entity_admission"' in row[0]]

    def test_model_labels_decide_entity_domain(self):
        source = _bundle(
            24, "甲殿", "宫殿总名。另置甲殿为办事机构，乙司是投状的铜匣。",
            entities=(
                {"title": "甲殿", "type": "机构", "quote": "另置甲殿为办事机构"},
                {"title": "乙司", "type": "机构", "quote": "乙司是投状的铜匣。"},
            ),
            non_entity_mentions=[
                {"title": "乙司", "type": "器物", "quote": "乙司是投状的铜匣。"},
                {"title": "甲殿", "type": "建筑", "quote": "编造的引文"},
            ],
            relations=(_relation("甲殿", "乙司", "乙司是投状的铜匣。"),),
        )

        conn = self._materialize(source)
        self.assertEqual(conn.execute("SELECT title,type FROM Entities").fetchall(), [("甲殿", "机构")])
        decisions = self._decisions(conn)
        self.assertTrue(any(r["reason"] == "conflicting_entity_type" and r["record_kind"] == "Entities"
                            for r in decisions))
        explicit = next(r for r in decisions if r["reason"] == "non_entity_mention")
        self.assertEqual(explicit["path"], ["non_entity_mentions", 0])
        self.assertEqual(explicit["quotation"], "乙司是投状的铜匣。")
        self.assertTrue(any(r["reason"] == "ungrounded_quote" and r["raw_quote"] == "编造的引文"
                            for r in decisions))

    def test_untyped_occurrences_require_a_local_model_declaration(self):
        other = _bundle(
            241, "青司", "官署名。青司掌账籍。",
            entities=({"title": "青司", "type": "机构", "quote": "青司掌账籍。"},),
        )
        current = _bundle(
            242, "甲院", "官署名。甲院与青司往来。甲院置学士。元丰五年，甲院改称玉局。",
            entities=(("甲院", "机构"),),
            attest=(
                _attest("青司", "甲院与青司往来。"),
                _attest("甲院", "甲院置学士。"),
                _attest("学士", "甲院置学士。", grade="从五品"),
                _attest("学士", "甲院置学士。", entity_type="官职"),
            ),
            relations=(_relation("甲院", "学士", "甲院置学士。", relation_type="编制隶属"),),
            events=({"raw_time": "元丰五年", "quote": "元丰五年，甲院改称玉局。",
                     "atomic_ops": [{"op": "Rename", "source": "甲院", "target": "玉局"}]},),
        )

        conn = self._materialize(other, current)
        self.assertEqual(set(conn.execute("SELECT title FROM Entities")), {("甲院",), ("青司",), ("学士",)})
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Relationships").fetchone()[0], 0)
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM Events").fetchone()[0], 0)
        held = [(r["path"], r["problem_participant"]) for r in self._decisions(conn)
                if r["reason"] == "unknown_entity_type"]
        self.assertEqual(held, [
            (["static_attestations", "entities_attest", 0], "青司"),
            (["static_attestations", "entities_attest", 2], "学士"),
            (["static_attestations", "relations_attest", 0], "学士"),
            (["events", 0, "atomic_ops", 0], "玉局"),
        ])
        self.assertEqual(set(conn.execute("""
            SELECT e.title, q.quotation FROM Citations q JOIN Entities e ON q.target_id=e.id
            WHERE q.target_table='Entities' AND e.title IN ('甲院','学士')
        """)), {("甲院", "甲院置学士。"), ("学士", "甲院置学士。")})

    def test_homonyms_retain_both_types_and_every_alias_source(self):
        office = _bundle(
            3666, "禁卫所", "官司名。编制有主管禁卫所一员。又称主管官。",
            entities=(("禁卫所", "机构"), ("主管禁卫所", "官职")),
            aliases=({"entity": "主管禁卫所", "name": "主管官", "kind": "简称", "quote": "又称主管官。"},),
            relations=(_relation("禁卫所", "主管禁卫所", "编制有主管禁卫所一员。", relation_type="编制隶属"),),
        )
        institution = _bundle(3667, "主管禁卫所", "官司名。主管禁卫所掌车驾扈从。",
                              entities=(("主管禁卫所", "机构"),),
                              attest=(_attest("主管禁卫所", "主管禁卫所掌车驾扈从。"),))
        corroboration = _bundle(
            3668, "禁卫所主管官", "职名。主管禁卫所又称主管官。",
            entities=(("主管禁卫所", "官职"),),
            aliases=({"title": "主管禁卫所", "alias": "主管官", "kind": "简称",
                      "quote": "主管禁卫所又称主管官。"},),
        )
        rank = _bundle(1956, "工部司郎中", "阶官名、职事官名。宋前期为寄禄官阶。",
                       attest=(_attest("工部司郎中（寄禄阶）", "宋前期为寄禄官阶。",
                                       entity_type="官职", office_role="寄禄官"),))

        conn = self._materialize(office, institution, corroboration, rank)
        entities = set(conn.execute("SELECT title,type,inst_category FROM Entities"))
        self.assertEqual(entities, {("禁卫所", "机构", None), ("主管禁卫所（官职）", "官职", None),
                                    ("主管禁卫所（机构）", "机构", None), ("工部司郎中（寄禄阶）", "官职", None)})
        aliases = conn.execute("""
            SELECT e.title, a.alias, c.dict_entry_id, c.quotation FROM EntityAliases a
            JOIN Entities e ON e.id=a.entity_id
            JOIN Citations c ON c.target_table='EntityAliases' AND c.target_id=a.id
            ORDER BY c.dict_entry_id
        """).fetchall()
        self.assertEqual(aliases, [("主管禁卫所（官职）", "主管官", 3666, "又称主管官。"),
                                   ("主管禁卫所（官职）", "主管官", 3668, "主管禁卫所又称主管官。")])

    def test_unresolved_operations_keep_original_evidence_and_allow_valid_companions(self):
        source = _bundle(
            518, "甲司", "官司名。元丰五年，甲司始设丙院，甲司罢中丞。",
            entities=(("甲司", "机构"), ("丙院", "机构"), ("中丞", "官职")),
            aliases=({"entity": "甲司", "alias": "西司", "kind": "简称", "quote": "甲司始设丙院"},),
            relations=(_relation("甲司", "中丞", "甲司罢中丞。"),),
            events=({
                "raw_time": "元丰五年", "quote": "元丰五年，甲司始设丙院，甲司罢中丞。",
                "atomic_ops": [
                    {"op": "Add", "target": "丙院", "quote": "甲司始设丙院"},
                    {"op": "Remove", "target": "中丞"},
                    {"op": "Attach", "parent": "虚构司", "child": "丙院"},
                    {"op": "Rename", "source": "甲司", "target": "原名未载"},
                    {"op": "Retype", "target": "中丞", "quote": "引文不存在"},
                    {"op": "Attach", "child": "丙院"},
                    {"op": "Add", "target": "丙院", "target_type": "官职", "quote": "甲司始设丙院"},
                ],
            },),
        )
        source["identity_decisions"] = [{
            "status": "unresolved", "requires_resolution": True,
            "path": ["events", 0, "atomic_ops", 1, "target"],
        }]

        conn = self._materialize(source)
        self.assertEqual(conn.execute("SELECT op FROM AtomicOperations").fetchall(), [("Add",)])
        self.assertEqual(conn.execute("SELECT count(*) FROM Events").fetchone()[0], 1)
        self.assertEqual(conn.execute("SELECT count(*) FROM EntityAliases").fetchone()[0], 0)
        reasons = {r["reason"]: r for r in self._decisions(conn)}
        self.assertTrue({"identity_unresolved", "unknown_entity_type", "conflicting_entity_type",
                         "missing_entity_name", "alias_not_in_quotation", "incompatible_relation_endpoints"}
                        <= reasons.keys())
        self.assertEqual(reasons["identity_unresolved"]["quotation"], "元丰五年，甲司始设丙院，甲司罢中丞。")
        self.assertEqual(reasons["ungrounded_quote"]["raw_quote"], "引文不存在")


if __name__ == "__main__":
    unittest.main()
