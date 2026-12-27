import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { moneyDifference, moneySum } from '@endora-commerce/contracts';
import { Organization, Product, Promotion, Tax } from '../../helpers/package-entities.js';
import { seedBasePriceSql } from '../../helpers/price-book-sql.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIE, setSellerSettings } from '../invoices/helpers.js';

/**
 * Issue #926 — a coupon or a promotion lowers the VAT of the goods it is on,
 * and the basket, the preview, the order, the proforma and the invoice are one
 * set of figures. Goods: 100.00 net at 23 % and 50.00 net at 5 %, 175.50 gross
 * (vectors DL1, DL2 and DL4 of `specs/pricing/worked-examples.md` §10.17).
 */
const STUB = { b2b_session: 'stub-customer-session' };

interface Amounts {
  id: string;
  subtotal: number;
  subtotalGross: number;
  taxTotal: number;
  deliveryTotal: number;
  deliveryNet: number;
  paymentSurcharge: number;
  paymentSurchargeNet: number;
  discountTotal: number;
  discountNet: number;
  items: Array<{ discountAmount: number; discountNet: number; taxRate: number }>;
  total: number;
  vatRows: Array<{ taxRate: number; netTotal: number; vatAmount: number; grossTotal: number }>;
}
interface Basket {
  subtotal: { amount: number };
  grandTotal: { amount: number };
  discount: { amount: number };
  vat: { subtotalGross: number; discountNet: number; grandTotalGross: number };
}
interface Document {
  id: string;
  netTotal: number;
  taxTotal: number;
  grossTotal: number;
  vatSummary: Amounts['vatRows'];
  lines: Array<{ lineKind: string | null; taxRate: number; unitNetPrice: number; quantity: number; discountNet: number; netValue: number; grossValue: number }>;
}

describe('orders — a discount lowers the VAT (#926) [integration]', () => {
  let h: BackendServerHandle;
  let goods23: string;
  let goods5: string;
  const stamp = randomUUID().slice(0, 8);
  const taxCodes = [`discount-23-${stamp}`, `discount-5-${stamp}`];
  const sql = <T>(statement: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;

  async function call<T>(method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: Record<string, unknown>, status = 200): Promise<T> {
    const res = await h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
    expect(res.statusCode, `${method} ${url} ${res.body}`).toBe(status);
    return (res.json() as { data: T }).data;
  }

  async function product(type: 'simple' | 'virtual', price: string): Promise<string> {
    const { id } = await call<{ id: string }>(
      'POST',
      '/api/v1/admin/catalog/products',
      { b2b_session: 'stub-admin-session' },
      {
        sku: `DISCOUNT-${type}-${stamp}`,
        type,
        name: `Discount ${type} ${stamp}`,
        description: '',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
        status: 'active',
        ...(type === 'virtual' ? { downloadUrl: 'https://example.test/file.pdf' } : {}),
      },
      201,
    );
    await h.em().nativeUpdate(Product, { id }, { manageStock: false });
    await seedBasePriceSql(h.em(), id, price);
    return id;
  }

  const setCharges = async (delivery: string, surcharge: string): Promise<void> => {
    await sql(`update "delivery_methods" set "cost" = ? where "id" = ?`, [delivery, SEED_DELIVERY_METHOD_ID]);
    await sql(`update "payment_methods" set "additional_price" = ?, "currency" = ? where "id" = ?`, [surcharge, Number(surcharge) > 0 ? 'PLN' : null, SEED_PAYMENT_METHOD_ID]);
  };
  const emptyBasket = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);

  /** Fills the basket with both goods, previews, places, and answers both sets of figures. */
  async function previewAndPlace(): Promise<{ basket: Basket; preview: Amounts; order: Amounts }> {
    for (const productId of [goods23, goods5]) {
      const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies: STUB, payload: { productId, quantity: 1 } });
      expect(added.statusCode, added.body).toBeLessThan(300);
    }
    const basket = await call<Basket>('GET', '/api/v1/cart', STUB);
    const choice = {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    };
    const { deliveryAddressId: _address, ...previewed } = choice;
    const preview = await call<Amounts>('POST', '/api/v1/orders/preview-total', STUB, previewed);
    const placed = await call<Amounts>('POST', '/api/v1/orders', STUB, choice, 201);
    return { basket, preview, order: await call<Amounts>('GET', `/api/v1/orders/${placed.id}`, STUB) };
  }

  const figures = (a: Amounts) => ({
    subtotal: a.subtotal,
    subtotalGross: a.subtotalGross,
    taxTotal: a.taxTotal,
    deliveryTotal: a.deliveryTotal,
    deliveryNet: a.deliveryNet,
    paymentSurcharge: a.paymentSurcharge,
    paymentSurchargeNet: a.paymentSurchargeNet,
    discountTotal: a.discountTotal,
    discountNet: a.discountNet,
    total: a.total,
    vatRows: a.vatRows,
  });

  /** The rows a net buyer reads and the rows a gross buyer reads each make the total. */
  function expectRowsAddUp(a: Amounts): void {
    const net = moneySum([a.subtotal, a.deliveryNet, a.paymentSurchargeNet, ...a.vatRows.map((r) => r.vatAmount)]);
    const gross = moneySum([a.subtotalGross, a.deliveryTotal, a.paymentSurcharge]);
    expect(Number(moneyDifference(net, a.discountNet))).toBe(a.total);
    expect(Number(moneyDifference(gross, a.discountTotal))).toBe(a.total);
  }

  async function expectDocumentsAgree(order: Amounts): Promise<Document[]> {
    // The proforma the placement opened, then one issued from the panel in its place, then the invoice.
    const opened = await sql<{ id: string }>(`select "id" from "invoices" where "order_id" = ? and "kind" = 'proforma'`, [order.id]);
    expect(opened).toHaveLength(1);
    const placed = await call<Document>('GET', `/api/v1/admin/invoices/${opened[0]!.id}`, ADMIN_COOKIE);
    await sql(`delete from "invoices" where "id" = ?`, [opened[0]!.id]);
    const documents: Document[] = [placed];
    for (const kind of ['proforma', 'invoice']) {
      documents.push(await call<Document>('POST', `/api/v1/admin/orders/${order.id}/invoices`, ADMIN_COOKIE, { kind }, 201));
    }
    expect(placed.lines).toEqual(documents[1]!.lines);
    for (const document of documents) {
      expect([document.grossTotal, document.taxTotal]).toEqual([order.total, order.taxTotal]);
      expect(document.lines.every((line) => line.lineKind !== null)).toBe(true);
    }
    return documents;
  }
  /** Runs `body` with promotions in force that no other test sees. */
  async function withPromotions(promotions: Array<{ kind: 'percentage_off' | 'amount_off'; value: number }>, body: () => Promise<void>): Promise<void> {
    const names = promotions.map((_, i) => `Discount ${stamp} ${i}`);
    for (const [i, promotion] of promotions.entries()) await promotionServiceFor(h).upsert({ name: names[i]!, ...promotion });
    try {
      await body();
    } finally {
      await h.em().nativeDelete(Promotion, { name: { $in: names } });
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await setSellerSettings(h);
    await seedCartForStubCustomer(h.em());
    const em = h.em();
    em.create(Tax, { code: taxCodes[0]!, name: 'VAT 23%', rate: '0.2300', productType: 'simple', priority: 1000 });
    em.create(Tax, { code: taxCodes[1]!, name: 'VAT 5%', rate: '0.0500', productType: 'virtual', priority: 1000 });
    await em.flush();
    goods23 = await product('simple', '100.00');
    goods5 = await product('virtual', '50.00');
    await (h.container as unknown as { resolve<T>(name: string): T })
      .resolve<{ handle: { pricingGeneration: { bump(): Promise<void> } } }>('priceLists')
      .handle.pricingGeneration.bump();
  }, 120_000);

  beforeEach(emptyBasket);

  afterAll(async () => {
    if (!h) return;
    await emptyBasket();
    await setCharges('0.00', '0.00');
    await h.em().nativeUpdate(Organization, { id: TEST_ORGANIZATION_ID }, { vatStatus: 'vat_payer' });
    await h.em().nativeDelete(Tax, { code: { $in: taxCodes } });
    await teardownBackendServer(h);
  });

  it('makes 10 % off a 10 % cheaper order, with its VAT, from the basket to the invoice (DL1)', async () => {
    await setCharges('0.00', '0.00');
    await withPromotions([{ kind: 'percentage_off', value: 10 }], async () => {
      const { basket, preview, order } = await previewAndPlace();
      expect(basket).toMatchObject({
        subtotal: { amount: 150 },
        discount: { amount: 17.55 },
        grandTotal: { amount: 135 },
        vat: { subtotalGross: 175.5, discountNet: 15, grandTotalGross: 157.95 },
      });
      expect(figures(preview)).toEqual(figures(order));
      expect(order).toMatchObject({ subtotal: 150, subtotalGross: 175.5, discountTotal: 17.55, discountNet: 15, taxTotal: 22.95, total: 157.95 });
      expect(order.vatRows).toEqual([
        { taxRate: 0.05, netTotal: 45, vatAmount: 2.25, grossTotal: 47.25 },
        { taxRate: 0.23, netTotal: 90, vatAmount: 20.7, grossTotal: 110.7 },
      ]);
      expect(order.items.map((it) => [it.discountAmount, it.discountNet])).toEqual([[12.3, 10], [5.25, 5]]);
      expectRowsAddUp(order);
      for (const document of await expectDocumentsAgree(order)) {
        expect(document.netTotal).toBe(135);
        expect(document.vatSummary).toEqual(order.vatRows);
        expect(document.lines.map((l) => [l.lineKind, l.unitNetPrice, l.discountNet, l.netValue])).toEqual([
          ['goods', 100, 10, 90],
          ['goods', 50, 5, 45],
        ]);
      }
      const [stored] = await sql<{ vat_method: string }>(`select "vat_method" from "orders" where "id" = ?`, [order.id]);
      expect(stored!.vat_method).toBe('per_rate_discount');
    });
  });

  it('ends at 0.00 with the whole value off (DL2)', async () => {
    await setCharges('0.00', '0.00');
    await withPromotions([{ kind: 'percentage_off', value: 100 }], async () => {
      const { basket, preview, order } = await previewAndPlace();
      expect(basket).toMatchObject({ grandTotal: { amount: 0 }, vat: { grandTotalGross: 0 } });
      expect(figures(preview)).toEqual(figures(order));
      expect(order).toMatchObject({ discountTotal: 175.5, discountNet: 150, taxTotal: 0, total: 0 });
    });
  });

  it('adds up with two discounts, a delivery and a surcharge', async () => {
    await setCharges('15.99', '2.50');
    await withPromotions([{ kind: 'percentage_off', value: 7 }, { kind: 'amount_off', value: 13.37 }], async () => {
      const { basket, preview, order } = await previewAndPlace();
      expect(figures(preview)).toEqual(figures(order));
      expect(order.discountTotal).toBeGreaterThan(13.37);
      expect([basket.discount.amount, basket.vat.discountNet]).toEqual([order.discountTotal, order.discountNet]);
      expect([order.deliveryTotal, order.paymentSurcharge]).toEqual([15.99, 2.5]);
      expect(Number(moneySum(order.items.map((it) => it.discountAmount)))).toBe(order.discountTotal);
      expectRowsAddUp(order);
      const invoice = (await expectDocumentsAgree(order)).at(-1);
      expect(invoice!.lines.some((l) => l.lineKind === 'discount')).toBe(false);
      expect(Number(moneySum(invoice!.lines.map((l) => l.netValue)))).toBe(invoice!.netTotal);
    });
  });

  it('keeps the discount of an order placed before off the gross, on a line at 0 %', async () => {
    await setCharges('0.00', '0.00');
    await withPromotions([{ kind: 'percentage_off', value: 10 }], async () => {
      const { order } = await previewAndPlace();
      // The row as the previous version stored it: the whole VAT, and no discount on the lines.
      await sql(`update "orders" set "vat_method" = 'per_rate_charges', "tax_total" = 25.50 where "id" = ?`, [order.id]);
      await sql(`update "order_items" set "discount_amount" = 0, "discount_net" = 0 where "order_id" = ?`, [order.id]);
      const before = await call<Amounts>('GET', `/api/v1/orders/${order.id}`, STUB);
      expect(before).toMatchObject({ subtotalGross: 175.5, discountTotal: 17.55, discountNet: 17.55, taxTotal: 25.5, total: 157.95 });
      expectRowsAddUp(before);
      // The proforma this version opened has the discount on its lines, so it goes.
      await sql(`delete from "invoices" where "order_id" = ?`, [order.id]);
      const invoice = await call<Document>('POST', `/api/v1/admin/orders/${order.id}/invoices`, ADMIN_COOKIE, { kind: 'invoice' }, 201);
      expect([invoice.grossTotal, invoice.taxTotal]).toEqual([157.95, 25.5]);
      expect(invoice.lines.map((l) => [l.lineKind, l.taxRate, l.netValue])).toEqual([
        ['goods', 0.23, 100],
        ['goods', 0.05, 50],
        ['discount', 0, -17.55],
      ]);
    });
  });
});
