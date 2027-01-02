/**
 * Storefront service worker (feature 046 — FR-012..016, FR-021, FR-027/028).
 *
 * Caching (config-gated):
 *   - Caching only happens when the backend reports `cachingEnabled: true`
 *     (fetched from same-origin `/pwa/config` on activate + periodic message).
 *     When disabled, all `b2b-*` caches are purged and every request goes to the
 *     network (FR-016).
 *   - HTML navigations to /catalog, /c/<slug>, /p/<slug>, /search and `/`, also
 *     behind a language prefix (`/pl/catalog`), which the middleware names:
 *     network-first. A copy is kept for being offline only (FR-013), and only of
 *     a page the storefront marks as rendered without a session on a store open
 *     to anonymous visitors (`ANONYMOUS_PAGE_HEADER`, set by `middleware.ts`).
 *     Copy this file and the middleware together: without the mark, no page is kept.
 *   - Static `_next/static/**`: cache-first (immutable hashed URLs).
 *   - `/api/**` is NEVER cached — prices, stock and cart always come fresh
 *     from the network (FR-014).
 *   - Everything else: network-first.
 *
 * Updates (FR-027/028, issue #4017):
 *   - Cache names are keyed by the build version, the `v` of this script's
 *     address, which `PwaRegister` sets per build (`NEXT_PUBLIC_BUILD_ID`, else
 *     Next's build id). A new build is a new address, so the browser installs a
 *     new worker on the first page of it a visitor opens, and that worker fetches
 *     the new offline page.
 *   - On activate the worker keeps the asset cache of the build before it, for a
 *     tab still open on that build, and drops every older cache.
 *   - Where the worker in control was registered by pages that take an update
 *     silently (`takeover=1` in its address), the new one takes over at once;
 *     those pages never reload on their own. Behind a worker from before that, it
 *     waits until the visitor accepts the update or closes the shop's tabs, as
 *     the pages it controls reload when a new worker takes them over.
 *
 * Push (FR-021):
 *   - `push` shows a system notification; `notificationclick` focuses/opens the
 *     deep-link URL.
 *
 * Plain ES2020 — no bundler, no runtime dep. Themes can replace this file.
 */

// The build version, from the registration address (`?v=<build>`); `v1` for an address without one,
// which is what every worker registered before issue #4017 was keyed by.
const VERSION = versionOf(self.location.href);
// Not `b2b-html-*`, the name of earlier workers: whatever they kept goes on activate,
// also where the build id stayed the same.
const PAGE_CACHE = `b2b-pages-${VERSION}`;
const ASSET_CACHE = `b2b-assets-${VERSION}`;
const ASSET_CACHE_PREFIX = 'b2b-assets-';
// Holds, between install and activate, the version of the worker this one replaces.
const META_CACHE = 'b2b-meta';
const PREVIOUS_KEY = '/previous-version';
const OFFLINE_URL = '/offline';
// A language at the front of an address, as in `/en/catalog` or `/de-at`.
const LANGUAGE_PREFIX = /^\/[a-z]{2}(-[a-z0-9]{2,8})?(?=\/|$)/;
const CONFIG_URL = '/pwa/config';
const ANONYMOUS_PAGE_HEADER = 'x-storefront-anonymous-page';
const ANONYMOUS_PAGE_PREFIX_HEADER = 'x-storefront-anonymous-page-prefix';

// The pages worth keeping, beside the home page; the addresses are without a language prefix.
const KEPT_PAGES = ['/catalog', '/c/', '/p/', '/search'];

// In-memory caching gate; refreshed on activate and on a 'pwa:refresh-config'
// message, and read again by the first page worth keeping after the browser restarted
// the worker, which forgets it. `null` is "not read yet": nothing is cached on it.
let cachingEnabled = null;

// The offline pages already asked for since this worker started.
const offlinePagesAsked = new Set();

async function refreshConfig() {
  try {
    const res = await fetch(CONFIG_URL, { credentials: 'same-origin' });
    if (!res.ok) return;
    const config = await res.json();
    cachingEnabled = config.cachingEnabled === true;
    if (!cachingEnabled) await purgeCaches();
  } catch {
    // Network error — leave the current gate value untouched.
  }
}

async function purgeCaches() {
  const names = await caches.keys();
  // The meta cache holds no content, only which build an update replaces.
  await Promise.all(names.filter((n) => n.startsWith('b2b-') && n !== META_CACHE).map((n) => caches.delete(n)));
}

function versionOf(scriptUrl) {
  return new URL(scriptUrl).searchParams.get('v') || 'v1';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PAGE_CACHE);
      // Pre-cache the offline fallback so it's available on the first offline visit.
      await cache.add(new Request(OFFLINE_URL, { credentials: 'same-origin' }));
      const active = self.registration.active;
      if (!active) return;
      const meta = await caches.open(META_CACHE);
      await meta.put(PREVIOUS_KEY, new Response(versionOf(active.scriptURL)));
      // Pages registered with `takeover=1` let a new worker take them over without a reload
      // (FR-028): they offer one instead. Pages of a worker from before that reload when it
      // happens, so behind such a worker this one waits for the visitor's signal.
      if (new URL(active.scriptURL).searchParams.get('takeover') === '1') self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Keep the assets of the build before, for a tab still open on it; drop every other cache
      // of an earlier worker, whatever its version.
      const meta = (await caches.has(META_CACHE)) ? await caches.open(META_CACHE) : null;
      const previous = meta ? await meta.match(PREVIOUS_KEY) : undefined;
      const keep = [PAGE_CACHE, ASSET_CACHE];
      if (previous) keep.push(`${ASSET_CACHE_PREFIX}${await previous.text()}`);
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith('b2b-') && !keep.includes(n)).map((n) => caches.delete(n)),
      );
      await refreshConfig();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'pwa:skip-waiting') {
    // Client confirmed it's safe to activate the new SW now (FR-028).
    self.skipWaiting();
  } else if (event.data.type === 'pwa:refresh-config') {
    event.waitUntil(refreshConfig());
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // Never intercept non-GET — POST/PUT/PATCH/DELETE always go to the network.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API/business responses — prices/stock/cart must stay fresh (FR-014).
  if (url.pathname.startsWith('/api/')) return;

  // Never answer for the admin. Where one host serves the storefront at `/` and
  // the admin under `/admin`, this worker's scope covers both, and an operator's
  // screen is not the shop's to cache or to replace with its offline page.
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return;

  // Navigations — network-first, the kept copy when offline. Ahead of the gate, which a
  // restarted worker has not read yet; `networkFirstPage` asks it before a write, and a
  // disabled gate leaves no copy to answer with.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(event));
    return;
  }

  // With caching disabled, behave like a plain site (network-first, no writes).
  if (!cachingEnabled) {
    event.respondWith(fetch(request).catch(() => fallbackToOffline(request)));
    return;
  }

  // Static hashed assets — cache-first.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  // Everything else — network-first, no cache write.
  event.respondWith(fetch(request).catch(() => fallbackToOffline(request)));
});

// Push delivery (FR-021).
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: 'Notification', body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'Notification';
  const options = {
    body: payload.body || '',
    icon: payload.icon || '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.tag,
    data: { url: payload.url || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of all) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    })(),
  );
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = (await cache.match(request)) || (await matchPreviousBuild(request, cacheName));
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

/** A chunk of the build before, which a tab opened on it may still ask for and the server no longer has. */
async function matchPreviousBuild(request, cacheName) {
  const names = (await caches.keys()).filter((n) => n.startsWith(ASSET_CACHE_PREFIX) && n !== cacheName);
  for (const name of names) {
    const hit = await (await caches.open(name)).match(request);
    if (hit) return hit;
  }
  return undefined;
}

async function networkFirstPage(event) {
  const request = event.request;
  let response;
  try {
    response = await fetch(request);
  } catch {
    const cache = await caches.open(PAGE_CACHE);
    return (await cache.match(request)) || fallbackToOffline(request);
  }
  if (response.ok && response.headers.get(ANONYMOUS_PAGE_HEADER) === '1' && isKeptPage(request, response)) {
    event.waitUntil(keepForOffline(request, response.clone()));
  }
  if (response.ok) event.waitUntil(keepOfflinePageOf(request));
  return response;
}

/** The address of the offline page in the language of `request`, or the shop's own where the address names none. */
function offlineUrlOf(request) {
  const prefix = LANGUAGE_PREFIX.exec(new URL(request.url).pathname);
  return prefix ? `${prefix[0]}${OFFLINE_URL}` : OFFLINE_URL;
}

/** Keep the offline page of the language a visitor reads; the one kept on install is in the shop's own. */
async function keepOfflinePageOf(request) {
  const url = offlineUrlOf(request);
  if (url === OFFLINE_URL || offlinePagesAsked.has(url)) return;
  offlinePagesAsked.add(url);
  if (cachingEnabled === null) await refreshConfig();
  if (!cachingEnabled) return;
  try {
    const cache = await caches.open(PAGE_CACHE);
    if (await cache.match(url)) return;
    const page = await fetch(url, { credentials: 'same-origin' });
    // A redirect leads somewhere else: no such language, or a closed shop's sign-in page.
    if (page.ok && !page.redirected) await cache.put(url, page);
  } catch {
    // Offline by now, or no room: the page in the shop's own language is there.
  }
}

/** Whether the address, without the language prefix the shop names for it, is one of the kept pages. */
function isKeptPage(request, response) {
  const { pathname } = new URL(request.url);
  const prefix = response.headers.get(ANONYMOUS_PAGE_PREFIX_HEADER);
  const inLanguage = prefix && (pathname === `/${prefix}` || pathname.startsWith(`/${prefix}/`));
  const path = inLanguage ? pathname.slice(prefix.length + 1) || '/' : pathname;
  return path === '/' || KEPT_PAGES.some((page) => path.startsWith(page));
}

async function keepForOffline(request, copy) {
  if (cachingEnabled === null) await refreshConfig();
  if (!cachingEnabled) return;
  try {
    const cache = await caches.open(PAGE_CACHE);
    await cache.put(request, copy);
  } catch {
    // No room, or no storage: the visitor has the page, only not offline.
  }
}

async function fallbackToOffline(request) {
  if (request.mode !== 'navigate') {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
  const cache = await caches.open(PAGE_CACHE);
  const fallback = (await cache.match(offlineUrlOf(request))) || (await cache.match(OFFLINE_URL));
  if (fallback) return fallback;
  return new Response('Offline', {
    status: 503,
    headers: { 'Content-Type': 'text/plain' },
  });
}
