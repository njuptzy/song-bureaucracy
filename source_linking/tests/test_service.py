import json
import tempfile
import unittest
from pathlib import Path
from source_linking.store import create
from source_linking.service import lookup

class ServiceTests(unittest.TestCase):
    def test_disabled(self):
        self.assertFalse(lookup(None,'x')['enabled'])
    def test_completed_run_and_quote_scope(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'links.db'
            conn=create(path)
            for number,quote in [(1,'甲乙丙丁'),(2,'不相关原文')]:
                payload={'book':'songshi','locator_raw':'《宋史》卷一六一','quote_raw':quote}
                conn.execute('INSERT INTO citations VALUES (?,?,?,?,?,?)',(str(number),number,'词条','origin','x',json.dumps(payload)))
            conn.execute("INSERT INTO runs(id,config,summary) VALUES (1,'{}','{}')")
            conn.execute("INSERT INTO runs(id,config) VALUES (2,'{}')")
            for number in (1,2):
                conn.execute('INSERT INTO results VALUES (?,?,?,?)',(1,str(number),'needs_review',json.dumps({'candidates':[]})))
            conn.commit();conn.close()
            before=path.read_bytes()
            result=lookup(path,'甲乙丙丁（《宋史》卷一六一）','songshi','《宋史》卷一六一')
            self.assertEqual([r['id'] for r in result['items']],['1'])
            self.assertEqual(result['run_id'],1)
            self.assertEqual(path.read_bytes(),before)
            self.assertEqual(lookup(path,'《宋史》卷一六一','songshi')['items'],[])
    def test_reject_oversized_query(self):
        with self.assertRaises(ValueError): lookup(None,'x'*30001)

    def test_locator_browse_prefers_heading_and_keeps_original(self):
        from source_linking.service import locator_passages
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'links.db';conn=create(path)
            raw='他处提及药蜜库。'+('甲'*1500)+'\n\n药蜜库\n\n掌收贮糖蜜，以三人监。'
            conn.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)',('doc','huiyao_shihuo',52,'食货五十二','https://example.org',None,'网络录入',raw,'hash'))
            result=locator_passages(conn,{'book':'huiyao_shihuo','chapter':52},'药蜜库')
            self.assertIn('掌收贮糖蜜，以三人监。',result[0]['raw'])
            self.assertTrue(result[0]['raw'].startswith('药蜜库\n'))
            self.assertNotIn('甲',result[0]['raw'])
            self.assertEqual(result[0]['alignment']['spans'],[])
            self.assertTrue(result[0]['locator_browse'])
            self.assertTrue(result[0]['topic_found'])
            self.assertEqual(locator_passages(conn,{'book':'huiyao_yizhi','chapter':52},'药蜜库'),[])
            conn.close()

    def test_topic_highlight_preserves_editorial_text_and_traditional_characters(self):
        from source_linking.service import locator_passages
        with tempfile.TemporaryDirectory() as temp:
            conn=create(Path(temp)/'links.db')
            raw='百官案轄藥(密)[蜜]庫；另有藥蜜庫。'
            conn.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)',('doc','huiyao_yizhi',3,'仪制三','https://example.org',None,'网络录入',raw,'hash'))
            candidate=locator_passages(conn,{'book':'huiyao_yizhi','chapter':3},'药蜜库')[0]
            self.assertEqual(candidate['raw'],raw)
            self.assertEqual([raw[s['start']:s['end']] for s in candidate['topic_spans']],['藥(密)[蜜]庫','藥蜜庫'])
            self.assertEqual(candidate['alignment']['spans'],[])
            missing=locator_passages(conn,{'book':'huiyao_yizhi','chapter':3},'不存在的词条')[0]
            self.assertFalse(missing['topic_found'])
            self.assertEqual(missing['topic_spans'],[])
            conn.close()

    def test_heading_excerpt_stops_before_next_entry(self):
        from source_linking.service import locator_passages
        with tempfile.TemporaryDirectory() as temp:
            conn=create(Path(temp)/'links.db')
            raw='文书库旧事。\n\n食货 宋会要辑稿 食货五二 药蜜库\n\n药蜜库\n\n【宋会要】\n\n在宣义坊，掌糖、蜜、药物供马，以京朝官、二班三人监管。\n\n诏药蜜库支诸班军啖马药。\n\n食货 宋会要辑稿 食货五二 元丰库\n\n元丰库\n别库事务。'
            conn.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)',('doc','huiyao_shihuo',52,'食货五十二','https://example.org',None,'网络录入',raw,'hash'))
            c=locator_passages(conn,{'book':'huiyao_shihuo','chapter':52},'药蜜库')[0]
            self.assertTrue(c['raw'].startswith('药蜜库\n'))
            self.assertIn('掌糖、蜜、药物供马',c['raw'])
            self.assertIn('诸班军啖马药',c['raw'])
            self.assertNotIn('文书库',c['raw'])
            self.assertNotIn('元丰库',c['raw'])
            self.assertEqual(raw[c['passage_start']:c['passage_start']+len(c['raw'])],c['raw'])
            conn.close()


class RelatedSentenceTests(unittest.TestCase):
    context = '监当局名。隶三司百官案(《宋会要·仪制》3之38)。掌收贮糖、蜂蜜、药物，以供禁军马匹食用。设监官三员(《宋会要·食货》52之13)。'

    def selected(self, raw, context=None):
        from source_linking.service import related_sentence_spans
        spans = related_sentence_spans(raw, context or self.context, '药蜜库')
        return [raw[s['start']:s['end']] for s in spans]

    def test_loose_paraphrases_and_editorial_note_keep_original_text(self):
        first = '在宣義坊，掌糖、蜜、藥物供馬，以京朝官、二班三人監管二班三人：疑當作「三班二人」。'
        second = '真宗景德四年八月，詔藥蜜庫支諸班軍啖馬藥，每馬上槽時，將樣逐月一次上殿進呈訖散。'
        unrelated = '自今藥蜜庫只差京、朝官各一員監掌，其監官、專、副，一年一替。'
        raw = '藥蜜庫\n\n' + first + '\n' + second + '\n' + unrelated
        self.assertEqual(self.selected(raw), [first, second])

    def test_long_enumeration_only_related_clause(self):
        clause = '百官案轄藥(密)[蜜]庫；'
        raw = ('其他庫務不在此列，' * 30) + clause + ('別庫另有職掌，' * 30)
        self.assertEqual(self.selected(raw), [clause])

    def test_title_dates_counts_or_book_reference_are_not_evidence(self):
        self.assertEqual(self.selected('药蜜库。三年五月，设官三人。宋会要辑稿仪制三。'), [])
        self.assertEqual(self.selected('药蜜库掌库务。', '药蜜库（《宋会要·食货》52之13）。'), [])

    def test_lookup_passes_dictionary_context_and_keeps_alignment_separate(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'links.db'
            conn = create(path)
            citation = {'book': 'huiyao_shihuo', 'chapter': 52, 'locator_raw': '《宋会要·食货》52之13', 'quote_raw': ''}
            conn.execute('INSERT INTO citations VALUES (?,?,?,?,?,?)', ('1', 1, '药蜜库', 'origin', self.context, json.dumps(citation)))
            raw = '药蜜库\n在宣义坊，掌糖、蜜、药物供马，以京朝官、二班三人监管。'
            conn.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)', ('doc', 'huiyao_shihuo', 52, '食货五十二', 'https://example.org', None, '网络录入', raw, 'hash'))
            conn.execute("INSERT INTO runs(id,config,summary) VALUES (1,'{}','{}')")
            conn.execute('INSERT INTO results VALUES (?,?,?,?)', (1, '1', 'locator_only', json.dumps({'candidates': []})))
            conn.commit()
            conn.close()
            candidate = lookup(path, self.context, 'huiyao', citation['locator_raw'])['items'][0]['candidates'][0]
            self.assertEqual(candidate['alignment']['spans'], [])
            self.assertEqual(len(candidate['related_spans']), 1)
            span = candidate['related_spans'][0]
            self.assertIn('掌糖、蜜、药物供马', candidate['raw'][span['start']:span['end']])


class VerifiedReadingTests(unittest.TestCase):
    def test_verified_sentence_and_offsets(self):
        from source_linking.service import verified_reading
        raw = '药蜜库\n在宣义坊，掌糖、蜜、药物供马，以京朝官、二班三人监管二班三人：疑当作「三班二人」。。\n诏药蜜库支诸班军啖马药。'
        c = {'book': 'huiyao_shihuo', 'chapter': 52, 'raw': raw, 'alignment': {'spans': [{'start': 40, 'end': 70}]}}
        updated = verified_reading(c, '收贮糖、蜂蜜、药物，以供禁军马匹食用。设监官三员。', '药蜜库')
        self.assertNotIn('疑当作', updated['raw'])
        self.assertIn('以京朝官二班三人监管。', updated['raw'])
        self.assertEqual(updated['original_raw'], raw)
        self.assertEqual(c['raw'], raw)
        for span in updated['topic_spans']:
            self.assertEqual(updated['raw'][span['start']:span['end']], '药蜜库')
        self.assertTrue(updated['related_spans'])
        self.assertEqual(verified_reading({**c, 'chapter': 51}, '', ''), {**c, 'chapter': 51})
