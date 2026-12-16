# Easy Sketch: turning on ads and "No ads for life"

Everything is built and switched off. Each part turns on by itself when its setting is added.
Secret keys go only into Vercel (Settings > Environment Variables), never into the code or a chat.
After adding or changing a Vercel variable, redeploy (Deployments > ... > Redeploy).

## 1. Stripe (website purchase, $5)
1. Stripe Dashboard > Developers > API keys: copy the **Secret key** (sk_live_...).
   Vercel variable: `STRIPE_SECRET_KEY`
2. Stripe Dashboard > Developers > Webhooks > Add endpoint
   - URL: `https://easysketch.net/api/stripe-webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`
   - Copy the **Signing secret** (whsec_...). Vercel variable: `STRIPE_WEBHOOK_SECRET`
3. Optional: if you make a $5 product in Stripe, put its price ID (price_...) in `STRIPE_PRICE_ID`.
   Without it, checkout charges $5.00 USD named "Easy Sketch: no ads for life".
4. Test first with test keys (sk_test_..., card 4242 4242 4242 4242), then switch to live keys.
The "Remove ads for life" button appears in the profile as soon as `STRIPE_SECRET_KEY` is set.

## 2. Google AdSense (ads on the website and in the app)
1. AdSense > Sites: add easysketch.net and wait for approval.
2. AdSense > Ads > By ad unit > Display ads: make two units, "Home banner" and "Results banner".
3. Send Claude the publisher ID (ca-pub-...) and the two ad unit IDs (these are public, not secret).
   Claude puts them in index.html (`ADS` at the top of the ads script) and adds `/ads.txt`.
4. AdSense > Privacy & messaging: turn on the European regulations (GDPR) message with
   Google's consent tool. Required for visitors in the EEA, UK and Switzerland.
Ads only show on the home screen and the results screen, never during a round, and never
for accounts that bought "No ads for life".

## 3. Google Play Billing (purchase inside the app)
1. Upload the new EasySketch.aab (with Play Billing) to Internal testing.
2. Play Console > Monetize with Play > Products > In-app products > Create product
   - Product ID: `ad_free_lifetime` (must be exactly this)
   - Name: No ads for life. Price: $4.99 or $5.00. Activate it.
   (Needs a Google payments merchant profile: Play Console > Settings > Payments profile.)
3. Server access to check purchases:
   - Google Cloud Console: create a service account and a JSON key.
   - Play Console > Users and permissions > Invite new users: the service account email,
     with "View financial data" and "Manage orders and subscriptions" for Easy Sketch.
   - Vercel variable `GOOGLE_PLAY_SERVICE_ACCOUNT` = the whole JSON file contents.
4. Add yourself as a license tester (Play Console > Settings > License testing) to buy for free.
In the app the button uses Google Play's own payment sheet and price. The purchase is
checked with Google and acknowledged by the server (Google refunds it automatically if that
doesn't happen within 3 days). "Restore purchase" in the profile brings it back on a new phone.

## 4. Play Console declarations (update before ads go live)
- App content > Ads: Yes, my app contains ads.
- Data safety: see LISTING.md (device IDs for advertising, purchase history, shared with Google).

## How ad-free works
It is saved on the account (users.ad_free) with every payment in easysketch_purchases.
A website purchase also removes ads in the app after signing in, and the other way round.
Refunds through Stripe turn ads back on automatically.
