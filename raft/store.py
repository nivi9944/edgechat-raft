"""Pack store + reading state + the spoiler gate.

The gate is the heart of Raft: a passage is visible only if it lies at or
before the reader's bookmark in ITS OWN book. Everything downstream
(retrieval, the Margin chat, underlines, the constellation) consumes only
gated views - spoilers are removed before search, not scrubbed after.
"""
from __future__ import annotations
import json, pathlib
from dataclasses import dataclass


@dataclass(frozen=True)
class Bookmark:
    unit: int
    para: int  # 0 means "not started"; para counts within the unit

    def covers(self, unit: int, para: int) -> bool:
        if unit < self.unit:
            return True
        if unit == self.unit:
            return para <= self.para
        return False


class Pack:
    def __init__(self, path: pathlib.Path):
        d = json.loads(path.read_text(encoding="utf-8"))
        self.books = {b["id"]: b for b in d["books"]}
        self.entities = {e["id"]: e for e in d["entities"]}
        self.passages = d["passages"]
        self.by_id = {p["id"]: p for p in self.passages}
        self.by_book: dict[str, list] = {}
        for p in self.passages:
            self.by_book.setdefault(p["book"], []).append(p)
        self.place_cards = {c["entity"]: c for c in d["place_cards"]}
        self.illustrations = {i["id"]: i for i in d["illustrations"]}
        self.image_credits = d.get("image_credits", {})
        self.read_next = d["read_next"]
        self.achievements = d["achievements"]

    # ---- spoiler gate -------------------------------------------------
    def allowed(self, bookmarks: dict[str, Bookmark], gate_on: bool = True):
        if not gate_on:
            return list(self.passages)
        out = []
        for p in self.passages:
            bm = bookmarks.get(p["book"])
            if bm and bm.covers(p["unit"], p["para"]):
                out.append(p)
        return out

    # ---- entity status under a reading state -------------------------
    def entity_status(self, eid: str, bookmarks: dict[str, Bookmark]):
        """Where has the reader met this entity, and where is it locked?"""
        e = self.entities[eid]
        met, locked = [], []
        for book, app in e["appearances"].items():
            bm = bookmarks.get(book)
            fp = app.get("first_passage")
            if app.get("shipped") and fp and bm:
                p = self.by_id[fp]
                if bm.covers(p["unit"], p["para"]):
                    met.append({"book": book, "passage": fp, "note": app.get("note", "")})
                    continue
            # shipped-but-unreached, or known to appear in an unshipped unit
            locked.append({"book": book, "unit": app.get("first_unit"), "note": app.get("note", "")})
        return {"id": eid, "met": met, "locked": locked,
                "canonical": e["canonical"], "type": e["type"],
                "major": e.get("major", False), "blurb": e.get("blurb", "")}

    def graph(self, bookmarks: dict[str, Bookmark]):
        """Constellation: books + entities the reader has actually met."""
        nodes, edges = [], []
        for eid in self.entities:
            st = self.entity_status(eid, bookmarks)
            if st["met"]:
                nodes.append({"id": eid, "label": st["canonical"].split(" / ")[0],
                              "type": st["type"], "major": st["major"],
                              "books": [m["book"] for m in st["met"]],
                              "locked_in": [l["book"] for l in st["locked"]]})
                for m in st["met"]:
                    edges.append({"entity": eid, "book": m["book"], "passage": m["passage"]})
        return {"nodes": nodes, "edges": edges}


def parse_bookmarks(raw: dict) -> dict[str, Bookmark]:
    return {b: Bookmark(int(v["unit"]), int(v["para"])) for b, v in raw.items()}
