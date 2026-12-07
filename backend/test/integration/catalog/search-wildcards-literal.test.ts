import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createMinimumProduct, minimumFixtureRun, type MinimumProductFixture } from '../../helpers/order-minimum-fixture.js';

/**
 * A search text is matched as typed: `%` and `_` are characters, not wildcards, in the
 * storefront catalogue listing, the buyer type-ahead and the admin product list.
 */

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const CHANNEL = { 'x-sales-channel': 'pl_retail' };

describe('search text — % and _ matched literally [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  const made: Record<'percent' | 'percentLookalike' | 'underscore' | 'underscoreLookalike', MinimumProductFixture> =
    {} as never;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    const create = (sku: string, name: string) =>
      createMinimumProduct(em, { sku, nameEn: name, namePl: name, channelIds: [channelId] });
    made.percent = await create(`WLD-${RUN}-50%OFF`, `Wild ${RUN} 50%off`);
    made.percentLookalike = await create(`WLD-${RUN}-500OFF`, `Wild ${RUN} 500off`);
    made.underscore = await create(`WLD-${RUN}-A_B`, `Wild ${RUN} a_b`);
    made.underscoreLookalike = await create(`WLD-${RUN}-AXB`, `Wild ${RUN} axb`);
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  const cases = [
    { label: 'an SKU with %', text: () => `${RUN}-50%OFF`, expected: 'percent' as const },
    { label: 'a name with %', text: () => `${RUN} 50%off`, expected: 'percent' as const },
    { label: 'an SKU with _', text: () => `${RUN}-A_B`, expected: 'underscore' as const },
    { label: 'a name with _', text: () => `${RUN} a_b`, expected: 'underscore' as const },
  ];

  it.each(cases)('the storefront listing finds only the product named by $label', async ({ text, expected }) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?q=${encodeURIComponent(text())}&limit=50`,
      headers: CHANNEL,
    });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (res.json() as { data: Array<{ id: string }> }).data.map((p) => p.id);
    expect(ids).toEqual([made[expected].id]);
  });

  it.each(cases)('the buyer type-ahead finds only the product named by $label', async ({ text, expected }) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/quick-order/search?q=${encodeURIComponent(text())}&limit=10`,
      headers: CHANNEL,
      cookies: BUYER,
    });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (res.json() as { data: Array<{ productId: string }> }).data.map((p) => p.productId);
    expect(ids).toEqual([made[expected].id]);
  });

  it.each(cases)('the admin product list finds only the product named by $label', async ({ text, expected }) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/catalog/products?q=${encodeURIComponent(text())}&pageSize=50`,
      cookies: ADMIN,
    });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (res.json() as { data: Array<{ id: string }> }).data.map((p) => p.id);
    expect(ids).toEqual([made[expected].id]);
  });
});
