// Accounts: sign up, sign in, sessions, password reset, profile and settings. Stored in Neon Postgres.
// Passwords are hashed with scrypt (Node built-in). Sessions and reset tokens are stored as SHA-256 hashes.
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");

const SESSION_DAYS = 30;
const RESET_MINUTES = 60;
const AVATARS = ["coral", "blue", "teal", "gold", "plum", "green", "pink", "slate"];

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
      await q`CREATE TABLE IF NOT EXISTS easysketch_users (
        id BIGSERIAL PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        avatar TEXT NOT NULL DEFAULT 'coral',
        settings JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await q`CREATE TABLE IF NOT EXISTS easysketch_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES easysketch_users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL
      )`;
      await q`CREATE TABLE IF NOT EXISTS easysketch_resets (
        token_hash TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES easysketch_users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL
      )`;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(pw, salt, 64).toString("hex");
  return "scrypt$" + salt + "$" + key;
}

function checkPassword(pw, stored) {
  const parts = String(stored).split("$");
  if (parts.length !== 3) return false;
  const key = crypto.scryptSync(pw, parts[1], 64);
  const want = Buffer.from(parts[2], "hex");
  return want.length === key.length && crypto.timingSafeEqual(key, want);
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setSessionCookie(res, token, maxAgeSeconds) {
  res.setHeader("Set-Cookie", `es_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`);
}

function publicUser(u) {
  return {
    id: String(u.id),
    email: u.email,
    name: u.name,
    avatar: u.avatar,
    settings: u.settings || {},
  };
}

async function currentUser(q, req) {
  const token = readCookie(req, "es_session");
  if (!token) return null;
  const rows = await q`SELECT u.* FROM easysketch_sessions s
    JOIN easysketch_users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now()`;
  return rows[0] || null;
}

async function startSession(q, res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  await q`INSERT INTO easysketch_sessions (token_hash, user_id, expires_at)
    VALUES (${sha256(token)}, ${userId}, now() + make_interval(days => ${SESSION_DAYS}))`;
  setSessionCookie(res, token, SESSION_DAYS * 24 * 60 * 60);
}

function cleanEmail(v) {
  const e = String(v || "").trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

function cleanName(v) {
  const n = String(v || "").trim().replace(/\s+/g, " ").slice(0, 20);
  return n || null;
}

function cleanPassword(v) {
  const p = String(v || "");
  return p.length >= 8 && p.length <= 200 ? p : null;
}

// Ten drawing colors, each "#rrggbb". Anything else is dropped.
function cleanPalette(v) {
  if (!Array.isArray(v) || v.length !== 10) return null;
  const out = v.map(c => String(c || "").toLowerCase());
  return out.every(c => /^#[0-9a-f]{6}$/.test(c)) ? out : null;
}

function cleanSettings(v, prev) {
  const s = v && typeof v === "object" ? v : {};
  const out = { highContrast: !!s.highContrast, reduceMotion: !!s.reduceMotion, largeText: !!s.largeText, lang: ["en", "pt", "es", "fr"].includes(s.lang) ? s.lang : "en" };
  // A settings save that doesn't mention the palette keeps the one already stored.
  const pal = s.palette !== undefined ? cleanPalette(s.palette) : cleanPalette(prev && prev.palette);
  if (pal) out.palette = pal;
  return out;
}

async function sendEmail(to, subject, html, text) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    // No email provider yet: the link is written to the Vercel logs so the flow can still be tested.
    console.log("[password reset, no RESEND_API_KEY] " + to + ": " + text);
    return;
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.MAIL_FROM || "Easy Sketch <onboarding@resend.dev>",
      to: [to], subject, html, text,
    }),
  });
  if (!r.ok) throw new Error("Email could not be sent. Try again later.");
}

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({ error: "DATABASE_URL is not set in Vercel" });
    }
    await init();
    const q = db();
    const action = String((req.query && req.query.action) || "");
    const b = req.body || {};

    if (req.method === "GET" && action === "me") {
      const u = await currentUser(q, req);
      return res.status(200).json({ user: u ? publicUser(u) : null, avatars: AVATARS });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    if (action === "register") {
      const email = cleanEmail(b.email);
      const name = cleanName(b.name);
      const pw = cleanPassword(b.password);
      if (!email) return res.status(400).json({ error: "Enter a valid email." });
      if (!name) return res.status(400).json({ error: "Enter a display name (up to 20 characters)." });
      if (!pw) return res.status(400).json({ error: "Use a password of at least 8 characters." });
      const existing = await q`SELECT id FROM easysketch_users WHERE email = ${email}`;
      if (existing.length) return res.status(409).json({ error: "An account with that email already exists. Sign in instead." });
      const avatar = AVATARS[Math.floor(Math.random() * AVATARS.length)];
      const rows = await q`INSERT INTO easysketch_users (email, name, password_hash, avatar)
        VALUES (${email}, ${name}, ${hashPassword(pw)}, ${avatar}) RETURNING *`;
      await startSession(q, res, rows[0].id);
      return res.status(200).json({ user: publicUser(rows[0]) });
    }

    if (action === "login") {
      const email = cleanEmail(b.email);
      const pw = String(b.password || "");
      const rows = email ? await q`SELECT * FROM easysketch_users WHERE email = ${email}` : [];
      if (!rows.length || !checkPassword(pw, rows[0].password_hash)) {
        return res.status(401).json({ error: "Wrong email or password." });
      }
      await q`DELETE FROM easysketch_sessions WHERE expires_at < now()`;
      await startSession(q, res, rows[0].id);
      return res.status(200).json({ user: publicUser(rows[0]) });
    }

    if (action === "logout") {
      const token = readCookie(req, "es_session");
      if (token) await q`DELETE FROM easysketch_sessions WHERE token_hash = ${sha256(token)}`;
      setSessionCookie(res, "", 0);
      return res.status(200).json({ ok: true });
    }

    if (action === "forgot") {
      // Always answers the same way, so the form can't be used to check which emails have accounts.
      const email = cleanEmail(b.email);
      if (email) {
        const rows = await q`SELECT id FROM easysketch_users WHERE email = ${email}`;
        if (rows.length) {
          const token = crypto.randomBytes(32).toString("base64url");
          await q`INSERT INTO easysketch_resets (token_hash, user_id, expires_at)
            VALUES (${sha256(token)}, ${rows[0].id}, now() + make_interval(mins => ${RESET_MINUTES}))`;
          const base = process.env.APP_URL || "https://easysketch.net";
          const link = base + "/?reset=" + token;
          await sendEmail(email, "Reset your Easy Sketch password",
            `<p>Tap to choose a new password. The link works for one hour.</p><p><a href="${link}">Reset password</a></p>`,
            "Reset your Easy Sketch password (valid one hour): " + link);
        }
      }
      return res.status(200).json({ ok: true });
    }

    if (action === "reset") {
      const token = String(b.token || "");
      const pw = cleanPassword(b.password);
      if (!token) return res.status(400).json({ error: "This reset link is not valid." });
      if (!pw) return res.status(400).json({ error: "Use a password of at least 8 characters." });
      const rows = await q`SELECT user_id FROM easysketch_resets
        WHERE token_hash = ${sha256(token)} AND expires_at > now()`;
      if (!rows.length) return res.status(400).json({ error: "This reset link has expired. Ask for a new one." });
      const userId = rows[0].user_id;
      await q`UPDATE easysketch_users SET password_hash = ${hashPassword(pw)} WHERE id = ${userId}`;
      await q`DELETE FROM easysketch_resets WHERE user_id = ${userId}`;
      await q`DELETE FROM easysketch_sessions WHERE user_id = ${userId}`;
      await startSession(q, res, userId);
      const u = await q`SELECT * FROM easysketch_users WHERE id = ${userId}`;
      return res.status(200).json({ user: publicUser(u[0]) });
    }

    if (action === "profile") {
      const u = await currentUser(q, req);
      if (!u) return res.status(401).json({ error: "Sign in first." });
      const name = b.name !== undefined ? cleanName(b.name) : u.name;
      if (!name) return res.status(400).json({ error: "Enter a display name (up to 20 characters)." });
      const avatar = AVATARS.includes(b.avatar) ? b.avatar : u.avatar;
      const settings = b.settings !== undefined ? cleanSettings(b.settings, u.settings) : (u.settings || {});
      const rows = await q`UPDATE easysketch_users SET name = ${name}, avatar = ${avatar}, settings = ${JSON.stringify(settings)}::jsonb
        WHERE id = ${u.id} RETURNING *`;
      return res.status(200).json({ user: publicUser(rows[0]) });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
