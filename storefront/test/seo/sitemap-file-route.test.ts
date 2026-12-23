import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  SITEMAP_FILE_PATH,
  SITEMAP_PAGES_PATH,
  SitemapFileCache,
  sitemapFileResponse,
  type SitemapProxyDeps,
} from '../../lib/seo/sitemap-proxy';
import { SITEMAP_STATIC_ROUTES } from '../../lib/seo/sitemap-routes';

/**
 * `/sitemap-<type>-<n>.xml` and `/sitemap-pages.xml` (`specs/217-sitemap-index/` T053;
 * `contracts/storefront-sitemap-api.md` §5): streamed from the backend, revalidated by `ETag`, after
 * the same manifest question and origin rule as the index. The storefront renders no urlset.
 */

const ORIGIN = 'https://shop.example.pl';
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset></urlset>\n';

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      state: 'ready',
      hostCheck: 'ok',
      pagesUrlCount: 0,
      origin: ORIGIN,
      indexUrl: `${ORIGIN}/sitemap.xml`,
      files: [],
      ...overrides,
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function xml(body: string, etag: string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      etag,
      'last-modified': 'Thu, 17 Dec 2026 10:02:11 GMT',
      'cache-control': 'public, no-cache',
      ...extra,
    },
  });
}

type Answer = (url: URL, headers: Headers) => Promise<Response> | Response;

function harness(answerFile: Answer, options: { manifest?: () => Response; cache?: SitemapFileCache } = {}) {
  const calls: { url: URL; headers: Headers }[] = [];
  const logs: string[] = [];
  const deps: SitemapProxyDeps = {
    fetch: vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, headers });
      if (url.pathname.endsWith('/storefront/seo/sitemap')) return options.manifest?.() ?? json(manifest());
      return answerFile(url, headers);
    }),
    baseUrl: () => 'http://api.test',
    now: () => 0,
    log: (event) => logs.push(event),
    cache: options.cache ?? new SitemapFileCache(),
  };
  const fileCalls = () => calls.filter((call) => !call.url.pathname.endsWith('/storefront/seo/sitemap'));
  return { deps, calls, fileCalls, logs };
}

function request(name: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/${name}`, { headers });
}

describe('sitemap-pages.xml', () => {
  it('streams the backend’s pages route asked with exactly the fixed pages — no /search', async () => {
    const { deps, fileCalls } = harness(() => xml(XML, '"p1"'));
    const response = await sitemapFileResponse(request('sitemap-pages.xml'), 'sitemap-pages.xml', deps);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(XML);
    const [call] = fileCalls();
    expect(call!.url.pathname).toBe(SITEMAP_PAGES_PATH);
    expect(call!.url.searchParams.getAll('path')).toEqual([...SITEMAP_STATIC_ROUTES]);
    expect(call!.url.searchParams.getAll('path')).not.toContain('/search');
    expect(response.headers.get('etag')).toBe('"p1"');
  });
});

describe('a backend file', () => {
  it('streams the body and forwards ETag, Last-Modified and Cache-Control: public, no-cache', async () => {
    const { deps, fileCalls } = harness(() => xml(XML, '"abc"'));
    const response = await sitemapFileResponse(request('sitemap-products-3.xml'), 'sitemap-products-3.xml', deps);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(response.headers.get('etag')).toBe('"abc"');
    expect(response.headers.get('last-modified')).toBe('Thu, 17 Dec 2026 10:02:11 GMT');
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(response.headers.get('vary')).toBe('X-Sales-Channel');
    expect(await response.text()).toBe(XML);
    expect(fileCalls()[0]!.url.pathname).toBe(`${SITEMAP_FILE_PATH}/sitemap-products-3.xml`);
  });

  it('asks the backend for identity and never forwards its Content-Encoding (N14)', async () => {
    const { deps, calls } = harness(() => xml(XML, '"abc"', { 'content-encoding': 'gzip' }));
    const response = await sitemapFileResponse(
      request('sitemap-products-1.xml', { 'x-sales-channel': 'retail' }),
      'sitemap-products-1.xml',
      deps,
    );
    expect(response.headers.get('content-encoding')).toBeNull();
    for (const call of calls) {
      expect(call.headers.get('accept-encoding')).toBe('identity');
      expect(call.headers.get('x-sales-channel')).toBe('retail');
    }
  });

  it('answers 304 when the crawler already holds the current file', async () => {
    const { deps, fileCalls } = harness((_url, headers) =>
      headers.get('if-none-match')?.includes('"abc"')
        ? new Response(null, { status: 304, headers: { etag: '"abc"' } })
        : xml(XML, '"abc"'),
    );
    const response = await sitemapFileResponse(
      request('sitemap-products-1.xml', { 'if-none-match': '"abc"' }),
      'sitemap-products-1.xml',
      deps,
    );
    expect(response.status).toBe(304);
    expect(response.headers.get('vary')).toBe('X-Sales-Channel');
    expect(response.headers.get('etag')).toBe('"abc"');
    expect(await response.text()).toBe('');
    expect(fileCalls()[0]!.headers.get('if-none-match')).toContain('"abc"');
  });

  it('answers 404 for a file the backend does not have (unknown, withheld, retired)', async () => {
    const { deps } = harness(() => json({ error: { code: 'NOT_FOUND' } }, 404));
    expect((await sitemapFileResponse(request('sitemap-blog-1.xml'), 'sitemap-blog-1.xml', deps)).status).toBe(404);
  });

  it.each(['sitemap-Products-1.xml', 'sitemap-products-0.xml', 'sitemap-pro_ducts-1.xml', '..%2Fx.xml', 'robots.txt'])(
    'answers 404 for the invalid name %s without asking the backend',
    async (name) => {
      const { deps } = harness(() => xml(XML, '"x"'));
      expect((await sitemapFileResponse(request(name), name, deps)).status).toBe(404);
      expect(deps.fetch).not.toHaveBeenCalled();
    },
  );
});

describe('a file — the manifest’s answer comes first', () => {
  it('asks the manifest with the request host, and no fixed pages', async () => {
    const { deps, calls } = harness(() => xml(XML, '"abc"'));
    await sitemapFileResponse(request('sitemap-products-1.xml'), 'sitemap-products-1.xml', deps);
    expect(calls[0]!.url.pathname).toBe('/api/v1/storefront/seo/sitemap');
    expect(calls[0]!.headers.get('x-sitemap-request-host')).toBe('shop.example.pl');
    expect(calls[0]!.url.searchParams.getAll('path')).toEqual([]);
  });

  it.each([
    ['an origin mismatch', () => json(manifest({ hostCheck: 'mismatch' })), 503, '300'],
    ['a channel that advertises none', () => json(manifest({ state: 'none', reason: 'noindex' })), 404, null],
    ['a channel never built', () => json(manifest({ state: 'pending' })), 503, '120'],
    ['seo switched off', () => json({ error: { code: 'MODULE_DISABLED' } }, 503), 404, null],
    ['an unreachable backend', () => json({}, 502), 503, '300'],
  ])('%s answers as the index does, without asking for the file', async (_label, answer, status, retryAfter) => {
    const { deps, fileCalls } = harness(() => xml(XML, '"abc"'), { manifest: answer });
    const response = await sitemapFileResponse(request('sitemap-products-1.xml'), 'sitemap-products-1.xml', deps);
    expect(response.status).toBe(status);
    expect(response.headers.get('retry-after')).toBe(retryAfter);
    expect(fileCalls()).toHaveLength(0);
  });

  it('a file switched off between the two questions (MODULE_DISABLED on the file) is 404', async () => {
    const { deps } = harness(() => json({ error: { code: 'MODULE_DISABLED' } }, 503));
    expect((await sitemapFileResponse(request('sitemap-products-1.xml'), 'sitemap-products-1.xml', deps)).status).toBe(404);
  });

  it('a file route that fails answers 503 Retry-After: 300', async () => {
    const { deps } = harness(() => Promise.reject(new TypeError('fetch failed')));
    const response = await sitemapFileResponse(request('sitemap-products-1.xml'), 'sitemap-products-1.xml', deps);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('300');
  });
});

describe('a file — the in-process cache, revalidated by ETag', () => {
  /** A backend holding one version of each file: 304 for its ETag, else the body. */
  function backend(files: Record<string, { etag: string; body: string } | null>): Answer {
    return (url, headers) => {
      const name = url.pathname.split('/').pop()!;
      const current = files[name];
      if (current === null || current === undefined) return json({ error: { code: 'NOT_FOUND' } }, 404);
      const sent = (headers.get('if-none-match') ?? '').split(',').map((tag) => tag.trim());
      if (sent.includes(current.etag)) return new Response(null, { status: 304, headers: { etag: current.etag } });
      return xml(current.body, current.etag);
    };
  }

  async function serve(deps: SitemapProxyDeps, name: string, headers: Record<string, string> = {}) {
    const response = await sitemapFileResponse(request(name, headers), name, deps);
    return { status: response.status, body: await response.text(), etag: response.headers.get('etag') };
  }

  it('revalidates a repeated request and serves the stored body on 304', async () => {
    const files = { 'sitemap-products-1.xml': { etag: '"v1"', body: `${XML}<!-- v1 -->` } };
    const { deps, fileCalls } = harness(backend(files));
    expect(await serve(deps, 'sitemap-products-1.xml')).toEqual({ status: 200, body: files['sitemap-products-1.xml'].body, etag: '"v1"' });
    expect(fileCalls()[0]!.headers.get('if-none-match')).toBeNull();
    expect(await serve(deps, 'sitemap-products-1.xml')).toEqual({ status: 200, body: files['sitemap-products-1.xml'].body, etag: '"v1"' });
    expect(fileCalls()[1]!.headers.get('if-none-match')).toBe('"v1"');
  });

  it('serves the new body when the file changed, and stores it', async () => {
    const files: Record<string, { etag: string; body: string }> = { 'sitemap-products-1.xml': { etag: '"v1"', body: 'one' } };
    const { deps, fileCalls } = harness(backend(files));
    await serve(deps, 'sitemap-products-1.xml');
    files['sitemap-products-1.xml'] = { etag: '"v2"', body: 'two' };
    expect(await serve(deps, 'sitemap-products-1.xml')).toEqual({ status: 200, body: 'two', etag: '"v2"' });
    await serve(deps, 'sitemap-products-1.xml');
    expect(fileCalls()[2]!.headers.get('if-none-match')).toBe('"v2"');
  });

  it('never serves a file the backend now refuses (withheld or gone), and forgets it', async () => {
    const files: Record<string, { etag: string; body: string } | null> = { 'sitemap-blog-1.xml': { etag: '"b1"', body: 'blog' } };
    const { deps, fileCalls } = harness(backend(files));
    await serve(deps, 'sitemap-blog-1.xml');
    files['sitemap-blog-1.xml'] = null;
    expect((await serve(deps, 'sitemap-blog-1.xml')).status).toBe(404);
    files['sitemap-blog-1.xml'] = { etag: '"b1"', body: 'blog' };
    await serve(deps, 'sitemap-blog-1.xml');
    expect(fileCalls()[2]!.headers.get('if-none-match')).toBeNull();
  });

  it('never serves a stored body when the backend fails or the channel advertises none', async () => {
    let failing = false;
    let advertised = true;
    const cache = new SitemapFileCache();
    const { deps } = harness(
      (url, headers) => (failing ? json({}, 500) : backend({ 'sitemap-products-1.xml': { etag: '"v1"', body: 'one' } })(url, headers)),
      { cache, manifest: () => json(manifest(advertised ? {} : { state: 'none', reason: 'closed' })) },
    );
    await serve(deps, 'sitemap-products-1.xml');
    failing = true;
    expect((await serve(deps, 'sitemap-products-1.xml')).status).toBe(503);
    failing = false;
    advertised = false;
    expect((await serve(deps, 'sitemap-products-1.xml')).status).toBe(404);
  });

  it('keeps channels apart: one channel’s stored file is never offered for another', async () => {
    const files = { 'sitemap-products-1.xml': { etag: '"v1"', body: 'one' } };
    const { deps, fileCalls } = harness(backend(files));
    await serve(deps, 'sitemap-products-1.xml', { 'x-sales-channel': 'retail' });
    await serve(deps, 'sitemap-products-1.xml', { 'x-sales-channel': 'wholesale' });
    await serve(deps, 'sitemap-products-1.xml');
    expect(fileCalls().map((call) => call.headers.get('if-none-match'))).toEqual([null, null, null]);
  });

  it('keeps origins apart: a new storefront origin starts afresh', async () => {
    let origin = ORIGIN;
    const files = { 'sitemap-products-1.xml': { etag: '"v1"', body: 'one' } };
    const { deps, fileCalls } = harness(backend(files), { manifest: () => json(manifest({ origin, indexUrl: `${origin}/sitemap.xml` })) });
    await serve(deps, 'sitemap-products-1.xml');
    origin = 'https://sklep.example.pl';
    await serve(deps, 'sitemap-products-1.xml');
    expect(fileCalls().map((call) => call.headers.get('if-none-match'))).toEqual([null, null]);
  });

  it('answers 304 to a crawler holding the stored version, after the backend confirms it', async () => {
    const files = { 'sitemap-products-1.xml': { etag: '"v1"', body: 'one' } };
    const { deps } = harness(backend(files));
    await serve(deps, 'sitemap-products-1.xml');
    expect(await serve(deps, 'sitemap-products-1.xml', { 'if-none-match': '"v1"' })).toEqual({ status: 304, body: '', etag: '"v1"' });
  });
});

describe('SitemapFileCache — bounded by bytes', () => {
  const entry = (bytes: number, etag = '"e"') => ({ etag, lastModified: null, body: new Uint8Array(bytes) });

  it('evicts the least recently used entries to stay under its byte bound', () => {
    const cache = new SitemapFileCache({ maxBytes: 100, maxEntryBytes: 60, maxEntries: 10 });
    cache.set('a', entry(40));
    cache.set('b', entry(40));
    cache.get('a');
    cache.set('c', entry(40));
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.bytes()).toBe(80);
  });

  it('does not store an entry above its per-entry bound, and drops the older version', () => {
    const cache = new SitemapFileCache({ maxBytes: 100, maxEntryBytes: 60, maxEntries: 10 });
    cache.set('a', entry(40));
    cache.set('a', entry(61));
    expect(cache.get('a')).toBeUndefined();
    expect(cache.bytes()).toBe(0);
  });

  it('is bounded by entries too', () => {
    const cache = new SitemapFileCache({ maxBytes: 1_000, maxEntryBytes: 100, maxEntries: 2 });
    cache.set('a', entry(1));
    cache.set('b', entry(1));
    cache.set('c', entry(1));
    expect(cache.size()).toBe(2);
    expect(cache.get('a')).toBeUndefined();
  });

  it('does not store a body larger than its bound while streaming it', async () => {
    const cache = new SitemapFileCache({ maxBytes: 100, maxEntryBytes: 10, maxEntries: 10 });
    const { deps } = harness(() => xml('x'.repeat(50), '"big"'), { cache });
    const response = await sitemapFileResponse(request('sitemap-products-1.xml'), 'sitemap-products-1.xml', deps);
    expect(await response.text()).toBe('x'.repeat(50));
    expect(cache.size()).toBe(0);
  });
});

describe('app/seo-sitemaps/[file]/route.ts', () => {
  it('serves the rewritten names per request through the proxy', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../app/seo-sitemaps/[file]/route.ts'), 'utf8');
    expect(source).toContain("export const dynamic = 'force-dynamic'");
    expect(source).toContain('sitemapFileResponse(');
  });
});

describe('the time limit of a backend call', () => {
  /** A backend whose file takes `bodyMs` to arrive and is cut off when the call is aborted, as `fetch` does. */
  function slowBody(signal: AbortSignal, bodyMs: number): Response {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const timer = setTimeout(() => {
          controller.enqueue(new TextEncoder().encode(XML));
          controller.close();
        }, bodyMs);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          controller.error(signal.reason);
        });
      },
    });
    return new Response(body, { status: 200, headers: { etag: '"a"' } });
  }

  function served(answer: (signal: AbortSignal) => Promise<Response> | Response): Promise<Response> {
    const { deps } = harness(() => xml(XML, '"a"'));
    return sitemapFileResponse(request('sitemap-products-1.xml'), 'sitemap-products-1.xml', {
      ...deps,
      readTimeoutMs: 40,
      fetch: async (input, init) => (input.includes('/files/') ? answer(init!.signal!) : deps.fetch(input, init)),
    });
  }

  it('covers the wait for the answer, not the time a file takes to pass through to a slow client', async () => {
    const response = await served((signal) => slowBody(signal, 150));
    expect(await response.text()).toBe(XML);
  });

  it('answers 503 when the backend does not answer in time', async () => {
    const response = await served((signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    expect(response.status).toBe(503);
  });
});
