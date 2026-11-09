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


class CitationContextTests(unittest.TestCase):
    def test_separate_references(self):
        from source_linking.relevance import citation_context
        text = '监当局名。隶三司百官案(《宋会要·仪制》3之38)。掌收贮糖、蜂蜜、药物，以供禁军马匹食用。设监官三员(《宋会要·食货》52之13)。'
        self.assertEqual(citation_context(text, {'locator_raw':'《宋会要·食货》52之13'}), '掌收贮糖、蜂蜜、药物，以供禁军马匹食用。设监官三员')
        self.assertEqual(citation_context(text, {'locator_raw':'《宋会要·仪制》3之38'}), '隶三司百官案')
    def test_explicit_quote_and_missing_locator(self):
        from source_linking.relevance import citation_context
        self.assertEqual(citation_context('全文', {'quote_raw':'引句'}), '引句')
        self.assertEqual(citation_context('全文', {'locator_raw':'不存在'}), '')


class StructuredCitationContextTests(unittest.TestCase):
    def test_duty_keeps_both_sentences(self):
        from source_linking.relevance import citation_context
        text = '掌全国户口、税赋、簿籍。酒类专卖、百工制作、官服军服储备等事（《宋史·职官志》2）。'
        self.assertEqual(citation_context(text, {'locator_raw': '《宋史·职官志》2'}, '职掌'),
                         '掌全国户口、税赋、簿籍。酒类专卖、百工制作、官服军服储备等事')

    def test_numbered_item_remains_bounded(self):
        from source_linking.relevance import citation_context
        text = '①官额：设判官。②分案：初分十四案。后为八案（《宋史·职官志》2）。③吏人：百人。'
        self.assertEqual(citation_context(text, {'locator_raw': '《宋史·职官志》2'}, '编制'),
                         '分案：初分十四案。后为八案')

    def test_prior_reference_and_newline_still_bound_context(self):
        from source_linking.relevance import citation_context
        text = '掌甲事（《宋史》1）。掌乙事。兼掌丙事（《宋史》2）。'
        self.assertEqual(citation_context(text, {'locator_raw': '《宋史》2'}, '职掌'), '掌乙事。兼掌丙事')
        text = '掌甲事。\n掌乙事。兼掌丙事（《宋史》2）。'
        self.assertEqual(citation_context(text, {'locator_raw': '《宋史》2'}, '职掌'), '掌乙事。兼掌丙事')
