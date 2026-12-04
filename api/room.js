// Stores and returns Easy Sketch room messages in Neon Postgres.
// Set DATABASE_URL in Vercel (Project Settings → Environment Variables).
const { neon } = require("@neondatabase/serverless");

let sql = null;
let ready = null;

function db() {
  if (!sql) sql = neon(process.env.DATABASE_URL);
  return sql;
}

function init() {
  if (!ready) {
    const q = db();
    ready = q`CREATE TABLE IF NOT EXISTS easysketch_messages (
        id BIGSERIAL PRIMARY KEY,
        room TEXT NOT NULL,
        topic TEXT NOT NULL,
        data JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`
      .then(() => q`CREATE INDEX IF NOT EXISTS easysketch_messages_room_id ON easysketch_messages (room, id)`)
      .catch(e => { ready = null; throw e; });
  }
  return ready;
}

const ROOM_RE = /^[a-z0-9_.-]{1,64}$/;
const TOPIC_RE = /^[a-z][a-z0-9_.-]{0,47}$/;

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({ error: "DATABASE_URL is not set in Vercel" });
    }
    await init();
    const q = db();

    if (req.method === "GET") {
      const room = String(req.query.room || "");
      if (!ROOM_RE.test(room)) return res.status(400).json({ error: "bad room" });

      if (req.query.after === "latest") {
        const rows = await q`SELECT COALESCE(MAX(id), 0) AS last FROM easysketch_messages WHERE room = ${room}`;
        return res.status(200).json({ messages: [], last: Number(rows[0].last) });
      }

      const after = Number(req.query.after || 0);
      const rows = await q`SELECT id, topic, data FROM easysketch_messages
        WHERE room = ${room} AND id > ${after} ORDER BY id LIMIT 500`;
      const last = rows.length ? Number(rows[rows.length - 1].id) : after;
      return res.status(200).json({
        messages: rows.map(r => ({ id: Number(r.id), t: r.topic, d: r.data })),
        last
      });
    }

    if (req.method === "POST") {
      const body = req.body || {};
      const room = String(body.room || "");
      if (!ROOM_RE.test(room) || !Array.isArray(body.messages)) {
        return res.status(400).json({ error: "bad request" });
      }
      const items = body.messages
        .slice(0, 200)
        .filter(m => m && TOPIC_RE.test(String(m.t || "")));

      if (items.length) {
        await q.transaction(items.map(m => q`INSERT INTO easysketch_messages (room, topic, data)
          VALUES (${room}, ${m.t}, ${JSON.stringify(m.d === undefined ? null : m.d)}::jsonb)`));
      }

      // Occasionally drop messages older than two hours so the table stays small.
      if (Math.random() < 0.02) {
        await q`DELETE FROM easysketch_messages WHERE created_at < now() - interval '2 hours'`;
      }
      return res.status(200).json({ ok: true, stored: items.length });
    }

    return res.status(405).json({ error: "method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: e.message || "server error" });
  }
};
