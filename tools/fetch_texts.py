#!/usr/bin/env python3
"""Fetch the demo texts from Wikisource.

Wikisource pages are transclusion-heavy, so plain-text `extracts` often
returns just 'Layout 2'. We render with action=parse and strip the HTML,
keeping line breaks (the verse texts need them). Each text is validated
against keywords before it is accepted - a search fallback must not hand us
the wrong book. Run once, online, at pack-build time.
"""
import html as html_mod
import json, pathlib, re, sys, time, urllib.parse, urllib.request

API = "https://en.wikisource.org/w/api.php"
UA = {"User-Agent": "RaftDemo/0.1 (book-pack builder; one-off educational fetch)"}
OUT = pathlib.Path(__file__).resolve().parent.parent / "packs" / "raw"
MIN_CHARS = 2500

SOURCES = {
    "iliad_1":    ["The Iliad of Homer (Butler)/Book I", "The Iliad (Butler)/Book I"],
    "odyssey_1":  ["The Odyssey (Butler)/Book I"],
    "odyssey_9":  ["The Odyssey (Butler)/Book IX"],
    "inferno_26": ["Divine Comedy (Longfellow 1867)/Volume 1/Canto 26"],
    "tennyson_1": ["Poems (Tennyson, 1843)/Volume 2/Ulysses", "Ulysses (Tennyson)"],
}
KEYWORDS = {
    "iliad_1":    ["Achilles", "Agamemnon", "Chryses"],
    "odyssey_1":  ["Telemachus", "Penelope", "suitors"],
    "odyssey_9":  ["Cyclops", "Noman", "Polyphemus"],
    "inferno_26": ["Ulysses", "Diomed", "Circe"],
    "tennyson_1": ["Telemachus", "idle king", "Happy Isles"],
}


def api(params):
    params = dict(params, format="json")
    req = urllib.request.Request(API + "?" + urllib.parse.urlencode(params), headers=UA)
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                wait = 20 * (attempt + 1)
                print(f"    [429] backing off {wait}s...")
                time.sleep(wait)
            else:
                raise
    raise RuntimeError("rate-limited after retries")


def strip_html(h):
    h = re.sub(r"<(style|script|table)[^>]*>.*?</\1>", " ", h, flags=re.S | re.I)
    h = re.sub(r"<sup[^>]*>.*?</sup>", "", h, flags=re.S | re.I)
    h = re.sub(r"<span[^>]*class=\"[^\"]*pagenum[^\"]*\"[^>]*>.*?</span>", "", h, flags=re.S | re.I)
    h = re.sub(r"<(br|BR)\s*/?>", "\n", h)
    h = re.sub(r"</(p|div|h\d|li|tr)>", "\n\n", h, flags=re.I)
    h = re.sub(r"<[^>]+>", " ", h)
    h = html_mod.unescape(h)
    h = re.sub(r"[ \t]+", " ", h)
    h = re.sub(r" ?\n ?", "\n", h)
    h = re.sub(r"\n{3,}", "\n\n", h)
    return h.strip()


def fetch_rendered(title):
    d = api({"action": "parse", "page": title, "prop": "text", "redirects": 1})
    if "parse" not in d:
        return None, None
    return strip_html(d["parse"]["text"]["*"]), d["parse"].get("title", title)


def good(key, text):
    return text and len(text) > MIN_CHARS and all(k in text for k in KEYWORDS[key])


def search(key, query):
    d = api({"action": "query", "list": "search", "srsearch": query, "srlimit": 6})
    hits = [h["title"] for h in d.get("query", {}).get("search", [])]
    print(f"  [search] {key}: candidates -> {hits}")
    return hits


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    ok = True
    for key, titles in SOURCES.items():
        dest = OUT / f"{key}.txt"
        if dest.exists() and good(key, dest.read_text(encoding="utf-8")):
            print(f"  [skip] {key}: already fetched and valid")
            continue
        got = None
        for t in list(titles):
            text, real = fetch_rendered(t)
            if good(key, text):
                got = (text, real)
                break
            print(f"    [reject] '{t}': {0 if not text else len(text)} chars")
            time.sleep(3)
        if not got:
            for t in search(key, titles[0].replace("/", " ")):
                text, real = fetch_rendered(t)
                if good(key, text):
                    got = (text, real)
                    break
                time.sleep(3)
        if got:
            dest.write_text(got[0], encoding="utf-8")
            print(f"  [ok] {key}: '{got[1]}' ({len(got[0])} chars)")
        else:
            print(f"  [MISS] {key}")
            ok = False
        time.sleep(3)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
