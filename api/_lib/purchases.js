// Shared helpers for the "no ads for life" purchase. Used by api/purchase.js and api/stripe-webhook.js.
// Files in a folder starting with "_" are not turned into endpoints by Vercel.
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");

const PRODUCT = "ad_free_lifetime";          // also the product ID to create in Play Console
const PRICE_CENTS = 500;
const SITE = process.env.SITE_URL || "https://easysketch.net";
const PACKAGE = process.env.ANDROID_PACKAGE || "com.quasarlabs.easysketch";

let sql = null, ready = null;
function db() { if (!sql) sql = neon(process.env.DATABASE_URL); return sql; }

function init() {
  if (!ready) {
    const q = db();
    ready = (async () => {
      await q`ALTER TABLE easysketch_users ADD COLUMN IF NOT EXISTS ad_free BOOLEAN NOT NULL DEFAULT false`;
      // One row per payment. ref is the Stripe Checkout session id or the Google Play purchase token, so the
      // same payment can never be counted twice or moved to a second account. Rows stay if an account is deleted.
      await q`CREATE TABLE IF NOT EXISTS easysketch_purchases (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT REFERENCES easysketch_users(id) ON DELETE SET NULL,
        source TEXT NOT NULL,
        ref TEXT NOT NULL UNIQUE,
        payment_ref TEXT,
        product TEXT NOT NULL,
        amount_cents INTEGER,
        currency TEXT,
        status TEXT NOT NULL DEFAULT 'paid',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

const sha256 = s => crypto.createHash("sha256").update(s).digest("hex");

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
  const rows = await q`SELECT u.id, u.email, u.ad_free FROM easysketch_sessions s
    JOIN easysketch_users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now()`;
  return rows[0] || null;
}

// Records a payment and turns ads off for the account. Returns false if this payment already
// belongs to a different account.
async function grant(q, { userId, source, ref, paymentRef, amount, currency }) {
  const rows = await q`INSERT INTO easysketch_purchases (user_id, source, ref, payment_ref, product, amount_cents, currency)
    VALUES (${userId}, ${source}, ${ref}, ${paymentRef || null}, ${PRODUCT}, ${amount ?? null}, ${currency || null})
    ON CONFLICT (ref) DO UPDATE SET status = easysketch_purchases.status
    RETURNING user_id, status`;
  const row = rows[0];
  if (!row || String(row.user_id) !== String(userId) || row.status !== "paid") return false;
  await q`UPDATE easysketch_users SET ad_free = true WHERE id = ${userId}`;
  return true;
}

// A refund turns ads back on, unless the account has another paid purchase.
async function revoke(q, where) {
  const rows = where.paymentRef
    ? await q`UPDATE easysketch_purchases SET status = 'refunded' WHERE payment_ref = ${where.paymentRef} RETURNING user_id`
    : await q`UPDATE easysketch_purchases SET status = 'refunded' WHERE ref = ${where.ref} RETURNING user_id`;
  for (const r of rows) {
    if (!r.user_id) continue;
    await q`UPDATE easysketch_users SET ad_free = EXISTS (
      SELECT 1 FROM easysketch_purchases WHERE user_id = ${r.user_id} AND status = 'paid') WHERE id = ${r.user_id}`;
  }
  return rows.length;
}

// ---- Stripe (no SDK needed: plain HTTPS calls) ----
async function stripe(path, form) {
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method: form ? "POST" : "GET",
    headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY, "Content-Type": "application/x-www-form-urlencoded" },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Stripe error " + r.status);
  return j;
}

// Checks the Stripe-Signature header (https://docs.stripe.com/webhooks#verify-manually).
function verifyStripeSignature(raw, header, secret, toleranceSec = 300) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(String(header).split(",").map(kv => { const i = kv.indexOf("="); return [kv.slice(0, i), kv.slice(i + 1)]; }));
  const sigs = String(header).split(",").filter(kv => kv.startsWith("v1=")).map(kv => kv.slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const want = crypto.createHmac("sha256", secret).update(t + "." + raw).digest("hex");
  return sigs.some(s => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
}

// ---- Google Play (service account -> OAuth token -> Android Publisher API) ----
let gToken = null, gTokenExp = 0;
async function googleToken() {
  if (gToken && Date.now() < gTokenExp - 60000) return gToken;
  const sa = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  });
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + sig }).toString(),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Google sign-in failed: " + (j.error_description || j.error || r.status));
  gToken = j.access_token; gTokenExp = Date.now() + j.expires_in * 1000;
  return gToken;
}

async function playPurchase(token, ack) {
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/purchases/products/${PRODUCT}/tokens/${encodeURIComponent(token)}`;
  const auth = { Authorization: "Bearer " + await googleToken() };
  const r = await fetch(base, { headers: auth });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Google Play error " + r.status);
  // Google refunds a purchase that is not acknowledged within 3 days.
  if (ack && j.purchaseState === 0 && j.acknowledgementState === 0) {
    await fetch(base + ":acknowledge", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}" });
  }
  return j;
}

module.exports = { PRODUCT, PRICE_CENTS, SITE, db, init, currentUser, grant, revoke, stripe, verifyStripeSignature, playPurchase };
