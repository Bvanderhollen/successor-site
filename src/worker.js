// Successor site Worker: serves the static site and a tiny leaderboard API for the game.
// Scores live in one SQLite-backed Durable Object. No personal data is stored:
// players get a generated name, and IP addresses are only held in memory for rate limiting.
import { DurableObject } from "cloudflare:workers";

const ADJ = ["Agile","Synergetic","Pivoting","Disruptive","Scalable","Frictionless","Pre-revenue","Stealth","Bootstrapped","Venture-backed",
  "Async","Hyper-growth","Lean","Seed-stage","Unicorn","Burnt-out","Visionary","Overfunded","Unsleeping","Optimised"];
const NOUN = ["Otter","Walrus","Heron","Llama","Badger","Narwhal","Capybara","Pelican","Hedgehog","Moose",
  "Octopus","Ferret","Toucan","Wombat","Lobster","Penguin","Raccoon","Axolotl","Goose","Tapir"];
const MAX_SCORE = 200;          // a quarter is 60 seconds; anything above this is not a human playing
const COOLDOWN_MS = 15000;      // one score per address every 15 seconds

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const randomName = () => ADJ[Math.floor(Math.random() * ADJ.length)] + " " + NOUN[Math.floor(Math.random() * NOUN.length)];
const validName = (n) => typeof n === "string" && (() => { const [a, ...rest] = n.split(" "); return ADJ.includes(a) && NOUN.includes(rest.join(" ")); })();

export class Leaderboard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.recent = new Map();
    this.sql.exec(`CREATE TABLE IF NOT EXISTS scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, score INTEGER NOT NULL, dogs INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`);
    const n = this.sql.exec("SELECT COUNT(*) AS n FROM scores").one().n;
    if (n === 0) {
      // Placeholder entries so the board never opens empty.
      const now = Date.now();
      [["Synergetic Walrus", 31, 4], ["Pivoting Heron", 24, 1], ["Unsleeping Otter", 19, 0], ["Stealth Capybara", 12, 3], ["Lean Goose", 7, 0]]
        .forEach(([name, score, dogs], i) => this.sql.exec("INSERT INTO scores (name, score, dogs, at) VALUES (?, ?, ?, ?)", name, score, dogs, now - i * 60000));
    }
  }
  top(limit = 10) {
    return this.sql.exec("SELECT name, score, dogs FROM scores ORDER BY score DESC, at ASC LIMIT ?", limit).toArray();
  }
  submit(name, score, dogs, who) {
    const now = Date.now();
    const last = this.recent.get(who) || 0;
    if (now - last < COOLDOWN_MS) return { error: "Too fast. The board needs a moment.", top: this.top() };
    this.recent.set(who, now);
    if (this.recent.size > 5000) this.recent.clear();
    this.sql.exec("INSERT INTO scores (name, score, dogs, at) VALUES (?, ?, ?, ?)", name, score, dogs, now);
    const rank = this.sql.exec("SELECT COUNT(*) AS n FROM scores WHERE score > ?", score).one().n + 1;
    // Keep the table small: the 500 best scores are plenty.
    this.sql.exec("DELETE FROM scores WHERE id NOT IN (SELECT id FROM scores ORDER BY score DESC, at ASC LIMIT 500)");
    return { name, rank, top: this.top() };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/leaderboard") {
      const board = env.BOARD.get(env.BOARD.idFromName("main"));
      if (request.method === "GET") return json({ top: await board.top() });
      if (request.method === "POST") {
        let body;
        try { body = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
        const score = Number(body.score), dogs = Number(body.dogs || 0);
        if (!Number.isInteger(score) || score < 1 || score > MAX_SCORE || !Number.isInteger(dogs) || dogs < 0 || dogs > score)
          return json({ error: "That score is not on the roadmap." }, 400);
        const name = validName(body.name) ? body.name : randomName();
        const who = request.headers.get("cf-connecting-ip") || "unknown";
        const result = await board.submit(name, score, dogs, who);
        return json(result, result.error ? 429 : 200);
      }
      return json({ error: "Method not allowed" }, 405);
    }
    return env.ASSETS.fetch(request);
  },
};
