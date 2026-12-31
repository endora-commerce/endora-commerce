import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { cartWritePortOf } from '../../helpers/orders-neighbour-ports.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';

/**
 * The basket says which lines an order would be refused for their stock
 * (`packages/modules/inventory/src/backend/services/line-orderability.ts`), and the placement refuses
 * them. The two walk the same rules in two places, so every case here asks both: the basket names a
 * line exactly when placing the basket is refused for it.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const CTX = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const PLACEMENT = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};

interface Product {
  id: string;
  sku: string;
  red: string | null;
  blue: string | null;
}
type VariantName = 'red' | 'blue';
/** `[variant or null for the product row, warehouse index, on hand, reserved]` */
type Row = [VariantName | null, number, number, number];
interface CartLineView {
  productId: string;
  variantId: string | null;
  quantity: number;
  unavailable: boolean;
  unavailableReason: string | null;
  orderableQuantity?: number;
}

interface Case {
  name: string;
  /** Sold in variants (red, blue). */
  variants?: boolean;
  warehouses?: number;
  rows: Row[];
  lines: Array<{ variant?: VariantName; quantity: number }>;
  product?: Record<string, unknown>;
  organization?: Record<string, unknown>;
  /** The warehouses assigned to the organization, by index; `elsewhere` serves another channel. Absent: none is assigned. */
  assigned?: Array<number | 'elsewhere'>;
  allowNegativeStock?: boolean;
  /** The list of warehouses of `defined_order`, on the product and the organization; every warehouse when absent. */
  order?: Array<number | 'elsewhere'>;
  /** Per line: orderable, or how it is short. */
  expected: Array<null | 'out_of_stock' | 'insufficient_stock'>;
  /** The warehouse the placed order takes its pieces from, by index. */
  takenFrom?: number;
}

const OK = null;
const CASES: Case[] = [
  { name: 'a product with enough pieces', rows: [[null, 0, 5, 0]], lines: [{ quantity: 5 }], expected: [OK] },
  { name: 'a product with none', rows: [[null, 0, 0, 0]], lines: [{ quantity: 1 }], expected: ['out_of_stock'] },
  { name: 'a product with no stock row', rows: [], lines: [{ quantity: 1 }], expected: ['out_of_stock'] },
  { name: 'fewer pieces than the line asks for', rows: [[null, 0, 3, 0]], lines: [{ quantity: 4 }], expected: ['insufficient_stock'] },
  { name: 'pieces on hand that open orders hold', rows: [[null, 0, 7, 3]], lines: [{ quantity: 5 }], expected: ['insufficient_stock'] },
  { name: 'exactly what open orders leave', rows: [[null, 0, 7, 3]], lines: [{ quantity: 4 }], expected: [OK] },
  { name: 'every piece on hand held by open orders', rows: [[null, 0, 7, 7]], lines: [{ quantity: 1 }], expected: ['out_of_stock'] },
  {
    name: 'stock that is not tracked',
    rows: [[null, 0, 0, 0]],
    lines: [{ quantity: 9 }],
    product: { manage_stock: false },
    expected: [OK],
  },
  {
    name: 'a variant of a shared stock',
    variants: true,
    rows: [[null, 0, 2, 0]],
    lines: [{ variant: 'red', quantity: 3 }],
    expected: ['insufficient_stock'],
  },
  {
    name: 'two variants that share too few pieces: the second one is short',
    variants: true,
    rows: [[null, 0, 5, 0]],
    lines: [
      { variant: 'red', quantity: 3 },
      { variant: 'blue', quantity: 3 },
    ],
    expected: [OK, 'insufficient_stock'],
  },
  {
    name: 'two variants that share just enough',
    variants: true,
    rows: [[null, 0, 5, 0]],
    lines: [
      { variant: 'red', quantity: 2 },
      { variant: 'blue', quantity: 3 },
    ],
    expected: [OK, OK],
  },
  {
    name: 'a variant sold out beside one that is not',
    variants: true,
    rows: [
      ['red', 0, 0, 0],
      ['blue', 0, 4, 0],
    ],
    lines: [
      { variant: 'red', quantity: 1 },
      { variant: 'blue', quantity: 4 },
    ],
    expected: ['out_of_stock', OK],
  },
  {
    name: 'a variant without a quantity where another has one: the product row sells nothing',
    variants: true,
    rows: [
      [null, 0, 9, 0],
      ['blue', 0, 4, 0],
    ],
    lines: [{ variant: 'red', quantity: 1 }],
    expected: ['out_of_stock'],
  },
  {
    name: 'enough pieces in two warehouses together, split across them',
    warehouses: 2,
    rows: [
      [null, 0, 2, 0],
      [null, 1, 3, 0],
    ],
    lines: [{ quantity: 5 }],
    organization: { fulfilment_strategy: 'default_first' },
    expected: [OK],
  },
  ...(['any', 'default_first', 'lowest_stock_first', 'highest_stock_first', 'defined_order'] as const).flatMap((strategy): Case[] => [
    {
      name: `one piece more than two warehouses hold together, ${strategy}`,
      warehouses: 2,
      rows: [
        [null, 0, 2, 0],
        [null, 1, 3, 0],
      ],
      lines: [{ quantity: 6 }],
      organization: { fulfilment_strategy: strategy },
      expected: ['insufficient_stock'],
    },
    {
      name: `the product's own strategy over the organization's, ${strategy}`,
      warehouses: 2,
      rows: [
        [null, 0, 2, 1],
        [null, 1, 3, 0],
      ],
      lines: [{ quantity: 3 }],
      product: { fulfilment_strategy: strategy },
      organization: { fulfilment_strategy: 'default_first' },
      expected: [OK],
    },
  ]),
  {
    name: 'an order beyond the stock where the shop and the product allow it',
    rows: [[null, 0, 0, 0]],
    lines: [{ quantity: 3 }],
    product: { backorder_enabled: true },
    allowNegativeStock: true,
    expected: [OK],
  },
  {
    name: 'an order beyond the stock where only the product allows it',
    rows: [[null, 0, 0, 0]],
    lines: [{ quantity: 3 }],
    product: { backorder_enabled: true },
    expected: ['out_of_stock'],
  },
  // Issue #3917 — these two left no warehouse to take such an order.
  ...(['lowest_stock_first', 'highest_stock_first'] as const).map((strategy): Case => ({
    name: `an order beyond the stock of every warehouse where it is allowed, ${strategy}`,
    warehouses: 2,
    rows: [
      [null, 0, 2, 0],
      [null, 1, 3, 0],
    ],
    lines: [{ quantity: 6 }],
    product: { backorder_enabled: true },
    organization: { fulfilment_strategy: strategy },
    allowNegativeStock: true,
    expected: [OK],
    takenFrom: 1,
  })),
  // Issue #3920 — no list: as `default_first`. A list of warehouses the order may not use: refused.
  ...(['product', 'organization'] as const).map((layer): Case => ({
    name: `defined_order without a list, on the ${layer}`,
    warehouses: 2,
    rows: [
      [null, 0, 2, 0],
      [null, 1, 3, 0],
    ],
    lines: [{ quantity: 5 }],
    [layer]: { fulfilment_strategy: 'defined_order' },
    order: [],
    expected: [OK],
  })),
  {
    name: 'defined_order with a list that names none of the channel’s warehouses',
    rows: [[null, 0, 9, 0]],
    lines: [{ quantity: 1 }],
    product: { fulfilment_strategy: 'defined_order' },
    order: ['elsewhere'],
    expected: ['out_of_stock'],
  },
  // Issue #3840 — the warehouses assigned to the organization bind its orders, so they bind its basket.
  {
    name: 'pieces only in a warehouse of the channel the organization is not assigned',
    warehouses: 2,
    rows: [
      [null, 0, 9, 0],
      [null, 1, 0, 0],
    ],
    lines: [{ quantity: 1 }],
    assigned: [1],
    expected: ['out_of_stock'],
  },
  {
    name: 'fewer pieces in the assigned warehouse than in the channel',
    warehouses: 2,
    rows: [
      [null, 0, 9, 0],
      [null, 1, 2, 0],
    ],
    lines: [{ quantity: 3 }],
    assigned: [1],
    expected: ['insufficient_stock'],
  },
  {
    name: 'enough pieces in the assigned warehouse',
    warehouses: 2,
    rows: [
      [null, 0, 0, 0],
      [null, 1, 2, 0],
    ],
    lines: [{ quantity: 2 }],
    assigned: [1, 'elsewhere'],
    expected: [OK],
  },
  {
    name: 'a list that names none of the channel’s warehouses, an order beyond the stock included',
    warehouses: 2,
    rows: [
      [null, 0, 9, 0],
      [null, 1, 9, 0],
    ],
    lines: [{ quantity: 1 }],
    product: { backorder_enabled: true },
    allowNegativeStock: true,
    assigned: ['elsewhere'],
    expected: ['out_of_stock'],
  },
  {
    name: 'stock that is not tracked, with a list that names none of the channel’s warehouses',
    rows: [],
    lines: [{ quantity: 9 }],
    product: { manage_stock: false },
    assigned: ['elsewhere'],
    expected: [OK],
  },
];

describe('the basket and the placement agree on what is in stock [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  /** A warehouse of no channel this basket is in. */
  const elsewhere = randomUUID();
  let channelId = '';
  let channels: string[] = [];
  let seq = 0;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  async function useWarehouses(count: number): Promise<string[]> {
    await sql(`delete from "warehouse_channel_assignments" where "sales_channel_id" = ?`, [channelId]);
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = randomUUID();
      ids.push(id);
      await sql(
        `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at") values (?, ?, ?, true, now(), now())`,
        [id, `Orderable ${RUN}`, `lo-${RUN}-${id.slice(0, 6)}`],
      );
      await sql(
        `insert into "warehouse_channel_assignments" ("id", "warehouse_id", "sales_channel_id", "is_default", "sort_order", "created_at")
         values (gen_random_uuid(), ?, ?, ?, ?, now())`,
        [id, channelId, index === 0, index],
      );
    }
    return ids;
  }

  async function assign(warehouseIds: string[]): Promise<void> {
    const [organization] = await sql<{ version: number }>(`select "version" from "organizations" where "id" = ?`, [TEST_ORGANIZATION_ID]);
    await h.organizations.restrictionService.replaceAllowLists(TEST_ORGANIZATION_ID, {
      expectedVersion: organization!.version,
      paymentMethodIds: [],
      deliveryMethodIds: [],
      warehouseIds,
    });
  }

  async function createProduct(inVariants: boolean): Promise<Product> {
    seq += 1;
    const sku = `LO-${RUN}-${seq}`;
    const { id } = await createMinimumProduct(h.em(), {
      sku,
      nameEn: `Orderable ${RUN} ${seq}`,
      namePl: `Zamawialny ${RUN} ${seq}`,
      ...(inVariants ? { type: 'configurable' as const } : {}),
      channelIds: channels,
    });
    const variant = async (suffix: string) => (inVariants ? await createMinimumVariant(h.em(), id, `${sku}-${suffix}`) : null);
    return { id, sku, red: await variant('R'), blue: await variant('B') };
  }

  async function stock(product: Product, warehouses: readonly string[], rows: readonly Row[]): Promise<void> {
    // A quantity of a variant's own is what gives every variant its own stock.
    if (rows.some(([variant]) => variant !== null)) {
      await sql(`insert into inventory_per_variant_products (product_id) values (?)`, [product.id]);
    }
    for (const [variant, warehouse, onHand, reserved] of rows) {
      await sql(
        `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
         values (gen_random_uuid(), ?, ?, ?, ?, ?, now(), now())`,
        [product.id, variant ? product[variant] : null, warehouses[warehouse], onHand, reserved],
      );
    }
  }

  const update = async (table: 'products' | 'organizations', id: string, values: Record<string, unknown> = {}): Promise<void> => {
    for (const [column, value] of Object.entries(values)) await sql(`update "${table}" set "${column}" = ? where id = ?`, [value, id]);
  };

  async function setSetting(code: string, value: unknown): Promise<void> {
    const response = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${code}/value`,
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { scope: 'all', value },
    });
    expect(response.statusCode, response.body).toBeLessThan(300);
  }

  async function basket(product: Product, lines: Case['lines']): Promise<void> {
    await cartWritePortOf(h).replaceItemsForCustomer(
      { ...CTX, salesChannelId: channelId },
      lines.map((line) => ({
        productId: product.id,
        ...(line.variant ? { variantId: product[line.variant]! } : {}),
        quantity: line.quantity,
        unitPrice: '10.00',
        currency: 'PLN',
      })),
    );
  }

  async function cartLines(): Promise<CartLineView[]> {
    const response = await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: CUSTOMER });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { data: { items: CartLineView[] } }).data.items;
  }
  const place = () => h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: PLACEMENT });

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    channels = await buyerChannelIds(h.em());
    await sql(
      `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at") values (?, 'Elsewhere', ?, true, now(), now())`,
      [elsewhere, `lo-${RUN}-elsewhere`],
    );
  });
  afterEach(async () => {
    await update('organizations', TEST_ORGANIZATION_ID, { fulfilment_strategy: null, fulfilment_strategy_warehouse_order: null });
  });
  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  it.each(CASES)('$name', async ({ variants = false, warehouses = 1, rows, lines, product: columns, organization, assigned, allowNegativeStock, order: listed, expected, takenFrom }) => {
    const ids = await useWarehouses(warehouses);
    const product = await createProduct(variants);
    await stock(product, ids, rows);
    // `defined_order` walks the warehouses it is given; the other strategies do not read them.
    const list = listed?.map((index) => (index === 'elsewhere' ? elsewhere : ids[index]!)) ?? ids;
    const order = { fulfilment_strategy_warehouse_order: JSON.stringify(list) };
    await update('products', product.id, { ...columns, ...order });
    await update('organizations', TEST_ORGANIZATION_ID, { ...organization, ...order });
    if (allowNegativeStock) await setSetting('inventory.allow_negative_stock', true);
    if (assigned) await assign(assigned.map((index) => (index === 'elsewhere' ? elsewhere : ids[index]!)));
    try {
      await basket(product, lines);
      const items = await cartLines();
      expect(items.map((item) => item.unavailableReason)).toEqual(expected);
      expect(items.map((item) => item.unavailable)).toEqual(expected.map((reason) => reason !== null));
      // The shop shows bands, so nobody is told a number.
      expect(items.every((item) => item.orderableQuantity === undefined)).toBe(true);

      const placed = await place();
      const first = expected.findIndex((reason) => reason !== null);
      if (first === -1) {
        expect(placed.statusCode, placed.body).toBe(201);
        if (takenFrom !== undefined) {
          const reserved = await sql(`select warehouse_id, reserved::int from stock_levels where product_id = ? and reserved <> 0`, [product.id]);
          expect(reserved).toEqual([{ warehouse_id: ids[takenFrom], reserved: lines[0]!.quantity }]);
        }
      } else {
        expect(placed.statusCode, placed.body).toBe(409);
        const { error } = placed.json() as { error: { code: string; details: Record<string, unknown> } };
        expect(error.code).toBe(ERROR_CODES.STOCK_UNAVAILABLE);
        const line = lines[first]!;
        expect(error.details).toMatchObject({
          productId: product.id,
          sku: product.sku,
          variantId: line.variant ? product[line.variant] : null,
          requestedQuantity: line.quantity,
        });
      }
    } finally {
      if (assigned) await assign([]);
      if (allowNegativeStock) await setSetting('inventory.allow_negative_stock', false);
    }
  });

  it('says how many can be ordered only where the shop shows exact numbers', async () => {
    const [warehouse] = await useWarehouses(1);
    const product = await createProduct(false);
    await stock(product, [warehouse!], [[null, 0, 7, 3]]);
    await basket(product, [{ quantity: 6 }]);
    await setSetting('inventory.display_mode', 'exact');
    try {
      expect((await cartLines())[0]).toMatchObject({ unavailableReason: 'insufficient_stock', orderableQuantity: 4 });
    } finally {
      await setSetting('inventory.display_mode', 'band');
    }
    expect((await cartLines())[0]).not.toHaveProperty('orderableQuantity');
  });

  it('leaves a sold-out line out of a reported batch and adds the rest', async () => {
    const [warehouse] = await useWarehouses(1);
    const [gone, few] = [await createProduct(false), await createProduct(false)];
    await stock(few, [warehouse!], [[null, 0, 2, 0]]);
    await cartWritePortOf(h).replaceItemsForCustomer({ ...CTX, salesChannelId: channelId }, []);
    const outcome = await cartWritePortOf(h).addItems(
      { customer: { ...CTX, salesChannelId: channelId } },
      [
        { productId: gone.id, quantity: 1 },
        { productId: few.id, quantity: 3 },
      ],
      { onLineError: 'report' },
    );
    expect(outcome.outcomes.map((line) => line.status)).toEqual(['failed', 'added']);
    expect(outcome.outcomes[0]).toMatchObject({ error: { status: 409, code: ERROR_CODES.STOCK_UNAVAILABLE } });
    expect((await cartLines()).map((item) => [item.productId, item.unavailableReason])).toEqual([[few.id, 'insufficient_stock']]);
  });

  it('leaves a sold-out line out of a basket seeded from an earlier order, and names it', async () => {
    const [warehouse] = await useWarehouses(1);
    const [gone, left] = [await createProduct(false), await createProduct(false)];
    await stock(left, [warehouse!], [[null, 0, 2, 0]]);
    const seeded = await cartWritePortOf(h).replaceItemsForCustomer(
      { ...CTX, salesChannelId: channelId },
      [gone, left].map((product) => ({ productId: product.id, quantity: 1, unitPrice: '10.00', currency: 'PLN' })),
      { dropUnorderable: true },
    );
    expect(seeded.unorderable).toEqual([expect.objectContaining({ productId: gone.id, reason: 'out_of_stock' })]);
    expect((await cartLines()).map((item) => item.productId)).toEqual([left.id]);
  });
});
