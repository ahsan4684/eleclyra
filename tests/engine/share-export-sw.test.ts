/** Runs public/sw.js against a fake browser cache and network. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ORIGIN = 'https://app.test';
const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

type Handler = (event: unknown) => void;
const path = (key: string | { url: string }) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).pathname;

function startWorker(site: Record<string, { body: string; type: string }>, base = '/') {
  const store = new Map<string, { body: string; init: ResponseInit }>();
  const network = { online: true, calls: [] as string[] };
  const fakeFetch = async (input: string | { url: string }) => {
    const p = path(input);
    network.calls.push(p);
    if (!network.online) throw new TypeError('offline');
    // like a single-page server: unknown paths return the app page
    const file = site[p] ?? site[base]!;
    return new Response(file.body, { headers: { 'content-type': file.type } });
  };
  const put = async (key: string | { url: string }, res: Response) => {
    store.set(path(key), { body: await res.text(), init: { headers: [...res.headers] } });
  };
  const cache = {
    put,
    match: async (key: string | { url: string }) => {
      const hit = store.get(path(key));
      return hit && new Response(hit.body, hit.init);
    },
    add: async (url: string) => put(url, await fakeFetch(url)),
    keys: async () => [...store.keys()].map((p) => ({ url: ORIGIN + p })),
    delete: async (key: { url: string }) => store.delete(path(key)),
  };
  const handlers: Record<string, Handler> = {};
  const self = {
    location: { origin: ORIGIN, href: `${ORIGIN}${base}sw.js` },
    addEventListener: (name: string, fn: Handler) => void (handlers[name] = fn),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const caches = { open: async () => cache, keys: async () => [], delete: async () => true };
  new Function('self', 'caches', 'fetch', source)(self, caches, fakeFetch);

  const waits: Promise<unknown>[] = [];
  const settle = async () => {
    while (waits.length > 0) await waits.shift();
  };
  const install = async () => {
    handlers.install!({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await settle();
  };
  const get = async (url: string, mode = 'cors', method = 'GET') => {
    let response: Promise<Response> | undefined;
    handlers.fetch!({
      request: { url: new URL(url, ORIGIN).href, method, mode, headers: new Headers() },
      respondWith: (p: Promise<Response>) => (response = p),
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    const out = response && (await response);
    const body = out ? await out.text() : null;
    await settle();
    return body;
  };
  return { install, get, store, network };
}

const html = (hash: string) => ({ body: `<script src="/assets/index-${hash}.js"></script>`, type: 'text/html' });
const js = (body: string) => ({ body, type: 'text/javascript' });

const build = (hash: string) => ({
  '/': html(hash),
  [`/assets/index-${hash}.js`]: js(`import("./View3D-${hash}.js");new Worker("/assets/worker-${hash}.js")`),
  [`/assets/View3D-${hash}.js`]: js(`const d=["assets/style-${hash}.css"]`),
  [`/assets/worker-${hash}.js`]: js('1'),
  [`/assets/style-${hash}.css`]: { body: `@font-face{src:url(/assets/font-${hash}.ttf)}`, type: 'text/css' },
  [`/assets/font-${hash}.ttf`]: { body: 'font', type: 'font/ttf' },
});

describe('service worker', () => {
  it('stores the whole build on install, lazy parts included, and serves it offline', async () => {
    const sw = startWorker(build('aaaaaaaa'));
    await sw.install();
    for (const p of Object.keys(build('aaaaaaaa'))) expect([...sw.store.keys()]).toContain(p);
    sw.network.online = false;
    expect(await sw.get('/', 'navigate')).toContain('index-aaaaaaaa');
    expect(await sw.get('/assets/font-aaaaaaaa.ttf')).toBe('font');
  });

  it('shows a new build at once and drops builds older than the previous one', async () => {
    const site: Record<string, { body: string; type: string }> = build('aaaaaaaa');
    const sw = startWorker(site);
    await sw.install();
    Object.assign(site, build('bbbbbbbb'));
    expect(await sw.get('/', 'navigate')).toContain('index-bbbbbbbb');
    expect([...sw.store.keys()]).toContain('/assets/View3D-bbbbbbbb.js');
    expect([...sw.store.keys()]).toContain('/assets/View3D-aaaaaaaa.js');
    Object.assign(site, build('cccccccc'));
    await sw.get('/', 'navigate');
    expect([...sw.store.keys()]).not.toContain('/assets/View3D-aaaaaaaa.js');
    expect([...sw.store.keys()]).toContain('/assets/View3D-bbbbbbbb.js');
  });

  it('does not store the app page under a missing asset name', async () => {
    const sw = startWorker(build('aaaaaaaa'));
    await sw.get('/assets/gone-zzzzzzzz.js');
    expect(sw.store.has('/assets/gone-zzzzzzzz.js')).toBe(false);
  });

  it('works from a sub-folder such as /eleclyra/', async () => {
    const under = Object.fromEntries(
      Object.entries(build('aaaaaaaa')).map(([p, f]) => [`/eleclyra${p}`, { ...f, body: f.body.replaceAll('/assets/', '/eleclyra/assets/') }]),
    );
    const sw = startWorker(under, '/eleclyra/');
    await sw.install();
    for (const p of Object.keys(under)) expect([...sw.store.keys()]).toContain(p);
    sw.network.online = false;
    expect(await sw.get('/eleclyra/', 'navigate')).toContain('index-aaaaaaaa');
    expect(await sw.get('/eleclyra/assets/worker-aaaaaaaa.js')).toBe('1');
    expect(await sw.get('/another-project/')).toBeNull();
  });

  it('leaves other sites and POST requests alone', async () => {
    const sw = startWorker(build('aaaaaaaa'));
    expect(await sw.get('http://127.0.0.1:8787/compile')).toBeNull();
    expect(await sw.get('/api', 'cors', 'POST')).toBeNull();
  });
});
