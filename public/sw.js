/*
 * aiui service worker.
 *
 * The production build stamps the cache version and precache list (see
 * vite.config.ts). Precache paths are relative to the registration scope, so
 * the same file works from a domain root or a project subpath.
 */

const CACHE = "aiui-__BUILD_ID__";
// eslint-disable-next-line no-undef -- replaced with a literal array at build time
const PRECACHE = __PRECACHE__;
const INDEX_URL = new URL("index.html", self.registration.scope).href;

/** Static requests only: never intercept provider API fetches. */
const STATIC_DESTINATIONS = new Set(["font", "image", "manifest", "script", "style", "worker"]);

async function cachePut(request, response) {
  try {
    const cache = await caches.open(CACHE);
    await cache.put(request, response);
  } catch {
    // Quota errors must not take down an otherwise successful request.
  }
}

async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cachePut(INDEX_URL, response.clone());
      return response;
    }
    return (await caches.match(INDEX_URL)) ?? response;
  } catch {
    return (await caches.match(INDEX_URL)) ?? Response.error();
  }
}

async function handleStatic(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      await cachePut(request, response.clone());
    }
    return response;
  } catch {
    return new Response("Offline", { status: 504, statusText: "Offline" });
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(PRECACHE.map((path) => new URL(path, self.registration.scope).href)),
      ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("aiui-") && key !== CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (!STATIC_DESTINATIONS.has(request.destination)) return;
  event.respondWith(handleStatic(request));
});
