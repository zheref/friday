/* Friday service worker — offline app shell + static assets. No external requests.
 *
 * /api/* is strictly network-only: never written to CacheStorage, never served from it, 503 JSON
 * when offline. Workspace data therefore can't outlive a session or the access gate in this
 * browser, by construction — there is nothing cached to purge.
 */
const VERSION = "friday-v6";
const SHELL = `${VERSION}-shell`;
/** Pages and static assets: never workspace data. */
const STATIC = `${VERSION}-static`;
const PRECACHE = ["/", "/offline", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

/** Caches earlier versions used for API reads (friday-v1…v3-runtime, friday-v4/v5-api-runtime, -gate). */
const isLegacyApiCache = (name) => /^friday-/.test(name) && /(?:-api-|-runtime$|-gate$)/.test(name);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

/** Drop every cache that isn't this version's shell/static cache — legacy API caches included. */
async function dropStaleCaches() {
  const keep = new Set([SHELL, STATIC]);
  for (const name of await caches.keys()) {
    if (!keep.has(name) || isLegacyApiCache(name)) await quietly(() => caches.delete(name));
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    quietly(dropStaleCaches).then(() => self.clients.claim()),
  );
});

/** Never persist what the server marks no-store. */
const storable = (res) => res.ok && res.type === "basic" && !/no-store/i.test(res.headers.get("cache-control") || "");

/** Cache bookkeeping must never cost the user the live response: failures are swallowed. */
async function quietly(fn) {
  try {
    await fn();
  } catch {
    /* quota exceeded, storage evicted, … — the network response still goes out */
  }
}

const offlineApi = () =>
  new Response(JSON.stringify({ error: { message: "Offline: Friday needs the server to read or change your workspace", offline: true } }), {
    status: 503,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-friday-offline": "1" },
  });

/** /api/*: network only. Never cached, never replayed. */
async function apiNetworkOnly(request) {
  try {
    return await fetch(request);
  } catch {
    return offlineApi();
  }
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

  // Every /api/* request, whatever its method or mode, is network-only.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    event.respondWith(apiNetworkOnly(request));
    return;
  }

  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    event.respondWith(pageNetworkFirst(request));
  } else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(request));
  }
});

// Kept for pages built against older workers (lock / logout): drop any legacy API caches.
self.addEventListener("message", (event) => {
  const type = event.data?.type;
  if (type === "friday:clear-runtime" || type === "FRIDAY_CLEAR_API_CACHE") {
    event.waitUntil(
      quietly(async () => {
        for (const name of await caches.keys()) if (isLegacyApiCache(name)) await caches.delete(name);
      }),
    );
  }
});
