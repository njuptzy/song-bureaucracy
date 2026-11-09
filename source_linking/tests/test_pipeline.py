from contextlib import closing
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from source_linking.store import create,connect,put_meta,digest,checkpoint
from source_linking.corpus import grams,import_corpus
from source_linking.alignment import normalize
from source_linking.retrieval import Retriever,rrf
from source_linking.report import highlight,write_report

class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'side.db';self.c=create(self.path)
        put_meta(self.c,'coverage',{'songshi':[161,162],'huiyao':[1]})
    def tearDown(self):
        self.c.close();self.tmp.cleanup()
    def add(self,raw,chapter=161,book='songshi'):
        doc=digest(raw+str(chapter))
        self.c.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)',(doc,book,chapter,'test','https://example.org',None,'test',raw,digest(raw)))
        norm,_=normalize(raw)
        pid=self.c.execute('INSERT INTO passages(document_id,start,end,raw,normalized) VALUES (?,?,?,?,?)',(doc,0,len(raw),raw,norm)).lastrowid
        self.c.execute('INSERT INTO passage_fts(rowid,grams) VALUES (?,?)',(pid,' '.join(grams(norm))))
    def citation(self,quote,chapter=161,book='songshi'):
        return {'quote_raw':quote,'chapter':chapter,'book':book,'locator_scope':'chapter','warnings':[]}
    def test_exact_evidence_and_sidecar_identity(self):
        quote='宰相之職佐天子總百官平庶政事無不統宋承唐制'
        self.add('序文。'+quote+'。后文')
        result=Retriever(self.c).match(self.citation(quote))
        self.assertEqual(result['status'],'auto_matched')
        best=result['candidates'][0];span=best['document_spans'][0]
        raw=self.c.execute('SELECT raw FROM documents WHERE id=?',(best['document_id'],)).fetchone()[0]
        self.assertEqual(raw[span['start']:span['end']],quote)
        self.c.commit();checkpoint(self.c,self.path)
        with closing(connect(str(self.path)+'.latest-rollback.db',readonly=True)) as b:
            self.assertEqual(b.execute('SELECT count(*) FROM documents').fetchone()[0],1)
        with self.assertRaises(FileExistsError):create(self.path)
        wrong=Path(self.tmp.name)/'formal.db';sqlite3.connect(wrong).close()
        with self.assertRaises(ValueError):connect(wrong)
    def test_repeated_phrase_not_auto_confirmed(self):
        quote='宰相之職佐天子總百官平庶政事無不統宋承唐制'
        self.add(quote+'余文'+quote)
        result=Retriever(self.c).match(self.citation(quote))
        self.assertNotEqual(result['status'],'auto_matched')
        self.assertIn('repeated_phrase_requires_review',result['warnings'])
    def test_missing_and_no_quote_are_not_not_found(self):
        r=Retriever(self.c)
        self.assertEqual(r.match(self.citation('文字',55,'huiyao'))['status'],'corpus_missing')
        self.assertEqual(r.match(self.citation(None))['status'],'locator_only')
    def test_cross_chapter_match_is_not_auto(self):
        quote='宰相之職佐天子總百官平庶政事無不統宋承唐制'
        self.add(quote,162)
        r=Retriever(self.c).match(self.citation(quote))
        self.assertEqual(r['candidates'][0]['chapter'],162)
        self.assertFalse(r['candidates'][0]['chapter_match'])
        self.assertNotEqual(r['status'],'auto_matched')
    def test_rrf_and_escaped_report(self):
        self.assertEqual(rrf([[1,2],[2,3]])[0],2)
        self.assertEqual(highlight('<script>文</script>',[{'start':8,'end':9}]),'&lt;script&gt;<mark>文</mark>&lt;/script&gt;')
    def test_report_refuses_non_html_and_existing_file(self):
        with self.assertRaises(ValueError):write_report(self.c,1,self.path)
        existing=Path(self.tmp.name)/'existing.html';existing.write_text('keep')
        with self.assertRaises(FileExistsError):write_report(self.c,1,existing)
        self.assertEqual(existing.read_text(),'keep')
    def test_full_chapter_duplicate_outside_retrieval_window_blocks_auto(self):
        quote='宰相之職佐天子總百官平庶政事無不統宋承唐制'
        self.add(quote)
        # Index deliberately exposes only first occurrence, mimicking retrieval truncation.
        self.c.execute("UPDATE documents SET raw=raw || ?", ("\n"*1300 + quote,))
        r=Retriever(self.c).match(self.citation(quote))
        self.assertEqual(r['exact_occurrences_in_chapter'],2)
        self.assertNotEqual(r['status'],'auto_matched')
    def test_import_preserves_inline_text_and_source_hash(self):
        root=Path(self.tmp.name)/'source';(root/'来源记录').mkdir(parents=True);(root/'宋会要来源记录').mkdir()
        (root/'来源记录'/'one.json').write_text(json.dumps({'title':'宋史/卷161','source':'https://example.org','revid':1,'html':'<h2>序</h2><p>宰相<span>之職</span>。</p>'}))
        (root/'宋会要来源记录'/'one.json').write_text(json.dumps({'title':'职官一','url':'https://example.org','paragraphs':['三公','太師。']}))
        import_corpus(self.c,root)
        row=self.c.execute("SELECT raw,sha256 FROM documents WHERE book='songshi'").fetchone()
        self.assertEqual(row['raw'],'序\n\n宰相之職。');self.assertEqual(row['sha256'],digest(row['raw']))

if __name__=='__main__':unittest.main()
