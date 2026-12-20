#!/usr/bin/env python3
"""Local static server for development and tests (Python 3 standard library only).

    python3 tests/serve.py            # then open http://localhost:8000/
                                      # tests: http://localhost:8000/tests/?save=1

Serves the repository root on 127.0.0.1. The test page may PUT generated
EPUBs to /tests/out/<name> so they can be checked with check_epub.py and
EPUBCheck. Nothing else is writable.
"""
import http.server
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "tests", "out")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".svg": "image/svg+xml",
        ".epub": "application/epub+zip",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_PUT(self):
        m = re.fullmatch(r"/tests/out/([A-Za-z0-9._-]+\.(?:epub|json))", self.path)
        if not m:
            self.send_error(403)
            return
        length = int(self.headers.get("Content-Length", 0))
        os.makedirs(OUT, exist_ok=True)
        with open(os.path.join(OUT, m.group(1)), "wb") as f:
            f.write(self.rfile.read(length))
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"Serving {ROOT} at http://localhost:{port}/")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
