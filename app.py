#!/usr/bin/env python3
"""Raft demo server - pure Python stdlib, zero dependencies.

    python app.py            # serves http://127.0.0.1:8777

Everything runs locally: the pack, the images, the spoiler gate, retrieval,
and (if Ollama is running) the on-device model. With no Ollama the Margin
chat drops to an honestly-labelled extractive mode - the gate, underlines,
constellation and cards are identical either way.
"""
import json, pathlib, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from raft.store import Pack, parse_bookmarks
from raft.answer import Margin, VERSIONS
from raft.llm import make_client

ROOT = pathlib.Path(__file__).resolve().parent
CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
PACK = Pack(ROOT / "packs" / "pack.json")
CLIENT, MODEL_LABEL = make_client(CFG)
MARGIN = Margin(PACK, CLIENT)

MIME = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
        ".json": "application/json", ".jpg": "image/jpeg", ".png": "image/png",
        ".svg": "image/svg+xml"}


def page_payload(book: str, unit: int, bookmarks):
    """Passages of one unit + per-entity status under the current reading state."""
    passages = [p for p in PACK.by_book.get(book, []) if p["unit"] == unit]
    ents = {}
    for p in passages:
        for m in p["mentions"]:
            if m["entity"] not in ents:
                ents[m["entity"]] = PACK.entity_status(m["entity"], bookmarks)
    cards = {}
    for eid, st in ents.items():
        if st["type"] == "place" and eid in PACK.place_cards:
            c = dict(PACK.place_cards[eid])
            c["image"] = PACK.image_credits.get(eid, {})
            cards[eid] = c
    # quote for cross-link hovers: the first passage where the reader met it elsewhere
    for st in ents.values():
        for m in st["met"]:
            src = PACK.by_id.get(m["passage"])
            if src:
                t = src["text"].replace("\n", " ")
                m["quote"] = (t[:200].rsplit(" ", 1)[0] + "…") if len(t) > 200 else t
                m["book_title"] = PACK.books[m["book"]]["title"]
                m["unit_label"] = f"{PACK.books[m['book']]['unit_label']} {src['unit']}"
        for l in st["locked"]:
            l["book_title"] = PACK.books[l["book"]]["title"]
            l["unit_label"] = f"{PACK.books[l['book']]['unit_label']} {l['unit']}" if l.get("unit") else ""
    return {"book": book, "unit": unit, "passages": passages,
            "entities": ents, "place_cards": cards}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):  # quiet
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _file(self, rel):
        f = (ROOT / rel).resolve()
        if not str(f).startswith(str(ROOT)) or not f.is_file():
            return self._json({"error": "not found"}, 404)
        body = f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(f.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        bm = parse_bookmarks(json.loads(q["bm"][0])) if "bm" in q else {}
        if url.path == "/":
            return self._file("web/index.html")
        if url.path.startswith("/web/"):
            return self._file(url.path.lstrip("/"))
        if url.path.startswith("/images/"):
            return self._file("packs/images/" + url.path.split("/images/", 1)[1])
        if url.path == "/api/state":
            return self._json({
                "books": [b for b in PACK.books.values()],
                "unit_sizes": {b: {u: sum(1 for p in ps if p["unit"] == u)
                                   for u in sorted({p["unit"] for p in ps})}
                               for b, ps in PACK.by_book.items()},
                "model": MODEL_LABEL,
                "achievements": PACK.achievements,
            })
        if url.path == "/api/page":
            return self._json(page_payload(q["book"][0], int(q["unit"][0]), bm))
        if url.path == "/api/graph":
            return self._json(PACK.graph(bm))
        if url.path == "/api/readnext":
            def unit_done(b, u):
                paras = [p["para"] for p in PACK.by_book.get(b, []) if p["unit"] == u]
                return bool(paras) and b in bm and bm[b].covers(u, max(paras))
            out = []
            for rn in PACK.read_next:
                done = all(unit_done(b, u) for b, u in rn["requires_read"])
                out.append(dict(rn, unlocked=done, book_meta=PACK.books.get(rn["book"], {})))
            return self._json({"suggestions": out})
        return self._json({"error": "not found"}, 404)

    def do_POST(self):
        if self.path != "/api/ask":
            return self._json({"error": "not found"}, 404)
        n = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        bm = parse_bookmarks(body.get("bookmarks", {}))
        version = body.get("version", "v4")
        if version not in VERSIONS:
            return self._json({"error": "bad version"}, 400)
        try:
            res = MARGIN.ask(body.get("question", ""), bm, version=version, k=CFG.get("top_k", 6))
            res["model"] = MODEL_LABEL
            return self._json(res)
        except Exception as e:  # ollama hiccup etc.
            return self._json({"error": str(e)}, 500)


if __name__ == "__main__":
    addr = (CFG.get("host", "127.0.0.1"), CFG.get("port", 8777))
    print(f"Raft running on http://{addr[0]}:{addr[1]}  (model: {MODEL_LABEL})")
    ThreadingHTTPServer(addr, Handler).serve_forever()
