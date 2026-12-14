// Vote API for Family Movie Night (AWS Lambda + DynamoDB).
//   GET  /poll                 -> the next movie night's poll
//   GET  /poll/{month}         -> a given month's poll (YYYY-MM)
//   PUT  /poll/{month}/vote    -> save or change your vote while the poll is open
import { readFileSync } from "node:fs";
import { currentPoll, pollWindow, pollStatus, tally } from "./schedule.mjs";

const config = JSON.parse(readFileSync(new URL("./config.json", import.meta.url), "utf8"));
const THEATER_IDS = config.theaters.map((t) => t.id);

export function makeHandler({ store, familyCode = process.env.FAMILY_CODE || "", now = () => new Date() }) {
  const json = (statusCode, body) => ({
    statusCode,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(body),
  });

  async function describe(window) {
    const status = pollStatus(window, now());
    const votes = await store.list(window.month);
    // Votes are shown live, so everyone can see each other's picks while voting is open.
    const out = { ...window, status, voters: votes.map((v) => ({ name: v.name, votedAt: v.votedAt })), votes };
    if (status === "closed") out.results = tally(votes, THEATER_IDS);
    return out;
  }

  return async function handler(event) {
    try {
      const method = event.requestContext?.http?.method || event.httpMethod;
      const path = (event.rawPath || event.path || "").replace(/\/+$/, "");
      if (method === "OPTIONS") return json(204, {});

      if (method === "GET" && path === "/poll") {
        return json(200, await describe(currentPoll(now(), config.schedule, config.timeZone)));
      }
      let m = path.match(/^\/poll\/(\d{4}-\d{2})$/);
      if (method === "GET" && m) {
        return json(200, await describe(pollWindow(m[1], config.schedule, config.timeZone)));
      }
      m = path.match(/^\/poll\/(\d{4}-\d{2})\/vote$/);
      if (method === "PUT" && m) {
        const month = m[1];
        let body;
        try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body || "{}"); }
        catch { return json(400, { error: "Body must be JSON." }); }

        if (familyCode && body.code !== familyCode) return json(403, { error: "That family code isn't right." });
        const window = pollWindow(month, config.schedule, config.timeZone);
        const status = pollStatus(window, now());
        if (status !== "open") {
          return json(409, { error: status === "upcoming" ? "Voting hasn't opened yet." : "Voting is closed for this month." });
        }
        const vote = validate(body);
        if (vote.error) return json(400, vote);
        await store.put(month, { ...vote, votedAt: now().toISOString() });
        return json(200, await describe(window));
      }
      return json(404, { error: "Not found" });
    } catch (err) {
      console.error(err);
      return json(500, { error: "Something went wrong saving the vote." });
    }
  };
}

function validate(b) {
  if (!config.family.includes(b.name)) return { error: "Pick your name from the family list." };
  const movies = Array.isArray(b.movies) ? b.movies : [];
  if (movies.length < 1 || movies.length > 3) return { error: "Rank between 1 and 3 movies." };
  const clean = [];
  for (const mv of movies) {
    const id = Number(mv?.id);
    if (!Number.isInteger(id) || id <= 0 || clean.some((c) => c.id === id)) return { error: "Bad movie list." };
    clean.push({ id, title: String(mv.title || "").slice(0, 200) });
  }
  if (b.theater != null && !THEATER_IDS.includes(b.theater)) return { error: "Unknown theater." };
  const restaurants = {};
  for (const [k, v] of Object.entries(b.restaurants || {})) {
    if (!THEATER_IDS.includes(k)) continue;
    // Up to 3 ranked places (a single name is also accepted).
    const list = [];
    for (const x of [].concat(v || [])) {
      const s = String(x || "").trim().slice(0, 80);
      if (s && !list.some((y) => y.toLowerCase() === s.toLowerCase())) list.push(s);
    }
    if (list.length > 3) return { error: "Pick at most 3 restaurants." };
    if (list.length) restaurants[k] = list;
  }
  return { name: b.name, movies: clean, theater: b.theater || null, restaurants };
}

// DynamoDB store: partition key "month", sort key "name" (one vote per person per month).
export function dynamoStore(tableName) {
  let docPromise;
  const doc = () =>
    (docPromise ||= Promise.all([import("@aws-sdk/client-dynamodb"), import("@aws-sdk/lib-dynamodb")]).then(
      ([{ DynamoDBClient }, lib]) => ({ client: lib.DynamoDBDocumentClient.from(new DynamoDBClient({})), lib })
    ));
  return {
    async list(month) {
      const { client, lib } = await doc();
      const out = [];
      let ExclusiveStartKey;
      do {
        const r = await client.send(new lib.QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "#m = :m",
          ExpressionAttributeNames: { "#m": "month" },
          ExpressionAttributeValues: { ":m": month },
          ExclusiveStartKey,
        }));
        out.push(...r.Items);
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return out;
    },
    async put(month, vote) {
      const { client, lib } = await doc();
      await client.send(new lib.PutCommand({ TableName: tableName, Item: { month, ...vote } }));
    },
  };
}

export const handler = makeHandler({ store: dynamoStore(process.env.TABLE_NAME) });
