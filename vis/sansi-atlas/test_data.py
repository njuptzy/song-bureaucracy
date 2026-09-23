import unittest

from data import DEFAULT_DICTIONARY, DEFAULT_ENTRIES, _depths, _event_date, load_atlas


class AtlasDataTests(unittest.TestCase):
    def test_event_time_uses_structured_value_and_preserves_uncertainty(self):
        self.assertEqual(_event_date({"time_type": "exact", "event_time": "960", "raw_time": "宋初"})["start"], 960)
        self.assertEqual(_event_date({"time_type": "unknown", "event_time": None, "raw_time": "宋初"})["start"], None)
        self.assertEqual(_event_date({"time_type": "range", "event_time": "1000—1005"})["end"], 1005)

    def test_depths_preserve_shortest_path_and_stop_at_three(self):
        edges = [
            {"source_entity_id": 406, "target_entity_id": 1},
            {"source_entity_id": 1, "target_entity_id": 2},
            {"source_entity_id": 2, "target_entity_id": 406},
            {"source_entity_id": 2, "target_entity_id": 3},
            {"source_entity_id": 3, "target_entity_id": 4},
            {"source_entity_id": 406, "target_entity_id": 2},
        ]
        self.assertEqual(_depths(edges, 406), {406: 0, 1: 1, 2: 1, 3: 2, 4: 3})

    @unittest.skipUnless(DEFAULT_ENTRIES.exists() and DEFAULT_DICTIONARY.exists(), "本地正式库不可用")
    def test_actual_data_keeps_relationship_records_and_time_uncertainty(self):
        atlas = load_atlas()
        self.assertEqual(next(era for era in atlas["calendar"]["eras"] if era["name"] == "淳化"),
                         {"name": "淳化", "start": 990, "end": 994})
        entities = {item["id"]: item for item in atlas["entities"]}
        self.assertEqual(entities[406]["title"], "三司")
        self.assertGreater(atlas["summary"]["direct_institutions"], 0)
        self.assertTrue(all(item["source_entity_id"] in entities and item["target_entity_id"] in entities
                            for item in atlas["hierarchy"] + atlas["staffing"]))
        self.assertTrue(all(entities[item["target_entity_id"]]["type"] == "官职"
                            for item in atlas["staffing"]))
        for item in atlas["hierarchy"] + atlas["staffing"]:
            if item["date"] is not None:
                self.assertEqual(item["source_date"]["type"], "exact")
                self.assertEqual(item["target_date"]["type"], "exact")
                self.assertEqual(item["source_date"]["start"], item["target_date"]["start"])
                self.assertEqual(item["date"]["start"], item["date"]["end"])
        self.assertTrue(any(item["date"] is None for item in atlas["hierarchy"]))
        self.assertTrue(any(item["entity_id"] == 406 and item["date"]["start"] == 960
                            for item in atlas["events"]))
        self.assertTrue(any(item["source_entity_id"] == 406 and item["relation_type"] == "前后演变"
                            for item in atlas["snapshot_context"]["transitions"]))
        citations = {(item["target_table"], item["target_id"]): item for item in atlas["citations"]}
        cited = citations[("Relationships", 896)]
        self.assertEqual(atlas["cited_entries"][cited["id"]][0]["title"], "勾院")
        self.assertTrue(any(cited["quotation"].split("。", 1)[0] in
                            " ".join([entry["text"] or "", *(str(value) for value in entry["fields"].values())])
                            for entry in atlas["cited_entries"][cited["id"]]))


if __name__ == "__main__":
    unittest.main()
