import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lineAmountHalfUp, roundHalfUp, vatByRate } from '@endora-commerce/contracts';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { Organization, Product, Tax } from '../../helpers/package-entities.js';
import { seedBasePriceSql } from '../../helpers/price-book-sql.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
} from '../../helpers/seed-commerce.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3290 — a quote with products at two VAT rates shows, before it is
 * accepted and while it waits for its order, the gross the order is charged:
 * each line at its product's own rate, for every kind of buyer.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const STUB = { b2b_session: 'stub-customer-session' };
type Cookies = Record<string, string>;

interface Quote {
  id: string;
  version: number;
  currentRevisionNumber: number;
  taxRate: number;
  taxRateStatus: string;
  items: Array<{ productId: string; quantity: number; agreedUnitPrice: number; taxRate: number }>;
}
interface Placed { subtotal: number; taxTotal: number; total: number; deliveryTotal: number; paymentSurcharge?: number }
interface Buyer { cookies: Cookies; organizationId: string; delivery: string; billing: string }

describe('Quote Requests — VAT per product (issue #3290)', () => {
  let h: BackendServerHandle;
  let goods: string;
  let course: string;
  const stamp = randomUUID().slice(0, 8);
  const taxCodes = [`quote-goods-${stamp}`, `quote-course-${stamp}`];

  async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, cookies: Cookies, payload?: Record<string, unknown>, status = 200, headers?: Record<string, string>): Promise<T> {
    const res = await h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}), ...(headers ? { headers } : {}) });
    expect(res.statusCode, `${method} ${url} ${res.body}`).toBe(status);
    return (res.json() as { data: T }).data;
  }
  const sql = <T>(statement: string, params: unknown[]): Promise<T[]> => h.em().getConnection().execute(statement, params) as Promise<T[]>;

  async function product(type: 'simple' | 'virtual'): Promise<string> {
    const { id } = await call<{ id: string }>(
      'POST',
      '/api/v1/admin/catalog/products',
      ADMIN,
      {
        sku: `QUOTE-VAT-${type}-${stamp}`,
        type,
        name: `Quote VAT ${type} ${stamp}`,
        description: '',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
        status: 'active',
        ...(type === 'virtual' ? { downloadUrl: 'https://example.test/course.pdf' } : {}),
      },
      201,
    );
    await h.em().nativeUpdate(Product, { id }, { manageStock: false });
    await seedBasePriceSql(h.em(), id, '20.00');
    return id;
  }

  async function company(vatStatus: 'vat_payer' | 'vat_exempt'): Promise<Buyer> {
    const [address] = await sql<{ organization_id: string }>(`select "organization_id" from "addresses" where "id" = ?`, [SEED_ADDRESS_BILLING_ID]);
    await h.em().nativeUpdate(Organization, { id: address!.organization_id }, { vatStatus });
    return { cookies: STUB, organizationId: address!.organization_id, delivery: SEED_ADDRESS_DELIVERY_ID, billing: SEED_ADDRESS_BILLING_ID };
  }

  async function privatePerson(): Promise<Buyer> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: { email: `quote-${randomUUID().slice(0, 8)}@example.test`, password: 'a-very-strong-pass', firstName: 'Anna', lastName: 'Nowak', acceptedTermsVersion: 'v1' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const cookie = /b2b_session=([^;]+)/.exec([res.headers['set-cookie']].flat().join('\n'))![1]!;
    const { organizationId } = (res.json() as { data: { customerAccount: { organizationId: string } } }).data.customerAccount;
    const [delivery, billing] = [randomUUID(), randomUUID()];
    for (const [id, kind] of [[delivery, 'delivery'], [billing, 'billing']]) {
      await sql(
        `insert into "addresses" ("id","organization_id","kind","recipient_name","street","city","postal_code","country","created_at","updated_at")
         values (?, ?, ?, 'Anna Nowak', 'Prosta 1', 'Warszawa', '00-001', 'PL', now(), now())`,
        [id, organizationId, kind],
      );
    }
    return { cookies: { b2b_session: decodeURIComponent(cookie) }, organizationId, delivery, billing };
  }

  /** The quote's gross as every screen and document computes it from the reply: VAT once per rate. */
  const grossOf = (quote: Quote): string =>
    vatByRate(
      quote.items.map((item) => ({
        net: lineAmountHalfUp(item.agreedUnitPrice, item.quantity),
        rate: quote.taxRateStatus === 'mixed' ? item.taxRate : quote.taxRate,
      })),
      'fraction',
    ).gross;

  async function pricedQuote(buyer: Buyer, lines: Array<{ productId: string; quantity: number; agreedUnitPrice: number }>): Promise<Quote> {
    const { id, version } = await call<Quote>(
      'POST',
      '/api/v1/quote-requests',
      buyer.cookies,
      { items: lines.map(({ productId, quantity }) => ({ productId, quantity })) },
      201,
    );
    await call('PATCH', `/api/v1/admin/quote-requests/${id}`, ADMIN, { items: lines }, 200, { 'if-match': `"${version}"` });
    return call<Quote>('GET', `/api/v1/quote-requests/${id}`, buyer.cookies);
  }

  async function orderFrom(buyer: Buyer, quote: Quote): Promise<Placed> {
    await call('POST', `/api/v1/quote-requests/${quote.id}/accept-revision`, buyer.cookies, { expectedRevisionNumber: quote.currentRevisionNumber });
    await call('POST', `/api/v1/quote-requests/${quote.id}/convert-to-order`, buyer.cookies, {});
    return call<Placed>(
      'POST',
      '/api/v1/orders',
      buyer.cookies,
      { deliveryAddressId: buyer.delivery, billingAddressId: buyer.billing, deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID },
      201,
    );
  }
  const goodsGross = (order: Placed): string => roundHalfUp(order.total - order.deliveryTotal - (order.paymentSurcharge ?? 0), 2);

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([customersManifest.settings!]);
    await call('PUT', '/api/v1/admin/settings/customers.allow_registration_without_organization/value', ADMIN, { scope: 'all', value: true });
    await seedCartForStubCustomer(h.em());
    const em = h.em();
    em.create(Tax, { code: taxCodes[0]!, name: 'VAT 23%', rate: '0.2300', productType: 'simple', priority: 1000 });
    em.create(Tax, { code: taxCodes[1]!, name: 'VAT 8%', rate: '0.0800', productType: 'virtual', priority: 1000 });
    await em.flush();
    goods = await product('simple');
    course = await product('virtual');
    await (h.container as unknown as { resolve<T>(name: string): T })
      .resolve<{ handle: { pricingGeneration: { bump(): Promise<void> } } }>('priceLists')
      .handle.pricingGeneration.bump();
  }, 120_000);

  afterAll(async () => {
    await company('vat_payer');
    await h.em().nativeDelete(Tax, { code: { $in: taxCodes } });
    await teardownBackendServer(h);
  });

  it.each([
    { who: 'a private person', buyer: privatePerson, rates: [0.23, 0.08], status: 'mixed', gross: '51.81' },
    { who: 'a company', buyer: () => company('vat_payer'), rates: [0.23, 0.08], status: 'mixed', gross: '51.81' },
    { who: 'a VAT-exempt company', buyer: () => company('vat_exempt'), rates: [0, 0], status: 'single', gross: '43.34' },
  ])('$who accepts the gross the order is charged', async ({ buyer: makeBuyer, rates, status, gross }) => {
    const buyer = await makeBuyer();
    const quote = await pricedQuote(buyer, [
      { productId: goods, quantity: 3, agreedUnitPrice: 11.115 },
      { productId: course, quantity: 1, agreedUnitPrice: 9.99 },
    ]);
    const forAdmin = await call<Quote>('GET', `/api/v1/admin/quote-requests/${quote.id}`, ADMIN);
    for (const read of [quote, forAdmin]) {
      expect(read.taxRateStatus).toBe(status);
      expect([goods, course].map((id) => read.items.find((item) => item.productId === id)!.taxRate)).toEqual(rates);
      expect(grossOf(read)).toBe(gross);
    }
    for (const [url, cookies] of [
      ['/api/v1/quote-requests', buyer.cookies],
      ['/api/v1/admin/quote-requests?scope=all&pageSize=100', ADMIN],
    ] as const) {
      expect((await call<Quote[]>('GET', url, cookies)).find((row) => row.id === quote.id)).toMatchObject({ taxRateStatus: status });
    }

    const order = await orderFrom(buyer, quote);
    expect(order.subtotal).toBe(43.34);
    expect(goodsGross(order)).toBe(gross);
    // The quote is the same after its order as it was before.
    expect(grossOf(await call<Quote>('GET', `/api/v1/quote-requests/${quote.id}`, buyer.cookies))).toBe(gross);
  });

  it('shows the rate of its products where a quote has only products at the lower rate', async () => {
    const buyer = await company('vat_payer');
    const quote = await pricedQuote(buyer, [{ productId: course, quantity: 10, agreedUnitPrice: 100 }]);
    expect(quote).toMatchObject({ taxRateStatus: 'single', taxRate: 0.08 });
    expect(grossOf(quote)).toBe('1080.00');
    expect(goodsGross(await orderFrom(buyer, quote))).toBe('1080.00');
  });
});
