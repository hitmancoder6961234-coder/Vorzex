/* Vorzex service worker — generated at build time from pwa/sw.template.js (do not edit dist/sw.js).
 *
 * - App shell + hashed JS/CSS are precached, so the installed app opens instantly and works on a bad connection.
 * - Navigations are network-first (always the latest index.html when online), falling back to the cached shell.
 * - /assets/* is cache-first: file names contain a content hash, so a cached copy is never stale.
 * - /api/* is NEVER cached: monitoring data must be live, and nothing is ever shown that did not come from the server.
 */
const VERSION = "__VERSION__";
const SHELL = `vorzex-shell-${VERSION}`;
const RUNTIME = "vorzex-runtime";
const PRECACHE = __PRECACHE__;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, RUNTIME]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    // Drop runtime entries that belong to an older build (hashed names no longer referenced).
    const runtime = await caches.open(RUNTIME);
    const current = new Set(PRECACHE.map((p) => new URL(p, self.location.origin).href));
    for (const req of await runtime.keys()) {
      if (req.url.includes("/assets/") && !current.has(req.url)) await runtime.delete(req);
    }
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return (await event.preloadResponse) || (await fetch(req));
      } catch {
        return (await caches.match("/index.html", { cacheName: SHELL })) || Response.error();
      }
    })());
    return;
  }

  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) (await caches.open(RUNTIME)).put(req, res.clone());
      return res;
    })());
  }
});
