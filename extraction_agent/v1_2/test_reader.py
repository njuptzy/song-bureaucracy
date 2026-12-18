import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from extraction_agent.v1_2.reader import read_ordered, stage


def entry(eid, text="官署。"):
    return {"entry_id": eid, "title": f"机构{eid}", "page": "12", "catalog": "甲", "full_text": text}


class Stub:
    provider, model, temperature, run_seed = "test", "mock", 0, "a"

    def __init__(self):
        self.calls = []
        self.cfg = {"max_tokens": 100}

    def call_json(self, messages, *, tag):
        self.calls.append(tag)
        return {
            "inventory": {"entities": [], "non_entity_mentions": []},
            "compile": {"events": [], "static_attestations": {}},
            "review": {"changes": [], "pending": []},
        }[tag.split("_")[1]]


class OrderedReadTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root, self.runner = Path(directory.name), Stub()

    def read(self, entries, refs=None):
        return read_ordered(entries, refs or {}, self.runner, self.root, workers=2)

    def test_out_of_order_success_survives_earlier_failure(self):
        done = threading.Event()
        real = stage._extract_one
        entries = [entry(9), entry(1), entry(5)]

        def run(row, *args, **kwargs):
            if row["entry_id"] == 9:
                self.assertTrue(done.wait(timeout=5))
                raise RuntimeError("first failed")
            result = real(row, *args, **kwargs)
            done.set()
            return result

        with patch.object(stage, "_extract_one", side_effect=run):
            with self.assertRaisesRegex(RuntimeError, "first failed"):
                next(self.read(entries))
        self.assertEqual(self.runner.calls, ["v3_inventory_1", "v3_compile_1", "v3_review_1"])
        self.runner.calls.clear()
        self.assertEqual([b["entry"]["entry_id"] for b in self.read(entries)], [9, 1, 5])
        self.assertNotIn("v3_inventory_1", self.runner.calls)

    def test_close_does_not_queue_entire_input(self):
        it = self.read([entry(n) for n in range(20)])
        next(it)
        it.close()
        self.assertLessEqual(len(self.runner.calls), 3 * 3)
        self.assertFalse(any(t.name.startswith("v1_2_reader") for t in threading.enumerate()))

    def test_stale_context_and_tampered_results_are_not_reused(self):
        source = entry(10, "参见「甲」条。")
        target = dict(entry(2), title="甲")
        refs = {"甲": [target]}

        def check(miss=True):
            self.runner.calls.clear()
            item, = list(self.read([source], refs))
            self.assertEqual(bool(self.runner.calls), miss)
            return item

        first = check()
        self.assertEqual(first["xref_ids"], [2])
        self.assertEqual(first, check(False))
        path, = self.root.rglob("10-*.json")
        data = json.loads(path.read_text())
        data["bundle"]["compiled"]["events"].append({"summary": "stale"})
        path.write_text(json.dumps(data))
        self.assertEqual(first, check())
        target["full_text"] = "官职。"
        check()
        self.runner.model = "other"
        check()
        self.runner.cfg["max_tokens"] = 200
        check()
        with patch.object(stage.prompts_v3, "A1_REVIEW_SYSTEM", "changed"):
            check()
        source["page"] = "13"
        check()
