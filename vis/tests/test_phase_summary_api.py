"""Phase route contracts; no real model, cache or historical database access."""
import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

import server
from institution_evolution import InstitutionEvolutionError
from phase_summary import PhaseSummaryError


class PhaseSummaryApiTests(unittest.TestCase):
    def test_cached_and_generated_requests_keep_entity_and_version(self):
        package = {'sourceVersion': 'v1', 'fingerprint': 'evidence-v1'}
        with patch.object(server, '_phase_summary_services', {}), \
             patch.object(server, 'ENTRIES_DB', Path('/unused/entries.db')), \
             patch.object(server, 'get_phase_evidence_payload', return_value=json.dumps(package).encode()) as evidence, \
             patch.object(server, '_database_fingerprint', return_value='v1'), \
             patch.object(server, 'PhaseSummaryService') as factory:
            factory.return_value.get.return_value = {'status': 'ready', 'phases': []}
            for generate in (False, True):
                result = server.get_phase_summary_payload(847, generate=generate)
                self.assertEqual(847, result['rootEntityId'])
                self.assertEqual('v1', result['sourceVersion'])
                factory.return_value.get.assert_called_with(package, generate=generate, force=False)
            factory.assert_called_once_with(Path('/unused/entries.phase-summaries.db'))
            self.assertEqual(2, evidence.call_count)

    def test_source_changed_during_summary_is_retryable_409(self):
        with patch.object(server, '_phase_summary_services', {}), \
             patch.object(server, 'get_phase_evidence_payload', return_value=b'{"sourceVersion":"old"}'), \
             patch.object(server, '_database_fingerprint', return_value='new'), \
             patch.object(server, 'PhaseSummaryService') as factory:
            factory.return_value.get.return_value = {'status': 'ready', 'phases': []}
            with self.assertRaises(InstitutionEvolutionError) as raised:
                server.get_phase_summary_payload(847, generate=True)
        self.assertEqual((409, 'source_changed', True),
                         (raised.exception.status, raised.exception.code, raised.exception.retryable))

    def handler(self, headers=None):
        handler = server.Handler.__new__(server.Handler)
        handler.path = '/api/institution-evolution/847/phases'
        handler.headers = headers or {'Host': '127.0.0.1:8150'}
        handler._send_json = Mock()
        return handler

    def test_get_reads_and_post_generates(self):
        with patch.object(server, 'get_phase_summary_payload', return_value={'status': 'missing'}) as get:
            handler = self.handler()
            handler.do_GET()
            get.assert_called_once_with(847)
            handler._send_json.assert_called_once_with(200, {'status': 'missing'})
            get.reset_mock()
            handler = self.handler()
            handler.do_POST()
            get.assert_called_once_with(847, generate=True, force=False)

    def test_calls_route_is_read_only(self):
        with patch.object(server, 'get_phase_summary_payload', return_value={'status': 'missing', 'calls': []}) as get:
            handler = self.handler()
            handler.path += '/calls'
            handler.do_GET()
            get.assert_called_once_with(847, calls=True)
            handler._send_json.assert_called_once_with(200, {'status': 'missing', 'calls': []})

    def test_force_retry_and_body_validation(self):
        with patch.object(server, 'get_phase_summary_payload', return_value={'status': 'ready'}) as get:
            handler = self.handler()
            handler._read_json = Mock(return_value={'force': True})
            handler.do_POST()
            get.assert_called_once_with(847, generate=True, force=True)
            get.reset_mock()
            handler = self.handler()
            handler._read_json = Mock(return_value={'force': 'true'})
            handler.do_POST()
            self.assertEqual(400, handler._send_json.call_args.args[0])
            get.assert_not_called()

    def test_calls_payload_never_invokes_generate(self):
        package = {'sourceVersion': 'v1', 'fingerprint': 'evidence-v1'}
        with patch.object(server, '_phase_summary_services', {}), \
             patch.object(server, 'get_phase_evidence_payload', return_value=json.dumps(package).encode()), \
             patch.object(server, '_database_fingerprint', return_value='v1'), \
             patch.object(server, 'PhaseSummaryService') as factory:
            factory.return_value.calls.return_value = {'status': 'missing', 'calls': []}
            result = server.get_phase_summary_payload(847, calls=True)
            self.assertEqual(result['rootEntityId'], 847)
            factory.return_value.calls.assert_called_once_with(package)
            factory.return_value.get.assert_not_called()

    def test_cross_site_generation_rejected_before_service(self):
        with patch.object(server, 'get_phase_summary_payload') as get:
            for headers in ({'Host': '127.0.0.1:8150', 'Origin': 'https://other.example'},
                            {'Host': '127.0.0.1:8150', 'Sec-Fetch-Site': 'cross-site'}):
                handler = self.handler(headers)
                handler.do_POST()
                self.assertEqual(403, handler._send_json.call_args.args[0])
            get.assert_not_called()

    def test_model_error_status_preserved(self):
        with patch.object(server, 'get_phase_summary_payload', side_effect=PhaseSummaryError(
                '输入过大', status=413, code='input_too_large', retryable=False)):
            for method in ('do_GET', 'do_POST'):
                handler = self.handler()
                getattr(handler, method)()
                handler._send_json.assert_called_once_with(413, {
                    'error': '输入过大', 'code': 'input_too_large', 'retryable': False})


if __name__ == '__main__':
    unittest.main()
