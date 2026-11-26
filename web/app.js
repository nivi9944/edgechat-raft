/* Raft frontend. All reading state lives client-side (localStorage), the
   server is authoritative for gating: every API call carries the bookmarks
   and only ever receives what sits behind them. */

const $ = (s) => document.querySelector(s);
const API = (p) => fetch(p).then((r) => r.json());

const BOOK_ART = { iliad: "quarrel_art", odyssey: "polyphemus_art", inferno: "dore_ulysses", tennyson: "flaxman_ship" };
const SUGGESTIONS = {
  iliad: ["Why are Achilles and Agamemnon fighting?", "Who is Chryses?", "What does Thetis ask Jove?"],
  odyssey: ["Who is Telemachus?", "How does Ulysses escape the cave?", "What happened to Agamemnon?"],
  inferno: ["Who is this Ulysses?", "Who is Circe?", "Why is Ulysses inside a flame?", "What are the Pillars of Hercules?"],
};

let S = {
  books: [], sizes: {}, model: "…", achievements: [],
  view: { book: "inferno", unit: 26 },
  bookmarks: {},          // {book: {unit, para}}
  seenLinks: new Set(),   // entities whose slide-in card already showed
  page: null, graph: null,
  pendingFlash: null,     // entity id to flash on the constellation after a card
};

function defaults() {
  const bm = {};
  for (const b of S.books) {
    if (b.read_next_only) continue;
    const units = Object.keys(S.sizes[b.id] || {}).map(Number).sort((a, c) => a - c);
    bm[b.id] = { unit: units[0] || 1, para: 0 };
  }
  // demo state: Iliad I finished, Odyssey IX half-read, Inferno just opened
  if (bm.iliad) bm.iliad = { unit: 1, para: S.sizes.iliad[1] };
  if (bm.odyssey) bm.odyssey = { unit: 9, para: Math.floor((S.sizes.odyssey[9] || 10) * 0.55) };
  if (bm.inferno) bm.inferno = { unit: 26, para: 1 };
  return bm;
}
const bmParam = () => encodeURIComponent(JSON.stringify(S.bookmarks));
function save() {
  localStorage.setItem("raft", JSON.stringify({ bookmarks: S.bookmarks, seen: [...S.seenLinks], view: S.view }));
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem("raft"));
    if (d && d.bookmarks) { S.bookmarks = d.bookmarks; S.seenLinks = new Set(d.seen || []); S.view = d.view || S.view; return true; }
  } catch (e) {}
  return false;
}

/* ---------------- shelf ---------------- */
function flat(bookId) { // flattened (unit,para) positions for the slider
  const out = [];
  const units = Object.keys(S.sizes[bookId] || {}).map(Number).sort((a, c) => a - c);
  for (const u of units) for (let p = 0; p <= S.sizes[bookId][u]; p++) if (p > 0 || u === units[0]) out.push({ unit: u, para: p });
  return out;
}
function flatIndex(bookId, bm) {
  const f = flat(bookId);
  let best = 0;
  f.forEach((x, i) => { if (x.unit < bm.unit || (x.unit === bm.unit && x.para <= bm.para)) best = i; });
  return best;
}
function renderShelf() {
  const el = $("#books"); el.innerHTML = "";
  for (const b of S.books) {
    if (b.read_next_only) continue;
    const bm = S.bookmarks[b.id];
    const f = flat(b.id), idx = flatIndex(b.id, bm);
    const pct = Math.round((idx / Math.max(1, f.length - 1)) * 100);
    const div = document.createElement("div");
    div.className = "book" + (S.view.book === b.id ? " active" : "");
    div.innerHTML = `<div class="t">${b.title}</div><div class="a">${b.author}</div>
      <div class="prog"><i style="width:${pct}%"></i></div>
      <input type="range" min="0" max="${f.length - 1}" value="${idx}">
      <div class="pos">${b.unit_label} ${bm.unit} · ¶${bm.para} · ${pct}%</div>`;
    div.addEventListener("click", (e) => { if (e.target.tagName !== "INPUT") { S.view = { book: b.id, unit: bm.unit }; refresh(); } });
    div.querySelector("input").addEventListener("input", (e) => {
      const pos = f[+e.target.value];
      S.bookmarks[b.id] = { unit: pos.unit, para: pos.para };
      save(); refresh();
    });
    el.appendChild(div);
  }
}
function renderAchievements() {
  const el = $("#achs"); el.innerHTML = "";
  const got = achievedNow();
  for (const a of S.achievements) {
    const on = got.has(a.id);
    el.insertAdjacentHTML("beforeend",
      `<div class="ach ${on ? "" : "locked"}"><b>${on ? "🏅" : "🔒"} ${a.title}</b>${a.desc}</div>`);
  }
}
function achievedNow() {
  const got = new Set();
  if (!S.graph) return got;
  for (const a of S.achievements) {
    const n = S.graph.nodes.find((x) => x.id === a.entity);
    if (n && n.books.length >= a.needs_books) got.add(a.id);
  }
  return got;
}

/* ---------------- reader ---------------- */
function statusClass(st) {
  const cur = S.view.book;
  const metOther = st.met.some((m) => m.book !== cur);
  const lockOther = st.locked.some((l) => l.book !== cur);
  if (metOther) return "m-cross";
  if (lockOther) return "m-lock";
  if (st.type === "place" && S.page.place_cards[st.id]) return "m-place";
  return null;
}
function markup(p) {
  const ents = S.page.entities;
  let t = p.text, out = "", last = 0;
  const ms = [...p.mentions].sort((a, c) => a.start - c.start);
  let end = -1;
  for (const m of ms) {
    if (m.start < end) continue; // overlap guard
    const st = ents[m.entity]; if (!st) continue;
    let cls = statusClass(st);
    if (cls === "m-cross" || cls === "m-lock") { /* keep */ }
    else if (st.type === "place" && S.page.place_cards[m.entity]) cls = "m-place";
    if (!cls) continue;
    out += esc(t.slice(last, m.start));
    out += `<span class="${cls}" data-e="${m.entity}">${esc(t.slice(m.start, m.end))}${cls === "m-lock" ? "🔒" : ""}</span>`;
    last = m.end; end = m.end;
  }
  out += esc(t.slice(last));
  return out;
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function renderReader() {
  const { book, unit } = S.view;
  S.page = await API(`/api/page?book=${book}&unit=${unit}&bm=${bmParam()}`);
  const meta = S.books.find((b) => b.id === book);
  $("#crumb").textContent = `Books › ${meta.title} › ${meta.unit_label} ${unit}`;
  $("#unithead").innerHTML = `<div class="k">${meta.author}</div><h1>${meta.title} · ${meta.unit_label} ${unit}</h1>
    <div class="tr">${meta.translator || ""} · public domain · pack built offline</div>`;
  const bm = S.bookmarks[book];
  const wrap = $("#passages"); wrap.innerHTML = "";
  for (const p of S.page.passages) {
    const read = p.unit < bm.unit || (p.unit === bm.unit && p.para <= bm.para);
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
    el.addEventListener("mouseenter", (e) => showHover(el, e));
    el.addEventListener("mouseleave", () => setTimeout(() => { if (!$("#hovercard").matches(":hover")) hideHover(); }, 150));
  });
  $("#hovercard").addEventListener("mouseleave", hideHover);
}
function showHover(el, e) {
  const st = S.page.entities[el.dataset.e];
  const hc = $("#hovercard");
  let html = "";
  const cur = S.view.book;
  if (el.classList.contains("m-place")) {
    const c = S.page.place_cards[st.id];
    const img = c.image && c.image.file ? `<img src="/images/${c.image.file}" alt="">` : "";
    const badge = { real: "✓ Real place", debated: "⚠ Identification debated", mythical: "✦ Mythical" }[c.certainty];
    html = `${img}<div class="body"><span class="cert ${c.certainty}">${badge}</span>
      <h4>${c.title}</h4><ul>${c.facts.map((f) => `<li>${f}</li>`).join("")}</ul></div>
      ${c.image && c.image.artist ? `<div class="credit">📷 ${esc(c.image.artist)} · ${c.image.license} · Wikimedia Commons · bundled offline</div>` : ""}`;
  } else {
    const metOther = st.met.filter((m) => m.book !== cur);
    const lockOther = st.locked.filter((l) => l.book !== cur);
    html = `<div class="body"><h4>${st.canonical}</h4>`;
    if (metOther.length) {
      const m = metOther[0];
      html += `<div class="met">🦦 You met ${st.canonical.split(" / ")[0]} in ${m.book_title}, ${m.unit_label}</div>
        <div class="quote">“${esc(m.quote || "")}”</div>
        <ul>${st.met.filter((x) => x.book !== cur).map((x) => `<li>${x.book_title}: ${x.note}</li>`).join("")}</ul>`;
    }
    if (lockOther.length && !metOther.length) {
      const l = lockOther[0];
      html += `<div class="lockline">🔒 <b>No spoilers.</b> ${st.canonical.split(" / ")[0]} appears later, in ${l.book_title}${l.unit_label ? " (" + l.unit_label + ")" : ""}, past your bookmark. Raft connects the thread the moment you get there.</div>`;
    } else if (lockOther.length) {
      const l = lockOther[0];
      html += `<div class="lockline">🔒 Also appears in ${l.book_title}${l.unit_label ? " (" + l.unit_label + ")" : ""}, past your bookmark, so that thread stays locked for now.</div>`;
    }
    html += "</div>";
  }
  hc.innerHTML = html;
  hc.style.display = "block";
  const r = el.getBoundingClientRect();
  const x = Math.min(window.innerWidth - 340, r.left);
  const y = r.bottom + 330 < window.innerHeight ? r.bottom + 8 : r.top - hc.offsetHeight - 8;
  hc.style.left = x + "px"; hc.style.top = Math.max(8, y) + "px";
}
function hideHover() { $("#hovercard").style.display = "none"; }

/* ---------------- continue reading / link cards ---------------- */
$("#continue").addEventListener("click", async () => {
  const { book } = S.view;
  const bm = S.bookmarks[book];
  const max = S.sizes[book][bm.unit];
  if (bm.para >= max) { chapterEnd(); return; }
  bm.para += 1; save();
  await refresh(false);
  const p = S.page.passages.find((x) => x.unit === bm.unit && x.para === bm.para);
  if (!p) return;
  if (bm.para === max) { setTimeout(chapterEnd, 900); }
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
  $("#lc-img1").src = `/images/${BOOK_ART[met.book] || "flaxman_ship"}.jpg`;
  $("#lc-img2").src = `/images/${BOOK_ART[curBook] || "dore_ulysses"}.jpg`;
  $("#lc-title").textContent = `You already know ${st.canonical.split(" / ")[0]}`;
  $("#lc-text").textContent = `${met.book_title}, ${met.unit_label}: ${met.note} Here ${st.type === "place" ? "it" : "the same " + (st.type === "place" ? "place" : "figure")} surfaces again. Two books, one thread.`;
  S.pendingFlash = st.id;
  $("#linkcard").classList.add("show");
  clearTimeout(lcTimer);
  lcTimer = setTimeout(() => hideLinkCard(true), 7000);
}
function hideLinkCard(flash) {
  clearTimeout(lcTimer);
  $("#linkcard").classList.remove("show");
  if (flash && S.pendingFlash) { setTimeout(() => raftFlash(S.pendingFlash), 450); S.pendingFlash = null; }
}

/* ---------------- constellation ---------------- */
function hubPositions(w, h) {
  const ids = S.books.filter((b) => !b.read_next_only).map((b) => b.id);
  const cx = w / 2, cy = h / 2 - 8, R = Math.min(w, h) / 3.3;
  const pos = {};
  ids.forEach((id, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / ids.length;
    pos[id] = { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) };
  });
  return pos;
}
function drawGraph(svg, g, highlight) {
  const r0 = svg.getBoundingClientRect();
  const w = Math.max(360, r0.width || svg.clientWidth || 560);
  const h = Math.max(320, r0.height || svg.clientHeight || 360);
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.innerHTML = "";
  const cx = w / 2, cy = h / 2;
  const hubs = hubPositions(w, h);
  const multi = g.nodes.filter((n) => n.books.length > 1);
  let single = g.nodes.filter((n) => n.books.length === 1);
  // keep the map readable: majors + first few minors per book
  const perBook = {};
  single = single.filter((n) => {
    const b = n.books[0];
    perBook[b] = (perBook[b] || 0) + 1;
    return n.major || perBook[b] <= 5;
  });
  const nodePos = {};
  // multi-book nodes: midpoint of their hubs, spread sideways
  multi.forEach((n, i) => {
    const pts = n.books.map((b) => hubs[b]).filter(Boolean);
    let x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    let y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const off = (i - (multi.length - 1) / 2);
    nodePos[n.id] = { x: x + off * 26, y: y + (i % 2 ? 24 : -24) };
  });
  // single-book nodes: fan on the OUTER side of their hub (away from centre)
  const byBook = {};
  single.forEach((n) => (byBook[n.books[0]] = [...(byBook[n.books[0]] || []), n]));
  for (const b in byBook) {
    const hub = hubs[b]; if (!hub) continue;
    const base = Math.atan2(hub.y - cy, hub.x - cx);
    const arr = byBook[b];
    arr.forEach((n, i) => {
      const a = base + (i - (arr.length - 1) / 2) * 0.55;
      nodePos[n.id] = { x: hub.x + 78 * Math.cos(a), y: hub.y + 78 * Math.sin(a) };
    });
  }
  for (const id in nodePos) { // keep labels inside the canvas
    nodePos[id].x = Math.min(w - 46, Math.max(46, nodePos[id].x));
    nodePos[id].y = Math.min(h - 26, Math.max(30, nodePos[id].y));
  }
  let edges = "", nodes = "", hubsSvg = "";
  for (const n of g.nodes) {
    for (const b of n.books) {
      const p1 = nodePos[n.id], p2 = hubs[b];
      if (!p1 || !p2) continue;
      const isNew = highlight && n.id === highlight;
      edges += `<line class="gedge${isNew ? " new" : ""}" x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}">${isNew ? '<animate attributeName="stroke-opacity" values="0;1;0.6;1" dur="1.2s"/>' : ""}</line>`;
    }
    for (const b of n.locked_in || []) {
      const p1 = nodePos[n.id], p2 = hubs[b];
      if (!p1 || !p2) continue;
      edges += `<line class="gedge" stroke-dasharray="4 5" stroke="#9aa0b5" x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}"/>`;
    }
  }
  for (const id in hubs) {
    const b = S.books.find((x) => x.id === id);
    const read = S.bookmarks[id] && flatIndex(id, S.bookmarks[id]) > 0;
    hubsSvg += `<g class="gbook"><circle cx="${hubs[id].x}" cy="${hubs[id].y}" r="26" fill="${read ? "#e3e4f7" : "#f0f0f6"}" stroke="#7b7fd4" stroke-width="${read ? 2 : 1}" stroke-dasharray="${read ? "0" : "3 4"}"/>
      <text x="${hubs[id].x}" y="${hubs[id].y + 42}">${b ? b.title.toUpperCase() : id}</text>
      <text x="${hubs[id].x}" y="${hubs[id].y + 5}" font-size="15">📖</text></g>`;
  }
  for (const n of g.nodes) {
    const p = nodePos[n.id]; if (!p) continue;
    const r = n.major ? 9 : 6;
    const hl = highlight && n.id === highlight;
    nodes += `<g class="gnode${n.major ? " major" : ""}"><circle cx="${p.x}" cy="${p.y}" r="${r}" ${hl ? 'stroke="#e8b64c" stroke-width="3"' : ""}/>
      <text x="${p.x}" y="${p.y - r - 4}">${n.label}</text></g>`;
  }
  svg.innerHTML = edges + hubsSvg + nodes;
}
async function renderGraph(highlight) {
  S.graph = await API(`/api/graph?bm=${bmParam()}`);
  drawGraph($("#graphsvg"), S.graph, highlight);
  renderAchievements();
}
async function raftFlash(entityId) {
  await renderGraph(entityId);
  $("#ov-title").innerHTML = 'Your raft grew <span class="otter">🦦</span>';
  const n = S.graph.nodes.find((x) => x.id === entityId);
  $("#ov-sub").textContent = n ? `${n.label} now holds ${n.books.length} of your books together.` : "";
  $("#ov-achs").innerHTML = "";
  drawGraph($("#ov-svg"), S.graph, entityId);
  $("#overlay").classList.add("show");
  setTimeout(() => closeOverlay(), 3200);
}
async function chapterEnd() {
  await renderGraph(null);
  const got = achievedNow();
  const newly = S.achievements.filter((a) => got.has(a.id));
  $("#ov-title").innerHTML = 'Chapter complete. Your raft grew <span class="otter">🦦</span>';
  $("#ov-sub").textContent = "Every line below is a thread Raft can now follow for you, spoiler-free.";
  drawGraph($("#ov-svg"), S.graph, null);
  $("#ov-achs").innerHTML = newly.map((a) => `<span class="ach-pop">🏅 ${a.title}</span>`).join("");
  $("#overlay").classList.add("show");
  renderNext();
}
function closeOverlay() { $("#overlay").classList.remove("show"); }
window.closeOverlay = closeOverlay;
window.hideLinkCard = hideLinkCard;

/* ---------------- margin chat ---------------- */
function renderSuggestions() {
  const el = $("#suggest");
  el.innerHTML = (SUGGESTIONS[S.view.book] || []).map((s) => `<button>${s}</button>`).join("");
  el.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { $("#q").value = b.textContent; ask(); }));
}
function linkCites(text) {
  return esc(text).replace(/\[((IL|OD|INF|TEN)-\d+\.\d+)\]/g, (_, id) => `<span class="cite" data-p="${id}">[${id}]</span>`);
}
async function ask() {
  const q = $("#q").value.trim();
  if (!q) return;
  $("#q").value = "";
  const log = $("#chatlog");
  log.insertAdjacentHTML("beforeend", `<div class="msg user">${esc(q)}</div>`);
  log.insertAdjacentHTML("beforeend", `<div class="msg bot" id="thinking">🦦 reading back through your pages…</div>`);
  log.scrollTop = log.scrollHeight;
  try {
    const r = await fetch("/api/ask", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: q, bookmarks: S.bookmarks, version: "v4" }) }).then((x) => x.json());
    $("#thinking").remove();
    const cls = r.refused ? "msg bot refusal" : "msg bot";
    const src = r.refused ? "" : `<div class="src">answered from ${r.passages.length} passage${r.passages.length === 1 ? "" : "s"} behind your bookmarks · ${r.model}</div>`;
    log.insertAdjacentHTML("beforeend", `<div class="${cls}">${linkCites(r.answer)}${src}</div>`);
    log.querySelectorAll(".cite").forEach((c) => c.addEventListener("click", () => jump(c.dataset.p)));
  } catch (e) {
    $("#thinking").textContent = "Margin hit a snag: " + e;
  }
  log.scrollTop = log.scrollHeight;
}
$("#send").addEventListener("click", ask);
$("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") ask(); });

function jump(pid) {
  const [pref, rest] = pid.split("-");
  const book = { IL: "iliad", OD: "odyssey", INF: "inferno", TEN: "tennyson" }[pref];
  const unit = parseInt(rest.split(".")[0], 10);
  S.view = { book, unit };
  refresh(false).then(() => {
    const el = document.getElementById("p-" + pid);
    if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.style.background = "#fdf6e3"; setTimeout(() => (el.style.background = ""), 1600); }
  });
}

/* ---------------- read next ---------------- */
async function renderNext() {
  const d = await API(`/api/readnext?bm=${bmParam()}`);
  $("#nextlist").innerHTML = d.suggestions.map((s) => {
    const m = s.book_meta;
    return `<div class="rn ${s.unlocked ? "" : "locked"}">
      <div class="len">${s.unlocked ? "🦦 UNLOCKED FOR YOU" : "🔒 Keep reading to unlock"} · ${s.length}</div>
      <h4>${m.title} · ${m.author}</h4><p>${s.pitch}</p></div>`;
  }).join("") || '<div class="rn"><p>Suggestions appear as your raft grows.</p></div>';
}

/* ---------------- tabs / boot ---------------- */
document.querySelectorAll("#tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.remove("on"));
    document.querySelectorAll(".tabpane").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    $("#pane-" + b.dataset.t).classList.add("on");
    if (b.dataset.t === "raft") renderGraph(null);
    if (b.dataset.t === "next") renderNext();
  })
);

async function refresh(doGraph = true) {
  renderShelf();
  await renderReader();
  if (doGraph) await renderGraph(null);
}

(async function boot() {
  const st = await API("/api/state");
  S.books = st.books; S.sizes = st.unit_sizes; S.model = st.model; S.achievements = st.achievements;
  $("#modelbadge").innerHTML = `⚡ 100% on-device · <b>${st.model}</b>`;
  if (!load()) S.bookmarks = defaults();
  await refresh();
})();
