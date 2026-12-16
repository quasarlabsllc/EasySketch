// Stripe sends payment events here (set up in Stripe Dashboard > Developers > Webhooks):
//   URL: https://easysketch.net/api/stripe-webhook
//   Events: checkout.session.completed, checkout.session.async_payment_succeeded, charge.refunded
// The raw body is read directly (req.body is never touched), because the signature is over the exact bytes.
const P = require("./_lib/purchases");

function rawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  const raw = await rawBody(req);
  if (!P.verifyStripeSignature(raw, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET)) {
    return res.status(400).json({ error: "Bad signature" });
  }
  try {
    const ev = JSON.parse(raw);
    await P.init();
    const q = P.db();
    const o = ev.data && ev.data.object;
    if ((ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") && o.payment_status === "paid") {
      const userId = o.client_reference_id || (o.metadata && o.metadata.user_id);
      if (userId) await P.grant(q, { userId, source: "stripe", ref: o.id, paymentRef: o.payment_intent, amount: o.amount_total, currency: o.currency });
    } else if (ev.type === "charge.refunded" && o.refunded && o.payment_intent) {
      await P.revoke(q, { paymentRef: o.payment_intent });
    }
    return res.status(200).json({ received: true });
  } catch (e) {
    console.error("stripe-webhook", e);
    return res.status(500).json({ error: "failed" });   // Stripe retries
  }
};
