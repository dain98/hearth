// Opens Hearth without a connection, and shows its reminders. The house itself is kept by the page, in saved.ts.
const CACHE = "hearth";
const PATIENCE = 4000;

/** Keeps the newest page and only the files it uses. */
async function keepPage(res) {
  const cache = await caches.open(CACHE);
  const html = await res.clone().text();
  const old = await cache.match("/");
  if (old && (await old.text()) === html) return;
  const files = [...html.matchAll(/"(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await cache.addAll(files);
  await cache.put("/", res);
  for (const req of await cache.keys()) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/assets/") && !files.includes(pathname)) await cache.delete(req);
  }
}

const isPage = (res) => res.ok && !res.redirected && res.headers.get("content-type")?.startsWith("text/html");

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(fetch("/", { cache: "no-cache" }).then((res) => { if (isPage(res)) return keepPage(res); }));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (e.request.mode === "navigate") {
    const fresh = fetch(e.request);
    e.waitUntil(fresh.then((res) => { if (isPage(res)) return keepPage(res.clone()); }).catch(() => {}));
    e.respondWith((async () => {
      const kept = await caches.match("/");
      if (!kept) return fresh;
      // A VPN that's off can leave a request hanging instead of failing.
      const late = new Promise((_, reject) => { setTimeout(reject, PATIENCE); });
      const res = await Promise.race([fresh, late]).catch(() => kept);
      return res.status >= 500 ? kept : res;
    })());
  } else if (url.pathname.startsWith("/assets/")) {
    e.respondWith(caches.match(e.request).then((kept) => kept ?? fetch(e.request)));
  }
});

self.addEventListener("push", (e) => {
  e.waitUntil(self.registration.showNotification("Hearth", { body: e.data?.text() ?? "Open Hearth to see what's due.", icon: "/icon-192.png", tag: "reminder", renotify: true }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow("/"))));
});
