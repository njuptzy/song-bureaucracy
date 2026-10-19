"""Local read-only annual text reader; no database writes or external requests."""
import argparse
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from export_data import ROOT, build_export

HERE = Path(__file__).resolve().parent
STATIC = {'/':('index.html','text/html'), '/index.html':('index.html','text/html'),
          '/app.js':('app.js','text/javascript'), '/model.mjs':('model.mjs','text/javascript'),
          '/styles.css':('styles.css','text/css')}


def make_handler(data, evidence):
    raw = json.dumps(data,ensure_ascii=False,separators=(',',':')).encode()
    compressed = gzip.compress(raw,compresslevel=5)

    class Handler(BaseHTTPRequestHandler):
        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path = urlsplit(self.path).path
            encoding = None
            if path in STATIC:
                filename,content_type = STATIC[path]
                body = (HERE/filename).read_bytes()
            elif path == '/data.json':
                content_type = 'application/json'
                if 'gzip' in self.headers.get('Accept-Encoding',''):
                    body,encoding = compressed,'gzip'
                else:
                    body = raw
            elif path == '/api/health':
                content_type='application/json'
                body=json.dumps({'status':'ok','readOnly':True,'meta':data['meta']},ensure_ascii=False).encode()
            elif re.fullmatch(r'/api/evidence/[TR]\d+',path):
                value=evidence.get(path.rsplit('/',1)[1])
                if value is None:
                    self.send_error(404);return
                content_type='application/json'
                body=json.dumps(value,ensure_ascii=False).encode()
            else:
                self.send_error(404);return
            self.send_response(200)
            self.send_header('Content-Type',content_type+'; charset=utf-8')
            self.send_header('Content-Length',str(len(body)))
            self.send_header('Cache-Control','no-cache')
            self.send_header('X-Content-Type-Options','nosniff')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
            if encoding:
                self.send_header('Content-Encoding',encoding)
            if path == '/data.json':
                self.send_header('Vary','Accept-Encoding')
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)
    return Handler


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host',default='127.0.0.1',choices=['127.0.0.1','localhost'])
    parser.add_argument('--port',default=8774,type=int)
    parser.add_argument('--db',type=Path,default=ROOT/'data/database/song_bureaucracy_entries_ch1t12.db')
    args=parser.parse_args()
    data,evidence=build_export(args.db)
    server=ThreadingHTTPServer((args.host,args.port),make_handler(data,evidence))
    print(f"逐年记载 http://{args.host}:{args.port}/ — {len(data['records'])} records, read-only",flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__=='__main__':
    main()
