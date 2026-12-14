import { test } from "node:test";
import assert from "node:assert/strict";
import { movieNightDate, pollWindow, currentPoll, pollStatus, tally, zonedTime } from "../site/schedule.mjs";
import { makeHandler } from "../aws/src/handler.mjs";

const sched = { movieNightWeekday: 6, movieNightNth: 2, pollOpensDaysBefore: 10, pollOpensHour: 18, pollHours: 48, overrides: {} };
const TZ = "America/Denver";

test("movie night is the 2nd Saturday unless overridden", () => {
  assert.equal(movieNightDate("2027-02", sched), "2027-02-13");
  assert.equal(movieNightDate("2027-05", sched), "2027-05-08"); // May 1 2027 is a Saturday
  assert.equal(movieNightDate("2027-02", { ...sched, overrides: { "2027-02": { date: "2027-02-20" } } }), "2027-02-20");
});

test("Denver times handle daylight saving", () => {
  assert.equal(zonedTime("2027-01-10", 18, 0, TZ).toISOString(), "2027-01-11T01:00:00.000Z"); // MST
  assert.equal(zonedTime("2027-07-10", 18, 0, TZ).toISOString(), "2027-07-11T00:00:00.000Z"); // MDT
});

test("poll opens 10 days before at 6 PM and lasts 48 hours", () => {
  const w = pollWindow("2027-02", sched, TZ);
  assert.equal(w.date, "2027-02-13");
  assert.equal(w.opensAt, "2027-02-04T01:00:00.000Z");
  assert.equal(w.closesAt, "2027-02-06T01:00:00.000Z");
  const w2 = pollWindow("2027-03", { ...sched, overrides: { "2027-03": { pollOpens: "2027-03-01T19:30" } } }, TZ);
  assert.equal(w2.opensAt, "2027-03-02T02:30:00.000Z");
});

test("current poll rolls to next month after movie night", () => {
  assert.equal(currentPoll(new Date("2027-02-13T20:00:00Z"), sched, TZ).month, "2027-02");
  assert.equal(currentPoll(new Date("2027-02-14T20:00:00Z"), sched, TZ).month, "2027-03");
});

test("tally ranks movies 3/2/1 and picks dinner for winning theater", () => {
  const A = { id: 1, title: "A" }, B = { id: 2, title: "B" }, C = { id: 3, title: "C" };
  const r = tally([
    { name: "Blake", movies: [A, B, C], theater: "daybreak", restaurants: { daybreak: "Kneaders", "jordan-commons": "X" } },
    { name: "Mindy", movies: [B, A], theater: "daybreak", restaurants: { daybreak: "kneaders " } },
    { name: "Doug", movies: [B], theater: "jordan-commons", restaurants: { "jordan-commons": "X" } },
  ], ["daybreak", "jordan-commons", "thanksgiving-point"]);
  assert.equal(r.movie.title, "B"); // 2 + 3 + 3 = 8 vs A 3 + 2 = 5
  assert.equal(r.movie.points, 8);
  assert.equal(r.theater, "daybreak");
  assert.equal(r.restaurant.name, "Kneaders");
  assert.equal(r.restaurant.votes, 2);
  assert.deepEqual(r.movieTie, []);
  // Ranked dinner: 3/2/1 points, only picks for the winning theater count.
  const d = tally([
    { name: "Blake", movies: [A], theater: "daybreak", restaurants: { daybreak: ["Cafe Rio", "Kneaders", "Tio's"] } },
    { name: "Mindy", movies: [A], theater: "daybreak", restaurants: { daybreak: ["Kneaders", "Tio's"] } },
    { name: "Doug", movies: [A], theater: "daybreak", restaurants: { daybreak: ["tio's"] } },
  ], ["daybreak"]);
  // Tio's 1 + 2 + 3 = 6, Kneaders 2 + 3 = 5, Cafe Rio 3. Names match regardless of case.
  assert.equal(d.restaurant.name, "Tio's");
  assert.equal(d.restaurant.points, 6);
  assert.deepEqual(d.restaurantRank.map((x) => x.points), [6, 5, 3]);
  assert.deepEqual(d.restaurantTie, []);

  const t = tally([{ name: "Blake", movies: [A, B] }, { name: "Mindy", movies: [B, A] }]);
  assert.deepEqual(t.movieTie.sort(), ["A", "B"]);
});

function memStore() {
  const data = {};
  return {
    data,
    async list(m) { return Object.values(data[m] || {}); },
    async put(m, v) { (data[m] ||= {})[v.name] = v; },
  };
}
const req = (method, path, body) => ({ requestContext: { http: { method } }, rawPath: path, body: body && JSON.stringify(body) });

test("vote API enforces the 48-hour window, family list and code", async () => {
  // aws/src/config.json: 2nd Saturday of Feb 2027 = Feb 13; opens Feb 3 6 PM MST.
  let clock = new Date("2027-02-03T12:00:00Z");
  const store = memStore();
  const h = makeHandler({ store, familyCode: "popcorn", now: () => clock });
  const vote = { name: "Blake", code: "popcorn", movies: [{ id: 10, title: "Ten" }], theater: "daybreak", restaurants: { daybreak: "Kneaders" } };

  let r = await h(req("PUT", "/poll/2027-02/vote", vote));
  assert.equal(r.statusCode, 409, "before opening");

  clock = new Date("2027-02-04T02:00:00Z");
  r = await h(req("PUT", "/poll/2027-02/vote", { ...vote, code: "nope" }));
  assert.equal(r.statusCode, 403);
  r = await h(req("PUT", "/poll/2027-02/vote", { ...vote, name: "Stranger" }));
  assert.equal(r.statusCode, 400);
  r = await h(req("PUT", "/poll/2027-02/vote", { ...vote, movies: [1, 2, 3, 4].map((id) => ({ id, title: "x" })) }));
  assert.equal(r.statusCode, 400);
  r = await h(req("PUT", "/poll/2027-02/vote", { ...vote, restaurants: { daybreak: ["a", "b", "c", "d"] } }));
  assert.equal(r.statusCode, 400, "at most 3 restaurants");
  r = await h(req("PUT", "/poll/2027-02/vote", { ...vote, name: "Mindy", restaurants: { daybreak: ["Tio's", "Kneaders"] } }));
  assert.equal(r.statusCode, 200, "ranked restaurant list");
  assert.deepEqual(store.data["2027-02"].Mindy.restaurants, { daybreak: ["Tio's", "Kneaders"] });
  delete store.data["2027-02"].Mindy;
  r = await h(req("PUT", "/poll/2027-02/vote", vote));
  assert.equal(r.statusCode, 200);
  let body = JSON.parse(r.body);
  assert.equal(body.status, "open");
  assert.deepEqual(body.voters.map((v) => v.name), ["Blake"]);
  assert.equal(body.results, undefined, "no results while open");
  assert.equal(body.votes[0].movies[0].title, "Ten", "votes are shown live");

  clock = new Date("2027-02-06T01:00:01Z");
  r = await h(req("PUT", "/poll/2027-02/vote", vote));
  assert.equal(r.statusCode, 409, "after 48 hours");
  r = await h(req("GET", "/poll/2027-02"));
  body = JSON.parse(r.body);
  assert.equal(body.status, "closed");
  assert.equal(body.results.movie.title, "Ten");
  assert.equal(body.results.restaurant.name, "Kneaders");

  r = await h(req("GET", "/poll"));
  assert.equal(JSON.parse(r.body).month, "2027-02");
});
