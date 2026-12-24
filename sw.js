/*
 * Eleclyra offline support.
 *  - Page (HTML): network first, the cached copy only when the network fails or takes too long, so a new build is
 *    picked up on the next visit.
 *  - assets/*: file names carry a content hash, so a cached copy never goes stale: cache first.
 *  - Other files of this site: network first, cache as the offline fallback.
 * Nothing else (other sites, the local compiler service, POST requests) is touched.
 * Cached responses keep their headers, so the simulation worker keeps its Content-Security-Policy offline.
 */
const CACHE = 'eleclyra-v1';
/** The folder this file is served from: '/' or e.g. '/eleclyra/' on GitHub Pages. */
const BASE = new URL('./', self.location.href).pathname;
const SHELL = BASE;
const ASSETS = BASE + 'assets/';
const MANIFEST_KEY = BASE + '__precache.json';
const NETWORK_TIMEOUT_MS = 4000;
/** Unhashed files are revalidated with the server: GitHub Pages lets the browser reuse them for 10 minutes. */
const FRESH = { cache: 'no-cache' };
const EXTRA = ['manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'].map((f) => BASE + f);
/** Hashed build files as they are written inside index.html, scripts and stylesheets. */
const ASSET_REF = /(?:\/assets\/|\bassets\/|\.\/)([A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|css|wasm|ttf|woff2?))/g;

function assetRefs(text) {
  return [...text.matchAll(ASSET_REF)].map((m) => ASSETS + m[1]);
}

const isHtml = (res) => (res.headers.get('content-type') || '').includes('text/html');
/** A missing asset can come back as the app page with status 200: never store that under the asset's name. */
const storable = (res) => res.ok && res.status === 200 && !res.redirected && res.type !== 'opaque';

/** Downloads every build file reachable from the page, so lazy parts (3D view, code editor) work offline too. */
async function precache(html) {
  const cache = await caches.open(CACHE);
  const seen = new Set(assetRefs(html));
  const queue = [...seen];
  let complete = true;
  const visit = async (url) => {
    try {
      let res = await cache.match(url, { ignoreVary: true });
      if (!res) {
        res = await fetch(url);
        if (!storable(res) || isHtml(res)) return;
        await cache.put(url, res.clone());
      }
      if (/\.(js|css)$/.test(url)) {
        for (const next of assetRefs(await res.text())) {
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
    } catch {
      complete = false;
    }
  };
  while (queue.length > 0) await Promise.all(queue.splice(0, 6).map(visit));
  await Promise.all(
    EXTRA.map(async (url) => {
      try {
        const res = await fetch(url, FRESH);
        if (storable(res) && !isHtml(res)) await cache.put(url, res);
      } catch {
        // an icon that fails to download does not stop offline support
      }
    }),
  );
  if (complete) await prune(cache, [...seen]);
}

/** Keeps the files of this build and the one before it (an old tab may still ask for them). */
async function prune(cache, current) {
  const stored = await cache.match(MANIFEST_KEY);
  const before = stored ? await stored.json() : { current: [], previous: [] };
  const sameBuild = before.current.slice().sort().join() === current.slice().sort().join();
  const previous = sameBuild ? before.previous : before.current;
  const keep = new Set([...current, ...previous]);
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path.startsWith(ASSETS) && !keep.has(path)) await cache.delete(request);
  }
  await cache.put(MANIFEST_KEY, new Response(JSON.stringify({ current, previous }), { headers: { 'content-type': 'application/json' } }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch(SHELL, FRESH);
      if (!storable(res) || !isHtml(res)) throw new Error('app page not available');
      const cache = await caches.open(CACHE);
      await cache.put(SHELL, res.clone());
      await precache(await res.text());
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('eleclyra-') && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function page(event, url) {
  const cache = await caches.open(CACHE);
  const isShell = url.pathname === SHELL || url.pathname === BASE + 'index.html';
  const network = (async () => {
    const res = await fetch(event.request, FRESH);
    if (isShell && storable(res) && isHtml(res)) {
      const old = await cache.match(SHELL, { ignoreVary: true });
      const oldText = old ? await old.text() : null;
      const text = await res.clone().text();
      await cache.put(SHELL, res.clone());
      // a new build: fetch its files in the background
      if (text !== oldText) event.waitUntil(precache(text).catch(() => undefined));
    }
    return res;
  })();
  event.waitUntil(network.catch(() => undefined));
  const fallback = () => cache.match(SHELL, { ignoreVary: true });
  let timer;
  const slow = new Promise((resolve) => {
    timer = setTimeout(resolve, NETWORK_TIMEOUT_MS);
  }).then(async () => (await fallback()) || network);
  try {
    const res = await Promise.race([network, slow]);
    if (res.status >= 500) return (await fallback()) || res;
    return res;
  } catch (err) {
    const cached = await fallback();
    if (cached) return cached;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function asset(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (storable(res) && !isHtml(res)) await cache.put(request.url, res.clone()).catch(() => undefined);
  return res;
}

async function other(request) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request, FRESH);
    if (storable(res) && !isHtml(res)) await cache.put(request.url, res.clone()).catch(() => undefined);
    return res;
  } catch (err) {
    const hit = await cache.match(request.url, { ignoreVary: true });
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
  if (request.mode === 'navigate') event.respondWith(page(event, url));
  else if (url.pathname.startsWith(ASSETS)) event.respondWith(asset(request));
  else event.respondWith(other(request));
});
