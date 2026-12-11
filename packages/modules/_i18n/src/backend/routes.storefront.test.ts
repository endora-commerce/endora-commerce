import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerStorefrontDeliveryRoutes, STOREFRONT_OVERRIDES_PATH } from './routes.storefront.js';

/**
 * Spec 206 WP-7 — the delivery route's cache headers (review of #2449).
 *
 * The answer is public and shared-cacheable for a storefront or anonymous
 * reader. A bound API key resolves the channel from its own binding, which a
 * shared cache cannot see in the URL or `X-Sales-Channel`, so that answer is
 * `private` and varies on `Authorization` as well.
 */

async function buildApp(actor: unknown): Promise<FastifyInstance> {
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    (request as unknown as { actor: unknown }).actor = actor;
  });
  await registerStorefrontDeliveryRoutes(app, {
    delta: async () => ({ revision: 3, entries: { 'cart.add': 'Do koszyka' }, etag: '"sf-abc"' }),
  });
  await app.ready();
  return app;
}

describe('GET /api/v1/i18n/storefront-overrides — cache headers', () => {
  it('is public and varies on the channel signals for an anonymous reader', async () => {
    const app = await buildApp({ kind: 'anonymous' });
    const res = await app.inject({ method: 'GET', url: `${STOREFRONT_OVERRIDES_PATH}?language=pl` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(String(res.headers['vary'])).not.toContain('Authorization');
    await app.close();
  });

  it('is private and varies on Authorization when a bound API key resolves the channel', async () => {
    const app = await buildApp({ kind: 'api_key', apiKeyId: 'k1', salesChannelId: '00000000-0000-4000-8000-000000000001' });
    const res = await app.inject({ method: 'GET', url: `${STOREFRONT_OVERRIDES_PATH}?language=pl` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, max-age=60');
    expect(String(res.headers['vary'])).toContain('Authorization');
    await app.close();
  });

  it('stays public for an unbound API key, which resolves the channel like any reader', async () => {
    const app = await buildApp({ kind: 'api_key', apiKeyId: 'k2', salesChannelId: null });
    const res = await app.inject({ method: 'GET', url: `${STOREFRONT_OVERRIDES_PATH}?language=pl` });
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    await app.close();
  });
});
