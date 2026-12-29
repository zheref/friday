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

/**
 * Delete a cache completely. If dropping it whole fails, delete its entries one by one, then try
 * the whole cache again. Returns how many entries could NOT be removed (0 = gone or empty).
 */
async function deleteCacheFully(name) {
  try {
    await caches.delete(name);
    return 0;
  } catch {
    /* fall back to per-entry deletion */
  }
  let left = 0;
  try {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      try {
        if (!(await cache.delete(req))) left++;
      } catch {
        left++;
      }
    }
  } catch {
    return Infinity; // can't even open it: unknown contents remain
  }
  await quietly(() => caches.delete(name));
  return left;
}

/** Delete each named cache fully; anything left behind is reported, never silently ignored. */
async function purgeCaches(names) {
  for (const name of names) {
    const left = await deleteCacheFully(name);
    if (left) console.warn(`friday sw: could not fully delete cache "${name}" (${left === Infinity ? "unreadable" : `${left} entries left`}); will retry on next start`);
  }
}

/** Every cache that isn't this version's shell/static cache — legacy API caches included. */
async function staleCaches() {
  const keep = new Set([SHELL, STATIC]);
  return (await caches.keys()).filter((name) => !keep.has(name) || isLegacyApiCache(name));
}
const legacyApiCaches = async () => (await caches.keys()).filter(isLegacyApiCache);

self.addEventListener("activate", (event) => {
  event.waitUntil(
    quietly(async () => purgeCaches(await staleCaches())).then(() => self.clients.claim()),
  );
});

// Retry on every worker start: a cleanup that failed last time (or ran under an older worker)
// gets another chance. Only legacy API caches — the current shell/static caches are never touched.
void quietly(async () => purgeCaches(await legacyApiCaches()));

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

/**
 * Fetch an /api/* request bypassing the browser HTTP cache too (cache: "no-store").
 *  - Ordinary requests: fetch(request, { cache: "no-store" }) keeps method, headers and body.
 *  - A navigation Request can't be re-initialised with options (the constructor throws), so a
 *    GET/HEAD navigation — which has no body — is rebuilt from its URL with the same method,
 *    redirect "manual" as navigation responses require.
 *  - Any other navigation (e.g. an HTML form POST) is passed through untouched: rebuilding it
 *    would drop its method and body. Writes aren't served from the HTTP cache anyway.
 */
function apiFetch(request) {
  if (request.mode !== "navigate") return fetch(request, { cache: "no-store" });
  if (request.method === "GET" || request.method === "HEAD") {
    return fetch(
      new Request(request.url, { method: request.method, cache: "no-store", credentials: "same-origin", redirect: "manual" }),
    );
  }
  return fetch(request);
}

/** /api/*: network only. Never cached, never replayed — not by us, not by the HTTP cache. */
async function apiNetworkOnly(request) {
  try {
    return await apiFetch(request);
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
    event.waitUntil(quietly(async () => purgeCaches(await legacyApiCaches())));
  }
});
