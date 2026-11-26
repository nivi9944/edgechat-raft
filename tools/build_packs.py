#!/usr/bin/env python3
"""Build the shippable book pack from raw Wikisource text + authored data.

Output: packs/pack.json - passages with pre-tagged entity mentions, entity
registry, place cards, read-next and achievement rules. Everything the
reader app needs, fully offline. This is the step EdgeChat's large model
would run once per book in production; the device model never re-derives it.
"""
import json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW = ROOT / "packs" / "raw"
AUTH = ROOT / "tools" / "authored"

# raw file -> (book_id, unit)
UNITS = {
    "iliad_1": ("iliad", 1),
    "odyssey_1": ("odyssey", 1),
    "odyssey_9": ("odyssey", 9),
    "inferno_26": ("inferno", 26),
    "tennyson_1": ("tennyson", 1),
}
PREFIX = {"iliad": "IL", "odyssey": "OD", "inferno": "INF", "tennyson": "TEN"}

FOOTER_MARKERS = [
    "This work is in the public domain", "This work was published before",
    "PD-old", "Public domainPublic domain", "because it was published",
]
MIN_PARA = 60          # chars; drops page numbers / stray headings
POEM_GROUP = 9         # lines per passage for verse texts
POEM_BOOKS = {"inferno", "tennyson"}


def clean(text: str) -> str:
    text = re.sub(r"\b([A-Z]) ([A-Z]{3,})", r"\1\2", text)  # drop-cap artifacts
    for m in FOOTER_MARKERS:
        i = text.find(m)
        if i > 200:
            text = text[:i]
    text = re.sub(r" ", " ", text)
    text = re.sub(r"(?m)^\d{1,4}\s+", "", text)          # Wikisource line numbers
    text = re.sub(r"\s\d{1,4}\s+(?=[A-Z\u00c6\u0152\"\u201c])", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


NOISE = re.compile(r"(sister projects|Wikidata item|→|←|Public domain in the United States|"
                   r"PD-old|Corrigendum|Layout \d|^Categories\b|translated by .* Vol|"
                   r"See also|Longfellow's Notes|The Divine Comedy —)", re.I)
SENT = re.compile(r"(?<=[.!?”\"]) +")
CHUNK = 800  # target max chars for a prose passage


def chunk(p: str):
    if len(p) <= CHUNK * 1.4:
        return [p]
    out, buf = [], ""
    for s in SENT.split(p):
        if buf and len(buf) + len(s) > CHUNK:
            out.append(buf.strip()); buf = s
        else:
            buf = (buf + " " + s).strip()
    if buf:
        out.append(buf.strip())
    return out


def split_prose(text: str):
    paras = [re.sub(r"\s+", " ", p).strip() for p in text.split("\n\n")]
    out = []
    for p in paras:
        if len(p) < MIN_PARA or NOISE.search(p):
            continue
        out.extend(chunk(p))
    return out


def split_verse(text: str):
    lines = [l.rstrip() for l in text.split("\n")]
    lines = [l for l in lines if l.strip() and not NOISE.search(l)
             and not re.fullmatch(r"[\d\s.]+", l.strip())]
    # drop leading front-matter: everything before the first real verse line
    # (navigation blocks sit at the top; verse lines are mixed-case with punctuation)
    start = 0
    for i, l in enumerate(lines[:80]):
        if re.search(r"(Rejoice, O Florence|It little profits)", l):  # first true verse lines
            start = i
            break
    else:
        while start < len(lines) and (len(lines[start]) < 25 or " by " in lines[start]
                                      or "Alighieri" in lines[start] or "Tennyson" in lines[start]):
            start += 1
    lines = lines[start:]
    out, buf = [], []
    for l in lines:
        buf.append(l.strip())
        if len(buf) >= POEM_GROUP:
            out.append("\n".join(buf)); buf = []
    if buf:
        out.append("\n".join(buf))
    return [p for p in out if len(p) >= MIN_PARA]


class PackBuilder:
    def __init__(self):
        self.auth = json.loads((AUTH / "entities.json").read_text(encoding="utf-8"))
        self.places = json.loads((AUTH / "places.json").read_text(encoding="utf-8"))
        credits_file = ROOT / "packs" / "images" / "credits.json"
        self.credits = json.loads(credits_file.read_text(encoding="utf-8")) if credits_file.exists() else {}
        # alias -> entity id, longest alias first so 'son of Laertes' wins over 'Laertes'
        pairs = []
        for e in self.auth["entities"]:
            for a in e["aliases"]:
                pairs.append((a, e["id"]))
        pairs.sort(key=lambda p: -len(p[0]))
        self.alias_re = re.compile(r"\b(" + "|".join(re.escape(a) for a, _ in pairs) + r")\b")
        self.alias_map = {a: eid for a, eid in pairs}

    def tag(self, text):
        out = []
        for m in self.alias_re.finditer(text):
            out.append({"entity": self.alias_map[m.group(1)], "alias": m.group(1),
                        "start": m.start(), "end": m.end()})
        return out

    def build(self):
        passages = []
        missing = []
        for key, (book, unit) in UNITS.items():
            f = RAW / f"{key}.txt"
            if not f.exists():
                missing.append(key); continue
            text = clean(f.read_text(encoding="utf-8"))
            paras = split_verse(text) if book in POEM_BOOKS else split_prose(text)
            for i, p in enumerate(paras, 1):
                passages.append({
                    "id": f"{PREFIX[book]}-{unit}.{i}",
                    "book": book, "unit": unit, "para": i,
                    "text": p, "mentions": self.tag(p),
                })
        if missing:
            print(f"[warn] missing raw texts: {missing}")
        # first shipped mention per entity/book (for evidence + first-time cards)
        first = {}
        for p in passages:
            for m in p["mentions"]:
                first.setdefault((m["entity"], p["book"]), p["id"])
        for e in self.auth["entities"]:
            for b, app in e["appearances"].items():
                app["first_passage"] = first.get((e["id"], b))
        pack = {
            "books": self.auth["books"],
            "entities": self.auth["entities"],
            "passages": passages,
            "place_cards": self.places["cards"],
            "illustrations": self.places["illustrations"],
            "image_credits": self.credits,
            "read_next": self.auth["read_next"],
            "achievements": self.auth["achievements"],
        }
        out = ROOT / "packs" / "pack.json"
        out.write_text(json.dumps(pack, ensure_ascii=False), encoding="utf-8")
        n = {}
        for p in passages:
            n[p["book"]] = n.get(p["book"], 0) + 1
        print(f"[ok] pack.json: {len(passages)} passages {n}, {len(self.auth['entities'])} entities, "
              f"{sum(len(p['mentions']) for p in passages)} mentions, {out.stat().st_size // 1024} KB")
        # sanity: every shipped appearance should have a located first passage
        bad = [(e['id'], b) for e in self.auth['entities'] for b, a in e['appearances'].items()
               if a.get('shipped') and not a.get('first_passage')]
        if bad:
            print(f"[warn] shipped appearances with no located mention: {bad}")
        return 0 if not missing else 1


if __name__ == "__main__":
    sys.exit(PackBuilder().build())
