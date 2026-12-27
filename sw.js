/** Keeps the app and recently seen pictures on the device. News itself is in the app's own database. */
const SHELL = "shell-1", PICTURES = "pictures-1", MAX_PICTURES = 120;
const FILES = ["./", "app.css", "app.js", "core.js", "report.js", "folder.js", "reader.js", "pdfium/pdfium.js", "pdfium/pdfium.wasm", "cairo.woff2", "manifest.webmanifest",
  "icon-180.png", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name !== SHELL && name !== PICTURES) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (e.request.destination === "image" && url.origin !== location.origin) e.respondWith(picture(e.request));
  else if (url.origin === location.origin && !/\/(api|docs|openapi)/.test(url.pathname)) e.respondWith(shell(e.request));
});

/** The newest version when the server answers within three seconds, else the stored one. */
async function shell(request) {
  const cache = await caches.open(SHELL);
  const key = request.mode === "navigate" ? "./" : request;
  const stored = await cache.match(key, { ignoreSearch: true });
  const fresh = fetch(request.mode === "navigate" ? "./" : request, { cache: "no-cache" }).then(async (r) => {
    if (r.ok) await cache.put(key, r.clone());
    return r;
  });
  if (!stored) return fresh;
  const late = new Promise((r) => setTimeout(r, 3000));
  return Promise.race([fresh.catch(() => stored), late.then(() => stored)]).then((r) => (r.ok ? r : stored));
}

async function picture(request) {
  const cache = await caches.open(PICTURES);
  const stored = await cache.match(request.url);
  if (stored) return stored;
  const response = await fetch(request);
  if (response.ok || response.type === "opaque") {
    await cache.put(request.url, response.clone()).catch(() => {});
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_PICTURES)).map((k) => cache.delete(k)));
  }
  return response;
}

self.addEventListener("push", (e) => {
  const { title, body, id } = e.data?.json() ?? {};
  e.waitUntil(self.registration.showNotification(title || "المشوار", { body, icon: "icon-192.png", lang: "ar", dir: "rtl", tag: id, data: id }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const url = new URL(e.notification.data ? `./#/article/${e.notification.data}` : "./", self.registration.scope).href;
    const [open] = await self.clients.matchAll({ type: "window" });
    if (open) { await open.focus(); open.postMessage({ open: url }); } else await self.clients.openWindow(url);
  })());
});
