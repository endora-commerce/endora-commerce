import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';

/** The storefront address the helpers below configure: no channel advertises a sitemap at a fallback. */
export const SITEMAP_ORIGIN = 'http://test.local';

/** Run with `STOREFRONT_BASE_URL` set, whatever `backend/.env` says, and put it back. */
export async function withSitemapOrigin<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env['STOREFRONT_BASE_URL'];
  process.env['STOREFRONT_BASE_URL'] = SITEMAP_ORIGIN;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env['STOREFRONT_BASE_URL'];
    else process.env['STOREFRONT_BASE_URL'] = before;
  }
}

/**
 * What a crawler reads of a channel's sitemap: every file its index names, one after the other;
 * empty when the channel lists nothing. The harness has no queue and pins `staleAfterMs: 0`, so each
 * read refreshes the sitemap in place; `rebuild` asks for a new generation first.
 */
export async function readSitemap(app: FastifyInstance, channelCode: string, options: { rebuild?: boolean } = {}): Promise<string> {
  const headers = { 'x-sales-channel': channelCode };
  return withSitemapOrigin(async () => {
    if (options.rebuild === true) {
      const rebuilt = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/seo/sitemap/${channelCode}/regenerate`,
        cookies: { b2b_session: 'stub-admin-session' },
        headers,
      });
      expect(rebuilt.statusCode, rebuilt.body).toBe(200);
    }
    const index = await app.inject({ method: 'GET', url: '/api/v1/catalog/sitemap.xml', headers });
    if (index.statusCode === 404) return '';
    expect(index.statusCode, index.body).toBe(200);
    const files: string[] = [];
    for (const [, name] of index.body.matchAll(/<loc>http:\/\/test\.local\/([^<]+)<\/loc>/g)) {
      const file = await app.inject({ method: 'GET', url: `/api/v1/storefront/seo/sitemap/files/${name}`, headers });
      expect(file.statusCode, name).toBe(200);
      files.push(file.body);
    }
    return files.join('\n');
  });
}

/** The listed addresses, without the origin. */
export function sitemapPaths(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, loc]) => loc!.replace(SITEMAP_ORIGIN, '')).filter((path) => !path.startsWith('http'));
}
