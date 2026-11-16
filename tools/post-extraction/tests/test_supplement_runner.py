"""旁路执行器测试：临时数据库、dry-run，不触发真实 API。"""

import copy
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from supplement import bundle_for, init_store, make_request, ro, store_result  # noqa: E402


class SupplementRunnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.entries = self.root / "entries.db"
        self.dictionary = self.root / "dictionary.db"
        with sqlite3.connect(self.entries) as c:
            self.addCleanup(c.close)
            c.executescript("""
                CREATE TABLE Entities(id INTEGER PRIMARY KEY,title TEXT,type TEXT);
                CREATE TABLE Timepoints(id INTEGER PRIMARY KEY,entity_id INTEGER,time TEXT,event TEXT);
                CREATE TABLE Relationships(id INTEGER PRIMARY KEY,subject_id INTEGER,object_id INTEGER,relation_type TEXT);
                INSERT INTO Entities VALUES(1,'示例机构','机构'),(2,'令史','官职');
                INSERT INTO Timepoints VALUES(10,1,'元丰新制','统辖'),(20,2,'绍圣三年','置一百五十人');
                INSERT INTO Relationships VALUES(30,10,20,'编制隶属');
            """)
        with sqlite3.connect(self.dictionary) as c:
            self.addCleanup(c.close)
            c.execute("CREATE TABLE chapter1t12(id INTEGER PRIMARY KEY,title TEXT,text TEXT,fields TEXT)")
            c.execute("INSERT INTO chapter1t12 VALUES(1,?,?,?)", (
                "示例机构", "官署名。", json.dumps({"别名": "又称示例署。"}, ensure_ascii=False)))
        with ro(self.dictionary) as c:
            self.addCleanup(c.close)
            source = dict(c.execute("SELECT * FROM chapter1t12").fetchone())
        with ro(self.entries) as c:
            self.addCleanup(c.close)
            self.bundle = bundle_for(source, c)
        self.store = init_store(self.root / "candidates.db")
        self.addCleanup(self.store.close)

    def candidate(self):
        return {
            "item_id": "alias-1", "kind": "alias", "subject": "示例机构",
            "context_org": None, "raw_time": None, "action": "missing",
            "existing_record_refs": [],
            "content": {"alias": "示例署", "alias_kind": "别称", "time_role": "unknown", "scope": "unknown"},
            "evidence": [{"source_entry_id": 1, "field": "别名", "quotation": "又称示例署。"}],
        }

    def save(self, result, error=None, key="request"):
        store_result(self.store, key, 1, "aliases", "test-model", [], result,
                     json.dumps(result, ensure_ascii=False), error, 0.1, self.bundle)

    def run_dry(self, output):
        return subprocess.run([
            sys.executable, str(TOOLS_DIR / "supplement.py"),
            "--entries-db", str(self.entries), "--dictionary-db", str(self.dictionary),
            "--output", str(output), "--groups", "aliases", "--limit", "1",
            "--llm-helper", str(self.root / "missing-helper.py"), "--dry-run",
        ], capture_output=True, text=True, timeout=20)

    def test_source_connection_rejects_writes(self):
        with ro(self.entries) as c:
            self.addCleanup(c.close)
            with self.assertRaises(sqlite3.OperationalError):
                c.execute("UPDATE Entities SET title='污染'")

    def test_bundle_includes_full_neighbor_timepoint(self):
        self.assertEqual(self.bundle["neighbor_timepoints"][0]["id"], 20)
        self.assertEqual(self.bundle["neighbor_timepoints"][0]["event"], "置一百五十人")

    def test_dry_run_does_not_change_source_files_or_load_api_helper(self):
        before = {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in [self.entries, self.dictionary]}
        result = self.run_dry(self.root / "dry.db")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["scheduled_calls"], 1)
        for path, digest in before.items():
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), digest)

    def test_output_cannot_be_either_source(self):
        for source in [self.entries, self.dictionary]:
            with self.subTest(source=source.name):
                before = source.read_bytes()
                result = self.run_dry(source)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("候选库不能是输入库", result.stderr)
                self.assertEqual(source.read_bytes(), before)

    def test_output_symlink_to_source_is_rejected(self):
        alias = self.root / "source-link.db"
        alias.symlink_to(self.entries)
        result = self.run_dry(alias)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("候选库不能是输入库", result.stderr)

    def test_item_and_section_indices_are_isolated(self):
        good = self.candidate()
        bad = copy.deepcopy(good)
        bad["evidence"][0]["quotation"] = "伪造引文"
        unresolved = copy.deepcopy(good)
        unresolved["reason"] = "待人工审阅"
        self.save({"items": [bad, good], "unresolved": [unresolved]})
        statuses = {(s, i): status for s, i, status in self.store.execute(
            "SELECT section,item_index,status FROM Candidates")}
        self.assertEqual(statuses[("items", 0)], "quarantined")
        self.assertEqual(statuses[("items", 1)], "candidate")
        self.assertEqual(statuses[("unresolved", 0)], "needs_review")

    def test_invalid_section_fails_request_but_keeps_other_section_candidate(self):
        self.save({"items": [self.candidate()], "unresolved": "not-a-list"})
        self.assertEqual(self.store.execute("SELECT status FROM Requests").fetchone()[0], "failed")
        self.assertEqual(self.store.execute("SELECT status FROM Candidates").fetchone()[0], "candidate")

    def test_api_failure_is_not_success_cache(self):
        self.save(None, error="provider timeout")
        self.assertIsNone(self.store.execute(
            "SELECT 1 FROM Requests WHERE request_hash='request' AND status='completed'").fetchone())
        self.assertEqual(self.store.execute("SELECT count(*) FROM Candidates").fetchone()[0], 0)

    def test_retry_replaces_old_candidates_for_same_hash(self):
        self.save({"items": [self.candidate(), self.candidate()], "unresolved": []})
        self.save(None, error="failed retry")
        self.assertEqual(self.store.execute("SELECT count(*) FROM Candidates").fetchone()[0], 0)
        self.assertEqual(self.store.execute("SELECT status FROM Requests").fetchone()[0], "failed")

    def test_request_hash_stable_and_invalidated_by_input_or_model(self):
        key, messages = make_request(self.bundle, "aliases", "model-a")
        self.assertEqual((key, messages), make_request(copy.deepcopy(self.bundle), "aliases", "model-a"))
        for field in ["sources", "neighbor_timepoints"]:
            changed = copy.deepcopy(self.bundle)
            if field == "sources":
                changed[field][0]["text"] += "补充材料。"
            else:
                changed[field][0]["event"] += "校订。"
            self.assertNotEqual(key, make_request(changed, "aliases", "model-a")[0])
        self.assertNotEqual(key, make_request(self.bundle, "aliases", "model-b")[0])


if __name__ == "__main__":
    unittest.main()
