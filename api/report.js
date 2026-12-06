// Bug reports: saved in Neon and emailed to the Quasar Labs inbox (if RESEND_API_KEY is set).
// Reports are always stored first, so nothing is lost if the email fails.
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");

const KINDS = ["wrong", "word", "broke", "other"];
let sql = null;
let ready = null;

function db() {
  if (!sql) sql = neon(process.env.DATABASE_URL);
  return sql;
}

function init() {
  if (!ready) {
    const q = db();
    ready = q`CREATE TABLE IF NOT EXISTS easysketch_reports (
        id BIGSERIAL PRIMARY KEY,
        kind TEXT NOT NULL,
        message TEXT NOT NULL,
        context JSONB NOT NULL DEFAULT '{}'::jsonb,
        user_id BIGINT,
        user_email TEXT,
        ip_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`.catch(e => { ready = null; throw e; });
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

function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

async function sendEmail(subject, html, text) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return false;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.MAIL_FROM || "Easy Sketch <onboarding@resend.dev>",
      to: [process.env.REPORT_TO || "QuasarLabsLLC@gmail.com"],
      subject, html, text,
    }),
  });
  return r.ok;
}

// Keeps the context small and plain: only short strings and numbers, at most 40 keys.
function cleanContext(c) {
  const out = {};
  if (!c || typeof c !== "object") return out;
  for (const k of Object.keys(c).slice(0, 40)) {
    const v = c[k];
    if (typeof v === "string") out[k.slice(0, 40)] = v.slice(0, 600);
    else if (typeof v === "number" || typeof v === "boolean") out[k.slice(0, 40)] = v;
    else if (Array.isArray(v)) out[k.slice(0, 40)] = v.slice(0, 15).map(x => String(x).slice(0, 200));
  }
  return out;
}

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL is not set in Vercel" });
    await init();
    const q = db();

    // Reading reports needs the ADMIN_KEY set in Vercel: /api/report?key=...
    if (req.method === "GET") {
      const key = process.env.ADMIN_KEY;
      if (!key || (req.query && req.query.key) !== key) return res.status(401).json({ error: "Not allowed." });
      const rows = await q`SELECT id, kind, message, context, user_email, status, created_at
        FROM easysketch_reports ORDER BY id DESC LIMIT 100`;
      return res.status(200).json({ rows });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const b = req.body || {};
    const kind = KINDS.includes(b.kind) ? b.kind : "other";
    const message = String(b.message || "").trim().slice(0, 2000);
    if (message.length < 3) return res.status(400).json({ error: "Tell us a little about what happened." });
    const ctx = cleanContext(b.context);

    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
    const ipHash = crypto.createHash("sha256").update(fwd).digest("hex").slice(0, 24);
    const recent = await q`SELECT COUNT(*)::int AS n FROM easysketch_reports
      WHERE ip_hash = ${ipHash} AND created_at > now() - interval '10 minutes'`;
    if (recent[0].n >= 5) return res.status(429).json({ error: "Thanks, we have your reports. Try again in a few minutes." });

    let uid = null, email = null;
    const token = readCookie(req, "es_session");
    if (token) {
      const hash = crypto.createHash("sha256").update(token).digest("hex");
      const u = await q`SELECT u.id, u.email FROM easysketch_sessions s JOIN easysketch_users u ON u.id = s.user_id
        WHERE s.token_hash = ${hash} AND s.expires_at > now()`;
      if (u[0]) { uid = u[0].id; email = u[0].email; }
    }

    const ins = await q`INSERT INTO easysketch_reports (kind, message, context, user_id, user_email, ip_hash)
      VALUES (${kind}, ${message}, ${JSON.stringify(ctx)}::jsonb, ${uid}, ${email}, ${ipHash}) RETURNING id`;

    try {
      const lines = Object.keys(ctx).map(k => k + ": " + (Array.isArray(ctx[k]) ? ctx[k].join(" | ") : ctx[k]));
      await sendEmail("Easy Sketch report #" + ins[0].id + " (" + kind + ")",
        "<p><b>" + esc(kind) + "</b> from " + esc(email || "a guest") + "</p><p>" + esc(message) + "</p><pre>" + esc(lines.join("\n")) + "</pre>",
        kind + " from " + (email || "a guest") + "\n\n" + message + "\n\n" + lines.join("\n"));
    } catch (e) { /* stored already; the email is a bonus */ }

    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
