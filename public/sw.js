/* Friday service worker — offline app shell + last-known API reads. No external requests. */
const VERSION = "friday-v5";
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

// ---- gate state -------------------------------------------------------------------
//
// epoch         bumps every time the gate is seen. A request that started in an older epoch
//               never touches the API cache (no put, no delete) and never returns a cache hit.
// purgePending  the API cache may still hold data from before the gate: the purge hasn't
//               succeeded yet. Retried on every /api/* request until it does. Persisted as a
//               sentinel in its own cache (written BEFORE purging, removed only after), so a
//               restarted worker — whose in-memory flags start fresh — still knows.
// gateActive    the server is gated: set on any gated response, cleared only by an ungated
//               response to a request that STARTED after the latest gate sighting.
// While purgePending or gateActive, offline API reads are 503 — the cache is never consulted.

const GATE_CACHE = `${VERSION}-gate`;
const SENTINEL = new URL("/__friday/purge-pending", self.location.origin).href;

let epoch = 0;
let purgePending = false;
let gateActive = false;

const replayBlocked = () => purgePending || gateActive;

/** Restore persisted state before handling anything. Unreadable state is treated as pending. */
const ready = (async () => {
  try {
    if (await (await caches.open(GATE_CACHE)).match(SENTINEL)) {
      purgePending = true;
      gateActive = true;
    }
  } catch {
    purgePending = true;
  }
})();

/** Empty the API cache: drop it whole, or failing that, delete its entries one by one. */
async function emptyApiCache() {
  try {
    await caches.delete(API_CACHE);
    return;
  } catch {
    /* fall through to per-entry deletion */
  }
  const cache = await caches.open(API_CACHE);
  for (const key of await cache.keys()) await cache.delete(key);
}

async function tryPurge() {
  try {
    await emptyApiCache();
  } catch {
    purgePending = true; // keep blocking replay; the sentinel keeps it across restarts
    return;
  }
  purgePending = false;
  await quietly(async () => (await caches.open(GATE_CACHE)).delete(SENTINEL));
}

/** The gate was seen (or the page asked to forget cached reads). */
async function onGate({ active = true } = {}) {
  epoch++;
  purgePending = true;
  if (active) gateActive = true;
  // Persist intent first: if the purge fails and the worker restarts, replay stays blocked.
  await quietly(async () => (await caches.open(GATE_CACHE)).put(SENTINEL, new Response("1")));
  await tryPurge();
}

/** Record what a response says about the gate. Returns true if it may be cached. */
async function noteResponse(res, startEpoch) {
  if (gated(res)) {
    await onGate();
    return false;
  }
  if (startEpoch !== epoch) return false; // a gate was seen while this was in flight
  gateActive = false; // the server answered openly to a request made after the last gate
  return !purgePending;
}

const purgeApiCache = () => onGate({ active: false });

const offlineApi = () =>
  new Response(JSON.stringify({ error: { message: "Offline and not cached", offline: true } }), {
    status: 503,
    headers: { "content-type": "application/json", "x-friday-offline": "1" },
  });

/** Uncached /api/* traffic (writes, auth, navigations, downloads): pass through, but watch for the gate. */
async function observeApi(request) {
  await ready;
  if (purgePending) await tryPurge();
  const startEpoch = epoch;
  const res = await fetch(request);
  await noteResponse(res, startEpoch);
  return res;
}

/** Cacheable API reads: network first; the last good copy only when offline. */
async function apiNetworkFirst(request) {
  await ready;
  if (purgePending) await tryPurge();
  const startEpoch = epoch;
  const current = () => epoch === startEpoch && !replayBlocked();
  let res;
  try {
    res = await fetch(request);
  } catch {
    if (!current()) return offlineApi(); // never replay data cached before the gate
    let hit;
    await quietly(async () => (hit = await (await caches.open(API_CACHE)).match(request)));
    // The gate may have been seen while the lookup was pending: re-check before replaying.
    return hit && current() ? hit : offlineApi();
  }
  const mayCache = await noteResponse(res, startEpoch);
  // A request from an older epoch never mutates the cache: it could delete or overwrite an
  // entry written after the server reopened.
  if (!gated(res) && current()) {
    const copy = mayCache && storable(res) ? res.clone() : null;
    await quietly(async () => {
      const cache = await caches.open(API_CACHE);
      if (!current()) return; // gate seen while opening
      if (!copy) {
        await cache.delete(request);
        return;
      }
      await cache.put(request, copy);
      // A gate seen during the put: its purge may have run first — take the entry back out.
      if (epoch !== startEpoch) await cache.delete(request);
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
    event.waitUntil(ready.then(purgeApiCache));
  }
});
