import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import { createCatalogRequestVisibility, installHiddenProductGuard, productParamOf } from './hidden-product-guard.js';
import type { CatalogAdminProductVisibility } from './services/admin-product-visibility.js';

/**
 * Spec 202 FR-088 — the guard is default-closed: every catalog admin route that names a product
 * by id declares how the guard answers it (`'in-handler'`, or the deleted rows its handler reads),
 * and a route without a declaration refuses to mount. Asked without visibility wiring too: the
 * declaration is code, not configuration.
 */
function appWith(route: { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; url: string }) {
  const app = Fastify();
  const emFactory = () => ({}) as EntityManager;
  installHiddenProductGuard(app, {
    visibility: undefined,
    requestVisibility: createCatalogRequestVisibility({ visibility: undefined, resolveAdminUserId: undefined, emFactory }),
    emFactory,
  });
  app.route({ ...route, handler: async () => ({}) });
  return app;
}

describe('hidden-product guard — every by-id route is declared (spec 202, FR-088)', () => {
  it('a by-id catalog route with no declaration refuses to mount', () => {
    expect(() => appWith({ method: 'POST', url: '/api/v1/admin/catalog/products/:id/not-declared' })).toThrow(
      /POST \/api\/v1\/admin\/catalog\/products\/:id\/not-declared .* not on BY_ID_ROUTES.*LIVE.*ANY.*'in-handler'/,
    );
  });

  it('a route under /products/: whose parameter is not :id or :productId refuses to mount', () => {
    expect(() => appWith({ method: 'GET', url: '/api/v1/admin/catalog/products/:sku/detail' })).toThrow(/":sku".*":id" or ":productId"/);
  });

  it('productParamOf names the product parameter of a by-id route and nothing else', () => {
    expect(productParamOf('/api/v1/admin/catalog/products/:id')).toBe('id');
    expect(productParamOf('/api/v1/admin/catalog/products/:productId/variants/:variantId')).toBe('productId');
    expect(productParamOf('/api/v1/admin/catalog/products/:sku')).toBe('sku');
    expect(productParamOf('/api/v1/admin/catalog/products/list-views/:id')).toBeNull();
    expect(productParamOf('/api/v1/admin/catalog/products')).toBeNull();
    expect(productParamOf('/api/v1/admin/catalog/attributes/:idOrKey')).toBeNull();
  });

  it('a declared by-id route mounts, and a route that names no product is not asked', async () => {
    for (const url of ['/api/v1/admin/catalog/products/:id', '/api/v1/admin/catalog/attributes/:idOrKey']) {
      const app = appWith({ method: 'GET', url });
      await expect(app.ready()).resolves.toBeDefined();
      await app.close();
    }
  });
});

describe('request visibility — a narrowing caller is never widened (spec 202, TM-3)', () => {
  it('visibility wired without the caller\'s identity refuses to resolve a scope', async () => {
    const visibility = { scopeFor: async () => ({ kind: 'system' }) } as unknown as CatalogAdminProductVisibility;
    const rv = createCatalogRequestVisibility({ visibility, resolveAdminUserId: undefined, emFactory: () => ({}) as EntityManager });
    await expect(rv.scopeOf({} as FastifyRequest)).rejects.toThrow(/resolveAdminUserId/);
  });
});
