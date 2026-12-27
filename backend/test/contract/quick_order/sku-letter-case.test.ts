import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import {
  buyerChannelIds,
  createMinimumProduct,
  createMinimumVariant,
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
  let deletedLower: MinimumProductFixture;
  let liveUpper: MinimumProductFixture;
  let liveVariantId: string;
  let deletedVariantId: string;
  let hiddenUpper: MinimumProductFixture;
  let visibleLower: MinimumProductFixture;
  let dotted: MinimumProductFixture;
  const run = RUN.toLowerCase();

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

    // A deleted product holds a SKU a live one has in another letter case; another deleted
    // product, and a deleted variant, have no live counterpart.
    const remove = async (productId: string): Promise<void> => {
      await em.getConnection().execute(
        `update "products" set "deleted_at" = now(), "slug" = "slug" || '-gone' where "id" = ?`,
        [productId],
      );
      await em.getConnection().execute(
        `update "product_variants" set "deleted_at" = (select "deleted_at" from "products" where "id" = ?) where "parent_product_id" = ?`,
        [productId, productId],
      );
    };
    deletedLower = await product(`qol-del-${run}`);
    await remove(deletedLower.id);
    liveUpper = await product(`QOL-DEL-${RUN}`);
    await remove((await product(`qol-gone-${run}`)).id);
    const goneParent = await createMinimumProduct(em, {
      sku: `QOL-VPG-${RUN}`, nameEn: 'Gone parent', namePl: 'Usunięty rodzic', type: 'configurable', channelIds: channels,
    });
    deletedVariantId = await createMinimumVariant(em, goneParent.id, `qol-var-${run}`);
    await createMinimumVariant(em, goneParent.id, `qol-vgone-${run}`);
    await remove(goneParent.id);
    const liveParent = await createMinimumProduct(em, {
      sku: `QOL-VPL-${RUN}`, nameEn: 'Live parent', namePl: 'Rodzic', type: 'configurable', channelIds: channels,
    });
    liveVariantId = await createMinimumVariant(em, liveParent.id, `QOL-VAR-${RUN}`);

    // Sold on no channel: hidden from the buyer, visible to the operator.
    hiddenUpper = await createMinimumProduct(em, {
      sku: `QOL-HID-${RUN}`, nameEn: 'Hidden', namePl: 'Ukryty', channelIds: [],
    });
    await em.getConnection().execute(`update "products" set "slug" = "slug" || '-uc' where "id" = ?`, [hiddenUpper.id]);
    visibleLower = await product(`qol-hid-${run}`);
    // Postgres lowers `İ` to `i`; JavaScript to `i` + U+0307.
    dotted = await product(`QOL-İ-${RUN}`);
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

  for (const [who, url, cookie] of [
    ['the buyer', '/api/v1/quick-order/import', { b2b_session: 'stub-customer-session' }],
    ['the operator', '/api/v1/admin/quick-order/import', { b2b_session: 'stub-admin-session' }],
  ] as const) {
    it(`${who}: a deleted exact match does not block the live product or variant in another letter case`, async () => {
      const data = await importAs(url, cookie, ['sku,quantity', `qol-del-${run},1`, `qol-var-${run},2`].join('\n'));

      expect(data.recognized.map((r) => [r.line, r.sku, r.productId, r.variantId])).toEqual([
        [2, liveUpper.sku, liveUpper.id, null],
        [3, `QOL-VAR-${RUN}`, expect.any(String), liveVariantId],
      ]);
      expect(data.rejected).toEqual([]);
      expect(JSON.stringify(data)).not.toContain(deletedLower.id);
      expect(JSON.stringify(data)).not.toContain(deletedVariantId);
    });
  }

  it('matches a SKU as Postgres lowers it, where JavaScript lowers it differently', async () => {
    const data = await importAs('/api/v1/quick-order/import', { b2b_session: 'stub-customer-session' }, `sku,quantity\nqol-i-${run},1`);
    expect(data.recognized.map((r) => [r.sku, r.productId])).toEqual([[dotted.sku, dotted.id]]);
    expect(data.rejected).toEqual([]);
  });

  it('the operator: a deleted product or variant with no live counterpart stays archived', async () => {
    const data = await importAs(
      '/api/v1/admin/quick-order/import',
      { b2b_session: 'stub-admin-session' },
      ['sku,quantity', `qol-gone-${run},1`, `qol-vgone-${run},1`].join('\n'),
    );
    expect(data.recognized).toEqual([]);
    expect(data.rejected).toEqual([
      { line: 2, raw: `qol-gone-${run},1`, reason: 'product_archived' },
      { line: 3, raw: `qol-vgone-${run},1`, reason: 'product_archived' },
    ]);
  });

  it('the buyer: a deleted product or variant with no live counterpart stays not found', async () => {
    const data = await importAs(
      '/api/v1/quick-order/import',
      { b2b_session: 'stub-customer-session' },
      ['sku,quantity', `qol-gone-${run},1`, `qol-vgone-${run},1`].join('\n'),
    );
    expect(data.recognized).toEqual([]);
    expect(data.rejected).toEqual([
      { line: 2, raw: `qol-gone-${run},1`, reason: 'product_not_found' },
      { line: 3, raw: `qol-vgone-${run},1`, reason: 'product_not_found' },
    ]);
  });

  it('the buyer: an exact match hidden from them gives way to the product in another letter case, and is never named', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/import',
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { csv: `sku,quantity\nQOL-HID-${RUN},1` },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as ImportBody).data;
    expect(data.recognized.map((r) => [r.line, r.sku, r.productId])).toEqual([[2, visibleLower.sku, visibleLower.id]]);
    expect(data.rejected).toEqual([]);
    expect(res.body).not.toContain(hiddenUpper.id);
  });

  it('the operator, who sees it, gets the exact match', async () => {
    const data = await importAs(
      '/api/v1/admin/quick-order/import',
      { b2b_session: 'stub-admin-session' },
      `sku,quantity\nQOL-HID-${RUN},1`,
    );
    expect(data.recognized.map((r) => [r.sku, r.productId])).toEqual([[hiddenUpper.sku, hiddenUpper.id]]);
  });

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
