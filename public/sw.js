/* Friday service worker — offline app shell + static assets. No external requests.
 *
 * What is NEVER cached (and never served from cache):
 *   - /api/* — strictly network-only: never written to CacheStorage, never served from it, 503
 *     JSON when offline. Workspace data can't outlive a session or the access gate in this
 *     browser, by construction — there is nothing cached to purge.
 *   - /unlock (the sign-in page) — network-only; offline, the /offline page is shown instead.
 *   - any response marked private or no-store, any redirected response (e.g. a page that sent
 *     the browser to /unlock), and any response from a gated server (x-friday-auth: required).
 * Only the public app shell (pages hold no workspace data — it comes from /api), the offline
 * page, the manifest, icons and hashed /_next/static assets are cached.
 */
const VERSION = "friday-v9";
const SHELL = `${VERSION}-shell`;
/** Pages and static assets: never workspace data. */
const STATIC = `${VERSION}-static`;
const PRECACHE = [
  "/", "/offline", "/manifest.webmanifest", "/favicon.ico", "/icons/friday.svg",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-192.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png",
];

/** Paths that are network-only whatever the response says. */
const isApiPath = (pathname) => pathname === "/api" || pathname.startsWith("/api/");
const isNeverCachedPath = (pathname) => isApiPath(pathname) || pathname === "/unlock" || pathname.startsWith("/unlock/");

/** Caches earlier versions used for API reads (friday-v1…v3-runtime, friday-v4/v5-api-runtime, -gate). */
const isLegacyApiCache = (name) => /^friday-/.test(name) && /(?:-api-|-runtime$|-gate$)/.test(name);

/** Without these the new worker can't serve offline: it must not replace one that can. */
const REQUIRED = ["/offline"];

self.addEventListener("install", (event) => {
  // Each precached URL passes the same storable() rule as runtime caching: a redirect (to
  // /unlock, say) or a private/no-store answer is simply not cached, and an optional asset that
  // fails doesn't block the install. But if the offline fallback itself couldn't be stored, the
  // install FAILS: no skipWaiting(), so the previous worker stays in charge with its caches
  // (activate, which purges them, never runs), and the browser retries the update later.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      const stored = new Set();
      await Promise.all(
        PRECACHE.map((url) =>
          quietly(async () => {
            const res = await fetch(new Request(new URL(url, self.location.origin).href, { cache: "reload", credentials: "same-origin" }));
            if (storable(res, new URL(url, self.location.origin).pathname)) {
              await cache.put(url, res);
              stored.add(url);
            }
          }),
        ),
      );
      const missing = REQUIRED.filter((url) => !stored.has(url));
      if (missing.length) {
        await quietly(() => caches.delete(SHELL)); // don't leave a half-filled cache behind
        throw new Error(`Friday service worker: precache incomplete (${missing.join(", ")}); keeping the current worker`);
      }
      await self.skipWaiting();
    })(),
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

/**
 * May this response be written to CacheStorage? Only a plain 200 from our own origin, for a path
 * that isn't network-only, that wasn't redirected, isn't private/no-store, and doesn't come from
 * a server with its access gate on.
 */
const storable = (res, pathname) =>
  !!res &&
  res.status === 200 &&
  res.type === "basic" &&
  !res.redirected &&
  !isNeverCachedPath(pathname) &&
  !/no-store|private/i.test(res.headers.get("cache-control") || "") &&
  res.headers.get("x-friday-auth") !== "required";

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

/** App pages: network first, falling back to the cached shell (or the offline page) offline. */
async function pageNetworkFirst(request) {
  const { pathname } = new URL(request.url);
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
  if (storable(res, pathname)) {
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
  if (storable(res, new URL(request.url).pathname)) {
    const copy = res.clone();
    await quietly(async () => (await caches.open(STATIC)).put(request, copy));
  }
  return res;
}

/** /unlock: network only; offline, the offline page (never a cached sign-in page). */
async function unlockNetworkOnly(request) {
  try {
    return await fetch(request);
  } catch {
    let hit;
    await quietly(async () => (hit = await caches.match("/offline")));
    return hit || Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Every /api/* request, whatever its method or mode, is network-only.
  if (isApiPath(url.pathname)) {
    event.respondWith(apiNetworkOnly(request));
    return;
  }

  if (request.method !== "GET") return;
  if (isNeverCachedPath(url.pathname)) {
    if (request.mode === "navigate") event.respondWith(unlockNetworkOnly(request));
    return; // anything else under it: the browser's own fetch, untouched by CacheStorage
  }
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
