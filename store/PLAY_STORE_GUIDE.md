# Putting Easy Sketch on Google Play: step by step

## What already exists
- The Android app is a "Trusted Web Activity". It opens https://easysketch.net full screen, so the app and the website are always identical. When we improve the website, the app improves with it. No new Play upload is needed for website changes.
- GitHub builds the signed Play file for you. It is on the releases page:
  https://github.com/quasarlabsllc/EasySketch/releases/tag/android-latest
  - EasySketch.aab = the file you upload to Google Play
  - EasySketch.apk = a test version you can install on your own phone
- The signing key ("upload key") was created by the build and is saved in a private DRAFT release named "Easy Sketch upload key (private, do not publish)". Open the Releases page while signed in to GitHub, download upload.keystore and keystore.properties from that draft and keep a backup somewhere safe (a password manager is ideal). Never publish that draft.

## Steps in Play Console (play.google.com/console)
1. Create app: name Easy Sketch, language English (United States), type Game, Free.
2. Set up your app (left menu, Dashboard): privacy policy URL, app access (all features work without login; choose "All functionality is available without special access"), ads (No), content rating questionnaire, target audience (13+), data safety, government/news/health declarations. Answers are in LISTING.md.
3. Main store listing: paste the texts from LISTING.md and upload play-icon-512.png, feature-graphic-1024x500.png and the four screenshots.
4. Create a release (Testing > Internal testing first is the quickest way to try it, then Production): upload EasySketch.aab. When asked about Play App Signing, accept the default (Google manages the app signing key; our key is only the upload key).
5. IMPORTANT, one more step so the address bar disappears inside the app: after the first upload go to Play Console > Test and release > App integrity > App signing. Copy the "SHA-256 certificate fingerprint" of the **App signing key** and send it to me (or add it to the file .well-known/assetlinks.json in the repository next to the existing one). Until that is added, the app still works but shows a small browser bar at the top.
6. Send for review.

## Good to know
- If your Play developer account is a **personal** account created after November 13, 2023, Google requires a closed test with at least 12 testers for 14 days before you can publish to Production. Organization accounts (such as one registered for Quasar Labs LLC) are not subject to this. Internal testing is available either way and is instant.
- New apps must target Android 16 (API 36). The app already does.
- Apps with accounts need account deletion. It is built in (profile > Delete my account) and at https://easysketch.net/delete-account.html.
- Every update: push to the android folder (or use the "Run workflow" button on the Android app action) and a new .aab with a higher version number appears on the releases page.

## Server settings still needed on Vercel (Settings > Environment Variables)
- RESEND_API_KEY and MAIL_FROM: password reset emails and bug report emails (verify easysketch.net in Resend first).
- ANTHROPIC_API_KEY: the profile picture safety check. Without it, uploaded pictures stay private to their owner.
- ADMIN_KEY: lets you read bug reports at https://easysketch.net/api/report?key=YOUR_KEY
