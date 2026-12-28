import { describe, expect, it } from 'vitest';
import { renderSitemapIndex } from '@endora-commerce/contracts/seo-sitemap';

import {
  SITEMAP_PAGES_FILE,
  SitemapFileCache,
  sitemapFileResponse,
  sitemapIndexResponse,
  type SitemapProxyDeps,
} from '../../lib/seo/sitemap-proxy';

/**
 * SC-006 (`specs/217-sitemap-index/` T058; spec 213 T059): the URLs a crawler reaches from the
 * storefront's `/sitemap.xml`, without its own pages file, are the URLs it reaches from the
 * backend's `GET /api/v1/catalog/sitemap.xml`. The storefront adds its fixed pages and nothing
 * else, and loses nothing on the way through.
 */

const ORIGIN = 'https://shop.example.pl';
const API = 'http://api.test';

function urlset(entries: readonly { loc: string; alternates?: Record<string, string> }[]): string {
  const rows = entries.map(({ loc, alternates = {} }) =>
    [
      '<url>',
      `<loc>${loc}</loc>`,
      ...Object.entries(alternates).map(
        ([language, href]) => `<xhtml:link rel="alternate" hreflang="${language}" href="${href}"/>`,
      ),
      '</url>',
    ].join(''),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...rows,
    '</urlset>',
    '',
  ].join('\n');
}

/** The backend's files for one two-language channel: what both indexes name. */
const FILES: Record<string, string> = {
  'sitemap-products-1.xml': urlset([
    {
      loc: `${ORIGIN}/p/wiertarka`,
      alternates: { 'pl-PL': `${ORIGIN}/p/wiertarka`, 'en-US': `${ORIGIN}/en/p/drill`, 'x-default': `${ORIGIN}/p/wiertarka` },
    },
    {
      loc: `${ORIGIN}/en/p/drill`,
      alternates: { 'pl-PL': `${ORIGIN}/p/wiertarka`, 'en-US': `${ORIGIN}/en/p/drill`, 'x-default': `${ORIGIN}/p/wiertarka` },
    },
  ]),
  'sitemap-products-2.xml': urlset([{ loc: `${ORIGIN}/p/klucz` }]),
  'sitemap-categories-1.xml': urlset([{ loc: `${ORIGIN}/c/narzedzia` }]),
  'sitemap-cms-1.xml': urlset([{ loc: `${ORIGIN}/o-nas` }]),
  'sitemap-blog-1.xml': urlset([{ loc: `${ORIGIN}/blog/wpis` }]),
};
const PAGES = urlset([{ loc: `${ORIGIN}/` }, { loc: `${ORIGIN}/catalog` }, { loc: `${ORIGIN}/kontakt` }]);

const MANIFEST_FILES = Object.keys(FILES).map((name) => {
  const [, type, part] = /^sitemap-([a-z0-9]+)-(\d+)\.xml$/u.exec(name)!;
  return { name, type, part: Number(part), url: `${ORIGIN}/${name}`, lastModified: '2026-12-17T10:02:11.000Z', urlCount: 1 };
});

function backend(url: URL): Response {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const xml = (body: string) =>
    new Response(body, { headers: { 'content-type': 'application/xml; charset=utf-8', etag: `"${body.length}"` } });
  if (url.pathname === '/api/v1/storefront/seo/sitemap') {
    return json({
      data: { state: 'ready', hostCheck: 'ok', pagesUrlCount: 3, origin: ORIGIN, indexUrl: `${ORIGIN}/sitemap.xml`, files: MANIFEST_FILES },
    });
  }
  if (url.pathname === '/api/v1/storefront/seo/sitemap/pages') return xml(PAGES);
  // The legacy address answers an index of the same files (`contracts/storefront-sitemap-api.md` §3).
  if (url.pathname === '/api/v1/catalog/sitemap.xml') {
    return xml(renderSitemapIndex(MANIFEST_FILES.map((f) => ({ url: f.url, lastModified: f.lastModified }))));
  }
  const name = /^\/api\/v1\/storefront\/seo\/sitemap\/files\/(.+)$/u.exec(url.pathname)?.[1];
  if (name !== undefined && FILES[name] !== undefined) return xml(FILES[name]);
  return new Response('{"error":{"code":"NOT_FOUND"}}', { status: 404 });
}

const deps: SitemapProxyDeps = {
  fetch: async (input: string) => backend(new URL(input)),
  baseUrl: () => API,
  now: () => 0,
  log: () => undefined,
  cache: new SitemapFileCache(),
};

const locs = (xml: string): string[] => [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((m) => m[1]!);
const reached = (xml: string): string[] => [
  ...locs(xml),
  ...[...xml.matchAll(/<xhtml:link [^>]*href="([^"]+)"/gu)].map((m) => m[1]!),
];

async function storefrontUrls(): Promise<{ files: string[]; urls: Set<string> }> {
  const index = await (await sitemapIndexResponse(new Request(`${ORIGIN}/sitemap.xml`), deps)).text();
  const files = locs(index).filter((loc) => loc !== `${ORIGIN}/${SITEMAP_PAGES_FILE}`);
  const urls = new Set<string>();
  for (const loc of files) {
    const name = new URL(loc).pathname.slice(1);
    const response = await sitemapFileResponse(new Request(loc), name, deps);
    expect(response.status, loc).toBe(200);
    for (const url of reached(await response.text())) urls.add(url);
  }
  return { files, urls };
}

async function backendUrls(): Promise<{ files: string[]; urls: Set<string> }> {
  const index = await backend(new URL(`${API}/api/v1/catalog/sitemap.xml`)).text();
  const files = locs(index);
  const urls = new Set<string>();
  for (const loc of files) {
    const name = new URL(loc).pathname.slice(1);
    for (const url of reached(await backend(new URL(`${API}/api/v1/storefront/seo/sitemap/files/${name}`)).text())) urls.add(url);
  }
  return { files, urls };
}

describe('sitemap parity — storefront index and the backend index (SC-006)', () => {
  it('names the same files, the storefront adding only its pages file', async () => {
    const index = await (await sitemapIndexResponse(new Request(`${ORIGIN}/sitemap.xml`), deps)).text();
    expect(locs(index)[0]).toBe(`${ORIGIN}/${SITEMAP_PAGES_FILE}`);
    expect((await storefrontUrls()).files).toEqual((await backendUrls()).files);
  });

  it('reaches the same URLs and alternates through the storefront as from the backend', async () => {
    const storefront = await storefrontUrls();
    const fromBackend = await backendUrls();
    expect(fromBackend.urls.size).toBeGreaterThan(5);
    expect([...storefront.urls].sort()).toEqual([...fromBackend.urls].sort());
  });
});
