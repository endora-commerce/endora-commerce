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
 * Issue #904 — the delivery and the payment surcharge are charged at the VAT
 * rates of the goods, and the preview, the order, the proforma and the invoice
 * are one set of figures. Goods: 100.00 net at 23 % and 50.00 net at 5 %,
 * delivery 15.99 gross (vector M1).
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
  total: number;
  vatRows: Array<{ taxRate: number; netTotal: number; vatAmount: number; grossTotal: number }>;
}
interface Document {
  id: string;
  netTotal: number;
  taxTotal: number;
  grossTotal: number;
  vatSummary: Amounts['vatRows'];
  lines: Array<{ lineKind: string | null; taxRate: number; netValue: number; grossValue: number }>;
}

describe('orders — delivery and surcharge at the goods’ VAT rates (#904) [integration]', () => {
  let h: BackendServerHandle;
  let goods23: string;
  let goods5: string;
  const stamp = randomUUID().slice(0, 8);
  const taxCodes = [`charges-23-${stamp}`, `charges-5-${stamp}`];
  const sql = <T>(statement: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;

  async function call<T>(method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: Record<string, unknown>, status = 200): Promise<T> {
    const res = await h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
    expect(res.statusCode, `${method} ${url} ${res.body}`).toBe(status);
    return (res.json() as { data: T }).data;
  }

  async function product(type: 'simple' | 'virtual', price: string, name: string = type): Promise<string> {
    const { id } = await call<{ id: string }>(
      'POST',
      '/api/v1/admin/catalog/products',
      { b2b_session: 'stub-admin-session' },
      {
        sku: `CHARGES-${name}-${stamp}`,
        type,
        name: `Charges ${name} ${stamp}`,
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

  /** Fills the basket (with both goods unless told), previews, places, and answers both sets of figures. */
  async function previewAndPlace(products = [goods23, goods5]): Promise<{ preview: Amounts; order: Amounts }> {
    for (const productId of products) {
      const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies: STUB, payload: { productId, quantity: 1 } });
      expect(added.statusCode, added.body).toBeLessThan(300);
    }
    const choice = {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    };
    const { deliveryAddressId: _address, ...previewed } = choice;
    const preview = await call<Amounts>('POST', '/api/v1/orders/preview-total', STUB, previewed);
    const placed = await call<Amounts>('POST', '/api/v1/orders', STUB, choice, 201);
    return { preview, order: await call<Amounts>('GET', `/api/v1/orders/${placed.id}`, STUB) };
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
    total: a.total,
    vatRows: a.vatRows,
  });

  /** The rows a net buyer reads and the rows a gross buyer reads each make the total. */
  function expectRowsAddUp(a: Amounts): void {
    const net = moneySum([a.subtotal, a.deliveryNet, a.paymentSurchargeNet, ...a.vatRows.map((r) => r.vatAmount)]);
    const gross = moneySum([a.subtotalGross, a.deliveryTotal, a.paymentSurcharge]);
    expect(Number(moneyDifference(net, a.discountTotal))).toBe(a.total);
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
  const chargeLines = (document: Document) =>
    document.lines
      .filter((line) => line.lineKind === 'delivery' || line.lineKind === 'payment_surcharge')
      .map((line) => [line.lineKind, line.taxRate, line.netValue, line.grossValue]);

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
    await h.em().nativeDelete(Promotion, { name: `Free delivery ${stamp}` });
    await h.em().nativeDelete(Tax, { code: { $in: taxCodes } });
    await teardownBackendServer(h);
  });

  it('splits the delivery over the goods’ rates, the same in the preview, the order, the proforma and the invoice (M1)', async () => {
    await setCharges('15.99', '0.00');
    const { preview, order } = await previewAndPlace();
    expect(figures(order)).toEqual({
      subtotal: 150,
      subtotalGross: 175.5,
      taxTotal: 27.74,
      deliveryTotal: 15.99,
      deliveryNet: 13.75,
      paymentSurcharge: 0,
      paymentSurchargeNet: 0,
      discountTotal: 0,
      total: 191.49,
      vatRows: [
        { taxRate: 0.05, netTotal: 55.08, vatAmount: 2.75, grossTotal: 57.83 },
        { taxRate: 0.23, netTotal: 108.67, vatAmount: 24.99, grossTotal: 133.66 },
      ],
    });
    expect(figures(preview)).toEqual(figures(order));
    expectRowsAddUp(order);
    for (const document of await expectDocumentsAgree(order)) {
      expect(document.vatSummary).toEqual(order.vatRows);
      expect(chargeLines(document)).toEqual([
        ['delivery', 0.05, 5.08, 5.33],
        ['delivery', 0.23, 8.67, 10.66],
      ]);
    }
    const [stored] = await sql<{ vat_method: string }>(`select "vat_method" from "orders" where "id" = ?`, [order.id]);
    expect(stored!.vat_method).toBe('per_rate_discount');
  });

  it('adds up on every document with a payment surcharge as well', async () => {
    await setCharges('19.99', '2.50');
    const { preview, order } = await previewAndPlace();
    expect(figures(preview)).toEqual(figures(order));
    expect([order.deliveryTotal, order.paymentSurcharge]).toEqual([19.99, 2.5]);
    expectRowsAddUp(order);
    const [, invoice] = await expectDocumentsAgree(order);
    expect(chargeLines(invoice!).map(([kind]) => kind)).toEqual(['delivery', 'delivery', 'payment_surcharge', 'payment_surcharge']);
  });

  it('lowers a surcharge the VAT method cannot charge on free goods, before the order is placed', async () => {
    await setCharges('0.00', '5.27');
    const { preview, order } = await previewAndPlace([await product('simple', '0.00', 'free')]);
    expect(figures(preview)).toEqual(figures(order));
    expect(order).toMatchObject({ subtotalGross: 0, paymentSurcharge: 5.26, paymentSurchargeNet: 4.28, taxTotal: 0.98, total: 5.26 });
    await expectDocumentsAgree(order);
  });

  it('charges a free delivery nothing and taxes nothing for it', async () => {
    await setCharges('15.99', '0.00');
    await promotionServiceFor(h).upsert({ name: `Free delivery ${stamp}`, kind: 'free_delivery', value: 0 });
    try {
      const { preview, order } = await previewAndPlace();
      expect(figures(preview)).toEqual(figures(order));
      expect(order).toMatchObject({ deliveryTotal: 0, deliveryNet: 0, discountTotal: 0, taxTotal: 25.5, total: 175.5 });
      const [, invoice] = await expectDocumentsAgree(order);
      expect(invoice!.lines.map((line) => line.lineKind)).toEqual(['goods', 'goods']);
    } finally {
      await h.em().nativeDelete(Promotion, { name: `Free delivery ${stamp}` });
    }
  });

  it('charges no VAT on the delivery of goods sold without VAT', async () => {
    await setCharges('15.99', '2.50');
    await h.em().nativeUpdate(Organization, { id: TEST_ORGANIZATION_ID }, { vatStatus: 'vat_exempt' });
    try {
      const { preview, order } = await previewAndPlace();
      expect(figures(preview)).toEqual(figures(order));
      expect(order).toMatchObject({ subtotal: 150, taxTotal: 0, deliveryNet: 15.99, paymentSurchargeNet: 2.5, total: 168.49 });
      expectRowsAddUp(order);
      await expectDocumentsAgree(order);
    } finally {
      await h.em().nativeUpdate(Organization, { id: TEST_ORGANIZATION_ID }, { vatStatus: 'vat_payer' });
    }
  });
});
