#!/usr/bin/env python3
"""Resolve and download place-card images from Wikimedia Commons.

For each card we try the authored file titles first; if none resolves we
fall back to a Commons search. Every download records author/licence so the
UI can show credit. Images are resized server-side via Commons thumbnails
(640px) to keep the bundle small. Run once at pack-build time.
"""
import json, pathlib, sys, time, urllib.parse, urllib.request

API = "https://commons.wikimedia.org/w/api.php"
UA = {"User-Agent": "RaftDemo/0.1 (book-pack builder; one-off educational fetch)"}
ROOT = pathlib.Path(__file__).resolve().parent.parent
IMG = ROOT / "packs" / "images"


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


def imageinfo(title):
    d = api({"action": "query", "titles": title, "prop": "imageinfo",
             "iiprop": "url|extmetadata", "iiurlwidth": 640})
    for pid, page in d.get("query", {}).get("pages", {}).items():
        if pid == "-1" or "imageinfo" not in page:
            continue
        ii = page["imageinfo"][0]
        meta = ii.get("extmetadata", {})
        lic = meta.get("LicenseShortName", {}).get("value", "?")
        artist = meta.get("Artist", {}).get("value", "")
        # crude de-HTML for credit line
        import re
        artist = re.sub(r"<[^>]+>", "", artist).strip()
        return {"url": ii.get("thumburl") or ii.get("url"), "title": page.get("title"),
                "license": lic, "artist": artist[:120]}
    return None


def commons_search(query):
    d = api({"action": "query", "list": "search", "srsearch": query,
             "srnamespace": 6, "srlimit": 8})
    return [h["title"] for h in d.get("query", {}).get("search", [])]


def grab(name, titles, query):
    tried = list(titles or [])
    if (IMG / f"{name}.jpg").exists() and (IMG / f"{name}.jpg").stat().st_size > 8000:
        print(f"  [skip] {name}: already downloaded")
        return {"file": f"{name}.jpg", "source": "cached", "license": "", "artist": ""}
    info = None
    for t in tried:
        info = imageinfo(t)
        if info and info["license"] != "?":
            break
        info = None
        time.sleep(0.5)
    if not info and query:
        for t in commons_search(query):
            if not t.lower().endswith((".jpg", ".jpeg", ".png")):
                continue
            info = imageinfo(t)
            if info:
                break
            time.sleep(0.5)
    if not info or not info["url"]:
        print(f"  [MISS] {name}")
        return None
    dest = IMG / f"{name}.jpg"
    req = urllib.request.Request(info["url"], headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
        f.write(r.read())
    kb = dest.stat().st_size // 1024
    print(f"  [ok] {name}: {info['title']} ({kb} KB, {info['license']})")
    return {"file": dest.name, "source": info["title"], "license": info["license"], "artist": info["artist"]}


def main():
    IMG.mkdir(parents=True, exist_ok=True)
    places = json.loads((ROOT / "tools" / "authored" / "places.json").read_text(encoding="utf-8"))
    credits = {}
    ok = True
    for card in places["cards"]:
        got = grab(card["entity"], card.get("commons_titles"), card.get("commons_search"))
        if got:
            credits[card["entity"]] = got
        else:
            ok = False
        time.sleep(0.5)
    for ill in places["illustrations"]:
        got = grab(ill["id"], ill.get("commons_titles"), ill.get("commons_search"))
        if got:
            got["credit"] = ill.get("credit", "")
            credits[ill["id"]] = got
        else:
            ok = False
        time.sleep(0.5)
    (IMG / "credits.json").write_text(json.dumps(credits, indent=2), encoding="utf-8")
    print(f"done: {len(credits)} images")
    sys.exit(0 if ok else 2)


if __name__ == "__main__":
    main()
