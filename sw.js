// Easy Sketch service worker. It never caches the game, so players always get the latest version
// (the Android app loads this same site). It only shows a friendly page when there is no connection.
const OFFLINE = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>" +
  "<title>Easy Sketch</title><body style='font-family:system-ui,sans-serif;background:#fdf6e3;color:#2b2d42;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;text-align:center'>" +
  "<div style='padding:24px'><h1>You are offline</h1><p>Easy Sketch needs an internet connection to play with friends.</p>" +
  "<button onclick='location.reload()' style='font:inherit;font-weight:800;padding:12px 22px;border-radius:14px;border:2px solid #2b2d42;background:#ff7a59;color:#fff'>Try again</button></div>";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } })));
});
