/* Friday service worker — offline app shell + last-known API reads. No external requests. */
const VERSION = "friday-v4";
const SHELL = `${VERSION}-shell`;
/** Pages and static assets: never workspace data. */
const STATIC = `${VERSION}-static`;
/** Cached API reads (workspace data). The page's clearLocalApiCaches() matches "runtime". */
const API_CACHE = `${VERSION}-api-runtime`;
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
 * The server is gated: it says so on every API response, 401s included. Seen on ANY /api/*
 * response — any method, navigations, auth endpoints — it drops ALL cached API reads, so nothing
 * cached while the server was open stays readable offline.
 */
const gated = (res) => res.status === 401 || res.headers.get("x-friday-auth") === "required";

/** Cache bookkeeping must never cost the user the live response: failures are swallowed. */
async function quietly(fn) {
  try {
    await fn();
  } catch {
    /* quota exceeded, storage evicted, … — the network response still goes out */
  }
}

const purgeApiCache = () => quietly(() => caches.delete(API_CACHE));

const offlineApi = () =>
  new Response(JSON.stringify({ error: { message: "Offline and not cached", offline: true } }), {
    status: 503,
    headers: { "content-type": "application/json", "x-friday-offline": "1" },
  });

/** Uncached /api/* traffic (writes, auth, navigations, downloads): pass through, but watch for the gate. */
async function observeApi(request) {
  const res = await fetch(request);
  if (gated(res)) await purgeApiCache();
  return res;
}

/** Cacheable API reads: network first; the last good copy only when offline. */
async function apiNetworkFirst(request) {
  let res;
  try {
    res = await fetch(request);
  } catch {
    let hit;
    await quietly(async () => (hit = await (await caches.open(API_CACHE)).match(request)));
    return hit || offlineApi();
  }
  if (gated(res)) {
    await purgeApiCache();
  } else {
    const copy = storable(res) ? res.clone() : null;
    await quietly(async () => {
      const cache = await caches.open(API_CACHE);
      if (copy) await cache.put(request, copy);
      else await cache.delete(request);
    });
  }
  return res;
}

/** App pages: network first, falling back to the cached shell offline. */
async function pageNetworkFirst(request) {
  let res;
  try {
    res = await fetch(request);
  } catch {
    let hit;
    await quietly(async () => {
      hit =
        (await caches.match(request, { ignoreSearch: true })) || (await caches.match("/")) || (await caches.match("/offline"));
    });
    return hit || Response.error();
  }
  if (storable(res)) {
    const copy = res.clone();
    await quietly(async () => (await caches.open(STATIC)).put(request, copy));
  }
  return res;
}

async function cacheFirst(request) {
  let hit;
  await quietly(async () => (hit = await caches.match(request)));
  if (hit) return hit;
  const res = await fetch(request);
  if (storable(res)) {
    const copy = res.clone();
    await quietly(async () => (await caches.open(STATIC)).put(request, copy));
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Every /api/* request is decided here first, whatever its method or mode.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    const cacheable =
      request.method === "GET" &&
      request.mode !== "navigate" &&
      url.pathname.startsWith("/api/v1/") &&
      !url.pathname.startsWith("/api/v1/auth/") && // auth state always comes from the server
      !url.pathname.endsWith("/content"); // file bytes are never cached
    event.respondWith(cacheable ? apiNetworkFirst(request) : observeApi(request));
    return;
  }

  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    event.respondWith(pageNetworkFirst(request));
  } else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(request));
  }
});

// The page asks us to forget cached API reads (lock / logout).
self.addEventListener("message", (event) => {
  if (event.data?.type === "friday:clear-runtime") {
    event.waitUntil(purgeApiCache());
  }
});
