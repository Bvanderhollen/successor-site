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

// Anonymous event counters: only "+1 for this event today". No cookies, no IDs, nothing stored per visitor.
const EVENTS = new Set(["model_ask","agi","robot_complete","runway_click","feed_click","shop_click","termsheet_click",
  "labs_next","theme_light","x_click","game_start","game_end","game_share","ts_issue","ts_copy","ts_renegotiate","board_entry"]);
const validEvent = (e) => typeof e === "string" && (EVENTS.has(e) || /^blog:[a-z0-9-]{1,60}$/.test(e));
const STATS_PATH = "/stats/o5zYgAujhJmO37y4";   // unlisted; share only with Pyry
const today = () => new Date().toISOString().slice(0, 10);

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const randomName = () => ADJ[Math.floor(Math.random() * ADJ.length)] + " " + NOUN[Math.floor(Math.random() * NOUN.length)];
const validName = (n) => typeof n === "string" && (() => { const [a, ...rest] = n.split(" "); return ADJ.includes(a) && NOUN.includes(rest.join(" ")); })();

export class Leaderboard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.recent = new Map();
    this.hits = new Map();
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (day TEXT NOT NULL, name TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, name))`);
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
    this.count("board_entry");
    return { name, rank, top: this.top() };
  }
  count(name, who) {
    if (who) {
      // At most 20 counts per address per event per minute, held in memory only.
      const key = who + "|" + name + "|" + Math.floor(Date.now() / 60000);
      const n = (this.hits.get(key) || 0) + 1;
      if (this.hits.size > 20000) this.hits.clear();
      this.hits.set(key, n);
      if (n > 20) return false;
    }
    this.sql.exec("INSERT INTO events (day, name, n) VALUES (?, ?, 1) ON CONFLICT(day, name) DO UPDATE SET n = n + 1", today(), name);
    return true;
  }
  stats() {
    const d = (k) => new Date(Date.now() - k * 86400000).toISOString().slice(0, 10);
    const rows = this.sql.exec(`SELECT name,
        SUM(CASE WHEN day = ? THEN n ELSE 0 END) AS today,
        SUM(CASE WHEN day = ? THEN n ELSE 0 END) AS yesterday,
        SUM(CASE WHEN day >= ? THEN n ELSE 0 END) AS d7,
        SUM(CASE WHEN day >= ? THEN n ELSE 0 END) AS d30,
        SUM(n) AS total
      FROM events GROUP BY name ORDER BY total DESC`, d(0), d(1), d(6), d(29)).toArray();
    const daily = this.sql.exec("SELECT day, SUM(n) AS n FROM events WHERE day >= ? GROUP BY day ORDER BY day", d(29)).toArray();
    const players = this.sql.exec("SELECT COUNT(*) AS n FROM scores").one().n;
    return { rows, daily, players };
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
    if (url.pathname === "/api/e" && request.method === "POST") {
      let e;
      try { e = JSON.parse(await request.text()).e; } catch { return new Response(null, { status: 204 }); }
      if (validEvent(e)) {
        const board = env.BOARD.get(env.BOARD.idFromName("main"));
        await board.count(e, request.headers.get("cf-connecting-ip") || "unknown");
      }
      return new Response(null, { status: 204 });
    }
    if (url.pathname === STATS_PATH || url.pathname === STATS_PATH + "/") {
      const board = env.BOARD.get(env.BOARD.idFromName("main"));
      return new Response(statsPage(await board.stats()), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
    }
    return env.ASSETS.fetch(request);
  },
};

const LABELS = {model_ask:"Questions asked of the model",agi:"\"agi\" typed",robot_complete:"Robot clicked five times",runway_click:"Runway counter clicked",
  feed_click:"Featured X post: follow clicked",shop_click:"Shop links clicked",termsheet_click:"Term sheet link clicked",labs_next:"Labs: show another",
  theme_light:"Switched to light mode",x_click:"X links clicked",game_start:"Game: quarters started",game_end:"Game: quarters finished",
  game_share:"Game: result copied",ts_issue:"Term sheets issued",ts_copy:"Term sheets copied",ts_renegotiate:"Term sheets renegotiated",board_entry:"Leaderboard entries"};
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function statsPage({ rows, daily, players }) {
  const label = (n) => n.startsWith("blog:") ? "Blog post opened: " + n.slice(5) : (LABELS[n] || n);
  const max = Math.max(1, ...daily.map((r) => r.n));
  const bars = daily.map((r) => `<div class="bar" title="${esc(r.day)}: ${r.n}"><i style="height:${Math.round((r.n / max) * 100)}%"></i><span>${esc(r.day.slice(5))}</span></div>`).join("");
  const body = rows.length ? rows.map((r) => `<tr><td>${esc(label(r.name))}</td><td>${r.today}</td><td>${r.yesterday}</td><td>${r.d7}</td><td>${r.d30}</td><td>${r.total}</td></tr>`).join("")
    : `<tr><td colspan="6">No events yet. The counters start from the first visit after this update.</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Successor stats</title><style>
body{margin:0;background:#1B1E25;color:#F2F3F5;font:15px/1.5 Inter,system-ui,sans-serif}
main{max-width:960px;margin:0 auto;padding:32px max(16px,env(safe-area-inset-left,0px))}
h1{font-size:26px;margin:0 0 4px} p{color:#9AA0AB;margin:0 0 24px}
.chart{display:flex;align-items:flex-end;gap:3px;height:140px;border-bottom:1px solid #353A45;margin-bottom:30px;overflow-x:auto}
.bar{flex:0 0 24px;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px}
.bar i{display:block;width:100%;background:#F97316;border-radius:3px 3px 0 0;min-height:2px}
.bar span{font-size:10px;color:#9AA0AB;writing-mode:vertical-rl;transform:rotate(180deg);height:34px}
.wrap{overflow-x:auto} table{border-collapse:collapse;width:100%;min-width:560px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:9px 10px;border-bottom:1px solid #353A45} th:first-child,td:first-child{text-align:left}
th{font:500 11px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:#9AA0AB}
</style></head><body><main>
<h1>Successor stats</h1><p>Anonymous event counts, no cookies and nothing per visitor. Days are UTC. Leaderboard rows stored: ${players}. For visitors and referrers, see Cloudflare Web Analytics.</p>
<div class="chart" aria-label="Events per day, last 30 days">${bars}</div>
<div class="wrap"><table><thead><tr><th>Event</th><th>Today</th><th>Yesterday</th><th>7 days</th><th>30 days</th><th>All time</th></tr></thead><tbody>${body}</tbody></table></div>
</main></body></html>`;
}
