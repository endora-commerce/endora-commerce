import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { acceptedQuoteRequest, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN, makeAddress, makeOrganization } from './fixtures.js';

/**
 * Issue #3309 — an order placed from a quote is paid by the payer the quote names. The checkout reads
 * that payer from the preview and placement holds the order to it; a payer that cannot pay any more
 * stops the order. A quote that names nobody leaves the choice to the buyer, as before.
 */
const X = TEST_ORGANIZATION_ID;
const CUSTOMER = { b2b_session: 'stub-customer-session' };

describe('an order from a quote is paid by the quote\'s payer (issue #3309)', () => {
  let h: BackendServerHandle;
  /** Two linked payers, one linked on its own terms, and a company X has no link to — as a head office named before the change. */
  const payers = { y: '', z: '', ownTerms: '', unlinked: '' };
  const billing: Record<string, string> = {};
  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;

  /**
   * An accepted quote of X naming `payer`, in the buyer's basket. A payer no operator can pick now —
   * nobody, or a company without a link — is written by hand: only a quote from before has one.
   */
  async function quoteInBasket(payer: string | null): Promise<void> {
    const pickable = payer !== null && payer !== payers.unlinked;
    const { id } = await acceptedQuoteRequest(h, { quantity: 2, payerOrganizationId: pickable ? payer : X });
    if (!pickable) await sql(`update "quote_requests" set "payer_organization_id" = ? where "id" = ?`, [payer, id]);
    await convertQuoteRequestToCart(h, id);
  }

  const paidBy = (payer: string | null) =>
    payer === null
      ? { billingAddressId: SEED_ADDRESS_BILLING_ID }
      : { billingAddressId: billing[payer], payerOrganizationId: payer };

  const place = (payer: string | null) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        ...paidBy(payer),
      },
    });

  async function previewedPayer(named?: string): Promise<unknown> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders/preview-total',
      cookies: CUSTOMER,
      payload: { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID, ...(named === undefined ? {} : { payerOrganizationId: named }) },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data.quotePayer;
  }

  async function expectRefused(payer: string | null, token: string): Promise<void> {
    const count = async () => (await sql<{ n: number }>(`select count(*)::int as n from orders where organization_id = ?`, [X]))[0]!.n;
    const before = await count();
    const res = await place(payer);
    expect([res.statusCode, res.json().error.code, res.json().error.details]).toEqual([422, 'QUOTE_PAYER_NOT_USABLE', { code: token }]);
    expect(await count()).toBe(before);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    const setting = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(setting.statusCode, setting.body).toBe(200);
    for (const key of ['y', 'z', 'ownTerms', 'unlinked'] as const) {
      payers[key] = await makeOrganization(h.em(), `Quote payer ${key}`);
      billing[payers[key]] = await makeAddress(h.em(), payers[key], 'billing');
      if (key === 'unlinked') continue;
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${X}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: payers[key], ...(key === 'ownTerms' ? { commercialTerms: 'payer' } : {}) },
      });
      expect(link.statusCode, link.body).toBe(201);
    }
  }, 180_000);

  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('keeps the payer the quote names: no other, and not the buyer', async () => {
    await quoteInBasket(payers.y);
    expect(await previewedPayer()).toEqual({ payerOrganizationId: payers.y, refusal: null });
    await expectRefused(payers.z, 'mismatch');
    await expectRefused(null, 'mismatch');
    const placed = await place(payers.y);
    expect(placed.statusCode, placed.body).toBe(201);
    expect(placed.json().data.payer).toMatchObject({ organizationId: payers.y });
  });

  it('keeps the buyer where the quote names the buyer', async () => {
    await quoteInBasket(X);
    expect(await previewedPayer()).toEqual({ payerOrganizationId: null, refusal: null });
    await expectRefused(payers.y, 'mismatch');
    const placed = await place(null);
    expect(placed.statusCode, placed.body).toBe(201);
    expect(placed.json().data.payer ?? null).toBeNull();
  });

  it('leaves the choice to the buyer where the quote names nobody', async () => {
    await quoteInBasket(null);
    expect(await previewedPayer()).toBeNull();
    const placed = await place(payers.z);
    expect(placed.statusCode, placed.body).toBe(201);
    expect(placed.json().data.payer).toMatchObject({ organizationId: payers.z });
  });

  it('stops the order when the named payer has no link, whoever the order names', async () => {
    await quoteInBasket(payers.unlinked);
    expect(await previewedPayer()).toEqual({ payerOrganizationId: payers.unlinked, refusal: 'not_usable' });
    await expectRefused(payers.unlinked, 'not_usable');
    await expectRefused(null, 'not_usable');
  });

  it('sends the buyer to the cart for a payer on its own terms, and keeps the quoted price there', async () => {
    const lines = async () => {
      const cart = await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: CUSTOMER });
      expect(cart.statusCode, cart.body).toBe(200);
      return (cart.json().data.items as Array<{ productId: string; quantity: number; unitPrice: { amount: number } }>).map(
        ({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice: unitPrice.amount }),
      );
    };
    await quoteInBasket(payers.ownTerms);
    const quoted = [{ productId: SEED_PRODUCT_101_ID, quantity: 2, unitPrice: 11.25 }];
    expect(await lines()).toEqual(quoted);
    expect(await previewedPayer()).toEqual({ payerOrganizationId: payers.ownTerms, refusal: 'choose_in_cart' });
    await expectRefused(payers.ownTerms, 'choose_in_cart');

    const buyingFor = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/cart/buying-for',
      cookies: CUSTOMER,
      payload: { payerOrganizationId: payers.ownTerms },
    });
    expect(buyingFor.statusCode, buyingFor.body).toBe(200);
    // A cart bought for a payer names that payer, in the preview too (spec 182 FR-117).
    expect(await previewedPayer(payers.ownTerms)).toEqual({ payerOrganizationId: payers.ownTerms, refusal: null });
    expect(await lines()).toEqual(quoted);
    const placed = await place(payers.ownTerms);
    expect(placed.statusCode, placed.body).toBe(201);
    expect(placed.json().data.payer).toMatchObject({ organizationId: payers.ownTerms });
    const [line] = await sql<{ unit_price: string }>(`select "unit_price" from "order_items" where "order_id" = ?`, [placed.json().data.id]);
    expect(Number(line!.unit_price)).toBe(11.25);
  });

  it('stops the order when related_payers is off, and is back when it is on', async () => {
    await quoteInBasket(payers.y);
    await withModuleOff('related_payers', 'deactivated', async () => {
      expect(await previewedPayer()).toEqual({ payerOrganizationId: payers.y, refusal: 'not_usable' });
      await expectRefused(null, 'not_usable');
    });
    expect((await place(payers.y)).statusCode).toBe(201);
  });

  it('holds only while the basket is the quote\'s: an ordinary basket has no quote payer', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      cookies: CUSTOMER,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await previewedPayer()).toBeNull();
  });
});
