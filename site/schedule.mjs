// Works out each month's movie night and its 48-hour voting window.
// Shared by the website, the daily data script and the AWS vote API
// (aws/src/schedule.mjs is a copy: run `npm run sync` after editing this one).

const pad = (n) => String(n).padStart(2, "0");

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function monthKey(dateStr) {
  return dateStr.slice(0, 7);
}

export function nextMonthKey(key) {
  const [y, m] = key.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

// Today's date (YYYY-MM-DD) as seen in the family's time zone.
export function localDate(now, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now)
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}`;
}

// Converts a wall-clock time in `timeZone` to a UTC Date (handles daylight saving).
export function zonedTime(dateStr, hour, minute, timeZone) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const offsetAt = (ms) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])
    );
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return asUtc - ms;
  };
  let ms = guess - offsetAt(guess);
  ms = guess - offsetAt(ms);
  return new Date(ms);
}

// The movie-night date for a month: an override, or e.g. the 2nd Saturday.
export function movieNightDate(key, schedule) {
  const o = schedule.overrides?.[key];
  if (o?.date) return o.date;
  const [y, m] = key.split("-").map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const offset = (schedule.movieNightWeekday - firstDow + 7) % 7;
  const day = 1 + offset + 7 * (schedule.movieNightNth - 1);
  return `${y}-${pad(m)}-${pad(day)}`;
}

export function pollWindow(key, schedule, timeZone) {
  const date = movieNightDate(key, schedule);
  const o = schedule.overrides?.[key] || {};
  let opens;
  if (o.pollOpens) {
    const [d, t = "18:00"] = o.pollOpens.split("T");
    const [h, mi] = t.split(":").map(Number);
    opens = zonedTime(d, h, mi || 0, timeZone);
  } else {
    opens = zonedTime(addDays(date, -schedule.pollOpensDaysBefore), schedule.pollOpensHour, 0, timeZone);
  }
  const closes = new Date(opens.getTime() + (schedule.pollHours || 48) * 3600e3);
  return { month: key, date, opensAt: opens.toISOString(), closesAt: closes.toISOString() };
}

// The poll for the next movie night that hasn't happened yet.
export function currentPoll(now, schedule, timeZone) {
  const today = localDate(now, timeZone);
  let key = monthKey(today);
  for (let i = 0; i < 3; i++, key = nextMonthKey(key)) {
    const w = pollWindow(key, schedule, timeZone);
    if (w.date >= today) return w;
  }
  throw new Error("No upcoming movie night found");
}

export function pollStatus(window, now) {
  const t = now.getTime();
  if (t < Date.parse(window.opensAt)) return "upcoming";
  if (t < Date.parse(window.closesAt)) return "open";
  return "closed";
}

// Ranked top 3: 1st = 3 points, 2nd = 2, 3rd = 1.
// Theater: most votes. Restaurant: most votes among picks for the winning theater.
export function tally(votes, theaterOrder = []) {
  const movies = new Map();
  const theaters = new Map();
  for (const v of votes) {
    (v.movies || []).slice(0, 3).forEach((m, i) => {
      const e = movies.get(m.id) || { id: m.id, title: m.title, points: 0, firsts: 0, voters: [] };
      e.points += 3 - i;
      if (i === 0) e.firsts += 1;
      e.voters.push(v.name);
      movies.set(m.id, e);
    });
    if (v.theater) theaters.set(v.theater, (theaters.get(v.theater) || 0) + 1);
  }
  const movieRank = [...movies.values()].sort((a, b) => b.points - a.points || b.firsts - a.firsts);
  const theaterRank = [...theaters.entries()]
    .map(([id, votes]) => ({ id, votes }))
    .sort((a, b) => b.votes - a.votes || theaterOrder.indexOf(a.id) - theaterOrder.indexOf(b.id));
  const theater = theaterRank[0]?.id || null;

  // Dinner: each person ranks up to 3 places near the winning theater (3/2/1 points).
  // Older ballots hold a single name instead of a list; that counts as a 1st pick.
  const rest = new Map();
  for (const v of votes) {
    const picks = theater ? [].concat(v.restaurants?.[theater] || []) : [];
    picks.slice(0, 3).forEach((name, i) => {
      const k = String(name).trim().toLowerCase();
      if (!k) return;
      const e = rest.get(k) || { name: String(name).trim(), points: 0, firsts: 0, votes: 0, voters: [] };
      e.points += 3 - i;
      e.votes += 1;
      if (i === 0) e.firsts += 1;
      e.voters.push(v.name);
      rest.set(k, e);
    });
  }
  const restaurantRank = [...rest.values()].sort((a, b) => b.points - a.points || b.firsts - a.firsts);
  const top = movieRank[0];
  const movieTie = top ? movieRank.filter((m) => m.points === top.points && m.firsts === top.firsts).map((m) => m.title) : [];
  const restaurantTie = restaurantRank.filter((r) => r.points === restaurantRank[0].points && r.firsts === restaurantRank[0].firsts).map((r) => r.name);
  return {
    voters: votes.map((v) => v.name),
    movie: movieRank[0] || null,
    movieRank,
    theater,
    theaterRank,
    restaurant: restaurantRank[0] || null,
    restaurantRank,
    // More than one entry means a tie the organizer should break.
    movieTie: movieTie.length > 1 ? movieTie : [],
    restaurantTie: restaurantTie.length > 1 ? restaurantTie : [],
  };
}
