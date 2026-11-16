"""Recovery tests use temporary SQLite files and a local fake provider only."""
import json
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from supplement import GROUPS, failure_kind, init_store, make_request, plan_entry  # noqa: E402


class SupplementResilienceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.entries=self.root/'entries.db';self.dictionary=self.root/'dictionary.db'
        with sqlite3.connect(self.entries) as c:
            self.addCleanup(c.close)
            c.execute('CREATE TABLE Entities(id INTEGER PRIMARY KEY,title TEXT,type TEXT)')
        with sqlite3.connect(self.dictionary) as c:
            self.addCleanup(c.close)
            c.execute('CREATE TABLE chapter1t12(id INTEGER PRIMARY KEY,title TEXT,text TEXT,fields TEXT)')
            c.executemany('INSERT INTO chapter1t12 VALUES(?,?,?,?)',
                          [(i,'机构'+str(i),'机构名。','{}') for i in range(1,13)])
        self.output=self.root/'candidates.db';self.helper=self.root/'fake_helper.py'
        self.helper.write_text('''import json,time,threading
from pathlib import Path
ROOT=Path(__file__).parent
DEFAULT_URL='unused'
LOCK=threading.Lock()
COUNT=0
def read_env_key(name):return 'test-secret'
def call_model(messages,**kwargs):
    global COUNT
    with LOCK:
        COUNT+=1;n=COUNT
        entry=json.loads(messages[-1]['content'])['main_entry_id']
        with (ROOT/'calls').open('a') as f:f.write(json.dumps({'n':n,'entry':entry})+'\\n')
    config=json.loads((ROOT/'mode').read_text())
    time.sleep(config.get('delay',0.01))
    if n<=config.get('fail_first',0) or config.get('always_fail'):
        raise RuntimeError('模型调用失败：HTTP Error 502: Bad Gateway')
    if config.get('bad_first') and n==1:return 'invalid JSON'
    if config.get('unknown'):raise RuntimeError('unclassified business failure')
    return '{"items":[],"unresolved":[]}'
''')
        self.set_mode({})

    def set_mode(self,mode):
        (self.root/'mode').write_text(json.dumps(mode))

    def command(self,limit=3,workers=1,threshold=2,pause=.05,max_pause=.2):
        return [sys.executable,str(TOOLS_DIR/'supplement.py'),
                '--entries-db',str(self.entries),'--dictionary-db',str(self.dictionary),
                '--output',str(self.output),'--llm-helper',str(self.helper),
                '--limit',str(limit),'--workers',str(workers),'--attempts','1',
                '--failure-threshold',str(threshold),'--initial-pause',str(pause),
                '--max-pause',str(max_pause)]

    def run_batch(self,**kwargs):
        result=subprocess.run(self.command(**kwargs),capture_output=True,text=True,timeout=15)
        self.assertEqual(result.returncode,0,result.stderr+result.stdout)
        return result

    def progress(self):
        return json.loads(Path(str(self.output)+'.progress.json').read_text())

    def calls(self):
        p=self.root/'calls'
        return [json.loads(line) for line in p.read_text().splitlines()] if p.exists() else []

    def test_error_classification(self):
        for error in ['HTTP Error 502: Bad Gateway','HTTP Error 524','HTTP Error 429',
                      'provider timeout','connection reset','模型调用失败：HTTP Error 503']:
            self.assertEqual(failure_kind(error),'transport')
        for error in ['response_json_error: invalid','schema_section_error: invalid',
                      'Expecting value: line 1 column 1 (char 0)']:
            self.assertEqual(failure_kind(error),'response')
        for error in [None,'unknown failure']:
            self.assertEqual(failure_kind(error),'unknown')

    def test_restart_transport_and_unknown_failures_keep_combined_request(self):
        b={'main_entry_id':1,'sources':[{'id':1,'title':'机构','text':'机构名。','fields':{}}],
           'existing_entities':[]}
        store=init_store(self.output);self.addCleanup(store.close)
        initial,_=plan_entry(b,GROUPS,'model',store);_,group,key=initial[0]
        for error in ['HTTP Error 502: Bad Gateway','HTTP Error 524','HTTP Error 429',
                      'timed out','unknown failure',None]:
            store.execute('INSERT OR REPLACE INTO Requests(request_hash,status,error) VALUES(?,?,?)',
                          (key,'failed',error));store.commit()
            jobs,cached=plan_entry(b,GROUPS,'model',store)
            self.assertEqual(cached,0);self.assertEqual(len(jobs),1)
            self.assertEqual(jobs[0][1],group);self.assertEqual(jobs[0][2],key)

    def test_502_pauses_then_recovers_without_fanout_or_duplicate_success(self):
        self.set_mode({'fail_first':2})
        self.run_batch(limit=5,workers=1,threshold=2)
        p=self.progress()
        self.assertEqual(p['state'],'completed');self.assertEqual(p['succeeded'],5)
        self.assertEqual(p['failed_attempts'],2);self.assertEqual(p['finished'],7)
        self.assertEqual(p['pending'],0);self.assertEqual(p['scheduled'],5)
        self.assertEqual(len(self.calls()),7)
        with sqlite3.connect(self.output) as c:
            self.addCleanup(c.close)
            rows=c.execute('SELECT task_group,status FROM Requests').fetchall()
            self.assertEqual(len(rows),5)
            self.assertTrue(all(g.startswith('combined|') and s=='completed' for g,s in rows))
        before=len(self.calls());self.run_batch(limit=5)
        self.assertEqual(len(self.calls()),before)
        self.assertEqual(self.progress()['cached_groups'],25)

    def test_single_transient_failure_below_threshold_is_not_lost_at_queue_end(self):
        self.set_mode({'fail_first':1})
        self.run_batch(limit=1,threshold=5)
        self.assertEqual(self.progress()['succeeded'],1)
        self.assertEqual(self.progress()['failed_attempts'],1)
        self.assertEqual(len(self.calls()),2)

    def test_format_failure_still_splits_into_single_groups(self):
        self.set_mode({'bad_first':True})
        self.run_batch(limit=1)
        self.assertEqual(len(self.calls()),6)
        p=self.progress();self.assertEqual(p['state'],'completed')
        self.assertEqual(p['succeeded'],5);self.assertEqual(p['unresolved_failures'],0)
        with sqlite3.connect(self.output) as c:
            self.addCleanup(c.close)
            self.assertEqual(c.execute("SELECT count(*) FROM Requests WHERE status='completed'").fetchone()[0],5)
            self.assertEqual(c.execute('SELECT count(*) FROM Coverage').fetchone()[0],5)

    @unittest.skipUnless(hasattr(signal,'SIGTERM'),'requires SIGTERM')
    def test_continuous_failure_pauses_before_exhausting_queue_and_sigterm_preserves_work(self):
        self.set_mode({'always_fail':True})
        proc=subprocess.Popen(self.command(limit=12,threshold=2,pause=30,max_pause=60),
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            deadline=time.monotonic()+10
            while True:
                self.assertIsNone(proc.poll())
                if Path(str(self.output)+'.progress.json').exists():
                    p=self.progress()
                    if p['state']=='pausing' and p['retry_after_seconds'] is not None:break
                self.assertLess(time.monotonic(),deadline);time.sleep(.01)
            self.assertEqual(len(self.calls()),2)
            self.assertEqual(p['pending'],12)
            self.assertEqual(p['retry_pending'],2)
            proc.send_signal(signal.SIGTERM)
            out,err=proc.communicate(timeout=3)
            self.assertEqual(proc.returncode,0,err+out)
            stopped=self.progress();self.assertEqual(stopped['state'],'stopped')
            self.assertEqual(stopped['pending'],12);self.assertEqual(stopped['in_flight'],0)
            self.set_mode({});self.run_batch(limit=12)
            self.assertEqual(self.progress()['succeeded'],12)
            self.assertEqual(len(self.calls()),14)
        finally:
            if proc.poll() is None:proc.kill();proc.communicate()

    def test_unknown_failure_is_terminal_without_fanout_and_exits_nonzero(self):
        self.set_mode({'unknown':True})
        result=subprocess.run(self.command(limit=1),capture_output=True,text=True,timeout=10)
        self.assertEqual(result.returncode,2,result.stderr+result.stdout)
        self.assertEqual(len(self.calls()),1)
        self.assertEqual(self.progress()['state'],'completed_with_failures')
        self.assertEqual(self.progress()['unresolved_failures'],1)


if __name__=='__main__':unittest.main()
