import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from institution_evolution import InstitutionEvolutionService, InstitutionEvolutionError


class InstitutionEvolutionTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.script = Path(self.folder.name) / 'scripts' / 'build.mjs'
        self.script.parent.mkdir()
        self.script.write_text('// test')
        self.version = 'one'
        self.core = {'entities': [{'id': 1, 'title': '甲寺', 'type': '机构'},
                                 {'id': 2, 'title': '寺丞', 'type': '官职'},
                                 {'id': 3, 'title': '乙寺', 'type': '机构'}]}
        self.calls, self.paths = [], []
        self.service = InstitutionEvolutionService(
            script=self.script, entries_db=lambda: Path(self.folder.name) / 'readonly.db',
            fingerprint=lambda: self.version, core_payload=lambda: json.dumps(self.core).encode(),
            entity_details=lambda entity_id: {'dictionary': {'甲寺': {'page': '12', 'text': '官司名。',
                'orderedSections': [{'label': '职掌', 'text': '掌某事'}]}}}, node='node')

    def generate(self, args, **kwargs):
        self.calls.append((args, kwargs))
        core = Path(args[args.index('--core') + 1])
        output = Path(args[args.index('--output') + 1])
        self.paths.append(core.parent)
        self.assertEqual(json.loads(core.read_text()), self.core)
        entity_id = int(args[args.index('--root-id') + 1])
        output.write_text(json.dumps({'meta': {'case': {'rootIds': [entity_id]}},
                                     'orgs': [{'id': entity_id, 'title': '甲寺'}]}))
        return subprocess.CompletedProcess(args, 0, 'ok', '')

    @patch('institution_evolution.subprocess.run')
    def test_matched_sources_reach_export_without_relabelling(self, run):
        run.side_effect = self.generate
        entry = {'title': '粮料院', 'page': '88', 'text': '摘要', 'originalText': '完整原文。',
                 'orderedSections': [{'label': '职源', 'text': '三司下辖粮料院。'}]}
        record = {'sourceEntry': '粮料院', 'sourcePage': '88', 'decision': '原条记有本机构',
                  'matchStatus': 'exact', 'entries': [entry]}
        self.service.entity_details = lambda _: {'dictionary': {}, 'entityDictionarySources': {'1': [record, record]}}
        result = json.loads(self.service.get(1))['entries']['甲寺']
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['title'], '粮料院')
        self.assertFalse(result[0]['own'])
        self.assertEqual(result[0]['text'], '完整原文。')
        self.assertEqual(result[0]['fields'], {'职源': '三司下辖粮料院。'})
        self.assertEqual(len(result[0]['provenance']), 1)
        self.assertEqual(result[0]['provenance'][0]['decision'], '原条记有本机构')
        self.assertNotIn('provenance', entry)

    def test_unmatched_or_other_entity_sources_are_not_substituted(self):
        details = {'dictionary': {}, 'entityDictionarySources': {
            '1': [{'matchStatus': 'unmatched', 'entries': [{'title': '不应采用'}]}],
            '2': [{'matchStatus': 'exact', 'entries': [{'title': '其他实体'}]}]}}
        self.assertEqual(self.service._dictionary_entries({'id': 1, 'title': '甲寺'}, details), [])

    @patch('institution_evolution.subprocess.run')
    def test_local_core_contract_cache_and_invalidation(self, run):
        run.side_effect = self.generate
        first = self.service.get(1)
        self.assertEqual(first, self.service.get(1))
        self.assertEqual(run.call_count, 1)
        entry = json.loads(first)['entries']['甲寺'][0]
        self.assertTrue(entry['own'])
        self.assertEqual(entry['fields'], {'职掌': '掌某事'})
        self.assertTrue(all(not folder.exists() for folder in self.paths))
        args, kwargs = self.calls[0]
        self.assertEqual(args[args.index('--entries-db') + 1], str(Path(self.folder.name) / 'readonly.db'))
        self.assertNotIn('shell', kwargs)
        self.version = 'two'
        self.service.get(1)
        self.assertEqual(run.call_count, 2)
        self.assertEqual([(key[0][0], key[1]) for key in self.service._cache], [('two', 1)])

    @patch('institution_evolution.subprocess.run')
    def test_adapter_and_transitive_imports_invalidate_cache(self, run):
        run.side_effect = self.generate
        helper = self.script.parent / 'lib' / 'helper.mjs'
        helper.parent.mkdir()
        shared = Path(self.folder.name) / 'shared' / 'lifecycle.js'
        shared.parent.mkdir()
        shared.write_text('export const active = true;')
        helper.write_text('export {active} from "../../shared/lifecycle.js";')
        self.script.write_text('import {active} from "./lib/helper.mjs";')
        self.service.get(1)
        self.script.write_text('import {active} from "./lib/helper.mjs"; // changed adapter')
        self.service.get(1)
        helper.write_text('export {active} from "../../shared/lifecycle.js"; // changed helper')
        self.service.get(1)
        shared.write_text('export const active = false;')
        self.service.get(1)
        self.assertEqual(run.call_count, 4)
        self.assertEqual(len(self.service._cache), 1)
        self.service.get(1)
        self.assertEqual(run.call_count, 4)

    @patch('institution_evolution.subprocess.run')
    def test_unrelated_files_do_not_invalidate_cache(self, run):
        run.side_effect = self.generate
        self.service.get(1)
        for name in ('notes.md', 'unrelated.mjs', 'data.json'):
            (self.script.parent / name).write_text('not an imported dependency')
        self.service.get(1)
        self.assertEqual(run.call_count, 1)

    @patch('institution_evolution.subprocess.run')
    def test_dependency_graph_updates_and_missing_module_invalidates(self, run):
        run.side_effect = self.generate
        dependency = self.script.parent / 'extra.mjs'
        self.service.get(1)
        self.script.write_text('import "./extra.mjs";')
        dependency.write_text('export default 1;')
        self.service.get(1)
        dependency.unlink()
        run.side_effect = lambda args, **kwargs: subprocess.CompletedProcess(args, 1, '', 'missing module')
        with self.assertRaises(InstitutionEvolutionError):
            self.service.get(1)
        self.assertEqual(run.call_count, 3)
        dependency.write_text('export default 2;')
        run.side_effect = self.generate
        self.service.get(1)
        self.assertEqual(run.call_count, 4)

    @patch('institution_evolution.subprocess.run')
    def test_code_change_during_build_is_not_cached(self, run):
        def change(args, **kwargs):
            result = self.generate(args, **kwargs)
            self.script.write_text('// changed while generating')
            return result
        run.side_effect = change
        with self.assertRaises(InstitutionEvolutionError) as raised:
            self.service.get(1)
        self.assertEqual(raised.exception.code, 'source_changed')
        self.assertFalse(self.service._cache)
        self.assertFalse(self.service._pending)

    @patch('institution_evolution.subprocess.run')
    def test_invalid_entity_does_not_spawn(self, run):
        for entity_id, status in [(99, 404), (2, 400), (0, 400)]:
            with self.assertRaises(InstitutionEvolutionError) as raised:
                self.service.get(entity_id)
            self.assertEqual(raised.exception.status, status)
        run.assert_not_called()

    @patch('institution_evolution.subprocess.run')
    def test_changed_source_is_not_cached(self, run):
        def change(args, **kwargs):
            result = self.generate(args, **kwargs)
            self.version = 'two'
            return result
        run.side_effect = change
        with self.assertRaises(InstitutionEvolutionError) as raised:
            self.service.get(1)
        self.assertEqual(raised.exception.code, 'source_changed')
        self.assertFalse(self.service._cache)
        self.assertFalse(self.service._pending)

    @patch('institution_evolution.subprocess.run')
    def test_same_key_concurrency(self, run):
        entered, release = threading.Event(), threading.Event()
        def block(args, **kwargs):
            entered.set()
            release.wait(2)
            return self.generate(args, **kwargs)
        run.side_effect = block
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(self.service.get, 1)
            self.assertTrue(entered.wait(1))
            second = pool.submit(self.service.get, 1)
            release.set()
            self.assertEqual(first.result(), second.result())
        self.assertEqual(run.call_count, 1)

    @patch('institution_evolution.subprocess.run')
    def test_timeout_cleans_files_and_pending(self, run):
        def fail(args, **kwargs):
            self.paths.append(Path(args[args.index('--core') + 1]).parent)
            raise subprocess.TimeoutExpired(args, kwargs['timeout'])
        run.side_effect = fail
        with self.assertRaises(InstitutionEvolutionError) as raised:
            self.service.get(1)
        self.assertEqual(raised.exception.status, 504)
        self.assertFalse(self.service._pending)
        self.assertTrue(all(not folder.exists() for folder in self.paths))

    @patch('institution_evolution.subprocess.run')
    def test_cache_limits_and_failure(self, run):
        run.side_effect = self.generate
        self.service.max_entries = 1
        self.service.get(1)
        self.service.get(3)
        self.assertEqual(len(self.service._cache), 1)
        self.service.get(1)
        self.assertEqual(run.call_count, 3)
        self.service.max_bytes = 1
        self.version = 'two'
        self.service.get(1)
        self.assertFalse(self.service._cache)
        self.version = 'three'
        run.side_effect = lambda args, **kwargs: subprocess.CompletedProcess(args, 1, '', 'failed')
        with self.assertRaises(InstitutionEvolutionError) as raised:
            self.service.get(1)
        self.assertEqual(raised.exception.code, 'generation_failed')

    @patch('institution_evolution.subprocess.run')
    def test_disk_cache_survives_restart_and_respects_version(self, run):
        run.side_effect = self.generate
        cache_dir = Path(self.folder.name) / 'disk-cache'
        first_service = InstitutionEvolutionService(
            script=self.script, entries_db=lambda: Path(self.folder.name) / 'readonly.db',
            fingerprint=lambda: self.version, core_payload=lambda: json.dumps(self.core).encode(),
            entity_details=lambda _: {'dictionary': {}}, node='node', cache_dir=cache_dir)
        expected = first_service.get(1)
        self.assertEqual(run.call_count, 1)
        restarted = InstitutionEvolutionService(
            script=self.script, entries_db=lambda: Path(self.folder.name) / 'readonly.db',
            fingerprint=lambda: self.version, core_payload=lambda: json.dumps(self.core).encode(),
            entity_details=lambda _: {'dictionary': {}}, node='node', cache_dir=cache_dir)
        self.assertEqual(restarted.get(1), expected)
        self.assertEqual(run.call_count, 1)
        self.version = 'updated'
        restarted.get(1)
        self.assertEqual(run.call_count, 2)


if __name__ == '__main__':
    unittest.main()
