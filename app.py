#!/usr/bin/env python3
"""Run Raft fully offline: serves the docs/ website on this computer.

    python app.py        # then open http://127.0.0.1:8777

Python 3.10+ standard library only. The reader, spoiler gate, retrieval and
constellation run in the browser; the Margin chat uses your local Ollama if
it is running (pages served from localhost are allowed by Ollama by default).
"""
import functools, json, pathlib, webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent
CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


if __name__ == "__main__":
    host, port = CFG.get("host", "127.0.0.1"), CFG.get("port", 8777)
    handler = functools.partial(Quiet, directory=str(ROOT / "docs"))
    url = f"http://{host}:{port}/"
    print(f"Raft is running at {url}  (Ctrl+C to stop)")
    try:
        webbrowser.open(url)
    except Exception:
        pass
    ThreadingHTTPServer((host, port), handler).serve_forever()
