import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderSitemapIndex } from '@endora-commerce/contracts/seo-sitemap';

import {
  SITEMAP_MANIFEST_PATH,
  sitemapIndexResponse,
  type SitemapProxyDeps,
} from '../../lib/seo/sitemap-proxy';
import { SITEMAP_STATIC_ROUTES } from '../../lib/seo/sitemap-routes';

/**
 * `/sitemap.xml` (`specs/217-sitemap-index/` T052; `contracts/storefront-sitemap-api.md` §5): an
 * index of the storefront's pages file and the backend's files, built from the backend's manifest.
 * The storefront compares no host itself: it sends the request's host and reads `hostCheck`.
 */

const ORIGIN = 'https://shop.example.pl';

interface ManifestFile {
  name: string;
  type: string;
  part: number;
  url: string;
  lastModified: string;
  urlCount: number;
}

function file(type: string, part: number, lastModified = '2026-12-17T10:02:11.000Z'): ManifestFile {
  const name = `sitemap-${type}-${part}.xml`;
  return { name, type, part, url: `${ORIGIN}/${name}`, lastModified, urlCount: 10 };
}

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      state: 'ready',
      hostCheck: 'ok',
      pagesUrlCount: 3,
      origin: ORIGIN,
      indexUrl: `${ORIGIN}/sitemap.xml`,
      files: [file('categories', 1), file('products', 1), file('products', 2)],
      ...overrides,
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function harness(answer: () => Promise<Response> | Response) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const deps: SitemapProxyDeps = {
    fetch: vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({ url: input, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return answer();
    }),
    baseUrl: () => 'http://api.test',
    now: () => 0,
    log: (event, fields) => logs.push({ event, fields }),
  };
  return { deps, calls, logs };
}

function request(headers: Record<string, string> = {}, url = 'https://shop.example.pl/sitemap.xml'): Request {
  return new Request(url, { headers });
}

describe('/sitemap.xml — a channel with a sitemap', () => {
  it('is an index of sitemap-pages.xml first, then the backend files, on the manifest’s origin', async () => {
    const { deps } = harness(() => json(manifest()));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    // One address, one document per sales channel: a cache has to keep them apart.
    expect(response.headers.get('vary')).toBe('X-Sales-Channel');
    const body = await response.text();
    expect(body).toBe(
      renderSitemapIndex([
        { url: `${ORIGIN}/sitemap-pages.xml` },
        ...manifest().data.files.map((f) => ({ url: f.url, lastModified: f.lastModified })),
      ]),
    );
    expect(body.indexOf('sitemap-pages.xml')).toBeLessThan(body.indexOf('sitemap-categories-1.xml'));
  });

  it('omits the pages file when the backend would render none of the fixed pages', async () => {
    const { deps } = harness(() => json(manifest({ pagesUrlCount: 0 })));
    const body = await (await sitemapIndexResponse(request(), deps)).text();
    expect(body).not.toContain('sitemap-pages.xml');
    expect(body).toContain('sitemap-products-2.xml');
  });

  it('names only the pages file when the backend lists no file of its own', async () => {
    const { deps } = harness(() => json(manifest({ files: [] })));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(renderSitemapIndex([{ url: `${ORIGIN}/sitemap-pages.xml` }]));
  });

  it('answers 404 — never an empty index — when that leaves no file at all', async () => {
    const { deps } = harness(() => json(manifest({ files: [], pagesUrlCount: 0 })));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('<sitemapindex');
  });
});

describe('/sitemap.xml — what it asks the backend', () => {
  it('asks the manifest once, with the fixed pages, the channel, the request host and identity encoding', async () => {
    const { deps, calls } = harness(() => json(manifest()));
    await sitemapIndexResponse(request({ 'x-sales-channel': 'retail' }), deps);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe(`http://api.test${SITEMAP_MANIFEST_PATH}`);
    expect(url.searchParams.getAll('path')).toEqual([...SITEMAP_STATIC_ROUTES]);
    expect(url.searchParams.getAll('path')).not.toContain('/search');
    expect(calls[0]!.headers['x-sales-channel']).toBe('retail');
    expect(calls[0]!.headers['x-sitemap-request-host']).toBe('shop.example.pl');
    expect(calls[0]!.headers['accept-encoding']).toBe('identity');
  });

  it('sends the host with its port, and no channel header when the request names none', async () => {
    const { deps, calls } = harness(() => json(manifest()));
    await sitemapIndexResponse(request({}, 'http://localhost:3000/sitemap.xml'), deps);
    expect(calls[0]!.headers['x-sitemap-request-host']).toBe('localhost:3000');
    expect(calls[0]!.headers['x-sales-channel']).toBeUndefined();
  });

  // Measured on the standalone server: the URL a route handler sees carries the address it binds
  // (`0.0.0.0:3317`), not the host the client asked for, so the host comes from the headers.
  it('sends the Host the client asked for, not the address the server binds', async () => {
    const { deps, calls } = harness(() => json(manifest()));
    await sitemapIndexResponse(request({ host: 'shop.example.pl' }, 'http://0.0.0.0:3317/sitemap.xml'), deps);
    expect(calls[0]!.headers['x-sitemap-request-host']).toBe('shop.example.pl');
  });

  it('prefers the first host a proxy forwarded over the Host it sent', async () => {
    const { deps, calls } = harness(() => json(manifest()));
    await sitemapIndexResponse(
      request({ host: 'storefront.internal:3000', 'x-forwarded-host': 'shop.example.pl, edge.example.net' }, 'http://0.0.0.0:3000/sitemap.xml'),
      deps,
    );
    expect(calls[0]!.headers['x-sitemap-request-host']).toBe('shop.example.pl');
  });
});

describe('/sitemap.xml — a channel that advertises none, or cannot be asked', () => {
  it.each(['closed', 'noindex', 'origin_unconfigured', 'some_future_reason'])(
    '`none` (%s) answers 404 for five minutes, never an empty index',
    async (reason) => {
      const { deps } = harness(() => json(manifest({ state: 'none', reason, files: [], pagesUrlCount: 0 })));
      const response = await sitemapIndexResponse(request(), deps);
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('public, max-age=300');
      expect(response.headers.get('vary')).toBe('X-Sales-Channel');
      expect(await response.text()).not.toContain('<sitemapindex');
    },
  );

  it('an unknown state is read as “no sitemap advertised” (D-302)', async () => {
    const { deps } = harness(() => json(manifest({ state: 'archived' })));
    expect((await sitemapIndexResponse(request(), deps)).status).toBe(404);
  });

  it('`pending` answers 503 with Retry-After: 120', async () => {
    const { deps } = harness(() => json(manifest({ state: 'pending', files: [] })));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('120');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('`seo` switched off (MODULE_DISABLED) answers 404', async () => {
    const { deps } = harness(() => json({ error: { code: 'MODULE_DISABLED', message: 'off' } }, 503));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('an unreachable backend answers 503 with Retry-After: 300', async () => {
    const { deps } = harness(() => Promise.reject(new TypeError('fetch failed')));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('300');
  });

  it.each([500, 502])('a backend that answers %i is unreachable too', async (status) => {
    const { deps } = harness(() => json({ error: { code: 'INTERNAL' } }, status));
    const response = await sitemapIndexResponse(request(), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('300');
  });

  it('a body that is not a manifest is unreachable, not an index', async () => {
    const { deps } = harness(() => json({ data: { state: 'ready' } }));
    expect((await sitemapIndexResponse(request(), deps)).status).toBe(503);
  });
});

describe('/sitemap.xml — the origin check (review S2, owner ruling OQ-11)', () => {
  it('a mismatch answers 503 Retry-After: 300 and logs sitemapOriginMismatch once with both hosts', async () => {
    const { deps, logs } = harness(() => json(manifest({ hostCheck: 'mismatch' })));
    const response = await sitemapIndexResponse(request({}, 'https://other.example.com/sitemap.xml'), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('300');
    expect(logs).toEqual([
      {
        event: 'sitemapOriginMismatch',
        fields: expect.objectContaining({ requestHost: 'other.example.com', originHost: 'shop.example.pl' }),
      },
    ]);
  });

  it('an unknown host check is read as a mismatch (D-302); `unchecked` is served', async () => {
    const unknown = harness(() => json(manifest({ hostCheck: 'maybe' })));
    expect((await sitemapIndexResponse(request(), unknown.deps)).status).toBe(503);
    const unchecked = harness(() => json(manifest({ hostCheck: 'unchecked' })));
    expect((await sitemapIndexResponse(request(), unchecked.deps)).status).toBe(200);
  });
});

describe('app/sitemap.xml/route.ts', () => {
  const app = resolve(import.meta.dirname, '../../app');

  it('serves /sitemap.xml per request through the proxy', () => {
    const source = readFileSync(resolve(app, 'sitemap.xml/route.ts'), 'utf8');
    expect(source).toContain("export const dynamic = 'force-dynamic'");
    expect(source).toContain('sitemapIndexResponse(');
  });

  it('has no app/sitemap.ts beside it, which Next would serve instead', () => {
    expect(() => readFileSync(resolve(app, 'sitemap.ts'), 'utf8')).toThrow();
  });
});
