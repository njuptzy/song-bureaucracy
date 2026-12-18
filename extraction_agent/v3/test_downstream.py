"""Exercise the Stage 1 boundary and graph review without live model requests."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from extraction_agent.v3 import pipeline_v3 as pipe
from extraction_agent.v3 import replay_silver
from extraction_agent.v3.test_temporal_contract import materialize


class DownstreamTests(unittest.TestCase):
    def test_resume_from_silver_never_seals_a_different_bundle_order_or_content(self):
        entries = [{"entry_id": i, "title": name, "page": str(i), "full_text": ""}
                   for i, name in [(7, "甲院"), (9, "乙院")]]
        index = ({e["entry_id"]: e for e in entries}, {e["title"]: [e] for e in entries})
        with (
            tempfile.TemporaryDirectory() as td,
            patch.object(pipe, "OUT_ROOT", Path(td)),
            patch.object(pipe, "load_dictionary_index", return_value=index),
            patch.object(pipe, "LLMRunner") as runner,
            patch.object(pipe, "run_stage3_judge", side_effect=AssertionError("unexpected judge")),
        ):
            cfg = pipe.V3Config(run_name="resume")
            silver = Path(td) / cfg.run_name / "silver"
            silver.mkdir(parents=True)
            path = silver / "stage1_bundles.jsonl"
            rows = [pipe._extract_one(e, index[1], cfg, runner.return_value) for e in entries]
            pipe._write_stage1_silver(path, rows[::-1])
            with patch.object(pipe, "_plan_graph", side_effect=AssertionError("unexpected ER")):
                with self.assertRaisesRegex(ValueError, "顺序"):
                    pipe.run_v3(entries, cfg, resume_from_silver=True)
            pipe._write_stage1_silver(path, rows)
            materialize_db = pipe.materialize_v3_db

            def change_input(*args, **kwargs):
                path.write_bytes(path.read_bytes() + b"\n")
                return materialize_db(*args, **kwargs)

            with patch.object(pipe, "materialize_v3_db", side_effect=change_input):
                with self.assertRaisesRegex(ValueError, "建图期间"):
                    pipe.run_v3(entries, cfg, resume_from_silver=True)
            self.assertFalse((silver / "stage2_manifest.json").exists())
            self.assertFalse((silver.parent / "song_bureaucracy_v3.db").exists())

    def test_offline_replay_checks_order_and_bytes_before_staffing_override(self):
        entries = [{"entry_id": i, "title": name, "page": str(i), "full_text": "主管诸事。"}
                   for i, name in [(7, "甲院"), (9, "乙院")]]
        index = ({e["entry_id"]: e for e in entries}, {e["title"]: [e] for e in entries})
        with (
            tempfile.TemporaryDirectory() as td,
            patch.object(pipe, "load_dictionary_index", return_value=index),
            patch.object(pipe, "LLMRunner", side_effect=AssertionError("unexpected model")),
        ):
            root = Path(td)
            silver = root / "silver"
            silver.mkdir()
            output = root / "candidate.db"
            path = silver / "stage1_bundles.jsonl"
            plan = silver / "er_plan.json"
            manifest = silver / "stage2_manifest.json"
            staffing = root / "staffing.json"
            staffing.write_text(json.dumps({"review": {"synonym_merges": []}}))
            rows = [{"entry": e, "compiled": {"entities": [], "events": [], "static_attestations": {}}}
                    for e in reversed(entries)]
            pipe._write_stage1_silver(path, rows)
            plan.write_text('{"staffing_identity_review": {"candidate_count": 1}}')
            manifest.write_text(json.dumps(pipe._graph_fingerprints(silver)))

            def replay(**kwargs):
                replay_silver.rebuild(silver, output, root / "unused", **kwargs)

            with self.assertRaisesRegex(ValueError, "顺序"):
                replay()
            for target, data in [(plan, b"{}"), (path, path.read_bytes().replace(b'"entities": []', b'"entities": [{}]'))]:
                saved = target.read_bytes()
                target.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "消歧记录"):
                    replay(staffing=staffing, entry_ids=[9, 7], allow_unmanifested=True)
                target.write_bytes(saved)
            self.assertFalse(output.exists())
            archive = pipe._graph_fingerprints(silver)
            with patch.object(pipe, "resolve_identities", wraps=pipe.resolve_identities) as resolve, patch("builtins.print") as log:
                replay(staffing=staffing, entry_ids=[9, 7])
            self.assertEqual(resolve.call_args.args[1]["staffing_identity_review"], {"synonym_merges": []})
            result = json.loads(log.call_args.args[0])
            self.assertTrue(result["archive_manifest_verified"])
            self.assertEqual(result["staffing_override_sha256"], hashlib.sha256(staffing.read_bytes()).hexdigest())
            self.assertTrue(output.is_file())
            self.assertEqual(pipe._graph_fingerprints(silver), archive)

            output = root / "legacy.db"
            manifest.write_text("null")
            with self.assertRaises(ValueError):
                replay(entry_ids=[9, 7], allow_unmanifested=True)
            manifest.unlink()
            with self.assertRaises(FileNotFoundError):
                replay(entry_ids=[9, 7])
            with patch("builtins.print") as log:
                replay(entry_ids=[9, 7], allow_unmanifested=True)
            result = json.loads(log.call_args.args[0])
            self.assertFalse(result["archive_manifest_verified"])
            self.assertIsNone(result["staffing_override_sha256"])
            self.assertFalse(manifest.exists())
            self.assertTrue(output.is_file())

    def test_same_names_and_prefix_do_not_erase_separate_sources(self):
        a = {"from_title": "甲院", "to_title": "甲署", "evidence": [{"entry_id": 8, "quotation": "甲院亦称甲署"}]}
        b = {**a, "evidence": [{"entry_id": 9, "quotation": "甲署又名甲院"}]}
        common = "两处改隶的记载相同，" * 8
        conflicts = [{"summary": common + suffix} for suffix in ("时间有异。", "所属有异。")]
        runner = Mock()
        runner.call_json.return_value = {
            "synonym_merges": [a, a, b], "dictionary_conflicts": conflicts,
        }
        plan = pipe.run_stage2_global_er([], runner, prepared=([{"block_id": 0, "payload": {}}], {}))
        self.assertEqual(plan["synonym_merges"], [a, b])
        self.assertEqual(plan["dictionary_conflicts"], conflicts)

    def test_legacy_input_is_explicit_complete_and_never_reextracted(self):
        entry = {"entry_id": 7, "title": "甲院", "page": "2", "full_text": "主管诸事。"}
        row = {"entry": entry, "route": "1step", "input_sha256": "a"*64,
               "contract_version": pipe.LEGACY_STAGE1_CONTRACT, "evidence_audit": {},
               "compiled": {"static_attestations": {}, "entities": [], "events": []}}
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "archive.jsonl"
            source.write_text(json.dumps(row))
            with self.assertRaises(ValueError):
                pipe.load_legacy_stage1(source, [entry, {**entry, "entry_id": 8}])
            with self.assertRaises(ValueError):
                pipe.load_legacy_stage1(source, [{**entry, "full_text": "不同文字"}])
            with (
                patch.object(pipe, "OUT_ROOT", root),
                patch.object(pipe, "load_dictionary_index", return_value=({7: entry}, {"甲院": [entry]})),
                patch.object(pipe, "LLMRunner") as runner,
                patch.object(pipe, "run_stage1", side_effect=AssertionError("unexpected extraction")),
                patch.object(pipe, "build_er_blocks", wraps=pipe.build_er_blocks) as blocks,
            ):
                runner.return_value.meter.to_dict.return_value = {}
                cfg = pipe.V3Config(run_name="fresh")
                with patch.object(pipe, "run_stage3_judge", side_effect=TimeoutError):
                    with self.assertRaises(TimeoutError):
                        pipe.run_v3([entry], cfg, legacy_stage1=source)
                self.assertFalse((root / "fresh" / "song_bureaucracy_v3.db").exists())
                plan = root / "fresh" / "silver" / "er_plan.json"
                saved = plan.read_bytes()
                plan.write_text("{}")
                with self.assertRaisesRegex(ValueError, "消歧记录"):
                    pipe.run_v3([entry], cfg, resume_stage3=True)
                plan.write_bytes(saved)
                with patch.object(pipe, "run_stage2_global_er", side_effect=AssertionError("unexpected ER")):
                    result = pipe.run_v3([entry], cfg, resume_stage3=True)
                self.assertEqual(blocks.call_count, 1)
                self.assertEqual(result["stage1_contract"], {pipe.LEGACY_STAGE1_CONTRACT: 1})
                self.assertEqual(json.loads(source.read_text()), row)
                with patch.object(pipe, "run_stage2_cross_block_er", side_effect=AssertionError("unexpected ER")):
                    rerun = pipe.run_v3([entry], pipe.V3Config(run_name="review"),
                                        review_identities_from=plan.parent)
                self.assertEqual(blocks.call_count, 1)
                self.assertEqual(rerun["identity_review"]["questions"], 0)
                self.assertEqual(plan.read_bytes(), saved)
                self.assertTrue((root / "review" / "song_bureaucracy_v3.db").is_file())
                with self.assertRaises(FileExistsError):
                    pipe.run_v3([entry], cfg, legacy_stage1=source)

    def test_collective_staffing_is_reviewed_not_silently_retracted(self):
        text = "甲、乙合称丙，甲与乙各置丁一员。"
        rels = [{"subject": a, "object": b, "relation_type": kind, "quote": text}
                for a, b, kind in [("丙","甲","统称与实例"), ("丙","丁","编制隶属"), ("甲","丁","编制隶属")]]
        conn, entries = materialize(text, [("甲","机构"), ("丙","机构"), ("丁","官职")],
                                    [], static={"relations_attest": rels})
        self.addCleanup(conn.close)
        runner = Mock()
        runner.call_json.return_value = {"verdicts": []}
        stats = pipe.run_stage3_judge(conn, entries, runner, blocked_pairs=[])
        items = json.loads(runner.call_json.call_args.args[0][-1]["content"])["items"]
        self.assertEqual({r["relation"]["subject_tp_id"] for r in items},
                         {s for s, in conn.execute("SELECT subject_tp_id FROM Relationships WHERE relation_type='编制隶属'")})
        self.assertEqual(stats["review_signals"], {"related_staffing": 2})
        self.assertEqual(stats["pending"], 2)
        self.assertEqual(conn.execute("SELECT count(*) FROM Relationships").fetchone()[0], 3)
