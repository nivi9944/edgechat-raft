<div align="center">

# 🦦 Raft

### Books that hold hands

A cross-book, spoiler-safe reading companion, built as an Edge App concept for **EdgeChat**.
Everything runs on your own computer.

**[Open the live demo](https://nivi9944.github.io/edgechat-raft/)** · [Setup page](https://nivi9944.github.io/edgechat-raft/setup.html) · [Write-up (PDF)](https://nivi9944.github.io/edgechat-raft/assets/Raft_Submission.pdf) · [Demo video](https://nivi9944.github.io/edgechat-raft/assets/raft_demo.mp4)

![Raft reader](docs/assets/screens/reader.png)

</div>

## What it does

Sea otters hold hands while they sleep so they don't drift apart. A group of them doing that is called a raft.

Raft knows how far you have read in **every** book on your shelf. While you read one book, it links the people and places on the page to the books you have already read, and it never reveals anything past your bookmark in any of them.

The demo shelf is Homer's *Iliad* (Book I), the *Odyssey* (Books I and IX) and Dante's *Inferno* (Canto XXVI), with Tennyson's *Ulysses* as an earned "read next". Reading Dante, you meet "Ulysses". Raft knows he is the Odysseus you left halfway through the Cyclops' cave, shows you the passage where you met him, and keeps Diomed locked 🔒 because he only enters the *Iliad* after Book I.

| Feature | What you see |
|---|---|
| Cross-book links | A faint underline on names you met in another book. Hover for the passage. |
| Spoiler lock | A dashed underline and 🔒 on anyone who appears later in a book you haven't reached. |
| Place cards | A dotted underline on real places. Hover for a real photo, facts, and a certainty label (real, debated or myth). |
| Margin chat | Answers only from pages behind your bookmarks, with a tappable citation for every claim. Refuses honestly otherwise. |
| Your Raft | A constellation of your books. Lines only exist between pages you have read. |
| Link moment | When a figure you know walks in, a card slides in with art from both books, then the constellation lights the new line. |

## Setup (about 2 minutes)

The reader works straight away in any modern browser. For full answers in the Margin chat, connect a local model:

1. **Install [Ollama](https://ollama.com/download)** (free, about 1 GB). On Windows, the script in step 2 installs it for you if it is missing.
2. **Run the setup script** from the [Setup page](https://nivi9944.github.io/edgechat-raft/setup.html#downloads):
   - Windows: double-click `raft-setup-windows.bat`
   - macOS or Linux: `sh raft-setup-mac-linux.sh`

   It lets the website reach Ollama on your machine (`OLLAMA_ORIGINS`), restarts Ollama, and downloads `qwen2.5:3b` (about 2 GB, once).
3. **Open the [Setup page](https://nivi9944.github.io/edgechat-raft/setup.html)** and press *Check again*. Three green dots means you're ready. If the browser asks to let the site reach your local network, allow it.

Without Ollama, Margin falls back to quote mode: it answers with the exact cited passages instead of a written reply. The gate, links, cards and constellation are identical either way.

### Fully offline

```bash
git clone https://github.com/nivi9944/edgechat-raft.git
cd edgechat-raft
python app.py            # Python 3.10+, no packages needed
```

It opens `http://127.0.0.1:8777`. Ollama allows pages served from localhost by default, so no extra setting is needed in this mode.

## How it works

```
 once per book (server side)                 every question (on your computer)
 ───────────────────────────                 ─────────────────────────────────
 public-domain text                          bookmarks in every book
   → passages with positions                   → spoiler gate removes anything past them
   → every alias of every figure               → BM25 search with alias expansion
     (Odysseus = Ulysses = "son of Laertes")   → small local model (Ollama) writes 2 to 4 sentences
   → first appearance per book                 → citation check: no valid citation, no answer
   → place cards with bundled photos
```

The gate runs **before** retrieval, so text past a bookmark never reaches the model. In EdgeChat the left column would be the 27B model building a pack per book; for this demo I authored the knowledge layer by hand and checked it against the actual translations.

## Results

24 questions over three reading states, plus 15 cross-name checks. Run them yourself on the [evaluation page](https://nivi9944.github.io/edgechat-raft/eval.html) or with `python eval/run_eval.py`.

| Version | Change | Spoiler leaks | Correct refusals | Grounded answers | Names resolved |
|---|---|---|---|---|---|
| v1 | Retrieval over every passage | 50% | 0/6 | 18/18 | 10/15 |
| v2 | Spoiler gate before retrieval | 0% | 0/6 | 18/18 | 10/15 |
| v3 | Alias table | 0% | 0/6 | 17/18 | 15/15 |
| **v4** | Citation check and refusals (ships) | **0%** | **5/6** | **17/18** | **15/15** |

## Repository layout

```
docs/            the website (GitHub Pages): reader, setup, evaluation, downloads
  js/engine.js     spoiler gate, retrieval, Margin pipeline (browser)
  js/app.js        reader UI
  data/pack.json   the book pack: passages, entities, place cards
raft/            the same engine in Python (reference implementation)
tools/           pack builder: fetch texts and images, build the pack
  authored/        hand-checked knowledge layer (aliases, appearances, place facts)
eval/            questions and the Python evaluation harness
packs/           raw texts, images and the built pack
app.py           offline server for docs/
```

### Rebuild the pack

```bash
python tools/fetch_texts.py     # Wikisource, public-domain translations
python tools/fetch_images.py    # Wikimedia Commons, with credits
python tools/build_packs.py
cp packs/pack.json docs/data/pack.json
```

## Credits

Texts: Samuel Butler (1898, 1900), H. W. Longfellow (1867) and Alfred Tennyson (1842), all public domain, via Wikisource.
Images: Wikimedia Commons, credited per image in `docs/images/credits.json`.
Model: [Qwen2.5 3B](https://ollama.com/library/qwen2.5) through [Ollama](https://ollama.com).

---

Built in one day for the EdgeChat Wizard role at Bayosthiti AI by **Nithin Vikkash S** (EE23B051, IIT Madras).
