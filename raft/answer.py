"""The Margin pipeline: gate -> retrieve -> model -> citation check.

`version` switches reproduce the build history for the eval harness:
  v0  model alone (no passages)                     - the 3-minute baseline
  v1  retrieval over ALL passages (no spoiler gate)
  v2  + spoiler gate before retrieval
  v3  + alias expansion (Odysseus == Ulysses)
  v4  + citation enforcement and honest refusal     - what ships
"""
from __future__ import annotations
import re
from .store import Pack, Bookmark
from .retrieve import Retriever

CITE = re.compile(r"\[(IL|OD|INF|TEN)-\d+\.\d+\]")

VERSIONS = {
    "v0": dict(retrieval=False, gate=False, aliases=False, cite_check=False),
    "v1": dict(retrieval=True,  gate=False, aliases=False, cite_check=False),
    "v2": dict(retrieval=True,  gate=True,  aliases=False, cite_check=False),
    "v3": dict(retrieval=True,  gate=True,  aliases=True,  cite_check=False),
    "v4": dict(retrieval=True,  gate=True,  aliases=True,  cite_check=True),
}


class Margin:
    def __init__(self, pack: Pack, client):
        self.pack = pack
        self.client = client
        self.retriever = Retriever(pack.entities)
        # authors/titles/translators: legitimate in questions, absent from the verse
        self.meta_words = set()
        for b in pack.books.values():
            for field in (b.get("title", ""), b.get("author", ""), b.get("translator") or ""):
                self.meta_words.update(w for w in re.findall(r"[A-Za-z]+", field) if len(w) > 2)

    def locked_hint(self, question: str, bookmarks: dict[str, Bookmark]):
        """If the question names an entity the reader hasn't reached, say so honestly."""
        q = question.lower()
        for eid, e in self.pack.entities.items():
            if not any(a.lower() in q for a in e["aliases"]):
                continue
            st = self.pack.entity_status(eid, bookmarks)
            if st["locked"] and not st["met"]:
                l = st["locked"][0]
                book = self.pack.books[l["book"]]["title"]
                unit = self.pack.books[l["book"]]["unit_label"]
                return (f"{e['canonical'].split(' / ')[0]} hasn't entered your reading yet. "
                        f"they appear later, in {book} ({unit} {l['unit']}). "
                        f"Keep reading and Margin catches you up, spoiler-free.")
        return None

    def uncovered_proper_nouns(self, question: str, pool: list):
        """Capitalised names in the question that appear NOWHERE in the gated
        corpus (not even via aliases) - the surest sign the answer would have
        to come from outside the reader's pages."""
        corpus = set()
        for p in pool:
            corpus.update(re.findall(r"[a-z0-9']+", p["text"].lower()))
        out = []
        for w in re.findall(r"\b[A-Z][a-z]{2,}\b", question):
            if w in self.meta_words:
                continue
            o, e = self.retriever.query_terms(w, aliases_on=True)
            terms = set(o) | set(e)
            if not (terms & corpus):
                out.append(w)
        return out

    def ask(self, question: str, bookmarks: dict[str, Bookmark], version: str = "v4", k: int = 6):
        f = VERSIONS[version]
        used = []
        if f["cite_check"]:
            # pre-checks: refuse honestly BEFORE any model runs
            hint = self.locked_hint(question, bookmarks)
            pool = self.pack.allowed(bookmarks, gate_on=True)
            missing = self.uncovered_proper_nouns(question, pool)
            if hint or missing:
                return {"answer": hint or
                        (f"{', '.join(missing)} ha{'s' if len(missing) == 1 else 've'}n't entered "
                         f"your reading yet. Margin only answers from the pages behind your "
                         f"bookmarks, so nothing gets spoiled."),
                        "version": version, "passages": [], "citations": [],
                        "invalid_citations": [], "refused": True}
        if f["retrieval"]:
            pool = self.pack.allowed(bookmarks, gate_on=f["gate"])
            used = self.retriever.search(question, pool, k=k, aliases_on=f["aliases"])
            text = self.client.answer(question, used)
        else:
            text = self.client.raw(question)

        refused = "NOT_IN_READING" in text
        valid_ids = {p["id"] for p in used}
        cited = [m.group(0).strip("[]") for m in CITE.finditer(text)]
        invalid = [c for c in cited if c not in valid_ids]

        if f["cite_check"]:
            if refused or (cited and all(c in invalid for c in cited)) or (used and not cited and not refused):
                hint = self.locked_hint(question, bookmarks)
                text = hint or ("That isn't in the pages you've read yet. "
                                "Margin only answers from your reading, so it will not guess.")
                refused = True
                invalid = []
            elif invalid:
                for c in invalid:  # strip unverifiable citations, keep the honest ones
                    text = text.replace(f"[{c}]", "")

        return {
            "answer": text.strip(),
            "version": version,
            "passages": [{"id": p["id"], "book": p["book"], "text": p["text"]} for p in used],
            "citations": [c for c in cited if c in valid_ids],
            "invalid_citations": invalid,
            "refused": refused,
        }
