import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import copy
import unittest
from phase_evidence import build_phase_evidence_package, phase_evidence_fingerprint


class PhaseEvidenceTests(unittest.TestCase):
    def fixture(self):
        citation = {'id': 9, 'quotation': '完整引文', 'citation': '辞典第1页', 'conflict_flag': 0}
        return {
            'meta': {'case': {'rootIds': [1], 'rootTitle': '机构', 'start': 960, 'end': 1082}, 'rangeEndIsDisplayCutoff': True},
            'orgs': [{'id': 1, 'title': '机构', 'scopeRole': 'root', 'events': [
                {'id': 1, 'moment': 960, 'time': '宋前期', 'type': 'establish', 'quotation': '原文',
                 'sourceTime': {'time_type': 'bounded', 'raw_time': '宋前期'}, 'citations': [citation], 'quotes': [citation]},
                {'id': 2, 'moment': 970, 'type': 'record', 'quotation': '记载'}],
                'undatedEvents': [{'id': 3, 'type': 'rename', 'quotation': '更名', 'sourceTime': {'time_type': 'undated'}}]}],
            'links': [], 'relationEvidence': {}, 'officialDetails': {}}

    def test_bounded_record_citations_cutoff(self):
        r = build_phase_evidence_package(self.fixture(), {'机构': [{'title': '机构', 'text': '全部原文', 'own': True}]})
        self.assertEqual([960], [b['moment'] for b in r['boundaries']])
        self.assertTrue(r['boundaries'][0]['uncertain'])
        self.assertEqual(['bounded'], r['boundaries'][0]['timeTypes'])
        self.assertEqual(['C9'], r['records']['T1']['citationIds'])
        self.assertEqual('完整引文', r['records']['C9']['quotation'])
        self.assertIn('T3', r['unplacedEvidenceIds'])
        self.assertFalse(r['scope']['displayCutoff']['isAbolitionEvidence'])
        self.assertEqual('全部原文', next(v['text'] for k, v in r['records'].items() if k.startswith('D')))

    def test_fingerprint(self):
        d = self.fixture()
        first = build_phase_evidence_package(d, {})
        d['meta']['generatedAt'] = 'tomorrow'
        d['orgs'][0]['generated_at'] = 'later'
        self.assertEqual(first['fingerprint'], build_phase_evidence_package(d, {})['fingerprint'])
        d['orgs'][0]['events'][0]['quotation'] = '修订'
        self.assertNotEqual(first['fingerprint'], build_phase_evidence_package(d, {})['fingerprint'])

    def test_global_file_version_does_not_invalidate_local_evidence(self):
        data = self.fixture()
        data['meta']['semantics'] = {'sourceEvidenceSha256': 'local-evidence'}
        before = build_phase_evidence_package(data, {}, source_version='db-file-before')
        after = build_phase_evidence_package(data, {}, source_version='db-file-after')
        self.assertEqual(before['fingerprint'], after['fingerprint'])
        self.assertEqual(after['sourceVersion'], 'db-file-after')
        self.assertEqual(after['sourceEvidenceSha256'], 'local-evidence')
        self.assertEqual(phase_evidence_fingerprint(after), after['fingerprint'])
        after['fingerprint'] = 'untrusted-derived-value'
        self.assertEqual(phase_evidence_fingerprint(after), before['fingerprint'])

    def test_local_material_changes_invalidate_fingerprint(self):
        package = build_phase_evidence_package(self.fixture(), {
            '机构': [{'title': '机构', 'text': '全部原文', 'own': True}]})
        mutations = [
            lambda value: value['records']['T1'].update(quotation='新的引文'),
            lambda value: value['boundaries'][0].update(moment=961),
            lambda value: value['entities']['E1'].update(title='机构新名'),
            lambda value: value['records'][next(k for k in value['records'] if k.startswith('D'))].update(text='修订全文'),
            lambda value: value['windowBoundaries'][1].update(moment=1083),
            lambda value: value['staffing'].append({'id': 9, 'quota': 2}),
            lambda value: value.update(sourceEvidenceSha256='changed-local-evidence'),
        ]
        for index, mutate in enumerate(mutations):
            with self.subTest(field=index):
                changed = copy.deepcopy(package)
                mutate(changed)
                self.assertNotEqual(phase_evidence_fingerprint(changed), package['fingerprint'])

    def test_multiple_branches(self):
        d = self.fixture()
        for i in (11, 12):
            d['relationEvidence'][f'R{i}'] = {'id': i, 'source': 1, 'target': i, 'quotation': '分出'}
            d['links'].append({'id': i, 'evidenceKey': f'R{i}', 'semanticKind': 'split', 'moment': 980,
                              'sourceTime': {'time_type': 'exact'}, 'source': 1, 'target': i})
        r = build_phase_evidence_package(d, {})
        self.assertEqual(['R11', 'R12'], r['boundaries'][1]['evidenceIds'])
        self.assertIn('R11', r['records'])
        self.assertIn('R12', r['records'])

    def test_official_scope_and_attributes(self):
        d = self.fixture()
        d['officialDetails']['2'] = {'id': 2, 'title': '官', 'timepoints': [
            {'id': 22, 'moment': 990, 'event_type': 'staffing_change', 'time_type': 'exact',
             'attr_grade': '正五品', 'quotation': '原额'}]}
        r = build_phase_evidence_package(d, {})
        self.assertEqual('正五品', r['records']['T22']['attr_grade'])
        self.assertIn('official_scope_requires_staffing_evidence', r['boundaries'][1]['applicability'])

    def test_dictionary_dedup_and_conflict(self):
        d = self.fixture()
        d['orgs'][0]['events'][1]['citations'] = [{'id': 9, 'quotation': '冲突', 'conflict_flag': 1}]
        doc = {'title': '机构', 'text': '全文', 'own': True}
        r = build_phase_evidence_package(d, {'机构': [doc], '别名': [{**doc, 'own': False}]})
        self.assertEqual(1, sum(k.startswith('D') for k in r['records']))
        self.assertEqual(2, len(r['records']['C9']['representations']))
        self.assertIn('source_conflict', [x['code'] for x in r['diagnostics']])


if __name__ == '__main__':
    unittest.main()
