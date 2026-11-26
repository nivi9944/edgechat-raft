# 🦦 Raft: books that hold hands

A cross-book reading companion, built as an Edge App concept for EdgeChat.

Sea otters hold hands while they sleep so they don't drift apart. Raft does that
for your books: it knows how far you've read in *every* book on your shelf,
links what you're reading now to what you've already read, and it never spoils
anything in any of them.

EdgeChat 0.9.15 shipped "Ask Easy inside a book", which keeps answers
spoiler-safe within one book. But the Classics library is 2,800+ books that constantly talk to each
other. Raft extends the same idea across the whole shelf.

**Demo shelf:** Homer's *Iliad* (Book I) → *Odyssey* (Books I & IX) → Dante's
*Inferno* (Canto XXVI), with Tennyson's *Ulysses* as an earned "read next".
Reading Dante, you meet "Ulysses". Raft knows he is the Odysseus you left
half-way through the Cyclops' cave, shows you where you met him, and locks
Circe behind a 🔒 because she only enters the *Odyssey* at Book X, past your
bookmark.

## Run it (Windows/Mac/Linux)

```
python app.py          # zero dependencies, Python 3.10+ stdlib only
# open http://127.0.0.1:8777
```

With [Ollama](https://ollama.com) running (`ollama pull qwen2.5:3b`, ~2 GB),
the Margin chat uses the on-device model. Without it, Raft drops to an
clearly labelled extractive mode with the same gate, links and UI. Nothing
ever leaves the machine. Total footprint is about 2 GB with the model, under 5 MB without.

## What's inside

| piece | file | job |
|---|---|---|
| Spoiler gate | `raft/store.py` | passages visible only behind each book's own bookmark; filtering happens before retrieval |
| Cross-book linker | `tools/authored/entities.json` | alias registry (Odysseus = Ulysses = "son of Laertes") + per-book first appearances |
| Retriever | `raft/retrieve.py` | BM25 + alias expansion, dependency-free |
| Margin chat | `raft/answer.py`, `raft/llm.py` | gate → retrieve → small model → citation check → honest refusal |
| Place cards | `tools/authored/places.json` | real photos, bundled offline, with ✓ real / ⚠ debated / ✦ mythical labels |
| Pack builder | `tools/build_packs.py` | the once-per-book heavy step a 27B model would run server-side |
| Eval | `eval/run_eval.py` | v1→v4: spoiler leaks, refusals, grounding, alias resolution |

## Rebuild the packs (optional, needs internet once)

```
python tools/fetch_texts.py    # Wikisource, public-domain translations
python tools/fetch_images.py   # Wikimedia Commons, credits recorded
python tools/build_packs.py
python eval/run_eval.py
```

Texts: Butler (1898/1900), Longfellow (1867) and Tennyson (1842), all public domain.
Images: Wikimedia Commons, bundled with per-image credit and licence.
