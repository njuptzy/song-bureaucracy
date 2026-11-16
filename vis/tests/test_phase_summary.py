import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import copy
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from phase_summary import PhaseSummaryService, PhaseSummaryError, validate_result, project_model_input, BATCH_PROMPT, validate_batch_result, build_model_batches


def package():
    return {'fingerprint': 'abc', 'root': {'entityIds': ['E1']}, 'scope': {},
            'entities': {'E1': {'id': 1, 'title': '甲寺', 'type': '机构'}},
            'records': {'T1': {'id': 1, 'event': '设置', 'quotation': '始置甲寺', 'citationIds': ['C1']},
                        'C1': {'citation': '某书', 'quotation': '始置甲寺'},
                        'D1': {'text': '完整辞典原文'}},
            'boundaries': [{'id': 'B1', 'moment': 970, 'uncertain': True, 'evidenceIds': ['T1']}],
            'windowBoundaries': [{'id': 'window-start', 'moment': 960}, {'id': 'window-end', 'moment': 980}]}


def output():
    return {'phases': [{'startBoundaryId': 'window-start', 'endBoundaryId': 'B1', 'title': '初期', 'summary': '初期记载', 'evidenceIds': ['T1']},
                       {'startBoundaryId': 'B1', 'endBoundaryId': 'window-end', 'title': '调整后', 'summary': '设置之后', 'evidenceIds': ['T1']}], 'limitations': []}


class PhaseSummaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'cache.db'
        self.service = PhaseSummaryService(self.path)

    def test_narrative_paragraphs_normalize_without_weakening_ids(self):
        value = output()
        value['limitations'] = '仅根据提供的材料。'
        value['phases'][0]['uncertainties'] = '纪年可能模糊。'
        result = validate_result(value, package())
        self.assertEqual(result['limitations'], ['仅根据提供的材料。'])
        self.assertIn('纪年可能模糊。', result['phases'][0]['uncertainties'])
        value['phases'][0]['evidenceIds'] = 'T1'
        with self.assertRaises(PhaseSummaryError):
            validate_result(value, package())

    def test_read_only_miss_persistence_and_version(self):
        with patch.object(self.service, '_call_model', return_value=output()) as call:
            self.assertEqual(self.service.get(package())['status'], 'missing')
            call.assert_not_called()
            result = self.service.get(package(), generate=True)
            self.assertTrue(result['phases'][0]['uncertainties'])
            self.assertTrue(PhaseSummaryService(self.path).get(package())['cached'])
            other = package(); other['fingerprint'] = 'new'
            self.assertEqual(self.service.get(other)['status'], 'missing')
            self.assertEqual(call.call_count, 1)

    def test_current_cache_rebases_transport_version_in_both_routes(self):
        original = package(); original['sourceVersion'] = 'old-file-version'
        with patch.object(self.service, '_call_model', return_value=output()) as call:
            generated = self.service.get(original, generate=True)
            current = copy.deepcopy(original); current['sourceVersion'] = 'new-file-version'
            result = self.service.get(current)
            self.assertTrue(result['cached'])
            self.assertEqual(result['sourceVersion'], 'new-file-version')
            self.assertEqual(result['generatedSourceVersion'], 'old-file-version')
            trace = self.service.calls(current)
            self.assertEqual(trace['cachedResult']['sourceVersion'], 'new-file-version')
            self.assertTrue(trace['hasResult'])
            self.assertEqual(call.call_count, 1)
            self.assertEqual(self.service._read((original['fingerprint'], generated['promptVersion'], generated['model']))['sourceVersion'], 'old-file-version')

    def test_legacy_recovery_requires_complete_identical_evidence(self):
        from phase_evidence import _hash, phase_evidence_fingerprint
        original = package(); original.pop('fingerprint')
        original['sourceVersion'] = 'old-file-version'
        original['fingerprint'] = _hash(original)
        with patch.object(self.service, '_call_model', return_value=output()) as call:
            generated = self.service.get(original, generate=True)
            current = copy.deepcopy(original); current['sourceVersion'] = 'new-file-version'
            current['fingerprint'] = phase_evidence_fingerprint(current)
            restarted = PhaseSummaryService(self.path)
            result = restarted.get(current)
            self.assertTrue(result['cached'])
            self.assertEqual(result['fingerprint'], current['fingerprint'])
            self.assertEqual(result['callId'], generated['callId'])
            trace = restarted.calls(current)
            self.assertEqual(trace['status'], 'ready')
            self.assertFalse(trace['calls'][0]['historical'])
            self.assertEqual(trace['cachedResult']['sourceVersion'], current['sourceVersion'])
            self.assertEqual(call.call_count, 1)
            current['records']['D1']['text'] = '原文已校订'
            current['fingerprint'] = phase_evidence_fingerprint(current)
            self.assertEqual(restarted.get(current)['status'], 'missing')
            self.assertTrue(restarted.calls(current)['calls'][0]['historical'])
            current = copy.deepcopy(original); current['root']['entityIds'] = ['E999']
            current['fingerprint'] = phase_evidence_fingerprint(current)
            self.assertEqual(restarted.get(current)['status'], 'missing')

    def test_concurrent_generation_coalesced(self):
        def call(*args):
            time.sleep(.05)
            return output()
        with patch.object(self.service, '_call_model', side_effect=call) as mocked:
            with ThreadPoolExecutor(4) as pool:
                results = list(pool.map(lambda _: self.service.get(package(), True), range(4)))
            self.assertEqual(mocked.call_count, 1)
            self.assertTrue(all(r['status'] == 'ready' for r in results))

    def test_long_display_title_preserves_full_text_and_evidence_checks(self):
        data = output()
        data['phases'][0]['title'] = '北宋前期宗正寺'
        self.assertEqual(validate_result(data, package())['phases'][0]['name'], '北宋前期宗正寺')
        data['phases'][0]['evidenceIds'] = ['fake']
        with self.assertRaises(PhaseSummaryError):
            validate_result(data, package())

    def test_bad_boundaries_evidence_and_lengths(self):
        for field, value in [('endBoundaryId', 'fake'), ('evidenceIds', ['fake']), ('title', '长'*31)]:
            data = output(); data['phases'][0][field] = value
            with self.assertRaises(PhaseSummaryError): validate_result(data, package())
        data = output(); data['phases'].pop()
        with self.assertRaises(PhaseSummaryError): validate_result(data, package())
        self.assertEqual(validate_result({'phases': [], 'limitations': ['证据不足']}, package())['phases'], [])

    def test_projection_retains_candidate_evidence_and_quotes(self):
        result = project_model_input(package())
        self.assertEqual(result['records']['T1']['quotation'], '始置甲寺')
        self.assertIn('C1', result['records'])
        self.assertNotIn('D1', result['records'])
        self.assertTrue(all(k in result['records'] for b in result['boundaries'] for k in b['evidenceIds']))
        self.assertIn('未提供完整辞典', result['inputDisclosure'])

    def test_projection_preserves_shared_office_affiliation(self):
        data = package()
        data['entities']['E2'] = {'id': 2, 'scopeRole': 'official', 'timepointIds': ['T2']}
        data['records']['T2'] = {'id': 2, 'entity_id': 2, 'quotation': '增一员'}
        data['records']['R2'] = {'id': 2, 'relationType': '编制隶属', 'target': 2, 'quotation': '甲寺置丞', 'citationIds': ['C1']}
        data['records']['T3'] = {'id': 3, 'event': '普通记载'}
        data['boundaries'][0]['evidenceIds'].append('T2')
        result = project_model_input(data)
        self.assertIn('R2', result['records'])
        self.assertNotIn('T3', result['records'])

    def test_oversize_never_calls_network(self):
        with patch.dict('os.environ', {'SONG_PHASE_MAX_INPUT_CHARS': '10'}), patch('phase_summary.urlopen') as request:
            with self.assertRaises(PhaseSummaryError) as caught: self.service.get(package(), True)
            self.assertEqual(caught.exception.code, 'input_too_large')
            request.assert_not_called()

    def test_large_package_uses_one_request_and_cache_uses_none(self):
        data = package()
        for i in range(400):
            key = f'Textra{i}'
            data['records'][key] = {'entity_id': 1, 'event': '增员', 'quotation': '增一员。' * 300, 'citationIds': []}
            data['boundaries'][0]['evidenceIds'].append(key)
        with patch.object(self.service, '_request_model', return_value=output()) as call:
            self.assertEqual(self.service.get(data, True)['status'], 'ready')
            self.assertEqual(call.call_count, 1)
            sent = json.loads(call.call_args.args[0])
            self.assertNotIn('batchInterpretations', sent)
            self.assertIn('providedEvidenceIds', sent)
            self.assertTrue(self.service.get(data, True)['cached'])
            self.assertEqual(call.call_count, 1)

    def test_batches_keep_candidates_with_citations_and_bound_local_ids(self):
        data = package()
        data['boundaries'] = []
        for i in range(18):
            tid, cid = f'T{i+10}', f'C{i+10}'
            data['records'][tid] = {'entity_id': 1, 'quotation': '事件原文', 'citationIds': [cid]}
            data['records'][cid] = {'quotation': '引用全文', 'citation': '原书'}
            data['boundaries'].append({'id': f'B{i+10}', 'moment': 960+i, 'evidenceIds': [tid]})
        projected = project_model_input(data)
        batches = build_model_batches(projected, 10000)
        self.assertGreater(len(batches), 1)
        self.assertTrue(batches[0]['boundaries'])
        for batch in batches:
            self.assertLessEqual(len(batch['boundaries']), 8)
            for boundary in batch['boundaries']:
                self.assertTrue(set(boundary['evidenceIds']) <= set(batch['records']))
                for tid in boundary['evidenceIds']:
                    for cid in batch['records'][tid].get('citationIds', []):
                        self.assertIn(cid, batch['records'])
        self.assertEqual({key for batch in batches for key in batch['records']}, set(projected['records']))

    def test_split_large_candidate_preserves_all_evidence_without_foreign_ids(self):
        data = package()
        for i in range(12):
            tid, cid = f'T{i+10}', f'C{i+10}'
            data['records'][tid] = {'quotation': '事件'*60, 'citationIds': [cid]}
            data['records'][cid] = {'quotation': '完整引用'*50}
            data['boundaries'][0]['evidenceIds'].append(tid)
        projected = project_model_input(data)
        batches = build_model_batches(projected, 3500)
        self.assertGreater(len(batches), 1)
        seen = set()
        for batch in batches:
            self.assertLessEqual(len(json.dumps(batch, ensure_ascii=False, separators=(',', ':'))), 3500)
            for boundary in batch['boundaries']:
                self.assertTrue(set(boundary['evidenceIds']) <= set(batch['records']))
                seen.update(boundary['evidenceIds'])
        self.assertEqual(seen, set(data['boundaries'][0]['evidenceIds']))

    def test_batch_coverage_is_server_owned_but_boundary_citations_are_strict(self):
        records = {'T1': {'quotation': '史料'}, 'C1': {'quotation': '引文'}}
        boundaries = [{'id': 'B1', 'evidenceIds': ['T1']}]
        value = {'summary': '批次解释', 'boundaryAssessments': [
            {'boundaryId': 'B1', 'summary': '依据', 'evidenceIds': ['T1'], 'uncertainties': []}]}
        result = validate_batch_result(value, records, boundaries)
        self.assertEqual(result['coveredEvidenceIds'], ['C1', 'T1'])
        value['boundaryAssessments'][0]['evidenceIds'] = ['T2']
        with self.assertRaises(PhaseSummaryError):
            validate_batch_result(value, records, boundaries)

    def test_invalid_output_is_not_retried_or_cached(self):
        invalid = output(); invalid['phases'][0]['summary'] = '密文' * 100
        with patch.object(self.service, '_request_model', side_effect=[invalid, output()]) as call:
            with self.assertRaises(PhaseSummaryError) as caught:
                self.service.get(package(), True)
            self.assertEqual(call.call_count, 1)
            self.assertIn('上限 160', str(caught.exception))
            self.assertNotIn('密文', str(caught.exception))
        self.assertEqual(self.service.get(package())['status'], 'missing')

    def test_existing_but_unsent_evidence_is_rejected(self):
        data = package(); data['records']['Tsecret'] = {'event': '不相关记载', 'quotation': '没有发送'}
        value = output(); value['phases'][0]['evidenceIds'] = ['Tsecret']
        with patch.object(self.service, '_request_model', return_value=value) as call:
            with self.assertRaises(PhaseSummaryError):
                self.service.get(data, True)
            self.assertEqual(call.call_count, 1)
        self.assertEqual(self.service.get(data)['status'], 'missing')

    def test_timeout_is_not_retried(self):
        with patch.object(self.service, '_request_model', side_effect=PhaseSummaryError('超时', code='phase_timeout')) as call:
            with self.assertRaises(PhaseSummaryError):
                self.service.get(package(), True)
            self.assertEqual(call.call_count, 1)

    def test_start_only_protocol_derives_continuous_ends_without_mutating_output(self):
        value = output()
        for phase in value['phases']:
            phase.pop('endBoundaryId')
        result = validate_result(value, package())
        self.assertEqual([(p['startBoundaryId'], p['endBoundaryId']) for p in result['phases']],
                         [('window-start', 'B1'), ('B1', 'window-end')])
        self.assertEqual([(p['from'], p['to']) for p in result['phases']], [(960, 970), (970, 980)])
        self.assertTrue(all('endBoundaryId' not in p for p in value['phases']))

    def test_start_only_rejects_unknown_reverse_duplicate_or_noninitial_start(self):
        for starts in [('window-start', 'fake'), ('B1', 'window-start'),
                       ('window-start', 'window-start'), ('window-start', 'window-end')]:
            value = output()
            for phase, start in zip(value['phases'], starts):
                phase.pop('endBoundaryId')
                phase['startBoundaryId'] = start
            with self.assertRaises(PhaseSummaryError): validate_result(value, package())
        value = output(); value['phases'][0].pop('endBoundaryId')
        with self.assertRaises(PhaseSummaryError): validate_result(value, package())

    def test_phase_cites_own_start_not_next_phase_start(self):
        data = package(); data['records']['T0'] = {'quotation': '早期记载'}
        value = output()
        for p in value['phases']: p.pop('endBoundaryId')
        value['phases'][0]['evidenceIds'] = ['T0']
        self.assertEqual(len(validate_result(value, data)['phases']), 2)
        value['phases'][1]['evidenceIds'] = ['T0']
        with self.assertRaises(PhaseSummaryError): validate_result(value, data)

    def test_existing_env_file_key_fallback(self):
        from unittest.mock import MagicMock
        response = MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(output())}}]}).encode()
        with patch.dict('os.environ', {}, clear=True), patch('phase_summary.EvidenceReviewService._key_from_env_file', return_value='mock-key') as key, patch('phase_summary.urlopen', return_value=response) as network:
            self.service._request_model('{}', 'deepseek-chat', 'JSON')
            key.assert_called_once()
            request = network.call_args.args[0]
            self.assertEqual(request.full_url, 'https://api.deepseek.com/chat/completions')
            self.assertEqual(request.get_header('Authorization'), 'Bearer mock-key')

    def test_pending_progress_and_hard_total_deadline(self):
        entered, release = threading.Event(), threading.Event()
        def blocked(*args):
            self.service._set_progress('batch', 2, 7)
            entered.set()
            release.wait(1)
            return output()
        try:
            with patch.dict('os.environ', {'SONG_PHASE_TIMEOUT_SECONDS': '.08'}), patch.object(self.service, '_call_model', side_effect=blocked):
                with ThreadPoolExecutor(1) as pool:
                    future = pool.submit(self.service.get, package(), True)
                    self.assertTrue(entered.wait(.5))
                    pending = self.service.get(package())
                    self.assertEqual(pending['status'], 'pending')
                    self.assertEqual(pending['progress'], {'stage': 'batch', 'completed': 2, 'total': 7})
                    with self.assertRaises(PhaseSummaryError) as caught: future.result(timeout=.5)
                    self.assertEqual(caught.exception.code, 'phase_timeout')
                    self.assertEqual(self.service.get(package())['status'], 'missing')
        finally:
            release.set()

    def test_queue_wait_bounded_and_flash_non_thinking(self):
        from unittest.mock import MagicMock
        response = MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(output())}}]}).encode()
        with patch.dict('os.environ', {'SONG_PHASE_LLM_API_KEY': 'mock'}), patch('phase_summary.urlopen', return_value=response) as network:
            self.service._request_model('{}', 'deepseek-flash', 'JSON')
            self.assertEqual(json.loads(network.call_args.args[0].data)['thinking'], {'type': 'disabled'})
            self.assertLessEqual(network.call_args.kwargs['timeout'], 90)
        slots = MagicMock(); slots.acquire.return_value = False
        with patch.dict('os.environ', {'SONG_PHASE_LLM_API_KEY': 'mock'}), patch('phase_summary._MODEL_SLOTS', slots), patch('phase_summary.urlopen') as network:
            with self.assertRaises(PhaseSummaryError) as caught: self.service._request_model('{}', 'deepseek-flash', 'JSON')
            self.assertEqual(caught.exception.code, 'queue_busy')
            self.assertLessEqual(slots.acquire.call_args.kwargs['timeout'], 30)
            slots.release.assert_not_called()
            network.assert_not_called()

    def test_certificate_error_is_specific(self):
        import ssl
        from urllib.error import URLError
        with patch.dict('os.environ', {'SONG_PHASE_LLM_API_KEY': 'mock'}), patch('phase_summary.urlopen', side_effect=URLError(ssl.SSLCertVerificationError('bad cert'))):
            with self.assertRaises(PhaseSummaryError) as caught:
                self.service._request_model('{}', 'deepseek-flash', 'JSON')
            self.assertEqual(caught.exception.code, 'tls_certificate_error')

    def test_invalid_model_output_not_cached(self):
        with patch.object(self.service, '_call_model', return_value={'phases': 'wrong'}):
            with self.assertRaises(PhaseSummaryError): self.service.get(package(), True)
        self.assertEqual(self.service.get(package())['status'], 'missing')


if __name__ == '__main__': unittest.main()
