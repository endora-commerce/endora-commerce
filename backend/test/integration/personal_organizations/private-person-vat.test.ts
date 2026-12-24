import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { roundHalfUp, type OrganizationCommandPort } from '@endora-commerce/contracts';
import { Migration20261224T141309OrganizationsPersonalVatStatus } from '@endora-commerce/mod-organizations/migrations';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { Product, Tax } from '../../helpers/package-entities.js';
import { seedBasePriceSql } from '../../helpers/price-book-sql.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID, seedCartForStubCustomer } from '../../helpers/seed-commerce.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, anyReasonId, resetReturnGraph } from '../returns/helpers.js';

/**
 * A private person is charged VAT like any other buyer, and every surface says
 * so with one amount: the listing, the product page, the basket, the preview,
 * the order and the quote. An account from before the change is corrected by the
 * migration; what it ordered before stays as it was. Issue #3123.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const NET = 98.49;
const GROSS = 121.14;

describe('a private person is charged VAT', () => {
  let h: BackendServerHandle;
  let productId: string;
  let slug: string;
  const taxCode = `private-vat-${randomUUID().slice(0, 8)}`;

  type Cookies = Record<string, string>;
  async function call<T>(method: 'GET' | 'POST' | 'PATCH', url: string, cookies: Cookies, payload?: Record<string, unknown>, status = 200, headers?: Record<string, string>): Promise<T> {
    const res = await h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}), ...(headers ? { headers } : {}) });
    expect(res.statusCode, `${method} ${url} ${res.body}`).toBe(status);
    return (res.json() as { data: T }).data;
  }
  const sql = <T>(statement: string, params: unknown[]): Promise<T[]> =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;

  async function register(): Promise<{ cookies: Cookies; organizationId: string; addressId: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: {
        email: `private-${randomUUID().slice(0, 8)}@example.test`,
        password: 'a-very-strong-pass',
        firstName: 'Anna',
        lastName: 'Nowak',
        acceptedTermsVersion: 'v1',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const cookie = /b2b_session=([^;]+)/.exec([res.headers['set-cookie']].flat().join('\n'))![1]!;
    const { organizationId } = (res.json() as { data: { customerAccount: { organizationId: string } } }).data.customerAccount;
    const addressId = randomUUID();
    for (const [id, kind] of [
      [addressId, 'delivery'],
      [randomUUID(), 'billing'],
    ]) {
      await sql(
        `insert into "addresses" ("id","organization_id","kind","recipient_name","street","city","postal_code","country","created_at","updated_at")
         values (?, ?, ?, 'Anna Nowak', 'Prosta 1', 'Warszawa', '00-001', 'PL', now(), now())`,
        [id, organizationId, kind],
      );
    }
    return { cookies: { b2b_session: decodeURIComponent(cookie) }, organizationId, addressId };
  }

  type Buyer = Awaited<ReturnType<typeof register>>;
  const vatStatusOf = async (buyer: Buyer): Promise<string> =>
    (await sql<{ vat_status: string }>(`select "vat_status" from "organizations" where "id" = ?`, [buyer.organizationId]))[0]!.vat_status;

  const methods = { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID };
  interface Totals { subtotal: number; taxTotal: number; total: number; deliveryTotal: number; paymentSurcharge?: number }
  const charged = (t: Totals): number => Number(roundHalfUp(t.total - t.deliveryTotal - (t.paymentSurcharge ?? 0), 2));

  const fillBasket = (buyer: Buyer) => call('POST', '/api/v1/cart/items', buyer.cookies, { productId, quantity: 1 });
  async function place(buyer: Buyer): Promise<Totals & { id: string }> {
    const billing = (
      await sql<{ id: string }>(`select "id" from "addresses" where "organization_id" = ? and "kind" = 'billing'`, [buyer.organizationId])
    )[0]!.id;
    return call('POST', '/api/v1/orders', buyer.cookies, { deliveryAddressId: buyer.addressId, billingAddressId: billing, ...methods }, 201);
  }
  const askQuote = (buyer: Buyer) =>
    call<{ id: string }>('POST', '/api/v1/quote-requests', buyer.cookies, { items: [{ productId, quantity: 1 }] }, 201);
  const quoteRate = async (buyer: Buyer, id: string): Promise<number> =>
    (await call<{ taxRate: number }>('GET', `/api/v1/quote-requests/${id}`, buyer.cookies)).taxRate;

  const basketGross = async (buyer: Buyer): Promise<number> =>
    (await call<{ vat: { grandTotalGross: number } }>('GET', '/api/v1/cart', buyer.cookies)).vat.grandTotalGross;
  /** A quote with an agreed net price the buyer accepted, and has not ordered from yet. */
  async function acceptedQuote(buyer: Buyer, agreedUnitPrice: number): Promise<string> {
    const { id } = await askQuote(buyer);
    const { version } = await call<{ version: number }>('GET', `/api/v1/quote-requests/${id}`, buyer.cookies);
    const items = [{ productId, quantity: 1, agreedUnitPrice }];
    await call('PATCH', `/api/v1/admin/quote-requests/${id}`, ADMIN, { items }, 200, { 'if-match': `"${version}"` });
    const { currentRevisionNumber } = await call<{ currentRevisionNumber: number }>('GET', `/api/v1/quote-requests/${id}`, buyer.cookies);
    await call('POST', `/api/v1/quote-requests/${id}/accept-revision`, buyer.cookies, { expectedRevisionNumber: currentRevisionNumber });
    return id;
  }

  async function migrate(): Promise<void> {
    const em = h.em();
    await em.transactional(async (tx) => {
      const migration = new Migration20261224T141309OrganizationsPersonalVatStatus(tx.getDriver(), tx.config);
      migration.setTransactionContext(tx.getTransactionContext()!);
      await migration.up();
      for (const query of migration.getQueries()) await tx.execute(query as string);
    });
  }

  /** The gross each surface shows or charges for one piece, the basket already holding it. */
  async function grossOnEverySurface(buyer: Buyer): Promise<Record<string, number>> {
    interface Shown { price: { amount: number }; vatRate: number }
    const gross = (p: Shown): number => Number(roundHalfUp(p.price.amount * (1 + p.vatRate), 2));
    const [listed] = await call<Shown[]>('GET', `/api/v1/catalog/products?ids=${productId}`, buyer.cookies);
    const page = await call<Shown>('GET', `/api/v1/catalog/products/${slug}`, buyer.cookies);
    const cart = await call<{ vat: { grandTotalGross: number } }>('GET', '/api/v1/cart', buyer.cookies);
    const preview = await call<Totals>('POST', '/api/v1/orders/preview-total', buyer.cookies, methods);
    const quote = await askQuote(buyer);
    const rate = await quoteRate(buyer, quote.id);
    const order = await place(buyer);
    return {
      listing: gross(listed!),
      productPage: gross(page),
      basket: cart.vat.grandTotalGross,
      preview: charged(preview),
      quote: Number(roundHalfUp(NET * (1 + rate), 2)),
      order: charged(order),
    };
  }
  const everywhere = (amount: number) => ({
    listing: amount,
    productPage: amount,
    basket: amount,
    preview: amount,
    quote: amount,
    order: amount,
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    await new ManifestReconciler(h.em()).apply([customersManifest.settings!]);
    const allowed = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/customers.allow_registration_without_organization/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(allowed.statusCode, allowed.body).toBe(200);
    // The seeded delivery and payment methods come with the stub's basket.
    await seedCartForStubCustomer(h.em());
    const em = h.em();
    em.create(Tax, { code: taxCode, name: taxCode, rate: '0.2300', productType: 'simple', priority: 1000 });
    await em.flush();
    const stamp = randomUUID().slice(0, 8);
    const created = await call<{ id: string; slug: string }>(
      'POST',
      '/api/v1/admin/catalog/products',
      ADMIN,
      {
        sku: `PRIVATE-VAT-${stamp}`,
        type: 'simple',
        name: `Private VAT ${stamp}`,
        description: '',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
        status: 'active',
      },
      201,
    );
    ({ id: productId, slug } = created);
    await h.em().nativeUpdate(Product, { id: productId }, { manageStock: false, returnable: true });
    await seedBasePriceSql(h.em(), productId, NET.toFixed(2));
    await (h.container as unknown as { resolve<T>(name: string): T })
      .resolve<{ handle: { pricingGeneration: { bump(): Promise<void> } } }>('priceLists')
      .handle.pricingGeneration.bump();
  }, 60_000);

  afterAll(async () => {
    await h.em().nativeDelete(Tax, { code: taxCode });
    await teardownBackendServer(h);
  });

  it('charges a newly registered one the same gross on every surface', async () => {
    const buyer = await register();
    expect(await vatStatusOf(buyer)).toBe('vat_payer');
    await fillBasket(buyer);
    // Issue #3123 — the price does not change by registering.
    const visitor = await call<{ price: { amount: number }; vatRate: number }>('GET', `/api/v1/catalog/products/${slug}`, {});
    expect(Number(roundHalfUp(visitor.price.amount * (1 + visitor.vatRate), 2))).toBe(GROSS);
    expect(await grossOnEverySurface(buyer)).toEqual(everywhere(GROSS));
  });

  it('charges an existing one after the migration, and leaves the earlier order, invoice and return as they were', async () => {
    const buyer = await register();
    // The account as an earlier release provisioned it.
    await sql(`update "organizations" set "vat_status" = 'vat_exempt' where "id" = ?`, [buyer.organizationId]);

    await fillBasket(buyer);
    const order = await place(buyer);
    expect(order).toMatchObject({ subtotal: NET, taxTotal: 0 });
    await sql(`update "orders" set "status" = 'completed', "completed_at" = now(), "payment_status" = 'paid' where "id" = ?`, [order.id]);
    await call('POST', `/api/v1/admin/orders/${order.id}/invoices`, ADMIN_COOKIE, { kind: 'invoice' }, 201);
    const [line] = await sql<{ id: string }>(`select "id" from "order_items" where "order_id" = ?`, [order.id]);
    const returned = await call<{ id: string }>(
      'POST',
      '/api/v1/returns',
      buyer.cookies,
      { orderId: order.id, kind: 'return', lines: [{ orderItemId: line!.id, quantity: 1, reasonId: await anyReasonId(h.em()) }] },
      201,
    );
    const quote = await askQuote(buyer);
    expect(await quoteRate(buyer, quote.id)).toBe(0);

    const accepted = await acceptedQuote(buyer, 80);
    expect(await quoteRate(buyer, accepted)).toBe(0);
    // A basket saved before the upgrade.
    await fillBasket(buyer);
    expect(await basketGross(buyer)).toBe(NET);

    /** Every stored value of the order and of the documents made from it. */
    const documents = async (): Promise<Record<string, unknown>> => ({
      order: await sql(`select * from "orders" where "id" = ?`, [order.id]),
      lines: await sql(`select * from "order_items" where "order_id" = ?`, [order.id]),
      invoices: await sql(`select * from "invoices" where "order_id" = ?`, [order.id]),
      invoiceLines: await sql(
        `select l.* from "invoice_lines" l join "invoices" i on i."id" = l."invoice_id" where i."order_id" = ? order by l."id"`,
        [order.id],
      ),
      returns: await sql(`select * from "return_cases" where "order_id" = ?`, [order.id]),
      returnLines: await sql(`select * from "return_case_items" where "return_case_id" = ?`, [returned.id]),
      shown: await call('GET', `/api/v1/orders/${order.id}`, buyer.cookies),
    });
    const before = await documents();
    for (const [name, rows] of Object.entries(before)) expect(rows, name).not.toEqual([]);

    await migrate();

    expect(await vatStatusOf(buyer)).toBe('vat_payer');
    expect(await documents()).toEqual(before);
    // The quote keeps its net price and shows VAT from now on.
    expect(await quoteRate(buyer, quote.id)).toBe(0.23);
    // The saved basket follows without the buyer touching it.
    expect(await basketGross(buyer)).toBe(GROSS);
    expect(await grossOnEverySurface(buyer)).toEqual(everywhere(GROSS));
    // The accepted quote keeps its agreed net price, and its order is charged VAT.
    expect(await quoteRate(buyer, accepted)).toBe(0.23);
    await call('POST', `/api/v1/quote-requests/${accepted}/convert-to-order`, buyer.cookies, {});
    const fromQuote = await place(buyer);
    expect(fromQuote).toMatchObject({ subtotal: 80, taxTotal: 18.4 });
    expect(charged(fromQuote)).toBe(98.4);
  });

  // The entry each Command really writes, so that a change of its shape is noticed here.
  it.each<[string, (organizationId: string) => Promise<unknown>]>([
    [
      'the admin panel',
      (id) => call('PATCH', `/api/v1/admin/organizations/${id}`, ADMIN, { vatStatus: 'vat_exempt' }),
    ],
    [
      'an integration',
      (id) =>
        (h.container as unknown as { resolve<T>(name: string): T })
          .resolve<OrganizationCommandPort>('organizationCommandPort')
          .update(id, { vatStatus: 'vat_exempt' }),
    ],
  ])('keeps the exemption set through %s', async (_who, exempt) => {
    const [decided, byDefault] = [await register(), await register()];
    await exempt(decided.organizationId);
    await sql(`update "organizations" set "vat_status" = 'vat_exempt' where "id" = ?`, [byDefault.organizationId]);
    expect(await vatStatusOf(decided)).toBe('vat_exempt');
    await migrate();
    expect(await vatStatusOf(decided)).toBe('vat_exempt');
    expect(await vatStatusOf(byDefault)).toBe('vat_payer');
  });
});
