"""Persist actual model IO without credentials; all model transport is mocked."""
import sys
from pathlib import Path as _Path

_TESTS_DIR = _Path(__file__).resolve().parent
_BACKEND_DIR = _TESTS_DIR.parent / "backend"
for _p in (str(_TESTS_DIR), str(_BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)
import copy
from contextlib import closing
import json
import sqlite3
from urllib.error import HTTPError
from io import BytesIO
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch, MagicMock

from phase_summary import PhaseSummaryService, PhaseSummaryError
from test_phase_summary import package, output


class PhaseCallHistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'phase.db'
        self.service = PhaseSummaryService(self.path)
        self.env = patch.dict('os.environ', {'SONG_PHASE_LLM_API_KEY': 'secret-test-key', 'SONG_PHASE_LLM_MODEL': 'test-model'})
        self.env.start(); self.addCleanup(self.env.stop)

    @staticmethod
    def response(content, reason='stop'):
        response = MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            'choices': [{'finish_reason': reason, 'message': {'content': content}}],
            'usage': {'prompt_tokens': 20, 'completion_tokens': 10},
        }).encode()
        return response

    def test_read_only_preview_and_actual_messages_answer_persist(self):
        answer = json.dumps(output(), ensure_ascii=False, indent=2)
        with patch('phase_summary.urlopen', return_value=self.response(answer)) as network:
            preview = self.service.calls(package())
            self.assertEqual(preview['status'], 'missing')
            self.assertFalse(preview['traceAvailable'])
            network.assert_not_called()
            self.service.get(package(), generate=True)
            report = PhaseSummaryService(self.path).calls(package())
        call = report['calls'][0]
        sent = json.loads(network.call_args.args[0].data)
        self.assertEqual(call['messages'], sent['messages'])
        self.assertEqual(preview['preparedMessages'], sent['messages'])
        self.assertEqual(call['responseText'], answer)
        self.assertTrue(call['requestSent'])
        self.assertEqual(call['status'], 'ready')
        self.assertIsNotNone(call['finishedAt'])
        self.assertGreaterEqual(call['elapsedMs'], 0)
        self.assertNotIn('secret-test-key', json.dumps(report))
        self.assertNotIn('Authorization', json.dumps(report))

    def test_validation_failure_keeps_original_answer(self):
        value = output(); value['phases'][0]['evidenceIds'] = ['Tnot-sent']
        answer = json.dumps(value, ensure_ascii=False)
        with patch('phase_summary.urlopen', return_value=self.response(answer)):
            with self.assertRaises(PhaseSummaryError): self.service.get(package(), True)
        report = self.service.calls(package())
        self.assertEqual(report['status'], 'error')
        self.assertFalse(report['hasResult'])
        self.assertEqual(report['calls'][0]['responseText'], answer)
        self.assertEqual(report['calls'][0]['errorCode'], 'invalid_model_output')

    def test_invalid_json_and_incomplete_response_remain_inspectable(self):
        for answer, finish in [('not-json', 'stop'), ('{"phases": [', 'length')]:
            with patch('phase_summary.urlopen', return_value=self.response(answer, finish)):
                with self.assertRaises(PhaseSummaryError): self.service.get(package(), True, force=True)
            self.assertEqual(self.service.calls(package())['calls'][0]['responseText'], answer)

    def test_force_failure_preserves_success_and_does_not_silently_return_cache(self):
        with patch('phase_summary.urlopen', return_value=self.response(json.dumps(output()))) as model:
            success = self.service.get(package(), True)
            self.assertTrue(self.service.get(package(), True)['cached'])
            self.assertEqual(model.call_count, 1)
            self.service.get(package(), True, force=True)
            self.assertEqual(model.call_count, 2)
        with patch('phase_summary.urlopen', return_value=self.response('broken')):
            with self.assertRaises(PhaseSummaryError): self.service.get(package(), True, force=True)
        report = self.service.calls(package())
        self.assertEqual(len(report['calls']), 3)
        self.assertEqual(report['status'], 'error')
        self.assertTrue(report['hasResult'])
        cached = self.service.get(package())
        self.assertEqual(cached['phases'], success['phases'])
        self.assertNotEqual(cached['callId'], report['calls'][0]['id'])

    def test_pending_force_requests_join_new_generation_not_old_cached_result(self):
        with patch.object(self.service, '_call_model', return_value=output()):
            old = self.service.get(package(), True)
        entered, release = threading.Event(), threading.Event()
        def blocked(*_):
            entered.set(); release.wait(2); return output()
        try:
            with patch.object(self.service, '_call_model', side_effect=blocked) as model, ThreadPoolExecutor(2) as pool:
                first = pool.submit(self.service.get, package(), True, True)
                self.assertTrue(entered.wait(.5))
                second = pool.submit(self.service.get, package(), True, True)
                pending = self.service.calls(package())
                self.assertEqual(pending['status'], 'pending')
                self.assertTrue(pending['hasResult'])
                self.assertEqual(self.service.get(package())['status'], 'pending')
                release.set()
                results = [first.result(1), second.result(1)]
                self.assertNotEqual(results[0]['callId'], old['callId'])
                self.assertEqual(results[0]['callId'], results[1]['callId'])
                self.assertEqual(model.call_count, 1)
        finally:
            release.set()

    def test_timeout_is_persisted_and_late_response_cannot_mark_ready(self):
        release = threading.Event()
        def blocked(*_):
            release.wait(.5); return output()
        try:
            with patch.dict('os.environ', {'SONG_PHASE_TIMEOUT_SECONDS': '.04'}), patch.object(self.service, '_call_model', side_effect=blocked):
                with self.assertRaises(PhaseSummaryError): self.service.get(package(), True)
                report = self.service.calls(package())
                self.assertEqual(report['calls'][0]['errorCode'], 'phase_timeout')
                self.assertEqual(report['status'], 'error')
        finally:
            release.set()
        self.assertEqual(PhaseSummaryService(self.path).calls(package())['calls'][0]['status'], 'error')

    def test_preflight_failures_keep_unsent_prompt(self):
        cases = [({'SONG_PHASE_MAX_INPUT_CHARS': '10'}, 'input_too_large'),
                 ({'SONG_PHASE_LLM_API_KEY': '', 'SONG_EVIDENCE_LLM_API_KEY': '', 'DEEPSEEK_API_KEY': ''}, 'service_unavailable')]
        for env, code in cases:
            with patch.dict('os.environ', env), patch('phase_summary.EvidenceReviewService._key_from_env_file', return_value=''), \
                 patch('phase_summary.urlopen') as model:
                with self.assertRaises(PhaseSummaryError): self.service.get(package(), True, force=True)
                model.assert_not_called()
            call = self.service.calls(package())['calls'][0]
            self.assertEqual(call['errorCode'], code)
            self.assertFalse(call['requestSent'])
            self.assertEqual([m['role'] for m in call['messages']], ['system', 'user'])

    def test_legacy_cache_has_no_fabricated_trace(self):
        with patch.object(self.service, '_call_model', return_value=output()): self.service.get(package(), True)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('DELETE FROM PhaseModelCalls')
            db.commit()
        report = self.service.calls(package())
        self.assertTrue(report['hasResult'])
        self.assertEqual(report['status'], 'ready')
        self.assertFalse(report['traceAvailable'])
        self.assertEqual(report['calls'], [])
        self.assertEqual(report['cachedResult']['phases'], self.service.get(package())['phases'])
        self.assertNotIn('responseText', report['cachedResult'])
        self.assertIsNone(self.service.calls({**package(), 'fingerprint': 'new'})['cachedResult'])

    def test_new_service_marks_only_abandoned_pending_record(self):
        from phase_summary import PROMPT_VERSION
        call_id = self.service._start_call(package(), ('abc', PROMPT_VERSION, 'test-model'))
        restarted = PhaseSummaryService(self.path)
        call = restarted.calls(package())['calls'][0]
        self.assertEqual(call['id'], call_id)
        self.assertEqual(call['errorCode'], 'service_restarted')
        self.assertEqual(call['status'], 'error')

    def test_provider_error_body_and_credentials_are_not_exposed(self):
        error = HTTPError('https://api.deepseek.com/chat/completions', 401, 'denied', {}, BytesIO(b'secret-test-key echoed'))
        with patch('phase_summary.urlopen', side_effect=error):
            with self.assertRaises(PhaseSummaryError): self.service.get(package(), True)
        report = self.service.calls(package())
        self.assertEqual(report['calls'][0]['errorCode'], 'model_request_rejected')
        self.assertEqual(report['calls'][0]['responseText'], '')
        self.assertNotIn('secret-test-key', json.dumps(report))

    def test_old_fingerprint_history_distinguished_from_current_status(self):
        with patch.object(self.service, '_call_model', return_value=output()): self.service.get(package(), True)
        changed = copy.deepcopy(package()); changed['fingerprint'] = 'changed'
        report = self.service.calls(changed)
        self.assertEqual(report['status'], 'missing')
        self.assertTrue(report['calls'][0]['historical'])
        self.assertFalse(report['hasResult'])


if __name__ == '__main__':
    unittest.main()
