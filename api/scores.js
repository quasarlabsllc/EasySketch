// Leaderboard: saves ranked round results and returns the top scores. Stored in Neon Postgres.
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");

const LISTS = ["general", "animals", "food", "actions", "locations", "jobs"];
// Games played with custom word lists are saved too, on their own "casual" board.
const SAVE_LISTS = [...LISTS, "casual"];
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
      .then(() => q`ALTER TABLE easysketch_scores ADD COLUMN IF NOT EXISTS claim_key TEXT`)
      .then(() => q`CREATE TABLE IF NOT EXISTS easysketch_score_players (
        score_id BIGINT NOT NULL REFERENCES easysketch_scores(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL,
        PRIMARY KEY (score_id, user_id)
      )`)
      .catch(e => { ready = null; throw e; });
  }
  return ready;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// The signed-in account for this request, or null (same session cookie the account API uses).
async function currentUserId(q, req) {
  const token = readCookie(req, "es_session");
  if (!token) return null;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const rows = await q`SELECT user_id FROM easysketch_sessions WHERE token_hash = ${hash} AND expires_at > now()`;
  return rows[0] ? rows[0].user_id : null;
}

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({ error: "DATABASE_URL is not set in Vercel" });
    }
    await init();
    const q = db();

    if (req.method === "GET" && req.query && req.query.action === "me") {
      // Records for the signed-in account: best score on each board, games played, words drawn.
      const uid = await currentUserId(q, req);
      if (!uid) return res.status(401).json({ error: "Sign in first." });
      const tot = await q`SELECT COUNT(*)::int AS games, COALESCE(SUM(s.words), 0)::int AS words
        FROM easysketch_score_players p JOIN easysketch_scores s ON s.id = p.score_id WHERE p.user_id = ${uid}`;
      const best = await q`SELECT s.play, s.list, MAX(s.score)::int AS best, COUNT(*)::int AS games
        FROM easysketch_score_players p JOIN easysketch_scores s ON s.id = p.score_id
        WHERE p.user_id = ${uid} GROUP BY s.play, s.list ORDER BY MAX(s.score) DESC`;
      const boards = [];
      for (const b of best) {
        const rk = await q`SELECT (COUNT(*) FILTER (WHERE score > ${b.best}) + 1)::int AS rank
          FROM easysketch_scores WHERE play = ${b.play} AND list = ${b.list}`;
        boards.push({ play: b.play, list: b.list, best: b.best, games: b.games, rank: rk[0].rank });
      }
      return res.status(200).json({ games: tot[0].games, words: tot[0].words, boards });
    }

    if (req.method === "GET") {
      // play: "one" | "rotate" | anything else = all modes.
      // list: a word list, "casual", or anything else = every ranked list together (the global board).
      const qp = req.query && req.query.play, ql = req.query && req.query.list;
      const play = qp === "rotate" || qp === "one" ? qp : null;
      const list = SAVE_LISTS.includes(ql) ? ql : null;
      const rows = await q`SELECT team, score, words, skips, players, mode, play, list FROM easysketch_scores
        WHERE (${play}::text IS NULL OR play = ${play})
          AND (CASE WHEN ${list}::text IS NULL THEN list <> 'casual' ELSE list = ${list} END)
        ORDER BY score DESC, created_at ASC LIMIT 20`;
      // Where do you stand on this board? Signed-in: your best game on any account-linked save.
      // Otherwise: the best game saved under the team name you pass.
      let you = null;
      const total = (await q`SELECT COUNT(*)::int AS n FROM easysketch_scores
        WHERE (${play}::text IS NULL OR play = ${play})
          AND (CASE WHEN ${list}::text IS NULL THEN list <> 'casual' ELSE list = ${list} END)`)[0].n;
      const uid = await currentUserId(q, req);
      const team = String((req.query && req.query.team) || "").trim().slice(0, 30);
      let best = [];
      if (uid) {
        best = await q`SELECT s.id, s.team, s.score, s.words, s.skips, s.list, s.play, s.created_at
          FROM easysketch_score_players p JOIN easysketch_scores s ON s.id = p.score_id
          WHERE p.user_id = ${uid} AND (${play}::text IS NULL OR s.play = ${play})
            AND (CASE WHEN ${list}::text IS NULL THEN s.list <> 'casual' ELSE s.list = ${list} END)
          ORDER BY s.score DESC, s.created_at ASC LIMIT 1`;
      }
      if (!best[0] && team) {
        best = await q`SELECT id, team, score, words, skips, list, play, created_at FROM easysketch_scores
          WHERE lower(team) = lower(${team}) AND (${play}::text IS NULL OR play = ${play})
            AND (CASE WHEN ${list}::text IS NULL THEN list <> 'casual' ELSE list = ${list} END)
          ORDER BY score DESC, created_at ASC LIMIT 1`;
      }
      if (best[0]) {
        const b = best[0];
        const ahead = await q`SELECT COUNT(*)::int AS n FROM easysketch_scores
          WHERE (${play}::text IS NULL OR play = ${play})
            AND (CASE WHEN ${list}::text IS NULL THEN list <> 'casual' ELSE list = ${list} END)
            AND (score > ${b.score} OR (score = ${b.score} AND created_at < ${b.created_at}))`;
        you = { team: b.team, score: b.score, words: b.words, skips: b.skips, list: b.list, play: b.play, rank: ahead[0].n + 1 };
      }
      return res.status(200).json({ rows, total, you });
    }

    if (req.method === "POST" && req.query && req.query.action === "claim") {
      // Each signed-in player in the room links their own account to the saved game, using the
      // key the host got when it saved. The first claim also tells them if it beat their best.
      const uid = await currentUserId(q, req);
      if (!uid) return res.status(401).json({ error: "Sign in first." });
      const b = req.body || {};
      const id = Math.round(Number(b.id));
      const row = await q`SELECT id, score, play, list FROM easysketch_scores
        WHERE id = ${id} AND claim_key = ${String(b.key || "")} AND created_at > now() - interval '30 minutes'`;
      if (!row.length) return res.status(400).json({ error: "This game can no longer be claimed." });
      const g = row[0];
      const pb = await q`SELECT MAX(s.score)::int AS best FROM easysketch_score_players p
        JOIN easysketch_scores s ON s.id = p.score_id
        WHERE p.user_id = ${uid} AND s.play = ${g.play} AND s.list = ${g.list} AND s.id <> ${g.id}`;
      await q`INSERT INTO easysketch_score_players (score_id, user_id) VALUES (${g.id}, ${uid}) ON CONFLICT DO NOTHING`;
      return res.status(200).json({ ok: true, prevBest: pb[0].best });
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
      const list = SAVE_LISTS.includes(b.list) ? b.list : "general";
      if (!team) return res.status(400).json({ error: "Type a team name first." });
      if (![score, words, skips].every(n => Number.isFinite(n) && Math.abs(n) <= 100000)) {
        return res.status(400).json({ error: "Bad score." });
      }
      if (words < 0 || skips < 0) return res.status(400).json({ error: "Bad score." });
      const claimKey = crypto.randomBytes(12).toString("base64url");
      const ins = await q`INSERT INTO easysketch_scores (team, score, words, skips, players, mode, play, list, claim_key)
        VALUES (${team}, ${score}, ${words}, ${skips}, ${players}, ${mode}, ${play}, ${list}, ${claimKey}) RETURNING id`;
      // Where did this game land? Ties rank behind earlier games, so our row counts itself.
      const rk = await q`SELECT COUNT(*) FILTER (WHERE score >= ${score})::int AS rank, COUNT(*)::int AS total
        FROM easysketch_scores WHERE play = ${play} AND list = ${list}`;
      const pb = await q`SELECT MAX(score)::int AS best FROM easysketch_scores
        WHERE play = ${play} AND list = ${list} AND lower(team) = lower(${team}) AND id <> ${ins[0].id}`;
      const top = await q`SELECT team, score, words FROM easysketch_scores
        WHERE play = ${play} AND list = ${list} ORDER BY score DESC, created_at ASC LIMIT 3`;
      return res.status(200).json({ ok: true, id: ins[0].id, key: claimKey, rank: rk[0].rank, total: rk[0].total, prevBest: pb[0].best, top });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
