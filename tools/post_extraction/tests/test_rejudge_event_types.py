"""Verify rejudge reads source citations and resumes incomplete entities."""

import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rejudge_event_types as R


class RejudgeResumeTest(unittest.TestCase):
    def test_resumes_only_missing_points_and_rechecks_changed_evidence(self):
        with tempfile.TemporaryDirectory() as temp:
            entries, output = Path(temp) / "entries.db", Path(temp) / "judgments.db"
            with closing(sqlite3.connect(entries)) as db:
                db.executescript("""
                    CREATE TABLE Entities(id, title, type, quotation);
                    CREATE TABLE Timepoints(id, entity_id, time, event, event_type, lifecycle_effect);
                    CREATE TABLE NormalizedTimes(timepoint_id, year_start, year_end, sort_order);
                    CREATE TABLE TimelineEvents(source_key, mapping_reason);
                    CREATE TABLE Citations(id, target_table, target_id, citation, quotation);
                    INSERT INTO Entities VALUES (1,'甲库','机构', NULL);
                    INSERT INTO Timepoints VALUES
                        (10,1,'建隆元年','始置','establish','activate'),
                        (11,1,'开宝元年','罢废','abolish','deactivate');
                    INSERT INTO Citations VALUES
                        (1,'Timepoints',10,'出处','建隆元年置甲库。'),
                        (2,'Timepoints',11,'出处','开宝元年罢甲库。');
                """)
            responses = [
                {"id": 10, "event_type": "establish", "lifecycle_effect": "activate", "evidence": "建隆元年置甲库。"},
                {"id": 11, "event_type": "abolish", "lifecycle_effect": "deactivate", "evidence": "开宝元年罢甲库。"},
            ]
            with patch.object(R, "ENTRIES_DB", entries), patch.object(R, "RESULT_DB", output), \
                 patch.object(R, "dictionary_texts", return_value=[]), \
                 patch.object(R, "call_model", side_effect=[
                     json.dumps({"timepoints": responses[:1]}),
                     json.dumps({"timepoints": responses[1:]}),
                     json.dumps({"timepoints": responses}),
                 ]) as model, closing(R.open_results()) as results:
                options = dict(url="test", key="mock", model="test", results=results, lock=threading.Lock())
                self.assertTrue(R.judge_entity(1, **options).endswith("1/2"))
                self.assertTrue(R.judge_entity(1, **options).endswith("1/1"))
                self.assertIn("请判定以下 id：11", model.call_args.args[0][1]["content"])
                self.assertIn("无待判时间点", R.judge_entity(1, **options))
                with closing(sqlite3.connect(entries)) as db:
                    with db:
                        db.execute("UPDATE Citations SET quotation = quotation || '续载' WHERE id=1")
                self.assertTrue(R.judge_entity(1, **options).endswith("2/2"))
                self.assertEqual(model.call_count, 3)
