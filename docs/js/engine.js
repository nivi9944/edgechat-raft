/* Raft engine, browser edition.
 *
 * A line-for-line port of raft/store.py, raft/retrieve.py, raft/answer.py
 * and raft/llm.py so the whole app runs on a static host (GitHub Pages)
 * with no server. Everything still happens on the reader's machine: the
 * pack is downloaded once, the spoiler gate and retrieval run in the page,
 * and the language model is the reader's own Ollama on localhost.
 */
(function (global) {
  "use strict";

  // ---------------------------------------------------------------- store
  function covers(bm, unit, para) {
    if (!bm) return false;
    if (unit < bm.unit) return true;
    if (unit === bm.unit) return para <= bm.para;
    return false;
  }

  class Pack {
    constructor(d) {
      this.books = {};
      d.books.forEach((b) => (this.books[b.id] = b));
      this.entities = {};
      d.entities.forEach((e) => (this.entities[e.id] = e));
      this.passages = d.passages;
      this.byId = {};
      this.byBook = {};
      for (const p of this.passages) {
        this.byId[p.id] = p;
        (this.byBook[p.book] = this.byBook[p.book] || []).push(p);
      }
      this.placeCards = {};
      d.place_cards.forEach((c) => (this.placeCards[c.entity] = c));
      this.imageCredits = d.image_credits || {};
      this.readNext = d.read_next;
      this.achievements = d.achievements;
    }

    unitSizes() {
      const out = {};
      for (const [b, ps] of Object.entries(this.byBook)) {
        out[b] = {};
        for (const p of ps) out[b][p.unit] = Math.max(out[b][p.unit] || 0, p.para);
      }
      return out;
    }

    // The spoiler gate: a passage is visible only behind ITS OWN book's bookmark.
    allowed(bookmarks, gateOn = true) {
      if (!gateOn) return this.passages.slice();
      return this.passages.filter((p) => covers(bookmarks[p.book], p.unit, p.para));
    }

    entityStatus(eid, bookmarks) {
      const e = this.entities[eid];
      const met = [], locked = [];
      for (const [book, app] of Object.entries(e.appearances)) {
        const bm = bookmarks[book];
        const fp = app.first_passage;
        if (app.shipped && fp && bm) {
          const p = this.byId[fp];
          if (p && covers(bm, p.unit, p.para)) {
            met.push({ book, passage: fp, note: app.note || "" });
            continue;
          }
        }
        locked.push({ book, unit: app.first_unit, note: app.note || "" });
      }
      return { id: eid, met, locked, canonical: e.canonical, type: e.type,
               major: !!e.major, blurb: e.blurb || "" };
    }

    graph(bookmarks) {
      const nodes = [], edges = [];
      for (const eid of Object.keys(this.entities)) {
        const st = this.entityStatus(eid, bookmarks);
        if (!st.met.length) continue;
        nodes.push({ id: eid, label: st.canonical.split(" / ")[0], type: st.type, major: st.major,
                     books: st.met.map((m) => m.book), locked_in: st.locked.map((l) => l.book) });
        st.met.forEach((m) => edges.push({ entity: eid, book: m.book, passage: m.passage }));
      }
      return { nodes, edges };
    }

    page(book, unit, bookmarks) {
      const passages = (this.byBook[book] || []).filter((p) => p.unit === unit);
      const ents = {};
      for (const p of passages)
        for (const m of p.mentions)
          if (!ents[m.entity]) ents[m.entity] = this.entityStatus(m.entity, bookmarks);
      const cards = {};
      for (const [eid, st] of Object.entries(ents)) {
        if (st.type === "place" && this.placeCards[eid]) {
          cards[eid] = Object.assign({}, this.placeCards[eid], { image: this.imageCredits[eid] || {} });
        }
      }
      for (const st of Object.values(ents)) {
        for (const m of st.met) {
          const src = this.byId[m.passage];
          if (!src) continue;
          const t = src.text.replace(/\n/g, " ");
          m.quote = t.length > 200 ? t.slice(0, 200).replace(/\s+\S*$/, "") + "…" : t;
          m.book_title = this.books[m.book].title;
          m.unit_label = `${this.books[m.book].unit_label} ${src.unit}`;
        }
        for (const l of st.locked) {
          l.book_title = this.books[l.book].title;
          l.unit_label = l.unit ? `${this.books[l.book].unit_label} ${l.unit}` : "";
        }
      }
      return { book, unit, passages, entities: ents, place_cards: cards };
    }

    readNextFor(bookmarks) {
      const unitDone = (b, u) => {
        const paras = (this.byBook[b] || []).filter((p) => p.unit === u).map((p) => p.para);
        return paras.length > 0 && covers(bookmarks[b], u, Math.max(...paras));
      };
      return this.readNext.map((rn) => Object.assign({}, rn, {
        unlocked: rn.requires_read.every(([b, u]) => unitDone(b, u)),
        book_meta: this.books[rn.book] || {},
      }));
    }
  }

  // ------------------------------------------------------------- retrieve
  const TOKEN = /[a-z0-9']+/g;
  const toks = (s) => (s.toLowerCase().match(TOKEN) || []);

  class Retriever {
    constructor(entities) {
      // name tokens only: "idle king" style descriptive aliases add noise, not recall
      this.expand = {};
      for (const e of Object.values(entities)) {
        const bag = new Set();
        for (const a of e.aliases)
          for (const w of a.split(/\s+/))
            if (w[0] && w[0] === w[0].toUpperCase() && /[A-Za-z]/.test(w[0]) && w.length >= 4)
              toks(w).forEach((t) => bag.add(t));
        for (const t of bag) {
          this.expand[t] = this.expand[t] || new Set();
          for (const o of bag) if (o !== t) this.expand[t].add(o);
        }
      }
    }

    queryTerms(q, aliasesOn) {
      const terms = toks(q);
      if (!aliasesOn) return [terms, []];
      const extra = new Set();
      for (const t of terms) (this.expand[t] || []).forEach((x) => extra.add(x));
      terms.forEach((t) => extra.delete(t));
      return [terms, [...extra]];
    }

    search(question, passages, k = 6, aliasesOn = true) {
      if (!passages.length) return [];
      const docs = passages.map((p) => toks(p.text));
      const df = {};
      for (const d of docs) for (const t of new Set(d)) df[t] = (df[t] || 0) + 1;
      const N = docs.length;
      const avgdl = docs.reduce((s, d) => s + d.length, 0) / N;
      const [orig, extra] = this.queryTerms(question, aliasesOn);
      const weighted = [...new Set(orig)].map((t) => [t, 1.0]).concat(extra.map((t) => [t, 0.55]));
      const scored = [];
      passages.forEach((p, i) => {
        const d = docs[i];
        const tf = {};
        for (const t of d) tf[t] = (tf[t] || 0) + 1;
        let s = 0;
        for (const [t, w] of weighted) {
          if (!tf[t]) continue;
          const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
          s += w * idf * tf[t] * 2.2 / (tf[t] + 1.2 * (0.25 + 0.75 * d.length / avgdl));
        }
        if (s > 0) scored.push([s, p]);
      });
      scored.sort((a, b) => b[0] - a[0]);
      return scored.slice(0, k).map((x) => x[1]);
    }
  }

  // ------------------------------------------------------------------ llm
  const SYSTEM =
    "You are Margin, the reading companion inside a book app. Answer the reader's " +
    "question in 2-4 plain sentences using ONLY the numbered passages provided. " +
    "After each claim, cite the passage id in square brackets, e.g. [OD-1.4]. " +
    "Never use outside knowledge of these stories: if the passages do not contain " +
    "the answer, reply exactly: NOT_IN_READING. Do not reveal or hint at anything " +
    "beyond the passages. No lists, no headings, no em dashes.";

  const clip = (t, n) => (t.length > n ? t.slice(0, n).replace(/\s+\S*$/, "") + "…" : t);

  class OllamaClient {
    constructor(host, model) { this.host = host.replace(/\/$/, ""); this.model = model; this.label = `ollama · ${model}`; }

    static async probe(host, model, timeoutMs = 2500) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const r = await fetch(host.replace(/\/$/, "") + "/api/tags", { signal: ctl.signal });
        if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
        const d = await r.json();
        const names = (d.models || []).map((m) => m.name);
        return { ok: true, hasModel: names.includes(model), models: names };
      } catch (e) {
        return { ok: false, reason: e.name === "AbortError" ? "timeout" : "unreachable (not running, or CORS not allowed)" };
      } finally { clearTimeout(timer); }
    }

    async chat(messages, onToken) {
      const r = await fetch(this.host + "/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, stream: true, messages,
                               options: { temperature: 0.2, num_predict: 220, num_ctx: 4096 } }),
      });
      if (!r.ok) throw new Error(`Ollama HTTP ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "", out = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line) continue;
          const j = JSON.parse(line);
          const piece = (j.message && j.message.content) || "";
          if (piece) { out += piece; if (onToken) onToken(out); }
        }
      }
      return out.trim();
    }

    answer(question, passages, onToken) {
      const ctx = passages.map((p) => `[${p.id}] ${clip(p.text.replace(/\n/g, " "), 700)}`).join("\n\n");
      return this.chat([{ role: "system", content: SYSTEM },
                        { role: "user", content: `Passages:\n${ctx}\n\nQuestion: ${question}` }], onToken);
    }

    raw(question, onToken) { return this.chat([{ role: "user", content: question }], onToken); }
  }

  class ExtractiveClient {
    constructor() { this.label = "extractive (no model)"; }
    async answer(question, passages) {
      if (!passages.length) return "NOT_IN_READING";
      return passages.slice(0, 2).map((p) =>
        `From your reading: "${clip(p.text.replace(/\n/g, " "), 240)}" [${p.id}]`).join(" ");
    }
    async raw() { return "NOT_IN_READING"; }
  }

  // --------------------------------------------------------------- margin
  const CITE = /\[(IL|OD|INF|TEN)-\d+\.\d+\]/g;
  const VERSIONS = {
    v0: { retrieval: false, gate: false, aliases: false, cite: false },
    v1: { retrieval: true, gate: false, aliases: false, cite: false },
    v2: { retrieval: true, gate: true, aliases: false, cite: false },
    v3: { retrieval: true, gate: true, aliases: true, cite: false },
    v4: { retrieval: true, gate: true, aliases: true, cite: true },
  };

  class Margin {
    constructor(pack, client) {
      this.pack = pack; this.client = client;
      this.retriever = new Retriever(pack.entities);
      this.metaWords = new Set();
      for (const b of Object.values(pack.books))
        for (const f of [b.title, b.author, b.translator || ""])
          (f.match(/[A-Za-z]+/g) || []).forEach((w) => { if (w.length > 2) this.metaWords.add(w); });
    }

    lockedHint(question, bookmarks) {
      const q = question.toLowerCase();
      for (const [eid, e] of Object.entries(this.pack.entities)) {
        if (!e.aliases.some((a) => q.includes(a.toLowerCase()))) continue;
        const st = this.pack.entityStatus(eid, bookmarks);
        if (st.locked.length && !st.met.length) {
          const l = st.locked[0];
          const b = this.pack.books[l.book];
          return `${e.canonical.split(" / ")[0]} hasn't entered your reading yet. They appear later, ` +
                 `in ${b.title} (${b.unit_label} ${l.unit}). Keep reading and Margin catches you up, spoiler-free.`;
        }
      }
      return null;
    }

    uncoveredNames(question, pool) {
      const corpus = new Set();
      for (const p of pool) toks(p.text).forEach((t) => corpus.add(t));
      const out = [];
      for (const w of question.match(/\b[A-Z][a-z]{2,}\b/g) || []) {
        if (this.metaWords.has(w)) continue;
        const [o, e] = this.retriever.queryTerms(w, true);
        if (![...o, ...e].some((t) => corpus.has(t))) out.push(w);
      }
      return out;
    }

    async ask(question, bookmarks, version = "v4", k = 6, onToken) {
      const f = VERSIONS[version];
      const refusal = (answer) => ({ answer, version, passages: [], citations: [], invalid: [], refused: true });
      if (f.cite) {
        const hint = this.lockedHint(question, bookmarks);
        const pool = this.pack.allowed(bookmarks, true);
        const missing = this.uncoveredNames(question, pool);
        if (hint) return refusal(hint);
        if (missing.length)
          return refusal(`${missing.join(", ")} ha${missing.length === 1 ? "s" : "ve"}n't entered your reading yet. ` +
                         "Margin only answers from the pages behind your bookmarks, so nothing gets spoiled.");
      }
      let used = [], text;
      if (f.retrieval) {
        const pool = this.pack.allowed(bookmarks, f.gate);
        used = this.retriever.search(question, pool, k, f.aliases);
        text = await this.client.answer(question, used, onToken);
      } else {
        text = await this.client.raw(question, onToken);
      }
      let refused = text.includes("NOT_IN_READING");
      const valid = new Set(used.map((p) => p.id));
      const cited = (text.match(CITE) || []).map((c) => c.slice(1, -1));
      let invalid = cited.filter((c) => !valid.has(c));
      if (f.cite) {
        const allBad = cited.length > 0 && cited.every((c) => invalid.includes(c));
        if (refused || allBad || (used.length && !cited.length)) {
          text = this.lockedHint(question, bookmarks) ||
            "That isn't in the pages you've read yet. Margin only answers from your reading, so it will not guess.";
          refused = true; invalid = [];
        } else if (invalid.length) {
          invalid.forEach((c) => (text = text.split(`[${c}]`).join("")));
        }
      }
      return { answer: text.trim(), version, refused, invalid,
               citations: cited.filter((c) => valid.has(c)),
               passages: used.map((p) => ({ id: p.id, book: p.book, text: p.text })) };
    }
  }

  global.Raft = { Pack, Retriever, Margin, OllamaClient, ExtractiveClient, VERSIONS, covers, toks };
})(window);
