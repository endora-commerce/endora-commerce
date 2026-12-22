import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '@endora-commerce/platform/composition';
import type { CategoryKeyResolution } from '@endora-commerce/contracts';
import { registerCatalogUrlKeyPublicRoutes } from '../../../../packages/modules/catalog/src/backend/routes.public.url-keys.js';
import type { UrlKeyResolutionService } from '../../../../packages/modules/catalog/src/backend/services/url-key-resolution.service.js';
import type { CategoryUrlKeyResolutionService } from '../../../../packages/modules/catalog/src/backend/services/category-url-key-resolution.service.js';
import type { CatalogQueryContext } from '../../../../packages/modules/catalog/src/backend/services/catalog-query.service.js';

/**
 * Feature 214 (plan.md § *Release gate*, part 4; `contracts/storefront-api.md` §2) — the category
 * resolve is the named-parameter route `GET /api/v1/catalog/categories/resolve/:key`, not the
 * wildcard it was registered on while issue #2741 kept Fastify's `maxParamLength` at 100.
 *
 * The server is the platform's own `buildServer`, so the router limit under test is the one every
 * deployment runs with (320 UTF-16 code units, `packages/platform/src/http/server.ts`): a key of
 * 160 characters reaches the handler in any script, one code unit past the limit never does.
 * The resolution service is a stub that records the key it was handed — what it answers is the
 * contract suite's (`backend/test/contract/catalog/category-resolve.test.ts`).
 */
const ROUTER_PARAM_LIMIT = 320;
const KEY_MAX = 160;

const ctx = {
  resolvedChannel: { id: '00000000-0000-4000-8000-000000000001', code: 'web', defaultLanguage: 'en-US', languages: ['en-US'] },
  audience: { kind: 'anonymous' },
} as unknown as CatalogQueryContext;

let app: FastifyInstance | undefined;
let received: string[] = [];

async function server(): Promise<FastifyInstance> {
  if (app) return app;
  const categoryResolutionService = {
    async resolve(key: string): Promise<CategoryKeyResolution> {
      received.push(key);
      return { kind: 'redirect', key: 'k', languageCode: 'en-US', path: '/c/k', permanent: true };
    },
  } as unknown as CategoryUrlKeyResolutionService;
  app = await buildServer({
    sessionCookieSecret: 'test-secret-do-not-use-in-production',
    openApi: { title: 'category resolve route test', version: 'test', serverUrl: 'http://localhost' },
    disableRateLimit: true,
    modules: [
      (instance) =>
        registerCatalogUrlKeyPublicRoutes(instance, {
          resolutionService: {} as UrlKeyResolutionService,
          readContext: () => ctx,
          categoryResolutionService,
        }),
    ],
  });
  await app.ready();
  return app;
}

/** The URL `storefront/lib/api/catalog.ts` `resolveCategoryKey` builds: one encoded segment. */
async function resolve(key: string) {
  return (await server()).inject({
    method: 'GET',
    url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(key)}?channel=web&language=en-US`,
  });
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  received = [];
});

describe('214 — GET /api/v1/catalog/categories/resolve/:key', () => {
  it('is registered on the named parameter, not on a wildcard', async () => {
    const instance = await server();
    expect(instance.hasRoute({ method: 'GET', url: '/api/v1/catalog/categories/resolve/:key' })).toBe(true);
    expect(instance.hasRoute({ method: 'GET', url: '/api/v1/catalog/categories/resolve/*' })).toBe(false);
  });

  it.each([
    ['Latin', 'a'],
    ['Cyrillic', 'ж'],
    ['CJK', '漢'],
    ['outside the Basic Multilingual Plane (320 code units)', '𝔞'],
  ])('%s: a key of 160 characters reaches the handler, decoded once', async (_label, char) => {
    const key = char.repeat(KEY_MAX);
    const response = await resolve(key);
    expect(response.statusCode, response.body).toBe(200);
    expect(received).toEqual([key]);
  });

  it('a percent sign in the key is decoded once, and an encoded slash arrives as part of the one segment', async () => {
    expect((await resolve('100%-cotton')).statusCode).toBe(200);
    expect((await resolve('a/b')).statusCode).toBe(200);
    expect(received).toEqual(['100%-cotton', 'a/b']);
  });

  it('a parameter of exactly the router limit reaches the handler; one code unit more is refused before it', async () => {
    expect((await resolve('a'.repeat(ROUTER_PARAM_LIMIT))).statusCode).toBe(200);
    expect(received).toEqual(['a'.repeat(ROUTER_PARAM_LIMIT)]);
    const over = await resolve('a'.repeat(ROUTER_PARAM_LIMIT + 1));
    expect(over.statusCode).toBe(414);
    expect(over.body).toContain('FST_ERR_MAX_PARAM_LENGTH');
    expect(received).toHaveLength(1);
  });

  // As before the switch (the wildcard answered the same): the router refuses the URL, so the route
  // never sees it. The reference storefront always encodes the segment it sends.
  it('a malformed percent escape is refused by the router before the route', async () => {
    const response = await (await server()).inject({ method: 'GET', url: '/api/v1/catalog/categories/resolve/%E0%A4%A' });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('FST_ERR_BAD_URL');
    expect(received).toEqual([]);
  });

  it('an unencoded second segment is no route', async () => {
    const response = await (await server()).inject({ method: 'GET', url: '/api/v1/catalog/categories/resolve/a/b' });
    expect(response.statusCode).toBe(404);
    expect(received).toEqual([]);
  });
});
