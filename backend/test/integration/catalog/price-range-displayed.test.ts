import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grossUnitPriceHalfUp } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Setting } from '@endora-commerce/platform/kernel';
import { SettingValue } from '@endora-commerce/platform/kernel';
import { Tax } from '../../helpers/package-entities.js';
import { priceWalkCorpus, PRICE_WALK_CHANNEL, PRICE_WALK_ORG_A, type PriceWalkItem } from '../../helpers/price-walk-corpus.js';
import { seedPriceBookSql } from '../../helpers/price-book-sql.js';
import { countRebuildRequests, warmPriceSort } from '../../helpers/price-surface.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3340 — `priceBasis=displayed`: the price range compares the prices the
 * cards show, gross at each product's own VAT rate where the shop shows gross
 * ones. Half of the products here are charged 8 % and the rest 23 %, one in five
 * is on sale, and every bound tried is a price some card shows, so both ends
 * are met to the last place.
 */
const PRODUCTS = 90;

interface Card {
  id: string;
  sku: string;
  price: { amount: number } | null;
  vatRate: number | null;
}
interface Listing {
  data: Card[];
  pagination: { cursor: string | null; hasMore: boolean };
  capabilities: { priceRangeBasis?: string };
}

describe('a price range over the displayed prices (issue #3340)', () => {
  let h: BackendServerHandle;
  let w: ReturnType<typeof priceWalkCorpus>;
  const taxCodes: string[] = [];
  let saleBookId: string | undefined;

  const sql = (statement: string, params: unknown[] = []) => h.em().getConnection().execute(statement, params);
  let seed = 3340;
  const next = (n: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };

  async function get<T>(path: string, query: string, cookies?: Record<string, string>): Promise<{ status: number; body: T }> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/${path}?${query}`,
      headers: PRICE_WALK_CHANNEL,
      ...(cookies ? { cookies } : {}),
    });
    return { status: res.statusCode, body: res.json() as T };
  }

  /** Every card of the listing, page after page. */
  async function cards(query: string, cookies?: Record<string, string>): Promise<Card[]> {
    const out: Card[] = [];
    let cursor = '';
    for (let n = 0; n < 100; n += 1) {
      const { status, body } = await get<Listing>('products', `limit=20&${query}${cursor}`, cookies);
      expect(status, JSON.stringify(body)).toBe(200);
      out.push(...body.data);
      if (!body.pagination.hasMore) return out;
      cursor = `&cursor=${encodeURIComponent(body.pagination.cursor!)}`;
    }
    throw new Error('the listing did not end');
  }

  /** What the card shows, as the storefront works it out. */
  const shown = (card: Card): number | null =>
    card.price === null ? null : Number(grossUnitPriceHalfUp(String(card.price.amount), card.vatRate ?? 0, 'fraction'));
  const skus = (list: readonly Card[]) => list.map((c) => c.sku).sort();

  async function setMode(code: string, mode: 'both' | 'net_only' | 'none' | null): Promise<void> {
    const em = h.em();
    const setting = await em.findOneOrFail(Setting, { code });
    const salesChannel = await em.findOneOrFail(SalesChannel, { code: PRICE_WALK_CHANNEL['x-sales-channel'] });
    const existing = await em.findOne(SettingValue, { setting: setting.id, salesChannel: salesChannel.id });
    if (existing) await em.remove(existing).flush();
    if (mode !== null) {
      em.create(SettingValue, { setting, salesChannel, value: mode });
      await em.flush();
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    w = priceWalkCorpus(h);
    await w.init();
    const em = h.em();
    for (const [productType, rate] of [['simple', '0.2300'], ['virtual', '0.0800']] as const) {
      const code = `range3340-${productType}-${randomUUID().slice(0, 8)}`;
      taxCodes.push(code);
      em.create(Tax, { code, name: code, rate, productType, priority: 2000 });
    }
    await em.flush();

    const items: PriceWalkItem[] = Array.from({ length: PRODUCTS }, (_, i) => ({
      key: `D${String(i).padStart(2, '0')}`,
      // Close together, with grosze and with four places, so that ranges cut between them.
      price: i % 9 === 0 ? null : (40 + next(300_000) / 10_000).toFixed(i % 3 ? 2 : 4),
      age: i,
    }));
    await w.seed(items, []);
    const ids = items.map((i) => w.idOf(i.key));
    await sql(`update "products" set "type" = 'virtual' where "id" = any(?::uuid[])`, [`{${ids.filter((_, i) => i % 2).join(',')}}`]);
    // Colours unlike the halves of the VAT rates, so a facet count under a wrong rate differs.
    await sql(`update "products" set "attribute_values" = case when right("sku", 1) in ('0', '1', '2', '3') then '{"color":"red"}'::jsonb else '{"color":"blue"}'::jsonb end where "id" = any(?::uuid[])`, [`{${ids.join(',')}}`]);
    saleBookId = await seedPriceBookSql(h.em(), {
      name: 'Range sale 3340',
      type: 'sale',
      audience: 'everyone',
      rows: ids.filter((_, i) => i % 5 === 0).map((productId) => ({ productId, fixed: (40 + next(2000) / 100).toFixed(2) })),
    });
    await w.dropRetailProfiles();
    await warmPriceSort(h, [undefined, PRICE_WALK_ORG_A].map((cookies) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
  }, 120_000);

  afterAll(async () => {
    if (saleBookId) {
      for (const table of ['price_list_product_lines', 'price_list_matrix_entries', 'sales_channel_price_lists']) {
        await sql(`delete from "${table}" where "price_list_id" = ?`, [saleBookId]);
      }
      await sql(`delete from "price_lists" where "id" = ?`, [saleBookId]);
    }
    await sql(`delete from "taxes" where "code" in (?, ?)`, taxCodes);
    await w.clear();
    await teardownBackendServer(h);
  });

  it('keeps the cards whose shown price is in the range, under every sort, and counts the same', async () => {
    const all = await cards('');
    const rates = new Set(all.map((c) => c.vatRate));
    expect(rates.has(0.23) && rates.has(0.08), 'two rates').toBe(true);
    const priced = all.flatMap((c) => (shown(c) === null ? [] : [shown(c)!]));
    for (let i = 0; i < 12; i += 1) {
      const [a, b] = [priced[next(priced.length)]!, priced[next(priced.length)]!];
      const [min, max] = i % 4 === 0 ? [a, a] : [Math.min(a, b), Math.max(a, b)];
      const bounds = `priceBasis=displayed${i % 4 === 3 ? '' : `&minPrice=${min}`}${i % 4 === 2 ? '' : `&maxPrice=${max}`}`;
      const expected = skus(all.filter((c) => shown(c) !== null && (i % 4 === 3 || shown(c)! >= min) && (i % 4 === 2 || shown(c)! <= max)));
      expect(expected.length).toBeGreaterThan(0);
      for (const sort of ['', '&sort=name', '&sort=price', '&sort=-price']) {
        expect(skus(await cards(`${bounds}${sort}`)), `${bounds}${sort}`).toEqual(expected);
      }
      expect((await get<{ totalItems: number }>('product-count', bounds)).body.totalItems, bounds).toBe(expected.length);
    }
  });

  it('the facet counts agree with the list', async () => {
    for (const bounds of ['minPrice=50&maxPrice=62', 'minPrice=60', 'maxPrice=55']) {
      const query = `priceBasis=displayed&${bounds}`;
      const { body } = await get<{ data: Array<{ attributeKey: string; options?: Array<{ value: string; count: number }> }> }>('filters', query);
      const options = body.data.find((f) => f.attributeKey === 'color')?.options ?? [];
      expect(options.map((o) => o.value), bounds).toEqual(expect.arrayContaining(['blue', 'red']));
      for (const { value, count } of options) {
        expect(count, `${bounds}, ${value}`).toBe((await cards(`${query}&filter[attr.color]=${value}`)).length);
      }
      const net = await get<typeof body>('filters', bounds);
      expect(net.body.data.find((f) => f.attributeKey === 'color')?.options, 'net counts others').not.toEqual(options);
    }
  });

  it('a page is short only where the list ends', async () => {
    const query = 'priceBasis=displayed&minPrice=50&maxPrice=80';
    const matching = (await cards(query)).length;
    const { body } = await get<Listing>('products', `limit=${matching - 1}&${query}`);
    expect(body.data).toHaveLength(matching - 1);
    expect(body.pagination.hasMore).toBe(true);
  });

  it('compares net prices without the parameter, and says which it compares', async () => {
    const all = await cards('');
    const expected = skus(all.filter((c) => c.price !== null && c.price.amount >= 45 && c.price.amount <= 55));
    for (const basis of ['', '&priceBasis=net']) {
      expect(skus(await cards(`minPrice=45&maxPrice=55${basis}`)), basis).toEqual(expected);
      expect((await get<Listing>('products', `limit=1${basis}`)).body.capabilities.priceRangeBasis).toBe('net');
    }
    expect((await get<Listing>('products', 'limit=1&priceBasis=displayed')).body.capabilities.priceRangeBasis).toBe('gross');
  });

  it.each(['products', 'product-count', 'filters'])('refuses a basis it does not know (%s)', async (path) => {
    const { status, body } = await get<{ error: { code: string } }>(path, 'minPrice=1&priceBasis=gross');
    expect([status, body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
  });

  it.each(['both', 'net_only'] as const)('compares net prices on a shop that shows them (%s)', async (mode) => {
    const net = skus(await cards('minPrice=45&maxPrice=55'));
    await setMode('pricing.unauthenticated_display_mode', mode);
    try {
      expect(skus(await cards('priceBasis=displayed&minPrice=45&maxPrice=55'))).toEqual(net);
      expect((await get<Listing>('products', 'limit=1&priceBasis=displayed')).body.capabilities.priceRangeBasis).toBe('net');
      expect((await get<{ totalItems: number }>('product-count', 'priceBasis=displayed&minPrice=45&maxPrice=55')).body.totalItems).toBe(net.length);
    } finally {
      await setMode('pricing.unauthenticated_display_mode', null);
    }
  });

  it.each(['net', 'displayed'])('refuses the range where prices are hidden (%s)', async (basis) => {
    await setMode('pricing.unauthenticated_display_mode', 'none');
    try {
      for (const path of ['products', 'product-count', 'filters']) {
        const { status, body } = await get<{ error: { code: string } }>(path, `minPrice=1&priceBasis=${basis}`);
        expect([path, status, body.error.code]).toEqual([path, 400, 'PRICE_ORDERING_UNAVAILABLE']);
      }
    } finally {
      await setMode('pricing.unauthenticated_display_mode', null);
    }
  });

  it('answers a signed-in buyer at the buyer’s own rate', async () => {
    const all = await cards('', PRICE_WALK_ORG_A);
    const expected = skus(all.filter((c) => shown(c) !== null && shown(c)! >= 50 && shown(c)! <= 70));
    expect(expected.length).toBeGreaterThan(0);
    expect(skus(await cards('priceBasis=displayed&minPrice=50&maxPrice=70', PRICE_WALK_ORG_A))).toEqual(expected);
  });

  // Last: it drops the stored prices.
  it('without stored prices walks the list by the shown prices, with no total', async () => {
    const all = await cards('');
    const expected = skus(all.filter((c) => shown(c) !== null && shown(c)! >= 50 && shown(c)! <= 70));
    await w.dropRetailProfiles();
    const asked = countRebuildRequests(h);
    try {
      expect(skus(await cards('priceBasis=displayed&minPrice=50&maxPrice=70'))).toEqual(expected);
      expect((await get<{ totalItems: null }>('product-count', 'priceBasis=displayed&minPrice=50&maxPrice=70')).body.totalItems).toBeNull();
    } finally {
      asked.restore();
    }
  });
});
