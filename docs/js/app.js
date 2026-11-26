/* Raft reader UI (static edition). All state lives in this browser; the
   engine (engine.js) does the gating, retrieval and model calls locally. */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const BOOK_ART = { iliad: "quarrel_art", odyssey: "polyphemus_art", inferno: "dore_ulysses", tennyson: "flaxman_ship" };
  const SUGGESTIONS = {
    iliad: ["Why are Achilles and Agamemnon fighting?", "Who is Chryses?", "What does Thetis ask Jove?"],
    odyssey: ["Who is Telemachus?", "How does Ulysses escape the cave?", "What happened to Agamemnon?"],
    inferno: ["Who is this Ulysses?", "Why is Ulysses inside a flame?", "What happens with the Sirens?", "What are the Pillars of Hercules?"],
  };
  const CFG_KEY = "raft.cfg", STATE_KEY = "raft.state";
  const DEFAULT_CFG = { host: "http://localhost:11434", model: "qwen2.5:3b" };

  const S = {
    pack: null, margin: null, sizes: {}, client: null, modelOk: false,
    view: { book: "inferno", unit: 26 }, bookmarks: {}, seenLinks: new Set(),
    page: null, graph: null, pendingFlash: null,
  };

  const cfg = () => Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(CFG_KEY) || "{}"));

  function defaults() {
    const z = S.sizes;
    return {
      iliad: { unit: 1, para: z.iliad[1] },
      odyssey: { unit: 9, para: Math.floor(z.odyssey[9] * 0.55) },
      inferno: { unit: 26, para: 1 },
      tennyson: { unit: 1, para: 0 },
    };
  }
  function save() {
    localStorage.setItem(STATE_KEY, JSON.stringify({ bookmarks: S.bookmarks, seen: [...S.seenLinks], view: S.view }));
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STATE_KEY));
      if (d && d.bookmarks) { S.bookmarks = d.bookmarks; S.seenLinks = new Set(d.seen || []); S.view = d.view || S.view; return true; }
    } catch (e) {}
    return false;
  }
  window.raftReset = () => { localStorage.removeItem(STATE_KEY); location.reload(); };

  /* ---------------- shelf ---------------- */
  function flat(bookId) {
    const out = [];
    const units = Object.keys(S.sizes[bookId] || {}).map(Number).sort((a, c) => a - c);
    for (const u of units) for (let p = 0; p <= S.sizes[bookId][u]; p++) if (p > 0 || u === units[0]) out.push({ unit: u, para: p });
    return out;
  }
  function flatIndex(bookId, bm) {
    let best = 0;
    flat(bookId).forEach((x, i) => { if (x.unit < bm.unit || (x.unit === bm.unit && x.para <= bm.para)) best = i; });
    return best;
  }
  function renderShelf() {
    const el = $("#books"); el.innerHTML = "";
    for (const b of Object.values(S.pack.books)) {
      if (b.read_next_only) continue;
      const bm = S.bookmarks[b.id], f = flat(b.id), idx = flatIndex(b.id, bm);
      const pct = Math.round((idx / Math.max(1, f.length - 1)) * 100);
      const div = document.createElement("div");
      div.className = "book" + (S.view.book === b.id ? " active" : "");
      div.innerHTML = `<div class="t">${b.title}</div><div class="a">${b.author}</div>
        <div class="prog"><i style="width:${pct}%"></i></div>
        <input type="range" min="0" max="${f.length - 1}" value="${idx}" aria-label="Reading position in ${b.title}">
        <div class="pos">${b.unit_label} ${bm.unit} · ¶${bm.para} · ${pct}%</div>`;
      div.addEventListener("click", (e) => { if (e.target.tagName !== "INPUT") { S.view = { book: b.id, unit: bm.unit }; save(); refresh(); } });
      div.querySelector("input").addEventListener("input", (e) => {
        const pos = f[+e.target.value];
        S.bookmarks[b.id] = { unit: pos.unit, para: pos.para };
        save(); refresh();
      });
      el.appendChild(div);
    }
  }
  function achievedNow() {
    const got = new Set();
    if (!S.graph) return got;
    for (const a of S.pack.achievements) {
      const n = S.graph.nodes.find((x) => x.id === a.entity);
      if (n && n.books.length >= a.needs_books) got.add(a.id);
    }
    return got;
  }
  function renderAchievements() {
    const got = achievedNow();
    $("#achs").innerHTML = S.pack.achievements.map((a) =>
      `<div class="ach ${got.has(a.id) ? "" : "locked"}"><b>${got.has(a.id) ? "🏅" : "🔒"} ${a.title}</b>${a.desc}</div>`).join("");
  }

  /* ---------------- reader ---------------- */
  function statusClass(st) {
    const cur = S.view.book;
    if (st.met.some((m) => m.book !== cur)) return "m-cross";
    if (st.locked.some((l) => l.book !== cur)) return "m-lock";
    if (st.type === "place" && S.page.place_cards[st.id]) return "m-place";
    return null;
  }
  function markup(p) {
    const ents = S.page.entities;
    let out = "", last = 0, end = -1;
    for (const m of [...p.mentions].sort((a, c) => a.start - c.start)) {
      if (m.start < end) continue;
      const st = ents[m.entity]; if (!st) continue;
      const cls = statusClass(st); if (!cls) continue;
      out += esc(p.text.slice(last, m.start));
      out += `<span class="${cls}" data-e="${m.entity}" tabindex="0">${esc(p.text.slice(m.start, m.end))}${cls === "m-lock" ? "🔒" : ""}</span>`;
      last = m.end; end = m.end;
    }
    return out + esc(p.text.slice(last));
  }
  function renderReader() {
    const { book, unit } = S.view;
    S.page = S.pack.page(book, unit, S.bookmarks);
    const meta = S.pack.books[book];
    $("#crumb").textContent = `Books › ${meta.title} › ${meta.unit_label} ${unit}`;
    $("#unithead").innerHTML = `<div class="k">${meta.author}</div><h1>${meta.title} · ${meta.unit_label} ${unit}</h1>
      <div class="tr">${meta.translator || ""} · public domain · book pack stored in this browser</div>`;
    const bm = S.bookmarks[book];
    const wrap = $("#passages"); wrap.innerHTML = "";
    for (const p of S.page.passages) {
      const read = Raft.covers(bm, p.unit, p.para);
      const div = document.createElement("div");
      div.className = "passage" + (read ? "" : " unread") + (p.unit === bm.unit && p.para === bm.para ? " current" : "");
      div.id = "p-" + p.id;
      div.innerHTML = read ? markup(p) : esc(p.text);
      wrap.appendChild(div);
    }
    bindHovers();
    renderSuggestions();
    const cur = document.querySelector(".passage.current");
    if (cur) cur.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  /* ---------------- hover cards ---------------- */
  function bindHovers() {
    document.querySelectorAll(".m-place,.m-cross,.m-lock").forEach((el) => {
      el.addEventListener("mouseenter", () => showHover(el));
      el.addEventListener("focus", () => showHover(el));
      el.addEventListener("mouseleave", () => setTimeout(() => { if (!$("#hovercard").matches(":hover")) hideHover(); }, 150));
      el.addEventListener("blur", hideHover);
    });
  }
  $("#hovercard").addEventListener("mouseleave", hideHover);
  function showHover(el) {
    const st = S.page.entities[el.dataset.e];
    const cur = S.view.book, name = st.canonical.split(" / ")[0];
    let html;
    if (el.classList.contains("m-place")) {
      const c = S.page.place_cards[st.id];
      const badge = { real: "✓ Real place", debated: "⚠ Identification debated", mythical: "✦ Mythical" }[c.certainty];
      html = `${c.image && c.image.file ? `<img src="images/${c.image.file}" alt="${esc(c.title)}">` : ""}
        <div class="body"><span class="cert ${c.certainty}">${badge}</span><h4>${c.title}</h4>
        <ul>${c.facts.map((f) => `<li>${f}</li>`).join("")}</ul></div>
        ${c.image && c.image.artist ? `<div class="credit">📷 ${esc(c.image.artist)} · ${c.image.license} · Wikimedia Commons · stored offline</div>` : ""}`;
    } else {
      const metOther = st.met.filter((m) => m.book !== cur), lockOther = st.locked.filter((l) => l.book !== cur);
      html = `<div class="body"><h4>${st.canonical}</h4>`;
      if (metOther.length) {
        const m = metOther[0];
        html += `<div class="met">🦦 You met ${name} in ${m.book_title}, ${m.unit_label}</div>
          <div class="quote">“${esc(m.quote || "")}”</div>
          <ul>${metOther.map((x) => `<li>${x.book_title}: ${x.note}</li>`).join("")}</ul>`;
      }
      if (lockOther.length) {
        const l = lockOther[0], where = `${l.book_title}${l.unit_label ? " (" + l.unit_label + ")" : ""}`;
        html += metOther.length
          ? `<div class="lockline">🔒 Also appears in ${where}, past your bookmark, so that thread stays locked for now.</div>`
          : `<div class="lockline">🔒 <b>No spoilers.</b> ${name} appears later, in ${where}, past your bookmark. Raft connects the thread the moment you get there.</div>`;
      }
      html += "</div>";
    }
    const hc = $("#hovercard");
    hc.innerHTML = html; hc.style.display = "block";
    const r = el.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 340, r.left);
    const y = r.bottom + 340 < window.innerHeight ? r.bottom + 8 : r.top - hc.offsetHeight - 8;
    hc.style.left = x + "px"; hc.style.top = Math.max(8, y) + "px";
  }
  function hideHover() { $("#hovercard").style.display = "none"; }

  /* ---------------- continue reading / link card ---------------- */
  $("#continue").addEventListener("click", () => {
    const book = S.view.book, bm = S.bookmarks[book], max = S.sizes[book][bm.unit];
    if (bm.para >= max) { chapterEnd(); return; }
    bm.para += 1; save(); refresh(false);
    const p = S.page.passages.find((x) => x.unit === bm.unit && x.para === bm.para);
    if (!p) return;
    if (bm.para === max) setTimeout(chapterEnd, 900);
    for (const m of p.mentions) {
      const st = S.page.entities[m.entity];
      if (!st || !st.major) continue;
      const metOther = st.met.filter((x) => x.book !== book);
      if (metOther.length && !S.seenLinks.has(m.entity)) {
        S.seenLinks.add(m.entity); save();
        showLinkCard(st, metOther[0], book);
        break;
      }
    }
  });
  let lcTimer = null;
  function showLinkCard(st, met, curBook) {
    $("#lc-img1").src = `images/${BOOK_ART[met.book] || "flaxman_ship"}.jpg`;
    $("#lc-img2").src = `images/${BOOK_ART[curBook] || "dore_ulysses"}.jpg`;
    $("#lc-title").textContent = `You already know ${st.canonical.split(" / ")[0]}`;
    $("#lc-text").textContent = `${met.book_title}, ${met.unit_label}: ${met.note} The same ${st.type === "place" ? "place" : "figure"} surfaces again here. Two books, one thread.`;
    S.pendingFlash = st.id;
    $("#linkcard").classList.add("show");
    clearTimeout(lcTimer);
    lcTimer = setTimeout(() => hideLinkCard(true), 7000);
  }
  function hideLinkCard(flash) {
    clearTimeout(lcTimer);
    $("#linkcard").classList.remove("show");
    if (flash && S.pendingFlash) { const id = S.pendingFlash; setTimeout(() => raftFlash(id), 450); }
    S.pendingFlash = null;
  }
  window.hideLinkCard = hideLinkCard;

  /* ---------------- constellation ---------------- */
  function hubPositions(w, h) {
    const ids = Object.values(S.pack.books).filter((b) => !b.read_next_only).map((b) => b.id);
    const cx = w / 2, cy = h / 2 - 8, R = Math.min(w, h) / 3.3, pos = {};
    ids.forEach((id, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / ids.length;
      pos[id] = { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) };
    });
    return pos;
  }
  function drawGraph(svg, g, highlight) {
    const r0 = svg.getBoundingClientRect();
    const w = Math.max(360, r0.width || 560), h = Math.max(320, r0.height || 360);
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const cx = w / 2, cy = h / 2, hubs = hubPositions(w, h);
    const multi = g.nodes.filter((n) => n.books.length > 1);
    const perBook = {};
    const single = g.nodes.filter((n) => n.books.length === 1).filter((n) => {
      const b = n.books[0]; perBook[b] = (perBook[b] || 0) + 1; return n.major || perBook[b] <= 5;
    });
    const pos = {};
    multi.forEach((n, i) => {
      const pts = n.books.map((b) => hubs[b]).filter(Boolean);
      const x = pts.reduce((s, p) => s + p.x, 0) / pts.length, y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      pos[n.id] = { x: x + (i - (multi.length - 1) / 2) * 26, y: y + (i % 2 ? 24 : -24) };
    });
    const byBook = {};
    single.forEach((n) => (byBook[n.books[0]] = [...(byBook[n.books[0]] || []), n]));
    for (const b in byBook) {
      const hub = hubs[b]; if (!hub) continue;
      const base = Math.atan2(hub.y - cy, hub.x - cx), arr = byBook[b];
      arr.forEach((n, i) => { const a = base + (i - (arr.length - 1) / 2) * 0.55; pos[n.id] = { x: hub.x + 78 * Math.cos(a), y: hub.y + 78 * Math.sin(a) }; });
    }
    for (const id in pos) { pos[id].x = Math.min(w - 46, Math.max(46, pos[id].x)); pos[id].y = Math.min(h - 26, Math.max(30, pos[id].y)); }
    let edges = "", nodes = "", hubsSvg = "";
    for (const n of g.nodes) {
      const p1 = pos[n.id]; if (!p1) continue;
      for (const b of n.books) {
        const p2 = hubs[b]; if (!p2) continue;
        const isNew = highlight && n.id === highlight;
        edges += `<line class="gedge${isNew ? " new" : ""}" x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}">${isNew ? '<animate attributeName="stroke-opacity" values="0;1;0.6;1" dur="1.2s"/>' : ""}</line>`;
      }
      for (const b of n.locked_in || []) {
        const p2 = hubs[b]; if (!p2) continue;
        edges += `<line class="gedge" stroke-dasharray="4 5" stroke="#9aa0b5" x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}"/>`;
      }
    }
    for (const id in hubs) {
      const b = S.pack.books[id], read = S.bookmarks[id] && flatIndex(id, S.bookmarks[id]) > 0;
      hubsSvg += `<g class="gbook"><circle cx="${hubs[id].x}" cy="${hubs[id].y}" r="26" fill="${read ? "#e3e4f7" : "#f0f0f6"}" stroke="#7b7fd4" stroke-width="${read ? 2 : 1}" stroke-dasharray="${read ? "0" : "3 4"}"/>
        <text x="${hubs[id].x}" y="${hubs[id].y + 42}">${b.title.toUpperCase()}</text>
        <text x="${hubs[id].x}" y="${hubs[id].y + 5}" font-size="15">📖</text></g>`;
    }
    for (const n of g.nodes) {
      const p = pos[n.id]; if (!p) continue;
      const r = n.major ? 9 : 6, hl = highlight && n.id === highlight;
      nodes += `<g class="gnode${n.major ? " major" : ""}"><circle cx="${p.x}" cy="${p.y}" r="${r}" ${hl ? 'stroke="#e8b64c" stroke-width="3"' : ""}/><text x="${p.x}" y="${p.y - r - 4}">${n.label}</text></g>`;
    }
    svg.innerHTML = edges + hubsSvg + nodes;
  }
  function renderGraph(highlight) {
    S.graph = S.pack.graph(S.bookmarks);
    drawGraph($("#graphsvg"), S.graph, highlight);
    renderAchievements();
  }
  function raftFlash(id) {
    renderGraph(id);
    const n = S.graph.nodes.find((x) => x.id === id);
    $("#ov-title").innerHTML = 'Your raft grew <span class="otter">🦦</span>';
    $("#ov-sub").textContent = n ? `${n.label} now holds ${n.books.length} of your books together.` : "";
    $("#ov-achs").innerHTML = "";
    $("#overlay").classList.add("show");
    drawGraph($("#ov-svg"), S.graph, id);
    setTimeout(closeOverlay, 3400);
  }
  function chapterEnd() {
    renderGraph(null);
    const got = achievedNow();
    $("#ov-title").innerHTML = 'Chapter complete. Your raft grew <span class="otter">🦦</span>';
    $("#ov-sub").textContent = "Every line below is a thread Raft can now follow for you, spoiler-free.";
    $("#ov-achs").innerHTML = S.pack.achievements.filter((a) => got.has(a.id)).map((a) => `<span class="ach-pop">🏅 ${a.title}</span>`).join("");
    $("#overlay").classList.add("show");
    drawGraph($("#ov-svg"), S.graph, null);
    renderNext();
  }
  function closeOverlay() { $("#overlay").classList.remove("show"); }
  window.closeOverlay = closeOverlay;

  /* ---------------- margin chat ---------------- */
  function renderSuggestions() {
    const el = $("#suggest");
    el.innerHTML = (SUGGESTIONS[S.view.book] || []).map((s) => `<button>${s}</button>`).join("");
    el.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { $("#q").value = b.textContent; ask(); }));
  }
  const linkCites = (t) => esc(t).replace(/\[((IL|OD|INF|TEN)-\d+\.\d+)\]/g, (_, id) => `<span class="cite" data-p="${id}">[${id}]</span>`);
  let busy = false;
  async function ask() {
    const q = $("#q").value.trim();
    if (!q || busy) return;
    busy = true; $("#q").value = ""; $("#send").disabled = true;
    const log = $("#chatlog");
    log.insertAdjacentHTML("beforeend", `<div class="msg user">${esc(q)}</div>`);
    const bubble = document.createElement("div");
    bubble.className = "msg bot";
    bubble.textContent = S.modelOk ? "🦦 reading back through your pages…" : "🦦 searching your pages…";
    log.appendChild(bubble); log.scrollTop = log.scrollHeight;
    const t0 = performance.now();
    try {
      const r = await S.margin.ask(q, S.bookmarks, "v4", 6, (partial) => {
        if (!partial.includes("NOT_IN")) { bubble.textContent = partial; log.scrollTop = log.scrollHeight; }
      });
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      bubble.className = r.refused ? "msg bot refusal" : "msg bot";
      bubble.innerHTML = linkCites(r.answer) + (r.refused ? "" :
        `<div class="src">from ${r.passages.length} passages behind your bookmarks · ${S.client.label} · ${secs}s</div>`);
      bubble.querySelectorAll(".cite").forEach((c) => c.addEventListener("click", () => jump(c.dataset.p)));
    } catch (e) {
      bubble.className = "msg bot refusal";
      bubble.textContent = "Margin could not reach the model (" + e.message + "). Check the Setup page.";
    }
    log.scrollTop = log.scrollHeight;
    busy = false; $("#send").disabled = false;
  }
  $("#send").addEventListener("click", ask);
  $("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") ask(); });
  function jump(pid) {
    const [pref, rest] = pid.split("-");
    S.view = { book: { IL: "iliad", OD: "odyssey", INF: "inferno", TEN: "tennyson" }[pref], unit: parseInt(rest, 10) };
    save(); refresh(false);
    const el = document.getElementById("p-" + pid);
    if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.style.background = "#fdf6e3"; setTimeout(() => (el.style.background = ""), 1600); }
  }

  /* ---------------- read next ---------------- */
  function renderNext() {
    $("#nextlist").innerHTML = S.pack.readNextFor(S.bookmarks).map((s) => `
      <div class="rn ${s.unlocked ? "" : "locked"}">
        <div class="len">${s.unlocked ? "🦦 UNLOCKED FOR YOU" : "🔒 Keep reading to unlock"} · ${s.length}</div>
        <h4>${s.book_meta.title} · ${s.book_meta.author}</h4><p>${s.pitch}</p></div>`).join("");
  }

  /* ---------------- tabs / boot ---------------- */
  document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.remove("on"));
    document.querySelectorAll(".tabpane").forEach((x) => x.classList.remove("on"));
    b.classList.add("on"); $("#pane-" + b.dataset.t).classList.add("on");
    if (b.dataset.t === "raft") renderGraph(null);
    if (b.dataset.t === "next") renderNext();
  }));

  function refresh(doGraph = true) { renderShelf(); renderReader(); if (doGraph) renderGraph(null); else renderAchievements(); }

  async function connectModel() {
    const c = cfg();
    const probe = await Raft.OllamaClient.probe(c.host, c.model);
    S.modelOk = probe.ok && probe.hasModel;
    S.client = S.modelOk ? new Raft.OllamaClient(c.host, c.model) : new Raft.ExtractiveClient();
    S.margin = new Raft.Margin(S.pack, S.client);
    const badge = $("#modelbadge");
    badge.className = "badge " + (S.modelOk ? "ok" : "warn");
    badge.innerHTML = S.modelOk
      ? `⚡ 100% on-device · <b>${esc(c.model)}</b>`
      : `⚠ model not connected · <b>quote mode</b> · set up →`;
    badge.title = S.modelOk ? "Ollama is answering locally on this computer" :
      (probe.ok ? `Ollama is running but ${c.model} is not pulled yet` : `Ollama ${probe.reason}`);
  }

  (async function boot() {
    const d = await fetch("data/pack.json").then((r) => r.json());
    S.pack = new Raft.Pack(d);
    S.sizes = S.pack.unitSizes();
    if (!load()) S.bookmarks = defaults();
    S.client = new Raft.ExtractiveClient();
    S.margin = new Raft.Margin(S.pack, S.client);
    refresh();
    await connectModel();
  })();
})();
