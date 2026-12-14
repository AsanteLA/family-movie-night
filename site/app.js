import { currentPoll, pollStatus, tally, localDate, addDays } from "./schedule.mjs";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const normTitle = (s) => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
const store = {
  get: (k, d = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
const OTHER = "__other__";

const S = {
  config: null, restaurants: {}, movies: [], moviesMeta: null, showtimes: null,
  poll: null, me: store.get("fmn-me"), filter: "all", step: "who",
  ranks: [], theater: null, eat: {}, sent: false, error: null, info: null,
};
const params = new URLSearchParams(location.search);
if (params.get("code")) store.set("fmn-code", params.get("code"));

async function getJSON(url, fallback) {
  try {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch { return fallback; }
}

// ---------------- API (AWS) or demo mode (this device only) ----------------
const demo = () => !S.config.apiUrl;
const api = (path) => S.config.apiUrl.replace(/\/+$/, "") + path;

async function loadPoll() {
  if (!demo()) {
    const r = await fetch(api("/poll"), { cache: "no-store" });
    if (!r.ok) throw new Error(`Couldn't reach the vote server (HTTP ${r.status}).`);
    return r.json();
  }
  const w = currentPoll(new Date(), S.config.schedule, S.config.timeZone);
  const status = params.get("demo") || pollStatus(w, new Date());
  const votes = store.get(`fmn-demo-votes-${w.month}`, []);
  const out = { ...w, status, voters: votes.map((v) => ({ name: v.name, votedAt: v.votedAt })), votes };
  if (status === "closed") out.results = tally(votes, S.config.theaters.map((t) => t.id));
  return out;
}

async function sendVote(vote) {
  if (!demo()) {
    const r = await fetch(api(`/poll/${S.poll.month}/vote`), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...vote, code: store.get("fmn-code", "") }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.status === 403) {
      const code = prompt("Enter the family code to vote:");
      if (code) { store.set("fmn-code", code.trim()); return sendVote(vote); }
    }
    if (!r.ok) throw new Error(body.error || `Vote not saved (HTTP ${r.status}).`);
    return body;
  }
  const key = `fmn-demo-votes-${S.poll.month}`;
  const votes = store.get(key, []).filter((v) => v.name !== vote.name);
  votes.push({ ...vote, votedAt: new Date().toISOString() });
  store.set(key, votes);
  return loadPoll();
}

// ---------------- helpers ----------------
const tz = () => S.config.timeZone;
const fmtDate = (d, opts) => new Date(d).toLocaleString("en-US", { timeZone: tz(), ...opts });
const fmtDay = (ymd, opts = { weekday: "long", month: "long", day: "numeric" }) =>
  new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
function untilText(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "now";
  const h = Math.floor(ms / 3600e3), m = Math.floor((ms % 3600e3) / 60e3);
  return h >= 48 ? `${Math.round(h / 24)} days` : h ? `${h}h ${m}m` : `${m}m`;
}
const organizer = () => S.config.organizer || S.config.family[0];
const theaterById = (id) => S.config.theaters.find((t) => t.id === id);
const movieById = (id) => S.movies.find((m) => m.id === id);
const draftKey = () => `fmn-draft-${S.poll.month}-${S.me}`;
function showingsFor(movie, theaterId) {
  const t = S.showtimes?.theaters?.[theaterId];
  return t?.[normTitle(movie.title)]?.times || [];
}
const playingAnywhere = (m) => S.config.theaters.some((t) => showingsFor(m, t.id).length);
const mapLink = (q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

function loadDraft() {
  const d = S.me && store.get(draftKey());
  S.ranks = d?.ranks || [];
  S.theater = d?.theater || null;
  S.eat = {};
  for (const [k, v] of Object.entries(d?.eat || {})) S.eat[k] = [].concat(v || []).slice(0, 3);
  S.sent = !!d?.sent;
}
function saveDraft(sent = false) {
  if (!S.me) return;
  S.sent = sent;
  store.set(draftKey(), { ranks: S.ranks, theater: S.theater, eat: S.eat, sent });
}

// ---------------- rendering ----------------
function renderStatus() {
  const p = S.poll;
  const night = `<span>Movie night: <strong>${esc(fmtDay(p.date))}</strong></span>`;
  let pill = "", line = "";
  if (p.status === "upcoming") {
    pill = `<span class="pill">Voting opens soon</span>`;
    line = `<span>Voting opens ${esc(fmtDate(p.opensAt, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))} for 48 hours</span>`;
  } else if (p.status === "open") {
    pill = `<span class="pill open">Voting is open</span>`;
    line = `<span>Closes in <strong>${esc(untilText(p.closesAt))}</strong> (${esc(fmtDate(p.closesAt, { weekday: "short", hour: "numeric", minute: "2-digit" }))})</span>`;
  } else {
    pill = `<span class="pill closed">Voting closed</span>`;
  }
  $("status").innerHTML = `${night} ${pill} ${line}`;
}

function renderNotice() {
  const parts = [];
  if (demo()) parts.push(`<div class="note warn"><b>Practice mode.</b> Votes are only saved on this device until the AWS vote server is connected (see README). Preview other stages with <a href="?demo=open">?demo=open</a> or <a href="?demo=closed">?demo=closed</a>.</div>`);
  if (!S.moviesMeta) parts.push(`<div class="note err">The movie list hasn't been built yet. It's created by the daily GitHub Action once the TMDB key is added.</div>`);
  if (S.error) parts.push(`<div class="note err" role="alert">${esc(S.error)}</div>`);
  if (S.info) parts.push(`<div class="note ok" role="status">${esc(S.info)}</div>`);
  $("notice").innerHTML = parts.join("");
}

// ---------------- step-by-step voting (while voting is open) ----------------
const STEPS = ["who", "mv1", "mv2", "mv3", "theater", "eat1", "eat2", "eat3", "review", "done"];
const SCREEN = { who: "who", mv1: "pick", mv2: "pick", mv3: "pick", theater: "theater-step", eat1: "eat-step", eat2: "eat-step", eat3: "eat-step", review: "review", done: "done" };
const SCREENS = ["who", "pick", "theater-step", "eat-step", "review", "done"];
const ORD = ["1st", "2nd", "3rd"];
const PTS = ["3 points", "2 points", "1 point"];
const flowOn = () => S.poll?.status === "open";
const rankOf = (step) => Number(step.slice(-1)) - 1;
const nextOf = (step) => ({ who: "mv1", mv1: "mv2", mv2: "mv3", mv3: "theater", theater: "eat1", eat1: "eat2", eat2: "eat3", eat3: "review" })[step];
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
let navBusy = false, autoTimer = null;

function go(step, { push = true } = {}) {
  clearTimeout(autoTimer);
  if (navBusy || step === S.step) return;
  const from = S.step;
  const dir = STEPS.indexOf(step) >= STEPS.indexOf(from) ? "fwd" : "back";
  if (push) history.pushState({ step }, "");
  S.step = step; S.error = null;
  const old = $(SCREEN[from]);
  if (reduceMotion() || !old || old.hidden) { renderNotice(); renderFlow(null); return; }
  navBusy = true;
  old.classList.add(`leave-${dir}`);
  setTimeout(() => { old.classList.remove(`leave-${dir}`); navBusy = false; renderNotice(); renderFlow(dir); }, 170);
}
// Tap an answer, see it light up, then glide to the next screen.
const autoNext = () => { clearTimeout(autoTimer); autoTimer = setTimeout(() => go(nextOf(S.step)), 380); };

function renderFlow(dir = null) {
  $("flow").hidden = false;
  const idx = STEPS.indexOf(S.step), total = STEPS.length - 1;
  $("flow-fill").style.width = `${Math.round(Math.min(idx + 1, total) / total * 100)}%`;
  $("flow-bar").setAttribute("aria-valuenow", String(Math.round(Math.min(idx + 1, total) / total * 100)));
  $("flow-count").textContent = S.step === "done" ? "All done" : `${idx + 1} of ${total}`;
  $("flow-back").hidden = S.step === "who" || S.step === "done";
  const screen = SCREEN[S.step];
  for (const id of SCREENS) $(id).hidden = id !== screen;
  const s = S.step;
  if (s === "who") renderWho();
  else if (s.startsWith("mv")) renderPick();
  else if (s === "theater") renderTheaters();
  else if (s.startsWith("eat")) renderEatStep();
  else if (s === "review") renderReview();
  else if (s === "done") renderDone();
  renderBallots();
  renderFoot();
  const el = $(screen);
  if (dir) {
    [...el.children].forEach((c, i) => c.style.setProperty("--i", i));
    el.classList.remove("enter-fwd", "enter-back");
    void el.offsetWidth;
    el.classList.add(`enter-${dir}`);
    el.addEventListener("animationend", (e) => { if (e.target === el) el.classList.remove(`enter-${dir}`); }, { once: true });
    const top = $("flow").getBoundingClientRect().top + scrollY - 8;
    if (scrollY > top) scrollTo({ top, behavior: "instant" });
  }
}

function renderFoot() {
  const t = $("tray");
  const s = S.step;
  const show = flowOn() && S.me && s !== "done" && (s !== "who" || !!S.me);
  t.hidden = !show;
  if (!show) return;
  const next = $("next"), skip = $("skip");
  let has = true, canSkip = false, label = "Continue", summary = "";
  if (s === "who") { label = `Continue as ${S.me}`; }
  if (s.startsWith("mv")) {
    const k = rankOf(s);
    has = !!S.ranks[k]; canSkip = k > 0 && !has;
    summary = S.ranks.slice(0, 3).map((r, i) => `<span><b>${ORD[i]}</b> ${esc(r.title)}</span>`).join("");
  }
  if (s === "theater") { has = !!S.theater; summary = S.theater ? `<span>${esc(theaterById(S.theater)?.name)}</span>` : ""; }
  if (s.startsWith("eat")) {
    const k = rankOf(s), picks = S.eat[S.theater] || [];
    has = !!picks[k]; canSkip = !has;
    summary = picks.map((p, i) => `<span><b>${ORD[i]}</b> ${esc(p)}</span>`).join("");
  }
  if (s === "review") { has = S.ranks.length > 0; label = S.sent ? "Update my vote" : "Send my vote"; }
  $("tray-picks").innerHTML = summary;
  next.textContent = label;
  next.disabled = !has;
  skip.hidden = !canSkip;
  skip.textContent = s.startsWith("eat") && rankOf(s) === 0 ? "No preference" : "Skip";
}

function renderWho() {
  const voted = new Set(S.poll.voters.map((v) => v.name));
  $("names").innerHTML = S.config.family.map((n, i) =>
    `<button type="button" class="name-card" role="radio" aria-checked="${n === S.me}" data-name="${esc(n)}" style="--h:${(i * 57 + 20) % 360}">
      <span class="avatar" aria-hidden="true">${esc(n[0])}</span>
      <span class="who-name">${esc(n)}</span>
      <span class="who-sub">${voted.has(n) ? "Voted ✓" : S.poll.status === "open" ? "Not yet" : ""}</span>
    </button>`).join("");
  const done = S.config.family.filter((n) => voted.has(n));
  const waiting = S.config.family.filter((n) => !voted.has(n));
  $("voted").innerHTML = S.poll.status === "open"
    ? `<span class="done">${done.length ? "Voted: " + esc(done.join(", ")) : "No votes yet."}</span>${waiting.length ? ` · Still waiting on: ${esc(waiting.join(", "))}` : " · Everyone's in! 🎉"}`
    : "";
}

const FILTERS = [
  ["all", "All"],
  ["kids", "G & PG"],
  ["pg13", "PG-13"],
  ["r", "R"],
  ["megaplex", "Showing at Megaplex"],
];
function passes(m, today) {
  switch (S.filter) {
    case "kids": return ["G", "PG"].includes(m.rating);
    case "pg13": return m.rating === "PG-13";
    case "r": return m.rating === "R";
    case "megaplex": return playingAnywhere(m);
    default: return true;
  }
}

function movieCard(m, today, state = {}) {
  const { rank = 0, taken = 0, canVote = false } = state;
  const tags = [];
  if (m.releaseDate >= addDays(today, -14)) tags.push(`<span class="tag new">New</span>`);
  if (taken) tags.push(`<span class="tag taken">Your ${ORD[taken - 1]}</span>`);
  const facts = [m.runtime ? `${Math.floor(m.runtime / 60)}h ${m.runtime % 60}m` : null, m.score ? `★ ${m.score}` : null].filter(Boolean).join(" · ");
  const label = `${m.title}${rank ? `, your ${ORD[rank - 1]} choice` : taken ? `, already your ${ORD[taken - 1]} choice` : ""}`;
  return `<div class="card ${rank ? "ranked" : ""} ${taken ? "taken" : ""} ${canVote ? "" : "disabled"}" data-id="${m.id}" ${canVote ? `role="button" tabindex="0" aria-pressed="${!!rank}" aria-label="${esc(label)}"` : ""} title="${esc(m.overview)}">
      <div class="poster-wrap">
        ${m.poster ? `<img class="poster" src="${esc(m.poster)}" alt="" loading="lazy">` : `<div class="poster blank">${esc(m.title)}</div>`}
        ${rank ? `<span class="rank" aria-hidden="true">${rank}</span>` : ""}
        <div class="tag-row">${tags.join("")}</div>
      </div>
      <div class="meta">
        <span class="t">${esc(m.title)}</span>
        <span class="s"><span class="mpaa${m.rating ? "" : " nr"}" title="${m.rating ? `Rated ${esc(m.rating)}` : "Not rated yet"}">${esc(m.rating || "NR")}</span>${facts ? ` ${esc(facts)}` : ""}</span>
        <span class="s">${esc(m.genres?.slice(0, 2).join(", ") || "")}</span>
        ${playingAnywhere(m) ? `<span class="s playing">Showing at Megaplex</span>` : ""}
        <span class="links">
          ${m.trailer ? `<a href="${esc(m.trailer)}" target="_blank" rel="noopener" data-link>Trailer</a>` : ""}
          <a href="${esc(m.tmdbUrl)}" target="_blank" rel="noopener" data-link>Details</a>
        </span>
      </div>
    </div>`;
}

function renderPick() {
  const filters = FILTERS.filter(([k]) => k !== "megaplex" || S.showtimes?.available);
  $("filters").innerHTML = filters.map(([k, label]) =>
    `<button type="button" class="chip" aria-pressed="${S.filter === k}" data-filter="${k}">${label}</button>`).join("");
  const today = localDate(new Date(), tz());
  // Only movies already in theaters.
  const list = S.movies.filter((m) => m.releaseDate <= today && passes(m, today));
  const grid = $("grid");
  if (flowOn()) {
    const k = rankOf(S.step);
    $("pick-q").textContent = `Your ${ORD[k]} choice movie`;
    $("pick-sub").textContent = `Worth ${PTS[k]}. Tap a poster.${k ? " Skip if nothing else grabs you." : ""}`;
    grid.className = "grid flow-grid";
    const canVote = !!S.me;
    grid.innerHTML = list.length ? list.map((m) => {
      const i = S.ranks.findIndex((x) => x.id === m.id);
      return movieCard(m, today, { rank: i === k ? k + 1 : 0, taken: i >= 0 && i !== k ? i + 1 : 0, canVote });
    }).join("") : `<p class="empty">No movies match that filter.</p>`;
    return;
  }
  $("pick-q").textContent = "Movies in the running";
  $("pick-sub").textContent = "Voting opens soon. Here's what's out now.";
  grid.className = "grid";
  grid.innerHTML = list.length
    ? `<div class="shelf"><h3 class="shelf-title">Out now <span class="count">${list.length}</span></h3><div class="shelf-row">${list.map((m) => movieCard(m, today)).join("")}</div></div>`
    : `<p class="empty">No movies match that filter.</p>`;
}

function renderTheaters() {
  $("theaters").innerHTML = S.config.theaters.map((th) => `
    <label class="theater ${S.theater === th.id ? "chosen" : ""}">
      <span class="pick">
        <input type="radio" name="theater" value="${esc(th.id)}" ${S.theater === th.id ? "checked" : ""}>
        <span><span class="name">${esc(th.name)}</span><br><span class="addr">${esc(th.address)} · <a href="${esc(mapLink(th.name + " " + th.address))}" target="_blank" rel="noopener">Map</a></span></span>
      </span>
    </label>`).join("");
}

function eatOptions(theaterId) {
  const favs = (S.restaurants[theaterId] || []).map((r) => ({ name: r.name, fav: true }));
  const near = (S.nearby?.theaters?.[theaterId]?.restaurants || [])
    .filter((r) => !/megaplex/i.test(r.name) && !favs.some((f) => f.name.toLowerCase() === r.name.toLowerCase()));
  return { favs, near };
}

// Tappable cuisine filters for the restaurant list. A place can sit in more than one.
const CUISINES = [
  ["Mexican", ["mexican", "tex-mex", "taco"]],
  ["Burgers", ["burger", "hot dog"]],
  ["Pizza", ["pizza"]],
  ["American", ["american", "steak house", "barbecue", "diner", "grill", "regional", "wings"]],
  ["Chicken", ["chicken", "fried chicken", "wings"]],
  ["Sandwiches", ["sandwich", "bagel", "salad", "health food"]],
  ["Asian", ["asian", "chinese", "thai", "korean", "vietnamese", "japanese", "sushi", "ramen", "poke", "teppanyaki", "mongolian", "mongolian grill", "filipino", "indonesian"]],
  ["Sushi", ["sushi", "japanese", "poke", "ramen", "teppanyaki"]],
  ["Chinese", ["chinese"]],
  ["Thai", ["thai"]],
  ["Indian", ["indian", "curry"]],
  ["Italian", ["italian", "pasta"]],
  ["Latin", ["venezuelan", "brazilian", "peruvian", "colombian", "honduran"]],
  ["Mediterranean", ["greek", "mediterranean", "middle eastern", "persian"]],
  ["Seafood", ["seafood", "fish and chips", "hawaiian", "poke"]],
  ["Breakfast", ["breakfast", "brunch", "waffle", "crepe", "bagel"]],
  ["Treats", ["donut", "ice cream", "dessert", "frozen yogurt", "juice", "smoothie", "soda", "açaí", "pretzel", "popcorn"]],
];
const cuisineTags = (r) => String(r.cuisine || "").toLowerCase().split(/[;,]/).map((x) => x.trim()).filter(Boolean);
function inCuisine(r, label) {
  if (label === "Fast food") return !!r.fastFood;
  const keys = CUISINES.find(([l]) => l === label)?.[1] || [];
  return cuisineTags(r).some((c) => keys.includes(c));
}

function renderEatChips(near) {
  const el = $("eat-chips");
  if (!el) return;
  // Only offer a filter when it would show at least 2 places near this theater.
  const opts = [...CUISINES.map(([l]) => l), "Fast food"]
    .map((l) => [l, near.filter((r) => inCuisine(r, l)).length])
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1]);
  if (S.eatCuisine && !opts.some(([l]) => l === S.eatCuisine)) S.eatCuisine = "";
  el.innerHTML = [["", near.length, "All"], ...opts].map(([l, n, txt]) =>
    `<button type="button" class="chip" data-eat-chip="${esc(l)}" aria-pressed="${(S.eatCuisine || "") === l}">${esc(txt || l)} <span class="chip-n">${n}</span></button>`).join("");
}

function renderEatStep() {
  const t = theaterById(S.theater);
  if (!t) { $("eat-q").textContent = "Pick a theater first"; $("eat-list").innerHTML = ""; return; }
  const k = rankOf(S.step);
  $("eat-q").textContent = `Dinner near ${t.name.replace(/^Megaplex /, "")}: your ${ORD[k]} choice`;
  $("eat-sub").textContent = `Worth ${PTS[k]}. Tap a place${k ? ", or skip" : ""}.`;
  const search = $("eat-search");
  if (search.value !== (S.eatSearch || "")) search.value = S.eatSearch || "";
  search.setAttribute("aria-label", `Search restaurants near ${t.name}`);
  renderEatList();
}

function renderEatList() {
  const list = $("eat-list");
  if (!list || !S.theater) return;
  const k = rankOf(S.step);
  const picks = S.eat[S.theater] || [];
  const { favs, near } = eatOptions(S.theater);
  const q = (S.eatSearch || "").trim().toLowerCase();
  const chip = S.eatCuisine || "";
  const match = (r) => (!chip || inCuisine(r, chip)) &&
    (!q || r.name.toLowerCase().includes(q) || (r.cuisine || "").toLowerCase().includes(q));
  const filtering = q || chip;
  renderEatChips(near);
  const t = theaterById(S.theater);
  const city = t.address.split(",").slice(-2).join(",").trim(); // e.g. "Lehi, UT 84043"
  // Opens the place in Google Maps, which shows its rating, reviews, hours and photos.
  const infoUrl = (r) => mapLink(r.address ? `${r.name}, ${r.address}, UT` : `${r.name} near ${city}`);
  const tpos = S.nearby?.theaters?.[S.theater] || {};
  const rated = (r) => S.config.googleMapsKey && r && !/megaplex/i.test(r.name);
  const rateAttrs = (r) => rated(r) ? ` data-rk="${esc(S.theater + "|" + r.name)}" data-q="${esc(r.address ? `${r.name}, ${r.address}, UT` : `${r.name}, ${city}`)}" data-lat="${r.lat ?? tpos.lat ?? ""}" data-lon="${r.lon ?? tpos.lon ?? ""}" data-near="${r.lat ? 1 : 0}"` : "";
  const row = (value, title, sub = "", r = null) => {
    const n = picks.findIndex((p) => p.toLowerCase() === value.toLowerCase()) + 1;
    const on = n === k + 1, taken = n && !on;
    return `<div class="eat-item ${taken ? "taken" : ""}"${rateAttrs(r)}>
      <button type="button" class="eat-row" aria-pressed="${on}" ${taken ? `aria-disabled="true"` : ""} data-eat-pick="${esc(value)}">
        <span class="eat-rank" aria-hidden="true">${on ? k + 1 : ""}</span><span class="eat-text"><span class="eat-name">${esc(title)}${taken ? ` <span class="tag taken">Your ${ORD[n - 1]}</span>` : ""}</span>${sub || rated(r) ? `<span class="eat-sub">${rated(r) ? `<span class="eat-rating"></span>${sub ? `<span class="eat-dot"> · </span>` : ""}` : ""}${esc(sub)}</span>` : ""}</span></button>
      ${r && !/megaplex/i.test(r.name) ? `<a class="eat-info" href="${esc(infoUrl(r))}" target="_blank" rel="noopener" aria-label="${esc(r.name)} on Google Maps">Info</a>` : ""}
    </div>`;
  };
  const groups = [
    ["Family favorites", favs],
    ["Within 1 mile", near.filter((r) => r.miles <= 1)],
    ["1 to 3 miles", near.filter((r) => r.miles > 1 && r.miles <= 3)],
    [`3 to ${S.nearby?.radiusMiles || 5} miles`, near.filter((r) => r.miles > 3)],
  ];
  let html = "";
  for (const [label, rs] of groups) {
    const shown = rs.filter(match);
    if (!shown.length) continue;
    html += `<div class="eat-group">${esc(label)}</div>` + shown.map((r) =>
      row(r.name, r.name, [r.miles != null ? `${r.miles} mi` : "", r.cuisine || (r.fastFood ? "Fast food" : "")].filter(Boolean).join(" · "), r)).join("");
  }
  if (filtering && !html) html = `<p class="hint eat-none">No ${esc(chip ? chip.toLowerCase() + " " : "")}places${q ? ` match “${esc(S.eatSearch)}”` : ""}.</p>`;
  // A typed-in place that is this rank's pick shows as its own row so it can be seen and changed.
  const custom = picks[k] && ![...favs, ...near].some((r) => r.name.toLowerCase() === picks[k].toLowerCase());
  html += `<div class="eat-group">Not listed?</div>
    ${custom ? row(picks[k], picks[k], "Typed in") : ""}
    <button type="button" class="eat-row" aria-expanded="${S.eatOther === true}" data-eat-pick="${OTHER}"><span class="eat-rank" aria-hidden="true">+</span><span class="eat-text"><span class="eat-name">Somewhere else…</span></span></button>
    <form class="eat-other-row" data-eat-other-form ${S.eatOther === true ? "" : "hidden"}>
      <input type="text" class="eat-other" data-eat-other placeholder="Type the restaurant name" maxlength="80" aria-label="Restaurant name" value="${esc(S.eatOtherText || "")}">
      <button type="submit" class="chip">Add</button>
    </form>`;
  list.innerHTML = html + (S.config.googleMapsKey ? `<p class="eat-credit">Ratings from Google Maps</p>` : "");
  watchRatings();
}

function renderReview() {
  const t = theaterById(S.theater);
  const picks = (S.theater && S.eat[S.theater]) || [];
  const row = (label, body, step) => `<div class="review-row">
      <div class="review-head"><span class="review-label">${label}</span><button type="button" class="link-btn" data-goto="${step}">Edit</button></div>
      ${body}
    </div>`;
  const ol = (items) => `<ol class="review-list">${items.map((x, i) => `<li><span class="review-rank">${ORD[i]}</span> ${esc(x)}</li>`).join("")}</ol>`;
  $("review").innerHTML = `
    <h2 class="q">Look good, ${esc(S.me)}?</h2>
    <p class="hint">Check your picks, then send your vote.</p>
    ${row("Movies", S.ranks.length ? ol(S.ranks.map((r) => movieById(r.id)?.title || r.title)) : `<p class="hint">No movie picked yet.</p>`, "mv1")}
    ${row("Theater", `<p class="review-one">${t ? esc(t.name) : "No preference"}</p>`, "theater")}
    ${row("Dinner", picks.length ? ol(picks) : `<p class="review-one">No preference</p>`, t ? "eat1" : "theater")}
    <p class="hint">You can change your vote until voting closes ${esc(fmtDate(S.poll.closesAt, { weekday: "short", hour: "numeric", minute: "2-digit" }))}.</p>`;
}

function renderDone() {
  const waiting = S.config.family.filter((n) => !S.poll.voters.some((v) => v.name === n));
  $("done").innerHTML = `
    <div class="done-burst" aria-hidden="true">🍿</div>
    <h2 class="q">You're in, ${esc(S.me)}!</h2>
    <p class="hint">${waiting.length ? `Still waiting on ${esc(waiting.join(", "))}.` : "Everyone has voted! 🎉"} Results show here when voting closes ${esc(fmtDate(S.poll.closesAt, { weekday: "short", hour: "numeric", minute: "2-digit" }))}.</p>
    <div class="done-actions">
      <button type="button" class="btn primary" data-goto="mv1">Change my vote</button>
      <button type="button" class="btn" data-see-results>See results so far</button>
    </div>`;
}

function renderResults() {
  const el = $("results");
  const res = S.poll.results;
  el.hidden = S.poll.status !== "closed";
  if (el.hidden) return;
  if (!res?.movie) {
    el.innerHTML = `<div class="panel"><h2>No votes came in this month</h2><p class="hint">Pick something together, or wait for next month's vote.</p></div>`;
    return;
  }
  const m = movieById(res.movie.id) || { title: res.movie.title };
  const t = theaterById(res.theater);
  const times = t && m.id ? showingsFor(m, t.id) : [];
  let timesHtml;
  if (times.length) {
    timesHtml = `<div class="times">${times.map((s) => {
      const label = fmtDate(/[zZ]|[+-]\d\d:?\d\d$/.test(s.time) ? s.time : s.time + "Z", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + (s.format ? ` · ${s.format}` : "");
      return s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(label)}</a>` : `<span>${esc(label)}</span>`;
    }).join("")}</div>`;
  } else {
    timesHtml = `Not posted yet. ${t ? `<a href="${esc(t.url)}" target="_blank" rel="noopener">Check Megaplex</a>` : ""}`;
  }
  const rest = res.restaurant;
  el.innerHTML = `<div class="results">
    ${m.poster ? `<img src="${esc(m.poster)}" alt="Poster for ${esc(m.title)}">` : "<div></div>"}
    <div>
      <div class="kicker">The family has spoken</div>
      <h2>${res.movieTie?.length ? "It's a tie!" : esc(m.title)}</h2>
      ${res.movieTie?.length ? `<p class="note warn">${esc(res.movieTie.join(" and "))} tied. ${esc(organizer())} makes the final call.</p>` : ""}
      <dl>
        <dt>When</dt><dd>${esc(fmtDay(S.poll.date))}</dd>
        <dt>Where</dt><dd>${t ? `${esc(t.name)} · <a href="${esc(mapLink(t.name + " " + t.address))}" target="_blank" rel="noopener">Map</a>` : "Family's choice"}</dd>
        <dt>Dinner</dt><dd>${res.restaurantTie?.length ? `Tie: ${esc(res.restaurantTie.join(" or "))} (${esc(organizer())} decides)` : rest ? `${esc(rest.name)} · <a href="${esc(mapLink(rest.name + " near " + (t?.address || "")))}" target="_blank" rel="noopener">Map</a>` : "No restaurant picks for this theater"}</dd>
        <dt>Showtimes</dt><dd>${timesHtml}</dd>
      </dl>
      <b>Movie standings</b> <span class="hint">(1st = 3 pts, 2nd = 2, 3rd = 1)</span>
      <ol class="standings">${res.movieRank.slice(0, 5).map((r) => `<li><b>${esc(r.title)}</b>: ${r.points} ${r.points === 1 ? "pt" : "pts"} (${esc(r.voters.join(", "))})</li>`).join("")}</ol>
      ${res.restaurantRank?.length ? `<b>Dinner standings</b> <span class="hint">(near ${esc(t?.name || "the theater")})</span>
      <ol class="standings">${res.restaurantRank.slice(0, 5).map((r) => `<li><b>${esc(r.name)}</b>: ${r.points ?? r.votes} ${(r.points ?? r.votes) === 1 ? "pt" : "pts"}${r.voters ? ` (${esc(r.voters.join(", "))})` : ""}</li>`).join("")}</ol>` : ""}
      <p class="hint" style="margin-top:10px">Votes from: ${esc(res.voters.join(", "))}${res.theaterRank.length ? ` · Theater votes: ${res.theaterRank.map((x) => `${esc(theaterById(x.id)?.name || x.id)} ${x.votes}`).join(", ")}` : ""}</p>
    </div>
  </div>`;
}

function ballotHtml(v) {
  const t = theaterById(v.theater);
  const eat = [].concat((v.theater && v.restaurants?.[v.theater]) || []).map((x, i, a) => a.length > 1 ? `${i + 1}. ${x}` : x).join(", ");
  return `<li class="ballot">
    <div class="ballot-name">${esc(v.name)}</div>
    <ol class="ballot-picks">${(v.movies || []).map((m) => `<li>${esc(movieById(m.id)?.title || m.title)}</li>`).join("")}</ol>
    <div class="ballot-where">${t ? esc(t.name) : "No theater pick"}${eat ? ` · ${esc(eat)}` : ""}</div>
  </li>`;
}

function renderBallots() {
  const el = $("ballots");
  const votes = [...(S.poll.votes || [])].sort((a, b) => S.config.family.indexOf(a.name) - S.config.family.indexOf(b.name));
  el.hidden = !votes.length || S.poll.status === "upcoming" || (flowOn() && S.step !== "done");
  if (el.hidden) return;
  if (S.poll.status !== "open") {
    el.innerHTML = `<h2>Everyone's votes</h2><ul class="ballots">${votes.map(ballotHtml).join("")}</ul>`;
    return;
  }
  // Live standings while voting is open.
  const live = tally(votes, S.config.theaters.map((t) => t.id));
  const pts = (n) => `${n} ${n === 1 ? "pt" : "pts"}`;
  const bars = (rows, label, value, who) => {
    const top = Math.max(1, ...rows.map(value));
    return `<ol class="live-list">${rows.map((r, i) => `<li class="${i === 0 ? "lead" : ""}">
        <div class="live-row"><span class="live-name">${i === 0 ? "👑 " : ""}${esc(label(r))}</span><span class="live-pts">${esc(pts(value(r)))}</span></div>
        <div class="live-bar"><span style="width:${Math.round(value(r) / top * 100)}%"></span></div>
        ${who(r) ? `<div class="live-who">${esc(who(r))}</div>` : ""}
      </li>`).join("")}</ol>`;
  };
  const movieTitle = (r) => movieById(r.id)?.title || r.title;
  const theaterRows = live.theaterRank.map((x) => ({ ...x, voters: votes.filter((v) => v.theater === x.id).map((v) => v.name) }));
  el.innerHTML = `<h2>Results so far</h2>
    <p class="hint">${votes.length} of ${S.config.family.length} have voted. Points: 1st = 3, 2nd = 2, 3rd = 1. Final results lock in when voting closes.</p>
    <h3 class="live-h">Movie ${live.movieTie.length ? `<span class="tie">Tied for the lead</span>` : ""}</h3>
    ${live.movieRank.length ? bars(live.movieRank.slice(0, 6), movieTitle, (r) => r.points, (r) => r.voters.join(", ")) : `<p class="hint">No movie votes yet.</p>`}
    <h3 class="live-h">Theater</h3>
    ${theaterRows.length ? bars(theaterRows, (r) => theaterById(r.id)?.name || r.id, (r) => r.votes, (r) => r.voters.join(", ")).replace(/ pts?</g, (m) => m.replace("pt", "vote")) : `<p class="hint">No theater votes yet.</p>`}
    ${live.restaurantRank.length ? `<h3 class="live-h">Dinner <span class="hint-inline">near ${esc(theaterById(live.theater)?.name.replace(/^Megaplex /, "") || "")}</span> ${live.restaurantTie.length ? `<span class="tie">Tied</span>` : ""}</h3>
    ${bars(live.restaurantRank.slice(0, 5), (r) => r.name, (r) => r.points, (r) => r.voters.join(", "))}` : ""}
    <h3 class="live-h">Everyone's picks</h3>
    <ul class="ballots">${votes.map(ballotHtml).join("")}</ul>`;
}

function render() {
  renderStatus(); renderNotice(); renderResults();
  document.body.classList.toggle("flow-mode", flowOn());
  if (flowOn()) renderFlow(null);
  else {
    $("flow").hidden = true; $("tray").hidden = true;
    for (const id of SCREENS) $(id).hidden = true;
    const show = S.poll.status !== "closed";
    $("who").hidden = $("pick").hidden = !show;
    if (show) { renderWho(); renderPick(); }
    renderBallots();
  }
  if (S.moviesMeta) $("updated").textContent = ` Movie list updated ${fmtDate(S.moviesMeta.generatedAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`;
}

// ---------------- Google ratings (only when a Google Maps key is set up) ----------------
// Ratings are fetched live and kept in memory for this visit only (Google doesn't allow storing them).
const ratings = new Map();
let placesLib = null, ratingQueue = [], ratingBusy = 0, ratingObserver = null;

function loadPlaces() {
  placesLib ||= new Promise((resolve, reject) => {
    window.__fmnMapsReady = () => google.maps.importLibrary("places").then(resolve, reject);
    const el = document.createElement("script");
    el.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(S.config.googleMapsKey)}&v=weekly&loading=async&callback=__fmnMapsReady`;
    el.async = true;
    el.onerror = () => reject(new Error("Google Maps didn't load"));
    document.head.append(el);
  });
  return placesLib;
}

async function fetchRating(item) {
  const key = item.dataset.rk;
  if (ratings.has(key)) return ratings.get(key);
  const { Place } = await loadPlaces();
  const req = { textQuery: item.dataset.q, fields: ["rating", "userRatingCount", "googleMapsURI"], maxResultCount: 1 };
  const lat = Number(item.dataset.lat), lng = Number(item.dataset.lon);
  if (lat && lng) req.locationBias = { center: { lat, lng }, radius: item.dataset.near === "1" ? 300 : 8000 };
  const { places } = await Place.searchByText(req);
  const p = places?.[0];
  const r = p ? { rating: p.rating ?? null, count: p.userRatingCount || 0, url: p.googleMapsURI || null } : null;
  ratings.set(key, r);
  return r;
}

function paintRating(item, r) {
  const el = item.querySelector(".eat-rating");
  if (el) {
    el.textContent = r?.rating != null ? `★ ${r.rating.toFixed(1)} (${r.count.toLocaleString("en-US")})` : "";
    el.title = r?.rating != null ? `${r.rating.toFixed(1)} stars from ${r.count.toLocaleString("en-US")} Google reviews` : "";
  }
  const a = item.querySelector(".eat-info");
  if (a && r?.url) a.href = r.url; // jump straight to the exact Google listing
}

function pumpRatings() {
  while (ratingBusy < 2 && ratingQueue.length) {
    const item = ratingQueue.shift();
    if (!item.isConnected) continue;
    ratingBusy++;
    fetchRating(item).then((r) => paintRating(item, r), () => paintRating(item, null))
      .finally(() => { ratingBusy--; pumpRatings(); });
  }
}

function watchRatings() {
  if (!S.config.googleMapsKey || !("IntersectionObserver" in window)) return;
  ratingObserver?.disconnect();
  ratingQueue = [];
  const timers = new WeakMap();
  ratingObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const item = en.target;
      if (!en.isIntersecting) { clearTimeout(timers.get(item)); continue; }
      if (ratings.has(item.dataset.rk)) { paintRating(item, ratings.get(item.dataset.rk)); ratingObserver.unobserve(item); continue; }
      // Only rows that stay on screen for a moment are looked up, so fast scrolling costs nothing.
      timers.set(item, setTimeout(() => { ratingObserver.unobserve(item); ratingQueue.push(item); pumpRatings(); }, 600));
    }
  }, { threshold: 0.6 });
  document.querySelectorAll("#eat-list .eat-item[data-rk]").forEach((el) => ratingObserver.observe(el));
}

// ---------------- events ----------------
function pickMovie(id) {
  if (!flowOn() || !S.me || !S.step.startsWith("mv")) return;
  const k = rankOf(S.step);
  const i = S.ranks.findIndex((x) => x.id === id);
  if (i >= 0 && i !== k) return; // already another rank's pick
  if (i === k) { S.ranks = S.ranks.slice(0, k); saveDraft(S.sent); renderPick(); renderFoot(); return; }
  if (k > S.ranks.length) return;
  S.ranks[k] = { id, title: movieById(id).title };
  saveDraft(S.sent); renderPick(); renderFoot(); autoNext();
}

function pickEat(name) {
  if (!flowOn() || !S.me || !S.theater || !S.step.startsWith("eat")) return;
  const k = rankOf(S.step);
  const picks = S.eat[S.theater] || [];
  const i = picks.findIndex((p) => p.toLowerCase() === name.toLowerCase());
  if (i >= 0 && i !== k) return;
  if (i === k) { S.eat[S.theater] = picks.slice(0, k); if (!k) delete S.eat[S.theater]; saveDraft(S.sent); renderEatList(); renderFoot(); return; }
  if (k > picks.length) return;
  picks[k] = name; S.eat[S.theater] = picks; S.eatOther = false; S.eatOtherText = "";
  saveDraft(S.sent); renderEatList(); renderFoot(); autoNext();
}

function skipStep() {
  const s = S.step, k = rankOf(s);
  if (s.startsWith("mv")) { S.ranks = S.ranks.slice(0, k); saveDraft(S.sent); go("theater"); }
  if (s.startsWith("eat")) {
    const picks = (S.eat[S.theater] || []).slice(0, k);
    if (picks.length) S.eat[S.theater] = picks; else delete S.eat[S.theater];
    saveDraft(S.sent); go("review");
  }
}

document.addEventListener("click", async (e) => {
  const name = e.target.closest("[data-name]");
  if (name) {
    const changed = S.me !== name.dataset.name;
    S.me = name.dataset.name; store.set("fmn-me", S.me);
    if (changed) loadDraft();
    S.info = S.error = null;
    if (flowOn()) { renderWho(); renderFoot(); renderNotice(); autoNext(); } else render();
    return;
  }
  const f = e.target.closest("[data-filter]");
  if (f) { S.filter = f.dataset.filter; renderPick(); return; }
  if (e.target.closest("[data-link]")) return;
  const card = e.target.closest(".card[data-id]");
  if (card) { pickMovie(Number(card.dataset.id)); return; }
  const ec = e.target.closest("[data-eat-chip]");
  if (ec) {
    S.eatCuisine = S.eatCuisine === ec.dataset.eatChip ? "" : ec.dataset.eatChip;
    renderEatList(); $("eat-list").scrollTop = 0;
    return;
  }
  const eat = e.target.closest("[data-eat-pick]");
  if (eat && S.theater) {
    const v = eat.dataset.eatPick;
    if (v === OTHER) {
      S.eatOther = !S.eatOther; renderEatList();
      if (S.eatOther) document.querySelector("[data-eat-other]")?.focus();
    } else pickEat(v);
    return;
  }
  if (e.target.closest("[data-see-results]")) { $("ballots").scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" }); return; }
  const g = e.target.closest("[data-goto]");
  if (g) { go(g.dataset.goto); return; }
  if (e.target.closest("#flow-back")) { history.back(); return; }
  if (e.target.closest("#skip")) { skipStep(); return; }
  if (e.target.closest("#next")) {
    if (S.step === "review") await submit();
    else if (nextOf(S.step)) go(nextOf(S.step));
  }
});
document.addEventListener("keydown", (e) => {
  const card = e.target.closest?.(".card[data-id][role=button]");
  if (card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pickMovie(Number(card.dataset.id)); }
});
document.addEventListener("change", (e) => {
  if (e.target.name === "theater") {
    if (S.theater !== e.target.value) { S.eatSearch = ""; S.eatCuisine = ""; S.eatOther = false; }
    S.theater = e.target.value;
    saveDraft(S.sent); renderTheaters(); renderFoot(); autoNext();
  }
});
document.addEventListener("submit", (e) => {
  if (!e.target.matches("[data-eat-other-form]")) return;
  e.preventDefault();
  const v = e.target.querySelector("[data-eat-other]").value.trim();
  if (v) pickEat(v);
});
document.addEventListener("input", (e) => {
  if (e.target.id === "eat-search") { S.eatSearch = e.target.value; renderEatList(); return; }
  if (e.target.matches("[data-eat-other]")) { S.eatOtherText = e.target.value; return; }
});
// The phone's back gesture steps back through the screens.
addEventListener("popstate", (e) => {
  if (!flowOn()) return;
  const step = e.state?.step || "who";
  if (STEPS.includes(step)) go(step, { push: false });
});

async function submit() {
  const btn = $("next");
  btn.disabled = true;
  S.error = S.info = null;
  try {
    S.poll = await sendVote({ name: S.me, movies: S.ranks, theater: S.theater, restaurants: S.theater && S.eat[S.theater]?.length ? { [S.theater]: S.eat[S.theater] } : {} });
    saveDraft(true);
    go("done");
  } catch (err) {
    S.error = err.message;
    renderNotice(); renderFoot();
    scrollTo({ top: 0, behavior: "smooth" });
  }
}

// ---------------- start ----------------
async function start() {
  S.config = await getJSON("config.json");
  document.title = $("title").textContent = S.config.siteTitle || "Family Movie Night";
  if (S.me && !S.config.family.includes(S.me)) S.me = null;
  const [rest, movies, shows] = await Promise.all([
    getJSON("restaurants.json", {}), getJSON("movies.json", null), getJSON("showtimes.json", null),
  ]);
  S.restaurants = rest;
  S.nearby = await getJSON("restaurants-nearby.json", null);
  S.moviesMeta = movies;
  S.movies = movies?.movies || [];
  S.showtimes = shows;
  try {
    S.poll = await loadPoll();
  } catch (err) {
    S.error = err.message;
    S.poll = { ...currentPoll(new Date(), S.config.schedule, S.config.timeZone), status: "upcoming", voters: [] };
  }
  loadDraft();
  S.step = S.me && S.sent ? "done" : "who";
  history.replaceState({ step: S.step }, "");
  render();
  setInterval(async () => {
    const before = S.poll.status;
    renderStatus();
    if ((before === "open" || before !== pollStatus(S.poll, new Date())) && !params.get("demo")) {
      try {
        S.poll = await loadPoll();
        // Same stage: refresh only the vote lists, so nobody's half-typed choice is redrawn.
        if (S.poll.status === before) { renderStatus(); if (!flowOn() || S.step === "who") renderWho(); if (S.step === "done") renderDone(); renderBallots(); }
        else render();
      } catch {}
    }
  }, 30000);
}
start();
