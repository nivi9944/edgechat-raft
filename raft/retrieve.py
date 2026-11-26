"""BM25 retrieval over gated passages, with alias expansion.

Alias expansion (v3+) is what makes the raft cross-book: a question about
"Odysseus" also matches Butler's and Longfellow's "Ulysses", because the
entity registry says they are the same person. No embeddings needed at this
scale; BM25 keeps the whole thing dependency-free and instant on-device.
"""
from __future__ import annotations
import math, re
from collections import Counter

TOKEN = re.compile(r"[a-z0-9']+")


def toks(s: str):
    return TOKEN.findall(s.lower())


class Retriever:
    def __init__(self, entities: dict):
        # alias token -> sibling NAME tokens of the same entity. Only
        # capitalised single words qualify ("Odysseus", "Laertes"), never
        # common words from descriptive aliases ("idle king" adds nothing
        # but noise to a search).
        self.expand: dict[str, set] = {}
        for e in entities.values():
            bag = set()
            for a in e["aliases"]:
                for word in a.split():
                    if word[:1].isupper() and len(word) >= 4:
                        bag.update(toks(word))
            for t in bag:
                self.expand.setdefault(t, set()).update(bag - {t})

    def query_terms(self, question: str, aliases_on: bool):
        """Returns (original_terms, expansion_terms)."""
        terms = toks(question)
        if not aliases_on:
            return terms, []
        extra = set()
        for t in terms:
            extra.update(self.expand.get(t, ()))
        return terms, list(extra - set(terms))

    def search(self, question: str, passages: list, k: int = 6, aliases_on: bool = True):
        if not passages:
            return []
        docs = [toks(p["text"]) for p in passages]
        df = Counter()
        for d in docs:
            df.update(set(d))
        N = len(docs)
        avgdl = sum(len(d) for d in docs) / N
        orig, extra = self.query_terms(question, aliases_on)
        weighted = [(t, 1.0) for t in set(orig)] + [(t, 0.55) for t in extra]
        scored = []
        for p, d in zip(passages, docs):
            tf = Counter(d)
            s = 0.0
            for t, wgt in weighted:
                if t not in tf:
                    continue
                idf = math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5))
                s += wgt * idf * tf[t] * 2.2 / (tf[t] + 1.2 * (0.25 + 0.75 * len(d) / avgdl))
            if s > 0:
                scored.append((s, p))
        scored.sort(key=lambda x: -x[0])
        return [p for _, p in scored[:k]]
