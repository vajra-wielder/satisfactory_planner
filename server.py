"""
Satisfactory Factory Planner — the program to start:

    python server.py [port]     a desktop window, else your browser (port 5000)

It sends the page (index.html, frontend/) and hands each /api/ address to the
function in planner/ that answers it. Python's own HTTP server: no Flask, no
Vite, no Node.
"""
import gzip
import json
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from planner import api, files
from planner import backup, board, chain, factories, game, history, maps, savefile, solving, unlocks   # noqa: F401 — their addresses

_MIME = {
    ".html": "text/html; charset=utf-8",
    ".js":   "application/javascript; charset=utf-8",
    ".css":  "text/css; charset=utf-8",
    ".yaml": "text/yaml; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}
_packed: dict = {}   # what's sent with a tag → (tag, raw, gzipped)


class Handler(BaseHTTPRequestHandler):
    """One request: what was asked (rest, query, obj(), body()…), and ways to answer."""

    def log_message(self, fmt, *args):
        print(f"  {self.command} {self.path.split('?')[0]} → {args[1]}")

    # ── What was asked ────────────────────────────────────────────────────────

    rest = ""        # what follows an address that ends in /
    query: dict = {}

    def arg(self, name: str) -> str:
        """?name=… ("" when it isn't there)."""
        return self.query.get(name, [""])[0]

    @property
    def length(self) -> int:
        return int(self.headers.get("Content-Length") or 0)

    @property
    def ctype(self) -> str:
        return (self.headers.get("Content-Type") or "").split(";")[0].strip()

    def body(self) -> bytes:
        return self.rfile.read(self.length)

    def obj(self) -> dict:
        """The JSON object sent, {} when nothing was."""
        try:
            d = json.loads(self.body() or b"{}")
        except ValueError:
            raise api.BadRequest("The request body isn't valid JSON")
        if not isinstance(d, dict):
            raise api.BadRequest("Expected a JSON object")
        return d

    # ── Ways to answer ────────────────────────────────────────────────────────

    def reply(self, code: int, headers: dict, body: bytes = None):
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, v)
        if body is not None:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _gzip(self) -> bool:
        return "gzip" in self.headers.get("Accept-Encoding", "")

    def json(self, code: int, obj):
        body, headers = json.dumps(obj, default=str).encode(), {"Content-Type": "application/json", "Access-Control-Allow-Origin": "*"}
        if len(body) > 512 and self._gzip():
            body = gzip.compress(body, compresslevel=1)  # level 1 = fast
            headers["Content-Encoding"] = "gzip"
        self.reply(code, headers, body)

    def send_tagged(self, key, tag: str, raw, ctype: str, compress: bool = True):
        """Something that changes rarely: 304 when the browser has this tag, else the body
        (raw() — read only when it's needed), compressed once for each version of it."""
        headers = {"ETag": tag, "Cache-Control": "no-cache"}      # kept, and asked for again with its tag
        if self.headers.get("If-None-Match") == tag:
            return self.reply(304, headers)
        headers["Content-Type"] = ctype
        if not compress:
            return self.reply(200, headers, raw())
        hit = _packed.get(key)
        if not hit or hit[0] != tag:
            b = raw()
            hit = _packed[key] = (tag, b, gzip.compress(b, compresslevel=9, mtime=0))
        if self._gzip():
            return self.reply(200, {**headers, "Content-Encoding": "gzip"}, hit[2])
        self.reply(200, headers, hit[1])

    def send_file(self, f: Path, ctype: str, compress: bool = True):
        st = f.stat()
        self.send_tagged(f, f'"{st.st_mtime_ns:x}-{st.st_size:x}"', f.read_bytes, ctype, compress)

    def _page(self, path: str):
        """index.html, or a file under frontend/ — nothing outside it."""
        f = files.ROOT / "index.html"
        if path != "/index.html":
            f = (files.ROOT / path.lstrip("/")).resolve()
            if (files.ROOT / "frontend").resolve() not in f.parents or not f.is_file():
                raise api.NotFound("Not found")
        self.send_file(f, _MIME.get(f.suffix.lower(), "application/octet-stream"))

    # ── Every request ─────────────────────────────────────────────────────────

    def _answer(self, method: str):
        """Every request answers: bad input with 400 and what was wrong, what isn't
        there with 404, anything else that fails with 500 (and the traceback in the
        log) — never a dropped connection."""
        try:
            url = urlparse(self.path)
            path, self.query = url.path.rstrip("/") or "/index.html", parse_qs(url.query)
            if method == "GET" and not path.startswith("/api/"):
                return self._page(path)
            fn, self.rest = api.find(method, path)
            if not fn:
                raise api.NotFound("Not found")
            out = fn(self)
            if out is not None:
                self.json(200, out)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            code = 400 if isinstance(e, api.BadRequest) else 404 if isinstance(e, api.NotFound) else 500
            if code == 500:
                traceback.print_exc()
            try:
                self.json(code, {"error": str(e) if code < 500 else f"{type(e).__name__}: {e}"})
            except Exception:
                pass

    def do_GET(self): self._answer("GET")
    def do_POST(self): self._answer("WRITE")
    def do_PUT(self): self._answer("WRITE")
    def do_DELETE(self): self._answer("DELETE")

    def do_OPTIONS(self):     # CORS preflight
        self.reply(204, {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
                         "Access-Control-Allow-Headers": "Content-Type"})


# ── Starting it: a desktop window (pywebview), else your browser ─────────────

def _serve(port: int) -> ThreadingHTTPServer:
    alts = sum(1 for r in game.ALL_RECIPES.values() if r.alternate)
    print(f"🏭 Satisfactory Planner — {len(game.ALL_RECIPES)} recipes ({alts} alternates)")
    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def run(port: int = 5000):
    """The server alone, until Ctrl+C."""
    httpd = _serve(port)
    print(f"   http://127.0.0.1:{port}/  —  Ctrl+C to stop\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n👋 Stopped.")


class _Tee:
    """Output to planner.log, and to the console too when there is one (pythonw has none)."""
    def __init__(self, log, real):
        self.log, self.real = log, real

    def write(self, data):
        for f in (self.log, self.real):
            try:
                f and f.write(data)
            except Exception:
                pass

    def flush(self):
        for f in (self.log, self.real):
            try:
                f and f.flush()
            except Exception:
                pass


def _console(s):
    """s if it's a real stream (python.exe), else None (pythonw.exe has none)."""
    try:
        return s if s is not None and s.fileno() >= 0 else None
    except Exception:
        return None


def main():
    """The planner in a window of its own, else in your browser."""
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5000
    log = open(files.LOG, "w", buffering=1, encoding="utf-8")
    sys.stdout, sys.stderr = _Tee(log, _console(sys.stdout)), _Tee(log, _console(sys.stderr))
    url = f"http://127.0.0.1:{port}/"
    threading.Thread(target=_serve(port).serve_forever, daemon=True).start()
    print(f"Server ready on {url}")
    time.sleep(1.2)
    try:
        import webview
    except ImportError:
        import webbrowser
        print(f"The planner is at {url} (Ctrl+C stops it)")
        webbrowser.open(url)
        try:
            while True:
                time.sleep(60)
        except KeyboardInterrupt:
            pass
        return
    try:   # "Save as…" on a backup (pywebview 5+; otherwise it's still in backups/)
        webview.settings["ALLOW_DOWNLOADS"] = True
    except Exception:
        pass
    webview.create_window(title="Satisfactory Factory Planner", url=url,
                          width=1440, height=900, resizable=True, min_size=(920, 620))
    webview.start(debug=False)


if __name__ == "__main__":
    main()
