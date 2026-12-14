// Finds restaurants within a few miles of each theater using OpenStreetMap (Overpass API).
// Usage: node scripts/fetch-restaurants.mjs <outFile>   (default: site/restaurants-nearby.json)
// If the lookup fails, the existing file is left alone and the script exits 0, so a site build
// never breaks because the map service is busy.
import { readFileSync, writeFileSync } from "node:fs";

const outFile = process.argv[2] || new URL("../site/restaurants-nearby.json", import.meta.url).pathname;
const config = JSON.parse(readFileSync(new URL("../site/config.json", import.meta.url), "utf8"));
const RADIUS_MILES = config.restaurantRadiusMiles || 5;
const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const UA = "family-movie-night (static site restaurant list)";

async function overpass(query) {
  let lastErr;
  for (const url of ENDPOINTS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
          body: "data=" + encodeURIComponent(query),
        });
        const text = await res.text();
        if (res.ok) {
          try { return JSON.parse(text).elements; }
          catch { lastErr = new Error(`Map service sent an error page: ${text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200)}`); }
        } else {
          lastErr = new Error(`HTTP ${res.status} from ${url}`);
        }
        console.warn(`Attempt ${attempt} at ${url} failed: ${lastErr.message}`);
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 15000 * attempt));
    }
  }
  throw lastErr;
}

const toRad = (d) => (d * Math.PI) / 180;
function miles(a, b) {
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}
const point = (e) => (e.center ? { lat: e.center.lat, lon: e.center.lon } : { lat: e.lat, lon: e.lon });

// Theater position: lat/lon from config if given, otherwise the Megaplex cinema whose name
// contains the theater's match word, in the Salt Lake / Utah County area.
async function locateTheaters() {
  const missing = config.theaters.filter((t) => t.lat == null || t.lon == null);
  let cinemas = [];
  if (missing.length) {
    cinemas = await overpass('[out:json][timeout:60];nwr["amenity"="cinema"](40.25,-112.15,40.80,-111.70);out center tags;');
  }
  const found = config.theaters.map((t) => {
    if (t.lat != null && t.lon != null) return { ...t };
    const word = t.gracenoteMatch.toLowerCase();
    const hit = cinemas.find((c) => (c.tags?.name || "").toLowerCase().includes(word));
    if (hit) {
      console.log(`${t.name}: matched cinema "${hit.tags.name}"`);
      return { ...t, ...point(hit) };
    }
    return { ...t, needsAddress: true };
  });
  if (missing.length) console.log("Cinemas on the map:", cinemas.map((c) => c.tags?.name).filter(Boolean).join(", "));
  for (const t of found) {
    if (!t.needsAddress) continue;
    const pos = await geocode(t.address);
    if (!pos) throw new Error(`Couldn't find ${t.name} on the map. Add "lat" and "lon" for it in site/config.json.`);
    console.log(`${t.name}: placed by street address (${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)})`);
    Object.assign(t, pos);
    delete t.needsAddress;
  }
  return found;
}

// OpenStreetMap's address search (Nominatim), used only when a theater isn't found by name.
async function geocode(address) {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.search = new URLSearchParams({ q: address, format: "jsonv2", limit: "1", countrycodes: "us" });
  await new Promise((r) => setTimeout(r, 1100)); // Nominatim allows one request per second
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) return null;
  const [hit] = await res.json();
  return hit ? { lat: Number(hit.lat), lon: Number(hit.lon) } : null;
}

function cleanCuisine(c) {
  if (!c) return "";
  return c.split(";")[0].replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
}

async function nearby(theater) {
  // A box around the theater is much cheaper for the map service than a radius search;
  // the corners are trimmed to the radius below.
  const dLat = RADIUS_MILES / 69.0, dLon = RADIUS_MILES / (69.17 * Math.cos(toRad(theater.lat)));
  const bbox = [theater.lat - dLat, theater.lon - dLon, theater.lat + dLat, theater.lon + dLon].map((n) => n.toFixed(5)).join(",");
  const q = `[out:json][timeout:90];(nwr["amenity"="restaurant"]["name"](${bbox});nwr["amenity"="fast_food"]["name"](${bbox}););out center tags;`;
  const els = await overpass(q);
  const best = new Map();
  for (const e of els) {
    const t = e.tags || {};
    if (!t.name || t.disused || t["disused:amenity"]) continue;
    const d = miles(theater, point(e));
    if (d > RADIUS_MILES) continue;
    const key = t.name.trim().toLowerCase();
    // Chains appear many times: keep the closest one.
    if (best.has(key) && best.get(key).miles <= d) continue;
    best.set(key, {
      name: t.name.trim(),
      miles: Math.round(d * 10) / 10,
      cuisine: cleanCuisine(t.cuisine),
      fastFood: t.amenity === "fast_food",
      address: [[t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" "), t["addr:city"]].filter(Boolean).join(", "),
      website: /^https?:\/\//.test(t.website || t["contact:website"] || "") ? (t.website || t["contact:website"]) : "",
      lat: Math.round(point(e).lat * 1e5) / 1e5,
      lon: Math.round(point(e).lon * 1e5) / 1e5,
    });
  }
  return [...best.values()].sort((a, b) => a.miles - b.miles || a.name.localeCompare(b.name));
}

try {
  const theaters = await locateTheaters();
  const out = { generatedAt: new Date().toISOString(), radiusMiles: RADIUS_MILES, source: "OpenStreetMap contributors", theaters: {} };
  for (const t of theaters) {
    out.theaters[t.id] = { lat: t.lat, lon: t.lon, restaurants: await nearby(t) };
    console.log(`${t.name}: ${out.theaters[t.id].restaurants.length} places within ${RADIUS_MILES} miles`);
    await new Promise((r) => setTimeout(r, 10000));
  }
  writeFileSync(outFile, JSON.stringify(out, null, 1));
} catch (err) {
  console.warn(`Restaurant lookup skipped, keeping the existing list: ${err.message}`);
}
