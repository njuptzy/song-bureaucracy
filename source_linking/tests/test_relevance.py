import unittest
from source_linking.relevance import tfidf_scores, add_relevance_scores

class RelevanceTests(unittest.TestCase):
    def test_cosine_and_script_normalization(self):
        scores = tfidf_scores('储藏冰块', ['儲藏冰塊', '官员任免', ''])
        self.assertAlmostEqual(scores[0], 1)
        self.assertEqual(scores[1:], [0, 0])
    def test_raw_offsets_and_selection_preserved(self):
        raw = '掌藏冰。负责官员任免。'
        c = {'raw': raw, 'related_spans': [{'start': 0, 'end': 4}]}
        result = add_relevance_scores([c], '储藏冰块（《宋史》卷一六六）')[0]
        self.assertEqual(result['raw'], raw)
        self.assertEqual(result['scored_excerpts'][0]['text'], raw[:4])
        self.assertEqual(len(result['scored_excerpts']), 1)
        self.assertGreater(result['paragraph_scores'][0]['score'], result['paragraph_scores'][1]['score'])
        self.assertNotIn('scored_excerpts', c)
