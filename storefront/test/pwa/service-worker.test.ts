import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANONYMOUS_PAGE_HEADER, ANONYMOUS_PAGE_PREFIX_HEADER } from '../../lib/pwa/anonymous-page';

/**
 * T236 / FR-104 — service worker contract.
 *
 * The reference SW lives at `public/service-worker.js` (no bundler, no
 * runtime dep). These tests pin its caching contract so a refactor that
 * regresses the offline behaviour fails CI.
 */

const SW_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../public/service-worker.js');
const swSource = readFileSync(SW_PATH, 'utf-8');

describe('service-worker.js — caching contract', () => {
  it('caches the offline fallback during install', () => {
    expect(swSource).toMatch(/install/);
    expect(swSource).toMatch(/cache\.add\(new Request\(OFFLINE_URL/);
  });

  it('declares cache-first for hashed _next/static assets', () => {
    expect(swSource).toMatch(/cacheFirst/);
    expect(swSource).toMatch(/_next\/static\//);
  });

  it('falls back to /offline only on navigation failures', () => {
    expect(swSource).toMatch(/fallbackToOffline/);
    expect(swSource).toMatch(/request\.mode !== 'navigate'/);
  });

  it('drops caches from previous SW versions on activate', () => {
    expect(swSource).toMatch(/activate/);
    expect(swSource).toMatch(/caches\.delete/);
  });

  it('never intercepts non-GET requests', () => {
    expect(swSource).toMatch(/request\.method !== 'GET'/);
  });

  it('never caches /api responses — business data stays fresh (FR-014)', () => {
    expect(swSource).toMatch(/url\.pathname\.startsWith\('\/api\/'\)/);
  });

  it('gates caching behind the backend config flag (FR-012/016)', () => {
    expect(swSource).toMatch(/cachingEnabled/);
    expect(swSource).toMatch(/purgeCaches/);
    expect(swSource).toMatch(/\/pwa\/config/);
  });

  it('keys cache names by build version for deterministic updates (FR-027)', () => {
    expect(swSource).toMatch(/searchParams\.get\('v'\)/);
    expect(swSource).toMatch(/b2b-assets-\$\{VERSION\}/);
  });

  it('applies an update on a client signal where it does not take over on its own (FR-028)', () => {
    expect(swSource).toMatch(/pwa:skip-waiting/);
    expect(swSource).toMatch(/self\.skipWaiting\(\)/);
  });

  it('handles push + notificationclick (FR-021)', () => {
    expect(swSource).toMatch(/addEventListener\('push'/);
    expect(swSource).toMatch(/addEventListener\('notificationclick'/);
    expect(swSource).toMatch(/showNotification/);
  });
});

describe('manifest route', () => {
  it('declares the metadata fields Lighthouse audits look for', async () => {
    const route = await import('../../app/manifest.webmanifest/route');
    // The route now resolves per-channel config from the backend and falls back
    // to platform defaults when it is unreachable (as in this unit test).
    const res = await route.GET();
    expect(res.headers.get('Content-Type')).toBe('application/manifest+json');
    const body = await res.json();
    expect(body).toMatchObject({
      name: expect.any(String),
      short_name: expect.any(String),
      start_url: '/',
      display: 'standalone',
    });
    expect(Array.isArray(body.icons)).toBe(true);
    expect(body.icons.length).toBeGreaterThanOrEqual(2);
    expect(body.icons.some((icon: { purpose?: string }) => icon.purpose === 'maskable')).toBe(true);
  });
});

/**
 * `specs/138-separate-components/` addendum, FR-031 — one host with paths.
 *
 * Where the admin is served under `/admin` on the storefront's own host, this
 * worker's scope covers it. It has to leave those requests alone, as it leaves
 * `/api/`: an operator's screen answered with the shop's offline page, or held
 * in the shop's cache, is the storefront answering for an application that is
 * not its own. Behavioural, because the property is what the handler *does*.
 */
describe('service-worker.js — it answers for the storefront only', () => {
  function respondsTo(path: string, mode = 'navigate'): boolean {
    const listeners = new Map<string, (event: unknown) => void>();
    const scope = {
      location: new URL('https://example.com/service-worker.js?v=test'),
      addEventListener: (type: string, listener: (event: unknown) => void): void => {
        listeners.set(type, listener);
      },
      clients: { claim: async (): Promise<void> => undefined, matchAll: async (): Promise<unknown[]> => [] },
      skipWaiting: async (): Promise<void> => undefined,
      registration: {},
    };
    // The worker is a classic script, so it is evaluated as one.
    new Function('self', 'caches', 'fetch', 'URL', 'Request', 'Response', swSource)(
      scope,
      { open: async () => ({}), keys: async () => [], delete: async () => true, match: async () => undefined },
      () => new Promise(() => undefined),
      URL,
      class {},
      class {},
    );
    let responded = false;
    listeners.get('fetch')!({
      request: { method: 'GET', url: `https://example.com${path}`, mode },
      respondWith: (): void => {
        responded = true;
      },
      waitUntil: (): void => undefined,
    });
    return responded;
  }

  it('answers for a storefront page', () => {
    expect(respondsTo('/catalog')).toBe(true);
  });

  it.each(['/admin', '/admin/', '/admin/catalog/products', '/admin/assets/index-abc.js'])(
    'leaves %s to the network: it is the admin\'s',
    (path) => {
      expect(respondsTo(path)).toBe(false);
    },
  );

  it('still answers for a storefront path that merely begins with the same letters', () => {
    expect(respondsTo('/administracja')).toBe(true);
  });

  it('leaves /api/ alone, as before', () => {
    expect(respondsTo('/api/v1/storefront/products', 'cors')).toBe(false);
  });
});

/**
 * What the worker keeps of a page, and when it answers with the copy. The worker runs against an
 * in-memory `caches` that outlives it, as the browser's does, and a shop that renders the signed-in
 * person's name and marks a page as the middleware does.
 */
describe('service-worker.js — pages kept for offline use', () => {
  interface Browser {
    readonly stores: Map<string, Map<string, Response>>;
    person: string | null;
    online: boolean;
    openChannel: boolean;
    cachingEnabled: boolean;
    /** Offline pages the shop does not have: no language of that prefix. */
    noOfflinePage: Set<string>;
    /** The `/_next/static` files the server has now; every other one answers 404. */
    assets: Set<string> | null;
    /** The script address of the worker in control when this one starts, as the browser reports it. */
    active: string | null;
  }
  const browser = (extra: Partial<Browser> = {}): Browser => ({
    stores: new Map(),
    person: null,
    online: true,
    openChannel: true,
    cachingEnabled: true,
    noOfflinePage: new Set(),
    assets: null,
    active: null,
    ...extra,
  });

  /** One run of the worker's script; a second one on the same browser is the worker restarted. */
  function start(b: Browser, version = 'v1') {
    let skippedWaiting = 0;
    const listeners = new Map<string, (event: unknown) => void>();
    const keyOf = (request: string | { url: string }) => new URL(typeof request === 'string' ? request : request.url, 'https://example.com').href;
    const shop = async (input: string | { url: string }): Promise<Response> => {
      if (!b.online) throw new TypeError('Failed to fetch');
      const { pathname } = new URL(keyOf(input));
      if (b.noOfflinePage.has(pathname)) return new Response('', { status: 404 });
      if (pathname === '/pwa/config') return Response.json({ cachingEnabled: b.cachingEnabled });
      if (pathname.startsWith('/_next/static/')) {
        return b.assets === null || b.assets.has(pathname) ? new Response(`${pathname} of the server`) : new Response('', { status: 404 });
      }
      const marked = b.person === null && b.openChannel;
      const prefix = /^\/(pl|en|de-at)(\/|$)/.exec(pathname)?.[1];
      return new Response(`${pathname} for ${b.person ?? 'anyone'}`, {
        headers: marked ? { [ANONYMOUS_PAGE_HEADER]: '1', ...(prefix ? { [ANONYMOUS_PAGE_PREFIX_HEADER]: prefix } : {}) } : {},
      });
    };
    const storeOf = (name: string) => {
      const store = b.stores.get(name) ?? new Map<string, Response>();
      b.stores.set(name, store);
      return {
        match: async (request: string | { url: string }) => store.get(keyOf(request))?.clone(),
        put: async (request: string | { url: string }, response: Response) => void store.set(keyOf(request), response),
        delete: async (request: string | { url: string }) => store.delete(keyOf(request)),
        add: async (request: string | { url: string }) => void store.set(keyOf(request), await shop(request)),
      };
    };
    new Function('self', 'caches', 'fetch', 'URL', 'Request', 'Response', swSource)(
      {
        location: new URL(`https://example.com/service-worker.js?v=${version}${version === 'v1' ? '' : '&takeover=1'}`),
        addEventListener: (type: string, listener: (event: unknown) => void) => void listeners.set(type, listener),
        clients: { claim: async () => undefined, matchAll: async () => [] },
        skipWaiting: async () => void (skippedWaiting += 1),
        registration: { active: b.active === null ? null : { scriptURL: b.active } },
      },
      {
        open: async (name: string) => storeOf(name),
        keys: async () => [...b.stores.keys()],
        has: async (name: string) => b.stores.has(name),
        delete: async (name: string) => b.stores.delete(name),
      },
      shop,
      URL,
      class {
        constructor(readonly url: string) {}
      },
      Response,
    );
    const lifecycle = async (type: 'install' | 'activate') => {
      const work: Promise<unknown>[] = [];
      listeners.get(type)!({ waitUntil: (p: Promise<unknown>) => void work.push(p) });
      await Promise.all(work);
    };
    const open = async (path: string): Promise<string> => {
      const work: Promise<unknown>[] = [];
      let answer: Promise<Response> | undefined;
      listeners.get('fetch')!({
        request: { method: 'GET', url: `https://example.com${path}`, mode: 'navigate' },
        respondWith: (p: Promise<Response>) => void (answer = p),
        waitUntil: (p: Promise<unknown>) => void work.push(p),
      });
      const text = await (await answer!).text();
      await Promise.all(work);
      return text;
    };
    /** A script or style the page asks for: not a navigation. */
    const asset = async (path: string): Promise<Response> => {
      let answer: Promise<Response> | undefined;
      listeners.get('fetch')!({
        request: { method: 'GET', url: `https://example.com${path}`, mode: 'no-cors' },
        respondWith: (p: Promise<Response>) => void (answer = p),
        waitUntil: () => undefined,
      });
      return answer === undefined ? shop(path) : await answer;
    };
    const installAndActivate = async () => {
      await lifecycle('install');
      await lifecycle('activate');
      b.active = `https://example.com/service-worker.js?v=${version}${version === 'v1' ? '' : '&takeover=1'}`;
    };
    return { open, asset, installAndActivate, lifecycle, skippedWaiting: () => skippedWaiting };
  }

  const kept = (b: Browser) => [...b.stores.values()].flatMap((store) => [...store.keys()]).filter((url) => !url.endsWith('/offline'));
  const keptOffline = (b: Browser) => [...b.stores.values()].flatMap((store) => [...store.keys()]).filter((url) => url.endsWith('/offline'));

  it.each(['/', '/catalog', '/c/tools', '/p/drill', '/search?q=drill'])('gives nothing of a signed-in person to the next one at %s', async (path) => {
    const b = browser();
    const worker = start(b);
    await worker.installAndActivate();
    b.person = 'Anna';
    expect(await worker.open(path)).toContain('for Anna');
    expect(kept(b)).toEqual([]);

    b.person = null;
    b.online = false;
    expect(await worker.open(path)).not.toContain('Anna');
    b.online = true;
    expect(await worker.open(path)).toContain('for anyone');
    b.online = false;
    expect(await worker.open(path)).toContain('for anyone');
  });

  it('asks the network first, whatever it kept', async () => {
    const b = browser();
    const worker = start(b);
    await worker.installAndActivate();
    expect(await worker.open('/catalog')).toContain('for anyone');
    expect(kept(b)).toEqual(['https://example.com/catalog']);
    b.person = 'Anna';
    expect(await worker.open('/catalog')).toContain('for Anna');
  });

  it('answers a page seen without a session when offline, also after the worker was restarted', async () => {
    const b = browser();
    await start(b).installAndActivate();
    expect(await start(b).open('/p/drill')).toContain('for anyone');
    b.online = false;
    expect(await start(b).open('/p/drill')).toBe('/p/drill for anyone');
    expect(await start(b).open('/p/never-seen')).toContain('/offline');
  });

  it('keeps the same pages behind a language prefix, and no other page (issue #3223)', async () => {
    const b = browser();
    const worker = start(b);
    await worker.installAndActivate();
    const pages = ['/pl', '/en', '/pl/catalog', '/pl/c/tools', '/de-at/p/drill', '/en/search?q=drill'];
    for (const path of [...pages, '/pl/cart', '/faq', '/pl/faq', '/plc/catalog', '/cart']) await worker.open(path);
    expect(kept(b)).toEqual(pages.map((path) => `https://example.com${path}`));
    b.online = false;
    expect(await start(b).open('/pl/catalog')).toBe('/pl/catalog for anyone');
    expect(await start(b).open('/en/catalog')).toContain('/offline');
    expect(await start(b).open('/pl/cart')).toContain('/offline');
  });

  it('answers with the offline page of the language in the address, also for a signed-in visitor', async () => {
    const b = browser({ person: 'Anna', noOfflinePage: new Set(['/zz/offline']) });
    await start(b).installAndActivate();
    for (const path of ['/en/account', '/zz/tools', '/cart']) await start(b).open(path);
    expect(keptOffline(b)).toEqual(['https://example.com/offline', 'https://example.com/en/offline']);
    b.online = false;
    expect(await start(b).open('/en/orders')).toContain('/en/offline');
    for (const path of ['/pl/orders', '/zz/orders', '/orders']) expect(await start(b).open(path), path).toMatch(/^\/offline/);
  });

  it('keeps no offline page of a language while caching is off', async () => {
    const b = browser({ cachingEnabled: false });
    const worker = start(b);
    await worker.installAndActivate();
    await worker.open('/en/catalog');
    expect(keptOffline(b)).toEqual([]);
  });

  it('keeps no page on a closed channel, nor with caching switched off', async () => {
    for (const extra of [{ openChannel: false }, { cachingEnabled: false }]) {
      const b = browser(extra);
      const worker = start(b);
      await worker.installAndActivate();
      await worker.open('/catalog');
      expect(kept(b)).toEqual([]);
    }
  });

  it('drops what an earlier worker kept when it activates, under the same build id too', async () => {
    const b = browser();
    for (const name of ['b2b-html-v1', 'b2b-html-v0', 'b2b-assets-v0', 'b2b-pages-v0']) {
      b.stores.set(name, new Map([['https://example.com/catalog', new Response('/catalog for Anna')]]));
    }
    b.stores.set('theme-fonts', new Map());
    await start(b).installAndActivate();
    expect([...b.stores.keys()].sort()).toEqual(['b2b-pages-v1', 'theme-fonts']);
    b.online = false;
    expect(await start(b).open('/catalog')).not.toContain('Anna');
  });

  describe('from one build to the next (issue #4017)', () => {
    const names = (b: Browser) => [...b.stores.keys()].sort();
    const chunkA = '/_next/static/chunks/a.js';
    const chunkB = '/_next/static/chunks/b.js';

    it('keeps the asset cache of the build before, and drops the ones before that', async () => {
      const b = browser();
      const a = start(b, 'A');
      await a.installAndActivate();
      await a.asset(chunkA);
      const next = start(b, 'B');
      await next.installAndActivate();
      await next.asset(chunkB);
      expect(names(b)).toEqual(['b2b-assets-A', 'b2b-assets-B', 'b2b-pages-B']);
      await start(b, 'C').installAndActivate();
      expect(names(b)).toEqual(['b2b-assets-B', 'b2b-pages-C']);
    });

    it("answers a page of the build before with its chunks once the server has the new build's only", async () => {
      const b = browser();
      const a = start(b, 'A');
      await a.installAndActivate();
      expect(await (await a.asset(chunkA)).text()).toContain('of the server');
      b.assets = new Set(['/_next/static/chunks/c.js']);
      const next = start(b, 'B');
      await next.installAndActivate();
      const kept = await next.asset(chunkA);
      expect(kept.status).toBe(200);
      expect(await kept.text()).toContain(chunkA);
      // One the page never loaded is the server's to answer, as without a worker.
      expect((await next.asset('/_next/static/chunks/never-loaded.js')).status).toBe(404);
    });

    it('fetches the offline page of the new build when it installs', async () => {
      const b = browser();
      b.stores.set('b2b-pages-v1', new Map([['https://example.com/offline', new Response('/offline of the first build')]]));
      b.active = 'https://example.com/service-worker.js?v=v1';
      await start(b, 'B').installAndActivate();
      b.online = false;
      expect(await start(b, 'B').open('/p/never-seen')).toBe('/offline for anyone');
    });

    it('takes over at once from a worker whose pages let it, and waits behind one from before the fix', async () => {
      const b = browser();
      await start(b, 'A').installAndActivate();
      const next = start(b, 'B');
      await next.lifecycle('install');
      expect(next.skippedWaiting()).toBe(1);

      const old = browser({ active: 'https://example.com/service-worker.js?v=v1' });
      const first = start(old, 'B');
      await first.lifecycle('install');
      expect(first.skippedWaiting()).toBe(0);
    });

    it('moves a browser off v1: its pages go, its assets stay for one build', async () => {
      const b = browser({ active: 'https://example.com/service-worker.js?v=v1' });
      b.stores.set('b2b-pages-v1', new Map([['https://example.com/catalog', new Response('/catalog of v1')]]));
      b.stores.set('b2b-assets-v1', new Map([[`https://example.com${chunkA}`, new Response(`${chunkA} kept`)]]));
      await start(b, 'B').installAndActivate();
      expect(names(b)).toEqual(['b2b-assets-v1', 'b2b-pages-B']);
      await start(b, 'C').installAndActivate();
      expect(names(b)).toEqual(['b2b-pages-C']);
    });

    it('still takes over silently after caching was switched off and on', async () => {
      const b = browser();
      await start(b, 'A').installAndActivate();
      b.cachingEnabled = false;
      await start(b, 'A').lifecycle('activate');
      b.cachingEnabled = true;
      const next = start(b, 'B');
      await next.lifecycle('install');
      expect(next.skippedWaiting()).toBe(1);
    });
  });

  it('knows both headers by the name the middleware writes', () => {
    expect(swSource).toContain(`const ANONYMOUS_PAGE_HEADER = '${ANONYMOUS_PAGE_HEADER}';`);
    expect(swSource).toContain(`const ANONYMOUS_PAGE_PREFIX_HEADER = '${ANONYMOUS_PAGE_PREFIX_HEADER}';`);
  });
});
