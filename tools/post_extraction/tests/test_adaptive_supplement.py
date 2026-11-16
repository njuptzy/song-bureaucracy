"""自适应批次与续跑契约：内存 SQLite，无模型调用。"""

import copy
import json
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
import unittest
from unittest.mock import patch

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from supplement import GROUPS, init_store, make_request, plan_entry, store_result  # noqa: E402
from supplement_contract import build_messages, resolve_groups, validate_result  # noqa: E402


class AdaptiveSupplementTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = init_store(Path(self.temp.name) / "candidates.db")
        self.addCleanup(self.store.close)
        self.bundle = {
            "main_entry_id": 1,
            "sources": [{"id": 1, "title": "示例", "text": "吏名。又称示例吏。", "fields": {}}],
            "existing_entities": [],
        }
        self.model = "test-model"

    def plan(self, bundle=None, adaptive=True):
        return plan_entry(bundle or self.bundle, GROUPS, self.model, self.store, adaptive=adaptive)

    def covered_groups(self, jobs):
        return [g for _, task, _ in jobs for g in resolve_groups(task)]

    def mark_request(self, key, status="completed", task="aliases", error=None):
        self.store.execute("INSERT OR REPLACE INTO Requests(request_hash,status,task_group,model,error) VALUES(?,?,?,?,?)",
                           (key, status, task, self.model,error))
        self.store.commit()

    def mark_combined(self, job, status="completed"):
        bundle, task, key = job
        self.mark_request(key, status, task)
        for group in resolve_groups(task):
            single_hash, _ = make_request(bundle, group, self.model)
            self.store.execute(
                "INSERT INTO Coverage(single_hash,request_hash,task_group) VALUES(?,?,?)",
                (single_hash, key, group),
            )
        self.store.commit()

    def test_short_entry_combines_all_groups_once(self):
        jobs, cached = self.plan()
        self.assertEqual(cached, 0)
        self.assertEqual(len(jobs), 1)
        self.assertTrue(jobs[0][1].startswith("combined|"))
        self.assertCountEqual(self.covered_groups(jobs), GROUPS)

    def test_medium_entry_uses_three_packages(self):
        bundle = copy.deepcopy(self.bundle)
        bundle["sources"][0]["text"] = "资料" * 2000
        jobs, cached = self.plan(bundle)
        self.assertEqual(cached, 0)
        self.assertEqual(len(jobs), 3)
        self.assertCountEqual(self.covered_groups(jobs), GROUPS)
        self.assertEqual({frozenset(resolve_groups(g)) for _, g, _ in jobs}, {
            frozenset(("attributes", "aliases")),
            frozenset(("staffing", "duties_appointments")),
            frozenset(("missing_timepoints",)),
        })

    def test_very_long_source_uses_single_groups(self):
        bundle = copy.deepcopy(self.bundle)
        bundle["sources"][0]["text"] = "长" * 9000
        jobs, _ = self.plan(bundle)
        self.assertEqual(len(jobs), 5)
        self.assertTrue(all(len(resolve_groups(g)) == 1 for _, g, _ in jobs))

    def test_large_existing_context_uses_single_groups(self):
        bundle = copy.deepcopy(self.bundle)
        bundle["scope_note"] = "长" * 110000
        jobs, _ = self.plan(bundle)
        self.assertEqual(len(jobs), 5)

    def test_disabling_adaptive_keeps_single_requests(self):
        jobs, _ = self.plan(adaptive=False)
        self.assertEqual(len(jobs), 5)
        self.assertCountEqual([g for _, g, _ in jobs], GROUPS)

    def test_completed_single_is_excluded_from_combined_remainder(self):
        key, _ = make_request(self.bundle, "aliases", self.model)
        self.mark_request(key)
        jobs, cached = self.plan()
        self.assertEqual(cached, 1)
        self.assertEqual(len(jobs), 1)
        self.assertNotIn("aliases", self.covered_groups(jobs))
        self.assertCountEqual(self.covered_groups(jobs), set(GROUPS) - {"aliases"})

    def test_completed_combined_coverage_survives_store_reopen(self):
        jobs, _ = self.plan()
        self.mark_combined(jobs[0])
        self.store.close()
        self.store = init_store(Path(self.temp.name) / "candidates.db")
        self.addCleanup(self.store.close)
        pending, cached = self.plan()
        self.assertEqual(pending, [])
        self.assertEqual(cached, 5)

    def test_failed_combined_is_not_coverage_cache(self):
        jobs, _ = self.plan()
        self.mark_combined(jobs[0], status="failed")
        pending, cached = self.plan()
        self.assertEqual(cached, 0)
        self.assertCountEqual(self.covered_groups(pending), GROUPS)

    def test_matching_format_failed_combined_falls_back_to_single_groups(self):
        jobs, _ = self.plan()
        _, task, key = jobs[0]
        self.mark_request(key, status="failed", task=task,error='schema_section_error: invalid items')
        pending, cached = self.plan()
        self.assertEqual(cached, 0)
        self.assertEqual(len(pending), len(GROUPS))
        self.assertCountEqual([g for _, g, _ in pending], GROUPS)

    def test_changed_combined_prompt_does_not_reuse_old_coverage(self):
        jobs, _ = self.plan()
        self.mark_combined(jobs[0])
        original = make_request

        def changed_prompt(bundle, group, model):
            key, messages = original(bundle, group, model)
            if len(resolve_groups(group)) > 1:
                return "new-prompt-" + key, messages
            return key, messages

        with patch("supplement.make_request", side_effect=changed_prompt):
            pending, cached = self.plan()
        self.assertEqual(cached, 0)
        self.assertCountEqual(self.covered_groups(pending), GROUPS)

    @unittest.skipUnless(hasattr(signal, "SIGTERM"), "需要 SIGTERM")
    def test_sigterm_drains_inflight_result_before_stopping(self):
        root = Path(self.temp.name)
        entries, dictionary = root / "source.db", root / "dictionary.db"
        c = sqlite3.connect(entries)
        c.execute("CREATE TABLE Entities(id INTEGER PRIMARY KEY,title TEXT,type TEXT)")
        c.commit()
        c.close()
        c = sqlite3.connect(dictionary)
        c.execute("CREATE TABLE chapter1t12(id INTEGER PRIMARY KEY,title TEXT,text TEXT,fields TEXT)")
        c.executemany("INSERT INTO chapter1t12 VALUES(?,?,?,?)", [
            (1, "甲", "官署名。", "{}"), (2, "乙", "官署名。", "{}"),
        ])
        c.commit()
        c.close()
        helper = root / "fake_helper.py"
        helper.write_text(
            "from pathlib import Path\nimport time\n"
            "ROOT=Path(__file__).parent\nDEFAULT_URL='unused'\n"
            "def read_env_key(name): return 'fake-not-a-secret'\n"
            "def call_model(*args, **kwargs):\n"
            "    with (ROOT/'calls').open('a') as f: f.write('call\\n')\n"
            "    deadline=time.monotonic()+10\n"
            "    while not (ROOT/'release').exists():\n"
            "        if time.monotonic()>deadline: raise RuntimeError('test timed out')\n"
            "        time.sleep(0.01)\n"
            "    return '{\"items\":[],\"unresolved\":[]}'\n"
        )
        output = root / "drain.db"
        proc = subprocess.Popen([
            sys.executable, str(TOOLS_DIR / "supplement.py"),
            "--entries-db", str(entries), "--dictionary-db", str(dictionary),
            "--output", str(output), "--llm-helper", str(helper),
            "--workers", "1", "--groups", "aliases", "--limit", "2",
        ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 10
            while not (root / "calls").exists():
                self.assertIsNone(proc.poll(), "runner 在进入假调用前退出")
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.01)
            proc.send_signal(signal.SIGTERM)
            time.sleep(0.05)
            (root / "release").touch()
            stdout, stderr = proc.communicate(timeout=15)
            self.assertEqual(proc.returncode, 0, stderr + stdout)
            progress = json.loads(Path(str(output) + ".progress.json").read_text())
            self.assertEqual(progress["state"], "stopped")
            self.assertTrue(progress["stop_requested"])
            self.assertEqual(progress["finished"], 1)
            self.assertEqual((root / "calls").read_text().splitlines(), ["call"])
            c = sqlite3.connect(output)
            try:
                self.assertEqual(c.execute("SELECT status FROM Requests").fetchall(), [("completed",)])
            finally:
                c.close()
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()

    def test_store_result_records_combined_coverage_for_restart(self):
        jobs, _ = self.plan()
        bundle, task, key = jobs[0]
        _, messages = make_request(bundle, task, self.model)
        result = {"items": [], "unresolved": []}
        store_result(self.store, key, 1, task, self.model, messages, result,
                     '{"items":[],"unresolved":[]}', None, 0.1, bundle)
        pending, cached = self.plan()
        self.assertEqual(pending, [])
        self.assertEqual(cached, 5)

    def test_one_remaining_group_stays_single(self):
        for group in GROUPS[:-1]:
            key, _ = make_request(self.bundle, group, self.model)
            self.mark_request(key, task=group)
        pending, cached = self.plan()
        self.assertEqual(cached, 4)
        self.assertEqual(len(pending), 1)
        self.assertEqual(pending[0][1], GROUPS[-1])

    def test_partial_combined_completion_only_schedules_remaining_groups(self):
        bundle = copy.deepcopy(self.bundle)
        bundle["sources"][0]["text"] = "资料" * 2000
        jobs, _ = self.plan(bundle)
        first = next(j for j in jobs if "attributes" in resolve_groups(j[1]))
        self.mark_combined(first)
        pending, cached = self.plan(bundle)
        self.assertEqual(cached, 2)
        self.assertCountEqual(self.covered_groups(pending), ["staffing", "duties_appointments", "missing_timepoints"])

    def test_source_change_invalidates_combined_coverage(self):
        jobs, _ = self.plan()
        self.mark_combined(jobs[0])
        changed = copy.deepcopy(self.bundle)
        changed["sources"][0]["text"] += "补充原文。"
        pending, cached = self.plan(changed)
        self.assertEqual(cached, 0)
        self.assertCountEqual(self.covered_groups(pending), GROUPS)

    def test_resolve_combined_subset_and_reject_unknown(self):
        self.assertCountEqual(resolve_groups("combined|attributes|aliases"), ["attributes", "aliases"])
        with self.assertRaises(ValueError):
            resolve_groups("combined|attributes|conversion")

    def test_combined_contract_allows_only_requested_kinds(self):
        base = {"subject": "示例", "context_org": None, "raw_time": None,
                "action": "missing", "existing_record_refs": [],
                "evidence": [{"source_entry_id": 1, "field": "text", "quotation": "吏名。"}]}
        attr = dict(base, kind="attribute", content={"attribute": "nature", "value": "吏职"})
        alias = dict(base, kind="alias", content={"alias": "示例吏", "alias_kind": "别称", "time_role": "unknown", "scope": "unknown"})
        result = {"items": [attr, alias], "unresolved": []}
        issues = validate_result("combined|attributes|aliases", result, self.bundle)
        self.assertFalse([i for i in issues if i["severity"] == "error"])
        issues = validate_result("combined|staffing|aliases", result, self.bundle)
        self.assertTrue(any(i["index"] == 0 and i["severity"] == "error" for i in issues))
        self.assertFalse(any(i["index"] == 1 and i["severity"] == "error" for i in issues))
        messages = build_messages("combined|attributes|aliases", self.bundle)
        self.assertIn("attribute", messages[0]["content"])
        self.assertIn("alias", messages[0]["content"])


if __name__ == "__main__":
    unittest.main()
