import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setupPricingFixture } from '../../helpers/pricing-fixture.js';

describe('the prices of the variants on a product page', () => {
  let h: BackendServerHandle;
  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('the product page prices each variant as the basket does, and none while prices are not shown (#377)', async () => {
    const f = await setupPricingFixture(h);
    await f.book({ audience: 'everyone', rows: [{ product: f.products.P5, variant: f.variants.P5r, fixed: '71.5' }] });
    await h.em().execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?) on conflict do nothing`, [f.channels.CH1.id, f.products.P5.id]);
    const headers = { 'x-sales-channel': f.channels.CH1.code };
    type Variant = { id: string; price?: { amount: string; currency: string } | null };
    const read = async (url: string): Promise<Variant[]> => {
      const response = await h.app.inject({ method: 'GET', url, headers });
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { data: { variants: Variant[] } }).data.variants;
    };
    const page = `/api/v1/catalog/products/${f.products.P5.id}`;
    const seen = new Map((await read(page)).map(({ id, price }) => [id, price]));
    for (const variantId of [f.variants.P5r, f.variants.P5b]) {
      const line = await f.pricing.resolveLinePrice({
        product: f.products.P5,
        variantId,
        context: { quantity: 1, salesChannel: { id: f.channels.CH1.id, defaultCurrency: 'PLN' } },
      });
      expect(seen.get(variantId)).toEqual({ amount: line!.amount, currency: line!.currency });
    }
    expect(Number(seen.get(f.variants.P5r)!.amount)).not.toBe(Number(seen.get(f.variants.P5b)!.amount));

    await h.em().execute(`insert into price_display_mode_overrides (scope, target_id, mode) values ('product', ?, 'none')`, [f.products.P5.id]);
    expect((await read(page)).map(({ price }) => price)).toEqual([null, null]);
  });
});
