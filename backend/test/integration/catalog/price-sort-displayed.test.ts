import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareDecimals, decimalProduct, decimalSum, grossUnitPriceHalfUp } from '@endora-commerce/contracts';
import { Tax } from '../../helpers/package-entities.js';
import { seedPriceBookSql } from '../../helpers/price-book-sql.js';
import { warmPriceSort } from '../../helpers/price-surface.js';
import { priceWalkCorpus, PRICE_WALK_CHANNEL, PRICE_WALK_ORG_A, type PriceWalkItem } from '../../helpers/price-walk-corpus.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3438 — price sort follows the prices the cards show. The shop shows gross
 * prices, half of the products are charged 5 % and the rest 23 %, and their net
 * prices lie so close together that net order and gross order differ throughout.
 */
interface Card {
  id: string;
  sku: string;
  price: { amount: string | number } | null;
  vatRate: number | null;
}
interface Listing {
  data: Card[];
  pagination: { cursor: string | null; hasMore: boolean };
}
type Viewer = Record<string, string> | undefined;

const PRODUCTS = 60;
const VIEWERS: Array<[string, Viewer]> = [['a guest', undefined], ['a buyer with prices of their own', PRICE_WALK_ORG_A]];

describe('price sort over the displayed prices (issue #3438)', () => {
  let h: BackendServerHandle;
  let w: ReturnType<typeof priceWalkCorpus>;
  const taxCodes: string[] = [];
  const books: string[] = [];
  const sql = (statement: string, params: unknown[] = []) => h.em().getConnection().execute(statement, params);

  async function page(query: string, viewer: Viewer, cursor: string | null): Promise<Listing> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?limit=7&${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      headers: PRICE_WALK_CHANNEL,
      ...(viewer ? { cookies: viewer } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Listing>();
  }

  async function walk(query: string, viewer: Viewer, afterFirst?: () => Promise<unknown>): Promise<Card[]> {
    const out: Card[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < 100; n += 1) {
      const { data, pagination } = await page(query, viewer, cursor);
      out.push(...data);
      if (n === 0) await afterFirst?.();
      if (!pagination.hasMore) return out;
      cursor = pagination.cursor;
    }
    throw new Error('the listing did not end');
  }

  const net = (card: Card): string => String(card.price!.amount);
  const gross = (card: Card): string => decimalProduct(net(card), decimalSum('1', card.vatRate ?? 0));
  const priced = (cards: readonly Card[]) => cards.filter((c) => c.price !== null);
  function ordered(cards: readonly Card[], by: (card: Card) => string, desc: boolean): string[] {
    const sign = desc ? -1 : 1;
    return [...cards].sort((a, b) => sign * (compareDecimals(by(a), by(b)) || (a.id < b.id ? -1 : 1))).map((c) => c.sku);
  }
  const skus = (cards: readonly Card[]) => cards.map((c) => c.sku);
  const typesStored = (value: boolean) =>
    sql(
      `update "price_profiles" set "product_types_stored" = ?
        where "sales_channel_id" = (select "id" from "sales_channels" where "code" = ?)`,
      [value, PRICE_WALK_CHANNEL['x-sales-channel']],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    w = priceWalkCorpus(h);
    await w.init();
    const em = h.em();
    for (const [productType, rate] of [['simple', '0.2300'], ['virtual', '0.0500']] as const) {
      const code = `sort3438-${productType}-${randomUUID().slice(0, 8)}`;
      taxCodes.push(code);
      em.create(Tax, { code, name: code, rate, productType, priority: 2000 });
    }
    await em.flush();
    const items: PriceWalkItem[] = Array.from({ length: PRODUCTS }, (_, i) => ({
      key: `G${String(i).padStart(2, '0')}`,
      price: i % 10 === 9 ? null : (100 + ((i * 37) % PRODUCTS) / 2 + (i % 4 === 0 ? 0.0125 : 0)).toFixed(4),
      age: i,
    }));
    await w.seed(items, []);
    const ids = items.map((i) => w.idOf(i.key));
    await sql(`update "products" set "type" = 'virtual' where "id" = any(?::uuid[])`, [`{${ids.filter((_, i) => i % 2).join(',')}}`]);
    // The same gross at both rates: 105 × 1.23 = 123 × 1.05, decided by the product id.
    await w.reprice('G00', '105.0000');
    await w.reprice('G01', '123.0000');
    books.push(
      await seedPriceBookSql(h.em(), {
        name: 'Sort buyer 3438',
        audience: { organizations: [TEST_ORGANIZATION_ID] },
        rows: ids.filter((_, i) => i % 3 === 0).map((productId, i) => ({ productId, fixed: (90 + ((i * 7) % 20) * 2.5).toFixed(2) })),
      }),
    );
    await w.dropRetailProfiles();
    await warmPriceSort(h, VIEWERS.map(([, cookies]) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
  }, 120_000);

  afterAll(async () => {
    for (const id of books) {
      for (const table of ['price_list_product_lines', 'price_list_matrix_entries', 'sales_channel_price_lists', 'price_list_audience_members']) {
        await sql(`delete from "${table}" where "price_list_id" = ?`, [id]);
      }
      await sql(`delete from "price_lists" where "id" = ?`, [id]);
    }
    await sql(`delete from "taxes" where "code" in (?, ?)`, taxCodes);
    await w.clear();
    await teardownBackendServer(h);
  });

  describe.each(VIEWERS)('%s', (_name, viewer) => {
    it.each(['price', '-price'])('sorts by the gross price, every product once, those without a price last (%s)', async (sort) => {
      const all = await walk('', viewer);
      const cards = await walk(`sort=${sort}&priceBasis=displayed`, viewer);
      const desc = sort === '-price';
      expect(skus(priced(cards))).toEqual(ordered(priced(all), gross, desc));
      expect(skus(priced(cards))).not.toEqual(ordered(priced(all), net, desc));
      expect(skus(cards.slice(priced(all).length)).sort()).toEqual(skus(all.filter((c) => c.price === null)).sort());
    });

    it.each(['price', '-price'])('fills every page of a price range (%s)', async (sort) => {
      const shown = (card: Card) => Number(grossUnitPriceHalfUp(net(card), card.vatRate ?? 0, 'fraction'));
      const all = priced(await walk('', viewer)).filter((c) => shown(c) >= 118 && shown(c) <= 140);
      const query = `sort=${sort}&priceBasis=displayed&minPrice=118&maxPrice=140`;
      expect(all.length).toBeGreaterThan(8);
      expect(skus(await walk(query, viewer))).toEqual(ordered(all, gross, sort === '-price'));
      expect((await page(query, viewer, null)).data).toHaveLength(7);
    });

    it('stays by net prices without priceBasis', async () => {
      const cards = priced(await walk('sort=price', viewer));
      expect(skus(cards)).toEqual(ordered(cards, net, false));
    });

    it('stays by net prices until the product types are stored, and a walk keeps the order it began in', async () => {
      const query = 'sort=price&priceBasis=displayed';
      await typesStored(false);
      try {
        const cards = priced(await walk(query, viewer, () => typesStored(true)));
        expect(skus(cards)).toEqual(ordered(cards, net, false));
        expect(cards).toHaveLength(priced(await walk('', viewer)).length);
      } finally {
        await typesStored(true);
      }
    });

    it('sorts a named set by gross while no price of the viewer is stored', async () => {
      const all = await walk('', viewer);
      const named = all.filter((_, i) => i % 3 === 0);
      await w.dropRetailProfiles();
      try {
        const cards = priced(await walk(`sort=price&priceBasis=displayed&ids=${named.map((c) => c.id).join(',')}`, viewer));
        expect(skus(cards)).toEqual(ordered(priced(named), gross, false));
      } finally {
        await warmPriceSort(h, VIEWERS.map(([, cookies]) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
      }
    });

    it('goes on by gross prices when the stored ones go missing on the way', async () => {
      const all = await walk('', viewer);
      try {
        const cards = await walk('sort=price&priceBasis=displayed', viewer, () => w.dropRetailProfiles());
        expect(skus(cards.slice(0, 7))).toEqual(ordered(priced(all), gross, false).slice(0, 7));
        expect(skus(cards).sort()).toEqual(skus(all).sort());
      } finally {
        await warmPriceSort(h, VIEWERS.map(([, cookies]) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
      }
    });
  });

  it('sorts a buyer whose own book prices everything', async () => {
    books.push(
      await seedPriceBookSql(h.em(), {
        name: 'Sort buyer 3438, everything',
        audience: { organizations: [TEST_ORGANIZATION_ID] },
        rows: [{ percent: '-3' }],
      }),
    );
    await w.reprice('G00', '105.0000'); // tells the engine
    await w.dropRetailProfiles();
    await warmPriceSort(h, VIEWERS.map(([, cookies]) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
    const all = priced(await walk('', PRICE_WALK_ORG_A));
    const cards = priced(await walk('sort=-price&priceBasis=displayed', PRICE_WALK_ORG_A));
    expect(skus(cards)).toEqual(ordered(all, gross, true));
  });
});
