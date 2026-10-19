import gzip
import json
import sys
from pathlib import Path
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0,str(Path(__file__).resolve().parent))
from server import make_handler, ThreadingHTTPServer


class ReadOnlyHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data={'meta':{'sourceDatabase':'test.db'},'records':[{'id':'T1'}],'years':[]}
        cls.server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(cls.data,{'T1':{'quotations':['史料']}}))
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
        cls.base=f'http://127.0.0.1:{cls.server.server_port}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def test_compressed_data_and_lazy_evidence(self):
        with urlopen(Request(self.base+'/data.json',headers={'Accept-Encoding':'gzip'})) as response:
            self.assertEqual(response.headers['Content-Encoding'],'gzip')
            self.assertEqual(json.loads(gzip.decompress(response.read())),self.data)
        with urlopen(self.base+'/api/evidence/T1') as response:
            self.assertEqual(json.load(response)['quotations'],['史料'])

    def test_no_arbitrary_files_or_mutation_routes(self):
        for path,method,expected in [('/server.py','GET',404),('/../../data/database/test.db','GET',404),('/api/evidence/T999','GET',404),('/api/revisions','POST',501)]:
            with self.subTest(path=path),self.assertRaises(HTTPError) as raised:
                urlopen(Request(self.base+path,method=method))
            self.assertEqual(raised.exception.code,expected)
            raised.exception.close()


if __name__=='__main__':
    unittest.main()
