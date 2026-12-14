// Builds movies.json (TMDB) and showtimes.json (Gracenote, optional) for the next movie night.
// Usage: TMDB_API_KEY=... [GRACENOTE_API_KEY=...] node scripts/fetch-data.mjs <outDir>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { currentPoll, addDays, localDate } from "../site/schedule.mjs";

const outDir = process.argv[2] || "_site";
const config = JSON.parse(readFileSync(new URL("../site/config.json", import.meta.url), "utf8"));
const now = new Date();
const poll = currentPoll(now, config.schedule, config.timeZone);
const { lookbackDays = 60, region = "US", maxMovies = 40 } = config.movies || {};
const from = addDays(poll.date, -lookbackDays);
// Only movies already in theaters: up to today (or movie night, if that comes first).
const today = localDate(now, config.timeZone);
const to = today < poll.date ? today : poll.date;

mkdirSync(outDir, { recursive: true });
const write = (name, data) => writeFileSync(`${outDir}/${name}`, JSON.stringify(data, null, 1));

// ---------- TMDB ----------
const TMDB_KEY = process.env.TMDB_API_KEY || "";
async function tmdb(path, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = { accept: "application/json" };
  // Accepts either the short v3 "API Key" or the long "API Read Access Token".
  if (TMDB_KEY.length > 40) headers.authorization = `Bearer ${TMDB_KEY}`;
  else url.searchParams.set("api_key", TMDB_KEY);
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers });
    if (res.ok) return res.json();
    if (attempt >= 3 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`TMDB ${path} failed: HTTP ${res.status}`);
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
}

function usRelease(details) {
  const us = details.release_dates?.results?.find((r) => r.iso_3166_1 === region);
  const theatrical = (us?.release_dates || [])
    .filter((d) => d.type === 2 || d.type === 3)
    .sort((a, b) => a.release_date.localeCompare(b.release_date));
  // Prefer the theatrical rating (PG-13 etc.), else any US rating TMDB has.
  const cert = [...theatrical, ...(us?.release_dates || [])].map((d) => d.certification?.trim()).find(Boolean) || "";
  return { date: theatrical[0]?.release_date?.slice(0, 10) || details.release_date, certification: cert };
}

async function buildMovies() {
  const seen = new Map();
  for (let page = 1; page <= 6 && seen.size < maxMovies * 3; page++) {
    const r = await tmdb("/discover/movie", {
      region,
      with_release_type: "2|3",
      "release_date.gte": from,
      "release_date.lte": to,
      sort_by: "popularity.desc",
      include_adult: "false",
      language: "en-US",
      page,
    });
    for (const m of r.results) if (!seen.has(m.id)) seen.set(m.id, m);
    if (page >= r.total_pages) break;
  }
  const movies = [];
  // Look up candidates in popularity order until we have enough that first opened in the window
  // (older movies can match only because of a re-release, so we skip those).
  for (const m of [...seen.values()].slice(0, maxMovies * 3)) {
    if (movies.length >= maxMovies) break;
    const d = await tmdb(`/movie/${m.id}`, { append_to_response: "release_dates,videos", language: "en-US" });
    const rel = usRelease(d);
    const trailer = (d.videos?.results || []).find((v) => v.site === "YouTube" && v.type === "Trailer");
    if (!rel.date || rel.date < from || rel.date > to) continue;
    movies.push({
      id: d.id,
      title: d.title,
      overview: d.overview,
      poster: d.poster_path ? `https://image.tmdb.org/t/p/w342${d.poster_path}` : null,
      releaseDate: rel.date,
      rating: rel.certification,
      runtime: d.runtime || null,
      genres: (d.genres || []).map((g) => g.name),
      score: d.vote_count >= 20 ? Math.round(d.vote_average * 10) / 10 : null,
      popularity: d.popularity,
      trailer: trailer ? `https://www.youtube.com/watch?v=${trailer.key}` : null,
      tmdbUrl: `https://www.themoviedb.org/movie/${d.id}`,
    });
  }
  return movies;
}

// ---------- Gracenote showtimes (optional) ----------
const GN_KEY = process.env.GRACENOTE_API_KEY || "";
const normTitle = (s) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();

async function buildShowtimes() {
  const today = localDate(now, config.timeZone);
  const daysOut = (Date.parse(poll.date) - Date.parse(today)) / 864e5;
  const base = { date: poll.date, generatedAt: now.toISOString(), theaters: {} };
  if (!GN_KEY) return { ...base, available: false, reason: "no-key" };
  if (daysOut > 14) return { ...base, available: false, reason: "too-early" };

  for (const t of config.theaters) {
    const url = new URL("https://data.tmsapi.com/v1.1/movies/showings");
    url.search = new URLSearchParams({
      startDate: poll.date, numDays: "1", zip: t.zip, radius: "5", units: "mi", api_key: GN_KEY,
    });
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`Showtimes for ${t.name} failed: HTTP ${res.status}`);
      continue;
    }
    const list = await res.json();
    const byTitle = {};
    for (const mv of list) {
      for (const s of mv.showtimes || []) {
        if (!s.theatre?.name?.toLowerCase().includes(t.gracenoteMatch.toLowerCase())) continue;
        const key = normTitle(mv.title);
        (byTitle[key] ||= { title: mv.title, times: [] }).times.push({
          time: s.dateTime,
          format: (s.quals || "").split("|").filter((q) => /3d|imax|d-box|luxury|recliner|premium|large format/i.test(q)).join(", "),
          url: s.ticketURI || null,
        });
      }
    }
    base.theaters[t.id] = byTitle;
  }
  const found = Object.values(base.theaters).some((x) => Object.keys(x).length);
  return { ...base, available: found, reason: found ? null : "not-posted-yet" };
}

// ---------- main ----------
if (!TMDB_KEY) {
  console.error("TMDB_API_KEY is not set. Add it as a GitHub Actions secret (see README).");
  process.exit(1);
}
const movies = await buildMovies();
write("movies.json", { generatedAt: now.toISOString(), poll, from, to, movies });
console.log(`movies.json: ${movies.length} movies released ${from} to ${to}`);
const unrated = movies.filter((m) => !m.rating);
console.log(`Ratings: ${movies.length - unrated.length} rated, ${unrated.length} not rated${unrated.length ? ` (${unrated.map((m) => m.title).join(", ")})` : ""}`);

try {
  const showtimes = await buildShowtimes();
  write("showtimes.json", showtimes);
  console.log(`showtimes.json: ${showtimes.available ? "found" : "none"} (${showtimes.reason || "ok"})`);
} catch (err) {
  console.warn("Showtimes skipped:", err.message);
  write("showtimes.json", { date: poll.date, available: false, reason: "error", theaters: {} });
}
