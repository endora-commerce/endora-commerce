import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { StorefrontCatalogueResponseSchema } from '@endora-commerce/contracts';
import { MESSAGES } from '../../lib/i18n/messages';

/**
 * Spec 206 WP-8 (T081, `contracts/http-api.md` § Storefront app) — `GET /api/i18n/catalogue`
 * hands the backend the storefront's shipped catalogue, so the operator's editor lists the keys
 * this deployment actually has (theme namespaces included) and checks an override against the
 * text it replaces. The data is public: it already ships in the client bundle.
 */

const { GET } = await import('../../app/api/i18n/catalogue/route');

function request(headers: Record<string, string> = {}): Request {
  return new Request('http://storefront.test/api/i18n/catalogue', { headers });
}

describe('GET /api/i18n/catalogue', () => {
  it('answers every shipped locale in the contract’s shape', async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    const body = StorefrontCatalogueResponseSchema.parse(await response.json());
    expect(Object.keys(body.locales).sort()).toEqual(Object.keys(MESSAGES).sort());
    expect(body.locales['en-US']).toEqual(MESSAGES['en-US']);
    expect(body.locales['pl-PL']).toEqual(MESSAGES['pl-PL']);
  });

  it('carries a content hash as its ETag', async () => {
    const response = await GET(request());
    const body = StorefrontCatalogueResponseSchema.parse(await response.json());

    expect(body.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(response.headers.get('etag')).toBe(`"${body.hash}"`);
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
  });

  it('hashes the content, not its key order', async () => {
    const canonical = (value: unknown): unknown =>
      value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value as Record<string, unknown>)
              .sort()
              .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
          )
        : value;
    const expected = createHash('sha256').update(JSON.stringify(canonical(MESSAGES))).digest('hex');

    const body = StorefrontCatalogueResponseSchema.parse(await (await GET(request())).json());

    expect(body.hash).toBe(expected);
  });

  it('answers 304 with no body to a matching If-None-Match', async () => {
    const first = await GET(request());
    const etag = first.headers.get('etag')!;

    for (const presented of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
      const response = await GET(request({ 'if-none-match': presented }));
      expect(response.status, presented).toBe(304);
      expect(await response.text()).toBe('');
      expect(response.headers.get('etag')).toBe(etag);
    }
  });

  it('answers the catalogue to a stale If-None-Match', async () => {
    const response = await GET(request({ 'if-none-match': '"0000"' }));
    expect(response.status).toBe(200);
    StorefrontCatalogueResponseSchema.parse(await response.json());
  });
});
