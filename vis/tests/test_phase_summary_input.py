import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import unittest
from phase_summary_input import build_summary_input, _lexical_excerpt


class SummaryInputTests(unittest.TestCase):
    def package(self):
        return {'root': {'entityIds': ['E1'], 'title': '甲寺'},
                'windowBoundaries': [{'id': 'window-start', 'moment': 960}, {'id': 'window-end', 'moment': 1100}],
                'entities': {'E1': {'title': '甲寺', 'scopeRole': 'root', 'timepointIds': ['T1']},
                             'E2': {'title': '主簿', 'scopeRole': 'official', 'timepointIds': ['T2']},
                             'E3': {'title': '乙寺', 'scopeRole': 'related', 'timepointIds': ['T3']}},
                'records': {'T1': {'event': '复置', 'event_type': 'restore', 'lifecycle_effect': 'activate', 'time': '元丰三年', 'quotation': '前有甲寺。元丰三年复置甲寺。后来迁署。'},
                            'T2': {'entity_id': 2, 'event': '主簿增员', 'event_type': 'staffing_change', 'time': '元丰三年', 'quotation': '主簿增至二员。'},
                            'T3': {'event': '乙寺改名', 'event_type': 'rename', 'time': '元丰三年', 'quotation': '乙寺改名丙寺。'}},
                'boundaries': [{'id': 'B1', 'moment': 1080, 'uncertain': True, 'evidenceIds': ['T1', 'T2', 'T3']}],
                'unplacedEvidenceIds': ['T9'], 'diagnostics': []}

    def test_all_candidates_and_roles_preserved(self):
        result = build_summary_input(self.package())
        self.assertEqual(result['boundaries'][0]['evidenceIds'], ['T1', 'T2', 'T3'])
        self.assertEqual(result['entities']['E2']['scopeRole'], 'official')
        self.assertEqual(result['entities']['E3']['scopeRole'], 'related')
        self.assertEqual(result['diagnostics']['unplacedEvidenceCount'], 1)
        self.assertEqual(len(result['boundaries']), 1)
        self.assertNotIn('T9', result['providedEvidenceIds'])

    def test_excerpts_are_contiguous_and_bounded(self):
        text = '旧有诸官。' + '甲' * 140 + '元丰改名。后来复置。'
        excerpt = _lexical_excerpt(text, '元丰改名')
        self.assertLessEqual(len(excerpt['text']), 100)
        self.assertEqual(text[excerpt['start']:excerpt['end']], excerpt['text'])
        self.assertTrue(excerpt['isExcerpt'])
        self.assertIn('元丰改名', excerpt['text'])

    def test_duplicate_variants_do_not_duplicate_event_and_missing_not_fabricated(self):
        p = self.package()
        record = p['records']['T1']
        p['records']['T1'] = {'representations': [record, dict(record)]}
        p['boundaries'][0]['evidenceIds'].append('T404')
        p['boundaries'].append({'id': 'B0', 'moment': None, 'evidenceIds': ['T9']})
        result = build_summary_input(p)
        self.assertEqual(len(result['boundaries'][0]['events']), 3)
        self.assertEqual(result['diagnostics']['missingCandidateRecordCount'], 1)
        self.assertNotIn('T404', result['providedEvidenceIds'])
        self.assertEqual(len(result['boundaries']), 1)

    def test_same_named_offices_keep_entity_identity(self):
        p = self.package()
        p['entities']['E4'] = {'title': '主簿', 'scopeRole': 'official', 'timepointIds': ['T4']}
        p['records']['T4'] = dict(p['records']['T2'], entity_id=4)
        p['boundaries'][0]['evidenceIds'].append('T4')
        result = build_summary_input(p)
        self.assertEqual(len(result['boundaries'][0]['events']), 4)
        self.assertIn('E4', result['entities'])


if __name__ == '__main__':
    unittest.main()
