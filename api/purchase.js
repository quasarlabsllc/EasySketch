// "No ads for life" purchase.
//   POST ?action=checkout  -> starts Stripe Checkout (website), returns { url }
//   POST ?action=confirm   -> { sessionId } after Stripe sends the player back; turns ads off if paid
//   POST ?action=play      -> { token } Google Play purchase token from the app; verified with Google, then ads off
//   POST ?action=restore   -> { tokens: [...] } Google Play purchases already on this phone
//   GET  ?action=config    -> which payment methods are set up
const P = require("./_lib/purchases");

module.exports = async (req, res) => {
  try {
    if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL is not set in Vercel" });
    const action = String((req.query && req.query.action) || "");
    if (action === "config") {
      return res.status(200).json({
        stripe: !!process.env.STRIPE_SECRET_KEY,
        play: !!process.env.GOOGLE_PLAY_SERVICE_ACCOUNT,
        product: P.PRODUCT, priceCents: P.PRICE_CENTS,
      });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
    await P.init();
    const q = P.db();
    const b = req.body || {};
    const u = await P.currentUser(q, req);
    if (!u) return res.status(401).json({ error: "Sign in first, so your purchase is saved to your account." });

    if (action === "checkout") {
      if (!process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: "Payments are not set up yet." });
      if (u.ad_free) return res.status(200).json({ adFree: true });
      const form = {
        mode: "payment",
        "line_items[0][quantity]": "1",
        client_reference_id: String(u.id),
        "metadata[user_id]": String(u.id),
        "metadata[product]": P.PRODUCT,
        "payment_intent_data[metadata][user_id]": String(u.id),
        customer_email: u.email,
        success_url: P.SITE + "/?adfree=done&session_id={CHECKOUT_SESSION_ID}",
        cancel_url: P.SITE + "/?adfree=cancel",
      };
      if (process.env.STRIPE_PRICE_ID) form["line_items[0][price]"] = process.env.STRIPE_PRICE_ID;
      else Object.assign(form, {
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(P.PRICE_CENTS),
        "line_items[0][price_data][product_data][name]": "Easy Sketch: no ads for life",
      });
      const s = await P.stripe("checkout/sessions", form);
      return res.status(200).json({ url: s.url });
    }

    if (action === "confirm") {
      // The webhook also does this; confirming here means ads go away right when the player comes back.
      const id = String(b.sessionId || "");
      if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return res.status(400).json({ error: "Bad session." });
      const s = await P.stripe("checkout/sessions/" + id);
      if (String(s.client_reference_id) !== String(u.id)) return res.status(403).json({ error: "That purchase belongs to another account." });
      if (s.payment_status !== "paid") return res.status(200).json({ adFree: !!u.ad_free, pending: true });
      const ok = await P.grant(q, { userId: u.id, source: "stripe", ref: s.id, paymentRef: s.payment_intent, amount: s.amount_total, currency: s.currency });
      return res.status(200).json({ adFree: ok || !!u.ad_free });
    }

    if (action === "play" || action === "restore") {
      if (!process.env.GOOGLE_PLAY_SERVICE_ACCOUNT) return res.status(503).json({ error: "Google Play purchases are not set up yet." });
      const tokens = (action === "play" ? [b.token] : (Array.isArray(b.tokens) ? b.tokens : [])).map(String).filter(t => t && t.length < 2000).slice(0, 10);
      let adFree = !!u.ad_free, taken = false;
      for (const t of tokens) {
        const p = await P.playPurchase(t, true);
        if (p.purchaseState !== 0) continue;   // 0 = purchased, 1 = cancelled, 2 = pending
        if (await P.grant(q, { userId: u.id, source: "play", ref: t, paymentRef: p.orderId })) adFree = true;
        else taken = true;
      }
      if (!adFree && taken) return res.status(409).json({ error: "That purchase is already linked to a different Easy Sketch account." });
      return res.status(200).json({ adFree });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    console.error("purchase", e);
    return res.status(500).json({ error: "Something went wrong with the purchase. You were not charged twice; try again or use Report a problem." });
  }
};
