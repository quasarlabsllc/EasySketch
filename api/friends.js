// Friends and game invites for signed-in players. Stored in Neon Postgres.
//   GET  /api/friends?action=state   -> my friend code, friends, requests, pending invites (also marks me online)
//   POST /api/friends?action=add     -> { code }            send a request (or accept if they already asked me)
//   POST /api/friends?action=respond -> { id, accept }      answer a request
//   POST /api/friends?action=remove  -> { id }              unfriend
//   POST /api/friends?action=invite  -> { id, room }        invite a friend to a room
//   POST /api/friends?action=dismiss -> { inviteId }        throw away an invite
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");

const ONLINE_SECONDS = 25;
const INVITE_MINUTES = 30;
const MAX_INVITES = 3; // unanswered invites from one friend to the same room
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

let sql = null;
let ready = null;

function db() {
  if (!sql) sql = neon(process.env.DATABASE_URL);
  return sql;
}

function init() {
  if (!ready) {
    const q = db();
    ready = (async () => {
      await q`ALTER TABLE easysketch_users ADD COLUMN IF NOT EXISTS friend_code TEXT`;
      await q`ALTER TABLE easysketch_users ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS easysketch_users_friend_code ON easysketch_users (friend_code)`;
      await q`CREATE TABLE IF NOT EXISTS easysketch_friends (
        user_id BIGINT NOT NULL REFERENCES easysketch_users(id) ON DELETE CASCADE,
        friend_id BIGINT NOT NULL REFERENCES easysketch_users(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, friend_id)
      )`;
      await q`CREATE TABLE IF NOT EXISTS easysketch_invites (
        id BIGSERIAL PRIMARY KEY,
        from_id BIGINT NOT NULL REFERENCES easysketch_users(id) ON DELETE CASCADE,
        to_id BIGINT NOT NULL REFERENCES easysketch_users(id) ON DELETE CASCADE,
        room TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await q`CREATE INDEX IF NOT EXISTS easysketch_invites_to ON easysketch_invites (to_id, created_at)`;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

async function currentUser(q, req) {
  const token = readCookie(req, "es_session");
  if (!token) return null;
  const rows = await q`SELECT u.id, u.name, u.avatar, u.friend_code FROM easysketch_sessions s
    JOIN easysketch_users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now()`;
  return rows[0] || null;
}

function newCode() {
  const bytes = crypto.randomBytes(6);
  let c = "";
  for (let i = 0; i < 6; i++) c += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return c;
}

async function ensureCode(q, user) {
  if (user.friend_code) return user.friend_code;
  for (let i = 0; i < 8; i++) {
    const c = newCode();
    try {
      const rows = await q`UPDATE easysketch_users SET friend_code = ${c} WHERE id = ${user.id} AND friend_code IS NULL RETURNING friend_code`;
      if (rows[0]) return rows[0].friend_code;
      const again = await q`SELECT friend_code FROM easysketch_users WHERE id = ${user.id}`;
      if (again[0] && again[0].friend_code) return again[0].friend_code;
    } catch (e) { /* code already taken, try another */ }
  }
  throw new Error("Could not make a friend code. Try again.");
}

const person = r => ({ id: String(r.id), name: r.name, avatar: r.avatar });

async function state(q, user) {
  await q`UPDATE easysketch_users SET last_seen = now() WHERE id = ${user.id}`;
  const code = await ensureCode(q, user);
  const friends = await q`SELECT u.id, u.name, u.avatar,
      (u.last_seen IS NOT NULL AND u.last_seen > now() - make_interval(secs => ${ONLINE_SECONDS})) AS online
    FROM easysketch_friends f JOIN easysketch_users u ON u.id = f.friend_id
    WHERE f.user_id = ${user.id} AND f.status = 'accepted' ORDER BY u.name`;
  const incoming = await q`SELECT u.id, u.name, u.avatar FROM easysketch_friends f
    JOIN easysketch_users u ON u.id = f.user_id
    WHERE f.friend_id = ${user.id} AND f.status = 'pending' ORDER BY f.created_at`;
  const outgoing = await q`SELECT u.id, u.name, u.avatar FROM easysketch_friends f
    JOIN easysketch_users u ON u.id = f.friend_id
    WHERE f.user_id = ${user.id} AND f.status = 'pending' ORDER BY f.created_at`;
  const invites = await q`SELECT i.id, i.room, u.id AS from_id, u.name, u.avatar FROM easysketch_invites i
    JOIN easysketch_users u ON u.id = i.from_id
    WHERE i.to_id = ${user.id} AND i.created_at > now() - make_interval(mins => ${INVITE_MINUTES})
    ORDER BY i.id`;
  if (Math.random() < 0.05) await q`DELETE FROM easysketch_invites WHERE created_at < now() - interval '1 hour'`;
  return {
    code,
    friends: friends.map(r => Object.assign(person(r), { online: !!r.online })),
    incoming: incoming.map(person),
    outgoing: outgoing.map(person),
    invites: invites.map(r => ({ id: String(r.id), room: r.room, from: { id: String(r.from_id), name: r.name, avatar: r.avatar } })),
  };
}

function bad(res, msg, status) {
  return res.status(status || 400).json({ error: msg });
}

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) return bad(res, "DATABASE_URL is not set in Vercel", 500);
    await init();
    const q = db();
    const user = await currentUser(q, req);
    if (!user) return bad(res, "Sign in to use friends.", 401);
    const action = String((req.query && req.query.action) || "");
    const b = req.body || {};

    if (req.method === "GET" && action === "state") {
      return res.status(200).json(await state(q, user));
    }
    if (req.method !== "POST") return bad(res, "Method not allowed", 405);

    if (action === "add") {
      const code = String(b.code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length < 4) return bad(res, "Type your friend's code.");
      const rows = await q`SELECT id, name FROM easysketch_users WHERE friend_code = ${code}`;
      const other = rows[0];
      if (!other) return bad(res, "No player has that code. Check it and try again.");
      if (String(other.id) === String(user.id)) return bad(res, "That's your own code.");
      const existing = await q`SELECT user_id, status FROM easysketch_friends
        WHERE (user_id = ${user.id} AND friend_id = ${other.id}) OR (user_id = ${other.id} AND friend_id = ${user.id})`;
      const mineToThem = existing.find(r => String(r.user_id) === String(user.id));
      const theirsToMe = existing.find(r => String(r.user_id) === String(other.id));
      if (mineToThem && mineToThem.status === "accepted") return bad(res, other.name + " is already your friend.");
      if (mineToThem) return bad(res, "You already asked " + other.name + ". Waiting for them to accept.");
      if (theirsToMe) {
        await q.transaction([
          q`UPDATE easysketch_friends SET status = 'accepted' WHERE user_id = ${other.id} AND friend_id = ${user.id}`,
          q`INSERT INTO easysketch_friends (user_id, friend_id, status) VALUES (${user.id}, ${other.id}, 'accepted') ON CONFLICT DO NOTHING`,
        ]);
        return res.status(200).json({ ok: true, message: "You and " + other.name + " are now friends." });
      }
      await q`INSERT INTO easysketch_friends (user_id, friend_id, status) VALUES (${user.id}, ${other.id}, 'pending') ON CONFLICT DO NOTHING`;
      return res.status(200).json({ ok: true, message: "Friend request sent to " + other.name + "." });
    }

    if (action === "respond") {
      const id = Number(b.id);
      if (!Number.isFinite(id)) return bad(res, "Bad request.");
      if (b.accept) {
        const upd = await q`UPDATE easysketch_friends SET status = 'accepted'
          WHERE user_id = ${id} AND friend_id = ${user.id} AND status = 'pending' RETURNING user_id`;
        if (upd[0]) {
          await q`INSERT INTO easysketch_friends (user_id, friend_id, status) VALUES (${user.id}, ${id}, 'accepted') ON CONFLICT DO NOTHING`;
        }
      } else {
        await q`DELETE FROM easysketch_friends WHERE user_id = ${id} AND friend_id = ${user.id} AND status = 'pending'`;
      }
      return res.status(200).json({ ok: true });
    }

    if (action === "remove") {
      const id = Number(b.id);
      if (!Number.isFinite(id)) return bad(res, "Bad request.");
      await q`DELETE FROM easysketch_friends
        WHERE (user_id = ${user.id} AND friend_id = ${id}) OR (user_id = ${id} AND friend_id = ${user.id})`;
      return res.status(200).json({ ok: true });
    }

    if (action === "invite") {
      const id = Number(b.id);
      const room = String(b.room || "").trim().toUpperCase();
      if (!Number.isFinite(id) || !/^[A-Z0-9]{3,6}$/.test(room)) return bad(res, "Bad request.");
      const f = await q`SELECT 1 FROM easysketch_friends WHERE user_id = ${user.id} AND friend_id = ${id} AND status = 'accepted'`;
      if (!f[0]) return bad(res, "You can only invite friends.");
      // Re-inviting is allowed, up to MAX_INVITES unanswered invites per friend and room. A double tap
      // within a few seconds counts once. Dismissing or joining clears the count.
      const prior = await q`SELECT COUNT(*)::int AS n, COALESCE(MAX(EXTRACT(EPOCH FROM now() - created_at)), 999)::float AS age
        FROM easysketch_invites
        WHERE from_id = ${user.id} AND to_id = ${id} AND room = ${room} AND created_at > now() - make_interval(mins => ${INVITE_MINUTES})`;
      if (prior[0].age < 5) return res.status(200).json({ ok: true, sent: prior[0].n });
      if (prior[0].n >= MAX_INVITES) return bad(res, "You already invited them " + MAX_INVITES + " times. It's waiting in their notifications.");
      await q`INSERT INTO easysketch_invites (from_id, to_id, room) VALUES (${user.id}, ${id}, ${room})`;
      return res.status(200).json({ ok: true, sent: prior[0].n + 1, max: MAX_INVITES });
    }

    if (action === "dismiss") {
      const id = Number(b.inviteId);
      if (!Number.isFinite(id)) return bad(res, "Bad request.");
      await q`DELETE FROM easysketch_invites WHERE id = ${id} AND to_id = ${user.id}`;
      return res.status(200).json({ ok: true });
    }

    return bad(res, "Unknown action.");
  } catch (e) {
    return res.status(500).json({ error: e.message || "server error" });
  }
};
