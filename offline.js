"use strict";

const scope = self.registration.scope;
const prefix = "otzvuk:" + scope + "@";
const version = prefix + "1";
const urls = new Set([
  "./", "index.html", "app.css", "app.js", "attitude.js", "device.js", "echo.js",
  "walls.js", "view.js", "hud.js", "mic-worklet.js", "room.jpg", "app.webmanifest", "icon.png"
].map(path => new URL(path, scope).href));

self.addEventListener("install", event => {
  event.waitUntil(caches.open(version).then(cache =>
    cache.addAll([...urls].map(url => new Request(url, {cache: "reload", credentials: "omit"})))
  ));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(prefix) && key !== version).map(key => caches.delete(key))
  )));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || !urls.has(request.url)) return;
  event.respondWith(caches.match(request.url, {cacheName: version}).then(file => file ?? fetch(request)));
});
