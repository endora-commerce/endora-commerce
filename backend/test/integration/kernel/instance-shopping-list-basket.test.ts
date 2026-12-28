import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, composeApp } from '@endora-commerce/platform/composition';
import { MODULES } from '../../../src/composition.generated.js';
import { closeOrm, initOrm } from '../../../src/db/index.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';
import { setupBackendServer, teardownBackendServer } from '../../helpers/test-server.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * A basket line saved to a shopping list, and a list taken into the basket, on the composition a generated
 * instance runs (issue #3111).
 *
 * `endora new instance` contributes nothing to `composeApp`, and only this repository's `src/composition.ts`
 * joined the two modules, so both answered 503 there with shopping lists switched on.
 */
const SECRET = 'instance-shopping-list-basket-secret';
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const originalEnv = { BACKEND_ROLE: process.env['BACKEND_ROLE'], SESSION_COOKIE_SECRET: process.env['SESSION_COOKIE_SECRET'] };

describe('shopping lists and the basket on an instance', () => {
  let app: FastifyInstance | undefined;
  let composition: Awaited<ReturnType<typeof composeApp>> | undefined;

  beforeAll(async () => {
    await teardownBackendServer(await setupBackendServer());
    process.env['BACKEND_ROLE'] = 'api';
    process.env['SESSION_COOKIE_SECRET'] = SECRET;
    composition = await composeApp({
      deploymentRoot: deploymentRoot(),
      composition: { modules: MODULES, manifests: REGISTERED_MANIFESTS, orm: { open: initOrm, close: closeOrm } },
    });
    app = await buildServer({
      sessionCookieSecret: SECRET,
      openApi: { title: 'instance', version: '0.0.0', serverUrl: 'http://localhost:3001' },
      modules: composition.modules,
      errorEnvelope: composition.errorEnvelope,
      apiInterceptors: composition.apiInterceptors,
    });
  });

  afterAll(async () => {
    registryCache.stopFallbackRefresh();
    await app?.close();
    await composition?.dispose();
    registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id));
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('saves a line to a list and takes the list into the basket, with nothing contributed', async () => {
    const signedIn = await app!.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email: 'stub-customer@example.com', password: STUB_CUSTOMER_PASSWORD },
    });
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    const cookies = { b2b_session: signedIn.cookies.find((cookie) => cookie.name === 'b2b_session')!.value };
    const call = async (method: 'GET' | 'POST', url: string, status: number, payload?: object) => {
      const res = await app!.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(status);
      return status === 204 ? null : res.json().data;
    };
    const quantityInBasket = (basket: { items: { productId: string; quantity: number }[] }) =>
      basket.items.find((item) => item.productId === PRODUCT)?.quantity;

    const list = await call('POST', '/api/v1/shopping-lists', 201, { name: 'Instance fixture' });
    const basket = await call('POST', '/api/v1/cart/items', 200, { productId: PRODUCT, quantity: 2 });
    const before = quantityInBasket(basket)!;
    const line = basket.items.find((item: { productId: string }) => item.productId === PRODUCT);

    await call('POST', `/api/v1/cart/items/${line.id}/save-to-shopping-list`, 204, { shoppingListId: list.id });
    const saved = await call('GET', `/api/v1/shopping-lists/${list.id}`, 200);
    expect(saved.items).toEqual([expect.objectContaining({ productId: PRODUCT, quantity: before })]);

    const appended = await call('POST', `/api/v1/cart/from-shopping-list/${list.id}`, 200);
    expect(appended).toMatchObject({ appendedLineCount: 1, droppedLines: [] });
    expect(quantityInBasket(await call('GET', '/api/v1/cart', 200))).toBe(before * 2);
  });
});
