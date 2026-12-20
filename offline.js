"use strict";

const scope = self.registration.scope;
const prefix = "otzvuk:" + scope + "@";
const release = "4";
const version = prefix + release;

function versioned(path) {
  const url = new URL(path, scope);
  url.searchParams.set("v", release);
  return url.href;
}

const home = versioned("./");
const pages = new Set([scope, home, new URL("index.html", scope).href, versioned("index.html")]);
const assets = new Set([
  ...["app.css", "app.js", "attitude.js", "device.js", "echo.js", "walls.js",
      "view.js", "check.js", "mic-worklet.js"].map(versioned),
  ...["app.webmanifest", "icon.png"].map(path => new URL(path, scope).href)
]);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(version).then(cache =>
    cache.addAll([home, ...assets].map(url =>
      new Request(url, {cache: "reload", credentials: "omit", mode: "same-origin"})
    ))
  ).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(prefix) && key !== version).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

async function openPage() {
  const response = await fetch(home, {
    cache: "no-cache", credentials: "omit", mode: "same-origin",
    signal: AbortSignal.timeout?.(3500)
  }).catch(() => null);
  if (response?.ok) return response;
  return await caches.match(home, {cacheName: version}) ?? response ?? Response.error();
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (pages.has(request.url)) {
    event.respondWith(openPage());
  } else if (assets.has(request.url)) {
    event.respondWith(caches.match(request.url, {cacheName: version}).then(file => file ?? fetch(request)));
  }
});
