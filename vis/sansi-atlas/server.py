"""Independent read-only 三司 explorer, default http://127.0.0.1:8670/."""

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from data import DEFAULT_DICTIONARY, DEFAULT_ENTRIES, load_atlas

HERE = Path(__file__).resolve().parent
ASSETS = {"/": ("index.html", "text/html; charset=utf-8"),
          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/timeline.js": ("timeline.js", "text/javascript; charset=utf-8"),
          "/style.css": ("style.css", "text/css; charset=utf-8")}
SHARED_MODULES = {
    "/ch1t12-design-vis/src/utils/snapshot.js": HERE.parent / "ch1t12-design-vis/src/utils/snapshot.js",
    "/shared/entity_lifecycle.js": HERE.parent / "shared/entity_lifecycle.js",
}


def serve(host: str, port: int, entries: Path, dictionary: Path) -> None:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlparse(self.path).path
            if path == "/api/health":
                return self.respond(200, {"ok": True, "entries": entries.name, "dictionary": dictionary.name})
            if path == "/api/data":
                try:
                    return self.respond(200, load_atlas(entries, dictionary))
                except Exception as error:
                    return self.respond(500, {"error": f"数据库读取失败：{error}"})
            if path in ASSETS:
                file, mime = ASSETS[path]
                content = (HERE / file).read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(content)
                return
            if path in SHARED_MODULES:
                content = SHARED_MODULES[path].read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/javascript; charset=utf-8")
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(content)
                return
            self.respond(404, {"error": "页面不存在"})

        def respond(self, status: int, data: dict) -> None:
            content = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(content)

    print(f"三司数据梳理页面：http://{host}:{port}/", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8670)
    parser.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES)
    parser.add_argument("--dict-db", type=Path, default=DEFAULT_DICTIONARY)
    options = parser.parse_args()
    serve(options.host, options.port, options.entries_db, options.dict_db)
