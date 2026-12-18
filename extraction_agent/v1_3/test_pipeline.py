"""离线小词典，使用真实 SQLite 图写入、断点与验收，仅替换智能体。"""
from contextlib import closing
from pathlib import Path
import json
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from . import pipeline


class PipelineTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "candidate.db"
        self.index = {i: {"entry_id": i, "title": t, "full_text": t + "。"}
                      for i, t in enumerate(("甲司", "乙院", "丙局"), 1)}
        self.bundles = [{"entry": self.index[i], "compiled": {}} for i in (2, 1)]
        self.calls = []
        agent = patch.object(pipeline, "run_agent", side_effect=self.agent)
        agent.start()
        self.addCleanup(agent.stop)

    def agent(self, conn, bundle, by_id, by_title, runner, *, max_rounds):
        self.assertIn(3, by_id)
        self.assertEqual(conn.execute("PRAGMA query_only").fetchone(), (1,))
        eid = bundle["entry"]["entry_id"]
        self.calls.append(eid)
        piece = pipeline.graph.schema_v3.init_v3_db(Path(":memory:"))
        title = by_id[eid]["title"]
        piece.execute("INSERT INTO Entities(id,title,type) VALUES(1,?,'机构')", (title,))
        piece.execute("""INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation)
                         VALUES ('Entities',1,?,'辞典',?)""", (eid, title))
        piece.commit()
        return piece, dict(entities={}, events={}, pending={1: "同名待核"} if eid == 2 else {},
                           trace=[{"step": 1}], edits=[])

    def run_build(self, bundles=None, ids=(2, 1), resume=False):
        return pipeline.build(self.path, self.bundles if bundles is None else bundles,
                              self.index, {}, None, ordered_ids=ids, resume=resume)

    def sql(self, query):
        with closing(sqlite3.connect(self.path)) as db, db:
            return db.execute(query).fetchall()

    def test_stream_resume_pending_and_selected_acceptance(self):
        def interrupted():
            yield self.bundles[0]
            self.assertEqual(self.sql("SELECT entry_id FROM OrderedEntries"), [(2,)])
            raise RuntimeError("模拟中断")

        with self.assertRaisesRegex(RuntimeError, "模拟中断"):
            self.run_build(interrupted())
        with patch.object(pipeline.graph, "verify_acceptance", wraps=pipeline.graph.verify_acceptance) as verify:
            self.assertEqual(self.run_build(resume=True)["counts"]["Entities"], 2)
            self.assertEqual(list(verify.call_args.args[1]), [2, 1])
        self.run_build(resume=True)
        self.assertEqual(self.calls, [2, 1])
        self.assertEqual(self.sql("SELECT identity_status FROM Entities ORDER BY id"), [("global",), ("global",)])
        [(record,)] = self.sql("SELECT record FROM OrderedEntries WHERE entry_id=2")
        self.assertEqual(json.loads(record)["trace"], [{"step": 1}])

    def test_halts_before_other_writes_on_bad_checkpoint(self):
        with self.assertRaisesRegex(ValueError, "不完整"):
            self.run_build(self.bundles[:1])
        before = self.path.read_bytes()
        with self.assertRaises(FileExistsError):
            self.run_build()
        with self.assertRaisesRegex(ValueError, "顺序"):
            self.run_build(ids=(1, 2), resume=True)
        with self.assertRaisesRegex(ValueError, "指纹"):
            self.run_build([dict(self.bundles[0], compiled={"changed": True}), self.bundles[1]], resume=True)
        self.assertEqual(before, self.path.read_bytes())
        self.sql("UPDATE SchemaMeta SET value='V1.2' WHERE key='pipeline_version'")
        with self.assertRaisesRegex(ValueError, "版本"):
            self.run_build(resume=True)
        self.assertEqual(self.calls, [2])

    def test_rejected_batch_not_marked_review(self):
        with patch.object(pipeline.graph, "require_acceptance", side_effect=ValueError("模拟验收失败")):
            with self.assertRaisesRegex(ValueError, "模拟验收失败"):
                self.run_build()
        self.assertEqual(self.sql("SELECT value FROM SchemaMeta WHERE key='ordered_state'"), [("building",)])
        self.run_build(resume=True)
        self.assertEqual(self.calls, [2, 1])
        self.assertEqual(self.sql("SELECT value FROM SchemaMeta WHERE key='ordered_state'"), [("review",)])

    def external_agent(self, *args, **kwargs):
        piece, record = self.agent(*args, **kwargs)
        if args[1]["entry"]["entry_id"] == 2:
            quote = "丙局隶乙院。"
            offsets = [{"field": "正文", "start": 0, "end": len(quote)}]
            record["sources"] = [dict(entry_id=3, quote=quote, page="31", spans=offsets)]
            piece.execute("INSERT INTO Entities(id,title,type) VALUES(2,'丙局','机构')")
            piece.executemany("""INSERT INTO Citations(target_table,target_id,dict_entry_id,
                    citation,quotation,source_spans_json)
                    VALUES ('Entities',?,3,'《宋代官制辞典》第31页「丙局」条',?,?)""",
                    [(i, quote, json.dumps(offsets)) for i in (1, 2)])
        return piece, record

    def test_multiple_targets_unselected_source_and_resume(self):
        self.index[3].update(page="31", full_text="丙局隶乙院。")
        self.index[4] = dict(entry_id=4, title="丁", full_text="不相关。")
        with patch.object(pipeline, "run_agent", side_effect=self.external_agent):
            with self.assertRaisesRegex(ValueError, "不完整"):
                self.run_build(self.bundles[:1])
        with patch.object(pipeline.graph, "verify_acceptance", wraps=pipeline.graph.verify_acceptance) as verify:
            self.run_build(resume=True)
            self.run_build(resume=True)
            self.assertEqual([list(c.args[1]) for c in verify.call_args_list], [[2, 1, 3], [2, 1, 3]])
        self.assertEqual(self.calls, [2, 1])
        self.sql("UPDATE Citations SET source_spans_json='[]' WHERE dict_entry_id=3")
        with self.assertRaisesRegex(ValueError, "定位"):
            self.run_build(resume=True)

    def test_bad_external_citations_are_rejected_before_append(self):
        self.index[3].update(page="31", full_text="丙局隶乙院。")
        for n, issue in enumerate(("undeclared", "quote", "page", "offsets", "unused")):
            def corrupt(*args, **kwargs):
                piece, record = self.external_agent(*args, **kwargs)
                if issue == "undeclared":
                    record.pop("sources")
                elif issue == "quote":
                    record["sources"][0]["quote"] = "丙局改隶乙院。"
                elif issue == "page":
                    piece.execute("UPDATE Citations SET citation='错页' WHERE dict_entry_id=3")
                elif issue == "offsets":
                    piece.execute("UPDATE Citations SET source_spans_json='[]' WHERE dict_entry_id=3")
                else:
                    piece.execute("DELETE FROM Citations WHERE dict_entry_id=3")
                return piece, record
            self.path = self.path.with_name(f"candidate-{n}.db")
            with self.subTest(issue=issue), patch.object(pipeline, "run_agent", side_effect=corrupt):
                with self.assertRaisesRegex(ValueError, "跨条"):
                    self.run_build()
                self.assertEqual(self.sql("SELECT id FROM Entities"), [])
                self.assertEqual(self.sql("SELECT seq FROM OrderedEntries"), [])

    def test_consolidation_may_not_drop_one_target_or_commit_early(self):
        self.index[3].update(page="31", full_text="丙局隶乙院。")

        def lose_one(db):
            db.execute("DELETE FROM Citations WHERE dict_entry_id=3 AND target_id=1")
            db.commit()

        with patch.object(pipeline, "run_agent", side_effect=self.external_agent), \
                patch.object(pipeline, "consolidate_graph", side_effect=lose_one):
            with self.assertRaisesRegex(ValueError, "跨条引文丢失"):
                self.run_build()
        self.assertEqual(self.sql("SELECT count(*) FROM Citations WHERE dict_entry_id=3"), [(2,)])
        self.assertEqual(self.sql("SELECT value FROM SchemaMeta WHERE key='ordered_state'"), [("building",)])
        self.run_build(resume=True)
        self.assertEqual(self.calls, [2, 1])

    def test_record_and_graph_are_atomic(self):
        with patch.object(pipeline, "append_graph", wraps=pipeline.append_graph) as append:
            def broken(*args, **kwargs):
                piece, record = self.agent(*args, **kwargs)
                record["trace"] = object()
                return piece, record
            with patch.object(pipeline, "run_agent", side_effect=broken), self.assertRaises(TypeError):
                self.run_build()
            append.assert_called_once()
        self.assertEqual(self.sql("SELECT id FROM Entities"), [])
        self.assertEqual(self.sql("SELECT seq FROM OrderedEntries"), [])
        self.run_build(resume=True)

    def test_rejects_wrong_stream_order_and_unrelated_existing_database(self):
        with self.assertRaisesRegex(ValueError, "顺序"):
            self.run_build(reversed(self.bundles))
        self.assertFalse(self.calls)
        self.path = self.path.with_name("unrelated.db")
        self.sql("CREATE TABLE Important(id)")
        before = self.path.read_bytes()
        with self.assertRaises(sqlite3.DatabaseError):
            self.run_build(resume=True)
        self.assertEqual(before, self.path.read_bytes())


class CommandTests(unittest.TestCase):
    def test_signed_subset_archive_through_finish_and_resume(self):
        import hashlib
        from . import __main__ as cli

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source, run = base / "dictionary.db", base / "run"
            with closing(sqlite3.connect(source)) as db, db:
                db.executescript("""CREATE TABLE chapter1t12(id,title,catalog,page,text,fields);
                    INSERT INTO chapter1t12 VALUES (1,'甲院','甲',1,'甲院。',NULL),
                                                  (2,'乙局','甲',2,'乙局。',NULL);""")
            records, _ = pipeline.graph.load_dictionary_index(source)
            bundle = dict(entry=records[1], contract_version=pipeline.graph.STAGE1_CONTRACT,
                          compiled=dict(entities=[dict(local_id="L1",title="甲院",type="机构",quote="甲院。")],
                                        static_attestations={}, events=[]))
            raw = json.dumps(bundle).encode()
            (base / "stage1_bundles.jsonl").write_bytes(raw)
            (base / "stage2_manifest.json").write_text(json.dumps(
                {"stage1_bundles.jsonl": hashlib.sha256(raw).hexdigest()}))
            args = ["v1_3", "--dictionary", str(source), "--run", str(run),
                    "--ids", "1", "--archive", str(base)]

            class Stub:
                calls = []
                def call_json(self, messages, *, tag):
                    self.calls.append(tag)
                    return {"tool": "finish"}

            stub = Stub()
            with patch.object(cli, "LLMRunner", return_value=stub):
                for extra in ([], ["--resume"]):
                    with patch("sys.argv", args + extra):
                        cli.main()
            self.assertEqual(stub.calls, ["v1_3_agent_1_1"])
            self.assertEqual(json.loads((run / "acceptance.json").read_bytes())["counts"]["Entities"], 1)
