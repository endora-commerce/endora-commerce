import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { StockLevel } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import {
  buyerChannelIds,
  createMinimumPackagingUnit,
  createMinimumProduct,
  minimumFixtureRun,
} from '../../helpers/order-minimum-fixture.js';
import { checkOutBasket, convertQuoteRequestToCart, whenOrderCreatedSettled } from '../../helpers/quote-conversion.js';
import {
  acceptedMultiLineQuote,
  basketLines,
  resetConsolidation,
  setConsolidation,
  type MultiLineQuoteItem,
} from '../../helpers/quote-consolidation.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const X = SEED_PRODUCT_101_ID;
const Y = SEED_PRODUCT_102_ID;
const Z = SEED_PRODUCT_103_ID;

interface OrderReply {
  id: string;
  sourceQuoteRequestId: string | null;
  itemGroups: Array<{ id: string; name: string; position: number }>;
  items: Array<{ productId: string; groupId: string | null; position: number; unitPrice: string; quantity: number }>;
}

/**
 * `specs/205-quote-conversion-line-consolidation/` US2-1 – US2-4 (FR-013, FR-014, D4) — the sections
 * of an order placed from a quote whose lines were consolidated, end to end: converted with the
 * setting on, the basket checked for its order, placed, and the order's groups and lines read as the
 * buyer and as the operator. A merged line sits in the section of the first quote line merged into
 * it, and a section left with no line does not appear.
 *
 * The quote flow is `acceptedMultiLineQuote`; nothing here imports from or edits
 * `place-order-quote-groups.test.ts`, which must pass unmodified.
 */
describe('205 — sections of an order placed from consolidated quote lines', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  /** A product of its own with a box of 3, for the coincidence case's line "in boxes" (US2-3, Q-2). */
  let boxed = { productId: '', boxId: '' };

  const orderAs = async (orderId: string, cookies: Record<string, string>, admin = false): Promise<OrderReply> => {
    const res = await h.app.inject({
      method: 'GET',
      url: admin ? `/api/v1/admin/orders/${orderId}` : `/api/v1/orders/${orderId}`,
      cookies,
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: OrderReply }).data;
  };

  /** `[section | '-', productId, quantity, unitPrice]` per line, sections in order, lines by position. */
  const shapeOf = (order: OrderReply) => {
    const groups = [...order.itemGroups].sort((a, b) => a.position - b.position);
    const sections: Array<string | null> = [...groups.map((group) => group.id), null];
    const names = new Map(groups.map((group) => [group.id, group.name]));
    return sections.flatMap((section) =>
      order.items
        .filter((item) => (item.groupId ?? null) === section)
        .sort((a, b) => a.position - b.position)
        .map((item) => [section === null ? '-' : names.get(section), item.productId, item.quantity, Number(item.unitPrice)]),
    );
  };

  /** Convert with consolidation on, check the basket's order, place, and read the order both ways. */
  async function placedFrom(
    layout: { groups: Array<{ key: string; name: string }>; items: MultiLineQuoteItem[] },
    expectedBasket: Array<[string, number, number]>,
  ): Promise<{ quoteId: string; mine: OrderReply; theirs: OrderReply }> {
    const quoteId = await acceptedMultiLineQuote(h, layout);
    const cartId = await convertQuoteRequestToCart(h, quoteId);
    expect((await basketLines(h, cartId)).map((l) => [l.productId, l.quantity, Number(l.unitPrice)])).toEqual(expectedBasket);
    const placed = await whenOrderCreatedSettled(h, () => checkOutBasket(h));
    const mine = await orderAs(placed.id, CUSTOMER);
    const theirs = await orderAs(placed.id, ADMIN, true);
    expect(mine.sourceQuoteRequestId).toBe(quoteId);
    expect(shapeOf(theirs)).toEqual(shapeOf(mine));
    expect(theirs.itemGroups.map((g) => [g.name, g.position])).toEqual(mine.itemGroups.map((g) => [g.name, g.position]));
    return { quoteId, mine, theirs };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    for (const productId of [Y, Z]) {
      if ((await em.count(StockLevel, { productId }, { filters: false })) === 0) {
        em.create(StockLevel, { productId, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 100, reserved: 0 });
      }
    }
    const product = await createMinimumProduct(em, {
      sku: `S205-GRP-BOX-${RUN}`,
      nameEn: `Boxed ${RUN}`,
      namePl: `Pudełkowy ${RUN}`,
      channelIds: await buyerChannelIds(em),
    });
    boxed = {
      productId: product.id,
      boxId: await createMinimumPackagingUnit(em, { productId: product.id, name: `Box of 3 ${RUN}`, baseQuantity: 3 }),
    };
    em.create(StockLevel, { productId: product.id, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 100, reserved: 0 });
    await em.flush();
    await topUpStock(em, [X, Y, Z, product.id]);
    await setConsolidation(h, true);
  }, 120_000);

  beforeEach(async () => {
    await h
      .em()
      .getConnection()
      .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
        TEST_CUSTOMER_ID,
      ]);
  });

  afterAll(async () => {
    if (!h) return;
    try {
      await resetConsolidation(h);
    } finally {
      await teardownBackendServer(h);
    }
  });

  it('X×8 merged from floor 1’s X×5 and floor 2’s X×3 sits in floor 1 beside Y; floor 2 is gone (US2-1)', async () => {
    const { mine } = await placedFrom(
      {
        groups: [
          { key: 'f1', name: 'floor 1' },
          { key: 'f2', name: 'floor 2' },
        ],
        items: [
          { productId: X, quantity: 5, agreedUnitPrice: 10, groupKey: 'f1' },
          { productId: Y, quantity: 2, agreedUnitPrice: 4, groupKey: 'f1' },
          { productId: X, quantity: 3, agreedUnitPrice: 10, groupKey: 'f2' },
        ],
      },
      [
        [X, 8, 10],
        [Y, 2, 4],
      ],
    );
    expect(mine.itemGroups.map((g) => g.name)).toEqual(['floor 1']);
    expect(shapeOf(mine)).toEqual([
      ['floor 1', X, 8, 10],
      ['floor 1', Y, 2, 4],
    ]);
  });

  it('with Z×1 also in floor 2, floor 2 holds Z only (US2-2)', async () => {
    const { mine } = await placedFrom(
      {
        groups: [
          { key: 'f1', name: 'floor 1' },
          { key: 'f2', name: 'floor 2' },
        ],
        items: [
          { productId: X, quantity: 5, agreedUnitPrice: 10, groupKey: 'f1' },
          { productId: Y, quantity: 2, agreedUnitPrice: 4, groupKey: 'f1' },
          { productId: X, quantity: 3, agreedUnitPrice: 10, groupKey: 'f2' },
          { productId: Z, quantity: 1, agreedUnitPrice: 6, groupKey: 'f2' },
        ],
      },
      [
        [X, 8, 10],
        [Y, 2, 4],
        [Z, 1, 6],
      ],
    );
    expect(shapeOf(mine)).toEqual([
      ['floor 1', X, 8, 10],
      ['floor 1', Y, 2, 4],
      ['floor 2', Z, 1, 6],
    ]);
  });

  it('coincidence: W×8@10 merged from A’s W×5 and B’s box line of 3, and C’s own W×8@9.50, keep A and C; B is gone (US2-3, FR-014)', async () => {
    const W = boxed.productId;
    const { mine } = await placedFrom(
      {
        groups: [
          { key: 'a', name: 'A' },
          { key: 'b', name: 'B' },
          { key: 'c', name: 'C' },
        ],
        items: [
          { productId: W, quantity: 5, agreedUnitPrice: 10, groupKey: 'a' },
          // One box of 3, in base pieces — it merges with A's pieces (Q-2).
          { productId: W, quantity: 3, agreedUnitPrice: 10, groupKey: 'b', packagingUnitId: boxed.boxId },
          { productId: W, quantity: 8, agreedUnitPrice: 9.5, groupKey: 'c' },
        ],
      },
      [
        [W, 8, 10],
        [W, 8, 9.5],
      ],
    );
    expect(mine.itemGroups.map((g) => g.name)).toEqual(['A', 'C']);
    expect(shapeOf(mine)).toEqual([
      ['A', W, 8, 10],
      ['C', W, 8, 9.5],
    ]);
  });

  it('the basket keeps the quote’s order, and the order its sections (US2-4, FR-013)', async () => {
    const { mine } = await placedFrom(
      {
        groups: [
          { key: 'a', name: 'A' },
          { key: 'b', name: 'B' },
        ],
        items: [
          { productId: X, quantity: 5, agreedUnitPrice: 10, groupKey: 'a' },
          { productId: Y, quantity: 2, agreedUnitPrice: 4, groupKey: 'a' },
          { productId: X, quantity: 3, agreedUnitPrice: 10, groupKey: 'b' },
          { productId: Z, quantity: 1, agreedUnitPrice: 6, groupKey: 'b' },
        ],
      },
      [
        [X, 8, 10],
        [Y, 2, 4],
        [Z, 1, 6],
      ],
    );
    expect(shapeOf(mine)).toEqual([
      ['A', X, 8, 10],
      ['A', Y, 2, 4],
      ['B', Z, 1, 6],
    ]);
  });
});
