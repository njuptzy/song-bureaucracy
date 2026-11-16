"""Read-only API contract tests: no real database, Node process or model calls."""
import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import json
import unittest
from unittest.mock import patch

import server
from institution_evolution import InstitutionEvolutionError


class PhaseEvidenceApiTests(unittest.TestCase):
    def bundle(self):
        return json.dumps({'data': {
            'meta': {'case': {'rootIds': [1], 'rootTitle': '甲寺', 'start': 960, 'end': 1082},
                     'rangeEndIsDisplayCutoff': True},
            'orgs': [{'id': 1, 'title': '甲寺', 'scopeRole': 'root', 'events': []}],
            'officialDetails': {'2': {'id': 2, 'title': '通用官职', 'timepoints': [
                {'id': 20, 'moment': 1000, 'time': '咸平三年', 'time_type': 'exact',
                 'event_type': 'staffing_change', 'quotation': '另一机构增员'}]}},
            'staff': [{'org': 1, 'official': 2, 'evidenceRelationIds': [8]}],
            'relationEvidence': {}, 'links': []},
            'entries': {'甲寺': [{'title': '甲寺', 'page': '一', 'text': '原书全文', 'own': True}]}
        }, ensure_ascii=False).encode()

    def test_returns_source_grounded_json_without_attributing_shared_official(self):
        with patch.object(server, '_database_fingerprint', return_value='source-v1'), \
             patch.object(server, 'get_institution_evolution_payload', return_value=self.bundle()) as get:
            result = json.loads(server.get_phase_evidence_payload(1))
        get.assert_called_once_with(1)
        self.assertEqual('source-v1', result['sourceVersion'])
        self.assertEqual(['E1'], result['root']['entityIds'])
        self.assertIn('T20', result['entities']['E2']['timepointIds'])
        self.assertEqual([], result['entities']['E1']['timepointIds'])
        self.assertIn('必须结合', result['entities']['E2']['scopeNote'])
        self.assertEqual(['official_scope_requires_staffing_evidence'], result['boundaries'][0]['applicability'])
        self.assertFalse(result['scope']['displayCutoff']['isAbolitionEvidence'])
        self.assertEqual(64, len(result['fingerprint']))
        self.assertEqual('原书全文', next(v['text'] for k, v in result['records'].items() if k.startswith('D')))

    def test_source_change_returns_retryable_409(self):
        with patch.object(server, '_database_fingerprint', side_effect=['v1', 'v2']), \
             patch.object(server, 'get_institution_evolution_payload', return_value=self.bundle()):
            with self.assertRaises(InstitutionEvolutionError) as raised:
                server.get_phase_evidence_payload(1)
        self.assertEqual(409, raised.exception.status)
        self.assertEqual('source_changed', raised.exception.code)
        self.assertTrue(raised.exception.retryable)

    def test_generation_error_keeps_status(self):
        error = InstitutionEvolutionError('没有机构', status=404, code='not_found')
        with patch.object(server, '_database_fingerprint', return_value='v1'), \
             patch.object(server, 'get_institution_evolution_payload', side_effect=error):
            with self.assertRaises(InstitutionEvolutionError) as raised:
                server.get_phase_evidence_payload(1)
        self.assertEqual(404, raised.exception.status)


if __name__ == '__main__':
    unittest.main()
