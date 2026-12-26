import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import {
  buyerChannelIds,
  createMinimumProduct,
  minimumFixtureRun,
  type MinimumProductFixture,
} from '../../helpers/order-minimum-fixture.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #3410 — the quick-order import matches a SKU regardless of letter case when only one
 * product matches.
 *
 * - An exact match wins.
 * - Without one, a case-insensitive match counts only when it is the only one, and the row
 *   shows the product's real SKU.
 * - Two or more case-insensitive candidates stay `product_not_found`, with
 *   `ambiguousLetterCase: true` saying why.
 *
 * Every other caller of `findBySkus` asks without `matchCase` and stays exact.
 */
describe('issue #3410 — quick-order import and SKU letter case', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun().toUpperCase();
  let single: MinimumProductFixture;
  let pairUpper: MinimumProductFixture;
  let pairLower: MinimumProductFixture;

  interface ImportBody {
    data: {
      recognized: Array<{ line: number; sku: string; productId: string; variantId: string | null }>;
      rejected: Array<{ line: number; raw: string; reason: string; ambiguousLetterCase?: boolean }>;
    };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channels = await buyerChannelIds(em);
    const product = (sku: string) =>
      createMinimumProduct(em, { sku, nameEn: `Letter case ${sku}`, namePl: `Wielkość liter ${sku}`, channelIds: channels });
    single = await product(`QOL-BOLTS-${RUN}`);
    pairLower = await product(`qol-pair-${RUN.toLowerCase()}`);
    // The fixture derives the slug from the lower-cased SKU, which the pair shares.
    await em.getConnection().execute(`update "products" set "slug" = "slug" || '-lc' where "id" = ?`, [pairLower.id]);
    pairUpper = await product(`QOL-PAIR-${RUN}`);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function importAs(url: string, cookie: Record<string, string>, csv: string): Promise<ImportBody['data']> {
    const res = await h.app.inject({ method: 'POST', url, cookies: cookie, payload: { csv } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as ImportBody).data;
  }

  const csv = (): string =>
    [
      'sku,quantity',
      `${pairUpper.sku},1`,
      `${pairLower.sku},2`,
      `${single.sku.toLowerCase()},3`,
      `Qol-Pair-${RUN.toLowerCase()},4`,
    ].join('\n');

  for (const [who, url, cookie] of [
    ['the buyer', '/api/v1/quick-order/import', { b2b_session: 'stub-customer-session' }],
    ['the operator', '/api/v1/admin/quick-order/import', { b2b_session: 'stub-admin-session' }],
  ] as const) {
    it(`${who}: exact wins, one case-insensitive candidate matches, two stay not found`, async () => {
      const data = await importAs(url, cookie, csv());

      expect(data.recognized.map((r) => [r.line, r.sku, r.productId])).toEqual([
        [2, pairUpper.sku, pairUpper.id],
        [3, pairLower.sku, pairLower.id],
        [4, single.sku, single.id],
      ]);
      expect(data.rejected).toEqual([
        { line: 5, raw: `Qol-Pair-${RUN.toLowerCase()},4`, reason: 'product_not_found', ambiguousLetterCase: true },
      ]);
    });
  }

  it('an unknown SKU stays not found without ambiguousLetterCase', async () => {
    const data = await importAs('/api/v1/quick-order/import', { b2b_session: 'stub-customer-session' }, `sku,quantity\nQOL-NONE-${RUN},1`);
    expect(data.rejected).toEqual([{ line: 2, raw: `QOL-NONE-${RUN},1`, reason: 'product_not_found' }]);
  });

  it('the read port every other caller uses stays exact by default', async () => {
    const port = (h.container.cradle as never as { catalogProductReadPort: CatalogProductReadPort }).catalogProductReadPort;
    expect(await port.findBySkus([single.sku.toLowerCase()])).toEqual([]);
    expect(await port.findBySkus([single.sku.toLowerCase()], { liveOnly: true })).toEqual([]);
    expect((await port.findBySkus([single.sku])).map((p) => p.id)).toEqual([single.id]);
  });
});
