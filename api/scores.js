// Leaderboard: saves ranked round results and returns the top scores. Stored in Neon Postgres.
const { neon } = require("@neondatabase/serverless");

const LISTS = ["general", "animals", "food", "actions"];
let sql = null;
let ready = null;

function db() {
  if (!sql) sql = neon(process.env.DATABASE_URL);
  return sql;
}

function init() {
  if (!ready) {
    const q = db();
    ready = q`CREATE TABLE IF NOT EXISTS easysketch_scores (
        id BIGSERIAL PRIMARY KEY,
        team TEXT NOT NULL,
        score INTEGER NOT NULL,
        words INTEGER NOT NULL,
        skips INTEGER NOT NULL,
        players TEXT NOT NULL,
        mode TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`.then(() => q`ALTER TABLE easysketch_scores ADD COLUMN IF NOT EXISTS play TEXT NOT NULL DEFAULT 'one'`)
      .then(() => q`ALTER TABLE easysketch_scores ADD COLUMN IF NOT EXISTS list TEXT NOT NULL DEFAULT 'general'`)
      .catch(e => { ready = null; throw e; });
  }
  return ready;
}

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({ error: "DATABASE_URL is not set in Vercel" });
    }
    await init();
    const q = db();

    if (req.method === "GET") {
      const play = (req.query && req.query.play) === "rotate" ? "rotate" : "one";
      const list = LISTS.includes(req.query && req.query.list) ? req.query.list : "general";
      const rows = await q`SELECT team, score, words, skips, players, mode FROM easysketch_scores
        WHERE play = ${play} AND list = ${list} ORDER BY score DESC, created_at ASC LIMIT 20`;
      return res.status(200).json({ rows });
    }

    if (req.method === "POST") {
      const b = req.body || {};
      const team = String(b.team || "").trim().slice(0, 30);
      const players = String(b.players || "").trim().slice(0, 200);
      const score = Math.round(Number(b.score));
      const words = Math.round(Number(b.words));
      const skips = Math.round(Number(b.skips));
      const mode = b.mode === "mixed" ? "mixed" : "same";
      const play = b.play === "rotate" ? "rotate" : "one";
      const list = LISTS.includes(b.list) ? b.list : "general";
      if (!team) return res.status(400).json({ error: "Type a team name first." });
      if (![score, words, skips].every(n => Number.isFinite(n) && Math.abs(n) <= 100000)) {
        return res.status(400).json({ error: "Bad score." });
      }
      if (words < 0 || skips < 0) return res.status(400).json({ error: "Bad score." });
      const ins = await q`INSERT INTO easysketch_scores (team, score, words, skips, players, mode, play, list)
        VALUES (${team}, ${score}, ${words}, ${skips}, ${players}, ${mode}, ${play}, ${list}) RETURNING id`;
      // Where did this game land? Ties rank behind earlier games, so our row counts itself.
      const rk = await q`SELECT COUNT(*) FILTER (WHERE score >= ${score})::int AS rank, COUNT(*)::int AS total
        FROM easysketch_scores WHERE play = ${play} AND list = ${list}`;
      const pb = await q`SELECT MAX(score)::int AS best FROM easysketch_scores
        WHERE play = ${play} AND list = ${list} AND lower(team) = lower(${team}) AND id <> ${ins[0].id}`;
      const top = await q`SELECT team, score, words FROM easysketch_scores
        WHERE play = ${play} AND list = ${list} ORDER BY score DESC, created_at ASC LIMIT 3`;
      return res.status(200).json({ ok: true, rank: rk[0].rank, total: rk[0].total, prevBest: pb[0].best, top });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
