"""Offline checks for formatting, title recall and transport under batch workloads."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from extraction_agent.graph.schema import schema_sql
from extraction_agent.v3 import llm_runner
from .agent import _unpack_calls, staffing_choices
from .test_agent import add_edge, call


class ScaleTests(unittest.TestCase):
    def test_quote_shortcut_does_not_change_replacement_or_conflicting_quotes(self):
        edit = add_edge()
        row = edit["args"]["changes"][0]["row"]
        quote = row.pop("quote")
        self.assertEqual(_unpack_calls(edit)[0][1]["changes"][0]["row"]["quote"], quote)
        self.assertNotIn("quote", row)
        edit["args"]["changes"][0]["index"] = 0
        self.assertNotIn("quote", _unpack_calls(edit)[0][1]["changes"][0]["row"])
        row["quote"] = "另一引文"
        self.assertEqual(_unpack_calls(edit)[0][1]["changes"][0]["row"]["quote"], "另一引文")

    def test_flat_decide_requires_unambiguous_fields(self):
        args = dict(kind="entities", decisions=[])
        self.assertEqual(_unpack_calls(dict(tool="decide", **args)), _unpack_calls(call("decide", **args)))
        with self.assertRaises(ValueError):
            _unpack_calls(dict(tool="decide", args={}, **args))

    def test_office_recall_uses_same_parent_and_direct_quote(self):
        with closing(sqlite3.connect(":memory:")) as db, closing(sqlite3.connect(":memory:")) as piece:
            for conn, title, quote in ((db, "乙局主簿", "主簿一人。"), (piece, "掌乙局簿事", "乙局主簿，掌文书。")):
                conn.executescript(schema_sql(local_identity=True))
                conn.execute("INSERT INTO Entities(id,title,type) VALUES(1,'乙局','机构'),(2,?,'官职')", (title,))
                conn.execute("INSERT INTO Timepoints(id,entity_id,raw_time,summary) VALUES(1,1,'未载',''),(2,2,'未载','')")
                conn.execute("INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action) VALUES(1,1,2,'编制隶属','attest')")
                conn.execute("""INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_spans_json)
                             VALUES('Relationships',1,1,'词典',?,'[]')""", (quote,))
            def candidates():
                return [c for item in staffing_choices(db, piece) if item['local'] == 2 for c in item['candidates']]
            self.assertEqual(candidates()[0]["local_staffing_quote"], "乙局主簿，掌文书。")
            piece.execute("UPDATE Entities SET title='甲局' WHERE id=1")
            self.assertFalse(candidates())
            piece.execute("UPDATE Entities SET title='乙局' WHERE id=1")
            piece.execute("UPDATE Citations SET quotation='掌文书。'")
            self.assertFalse(candidates())

    def test_multiple_json_objects_require_complete_read_only_batch(self):
        read = json.dumps(call("read_entry", id=3))
        tag = "v1_3_agent_2_1"
        self.assertEqual(llm_runner._parse_reply(read + "\n" + read, tag)["tools"],
                         [call("read_entry", id=3)] * 2)
        for text, key in [('{"tool":"finish","args":{}}{"tool":', tag),
                          ('{"tool":"edit","args":{}}{"tool":', tag), (read * 2, "stage1"), (read * 9, tag), (read + '{"tool":"edit","args":{}}', tag),
                          (read * 2 + " trailing", tag)]:
            with self.assertRaises(ValueError):
                llm_runner._parse_reply(text, key)

    def test_non_stream_retry_metrics(self):
        cfg = dict(api_key="mock", url="https://example.invalid", model="mock", extra_body={}, max_tokens=20)
        line = json.dumps(dict(choices=[dict(message=dict(content='{"tool":"finish"}'))])).encode()
        with TemporaryDirectory() as tmp, patch.object(llm_runner, "CACHE_ROOT", Path(tmp)), \
                patch.object(llm_runner, "resolve_provider", return_value=cfg), \
                patch.object(llm_runner.time, "sleep") as sleep, \
                patch.object(llm_runner, "_open_with_route", side_effect=[TimeoutError(), closing_response(line)]) as send:
            runner = llm_runner.LLMRunner("luna")
            runner.non_stream = True
            self.assertEqual(runner.call_json([], attempts=2), dict(tool="finish"))
            self.assertEqual(sleep.call_count, 1)
            for request in send.call_args_list:
                self.assertNotIn("stream", json.loads(request.args[0].data))
            record = json.loads(next(runner.cache_dir.glob("*.json")).read_bytes())
            self.assertEqual(record["attempts"], 2)
            self.assertGreaterEqual(record["elapsed_sec"], record["latency_sec"])


def closing_response(line):
    from io import BytesIO
    return BytesIO(line)
