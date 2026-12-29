/* Friday service worker — offline app shell + last-known API reads. No external requests. */
const VERSION = "friday-v3";
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const PRECACHE = ["/", "/offline", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Never persist what the server marks no-store (gated workspaces send it on every API response). */
const storable = (res) => res.ok && res.type === "basic" && !/no-store/i.test(res.headers.get("cache-control") || "");

/**
 * The server is gated (it says so on every API response, 401s included): drop ALL cached API
 * reads, not just this URL's, so nothing cached while it was open stays readable offline.
 */
const gated = (res) => res.status === 401 || res.headers.get("x-friday-auth") === "required";

async function networkFirst(request, { fallbackUrl } = {}) {
  const cache = await caches.open(RUNTIME);
  try {
    const res = await fetch(request);
    if (!fallbackUrl && gated(res)) await caches.delete(RUNTIME);
    else if (storable(res)) await cache.put(request, res.clone());
    else if (!fallbackUrl) await cache.delete(request);
    return res;
  } catch {
    const hit = (await cache.match(request)) || (await caches.match(request, { ignoreSearch: !!fallbackUrl }));
    if (hit) return hit;
    if (fallbackUrl) return (await caches.match(fallbackUrl)) || (await caches.match("/offline"));
    return new Response(JSON.stringify({ error: { message: "Offline and not cached", offline: true } }), {
      status: 503,
      headers: { "content-type": "application/json", "x-friday-offline": "1" },
    });
  }
}

async function cacheFirst(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (storable(res)) (await caches.open(RUNTIME)).put(request, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, { fallbackUrl: "/" }));
  } else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(request));
  } else if (url.pathname.startsWith("/api/v1/auth/")) {
    // Auth state must always come from the server — never cached, never replayed offline.
    return;
  } else if (url.pathname.startsWith("/api/v1/") && !url.pathname.endsWith("/content")) {
    event.respondWith(networkFirst(request));
  }
});

// The page asks us to forget cached API reads (lock / logout).
self.addEventListener("message", (event) => {
  if (event.data?.type === "friday:clear-runtime") {
    event.waitUntil(caches.delete(RUNTIME));
  }
});
