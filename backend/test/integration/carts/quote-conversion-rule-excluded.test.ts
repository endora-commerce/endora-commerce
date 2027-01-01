import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, type OrderCommandPort } from '@endora-commerce/contracts';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setProductMinimum } from '../../helpers/order-minimum-fixture.js';
import { setupRuleExcludedFixture, type RuleExcludedFixture } from '../../helpers/rule-excluded-fixture.js';
import { makeOrganization } from '../related_payers/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T089 — FR-090 (US4-10, US4-12, US4-13; owner N1, H2 A,
 * 9b-C1, 9b-C3, D18, D21): an accepted quote's line whose product the channel's website rule alone
 * leaves out is **kept** from the conversion to the placed order, and nothing else is.
 *
 * - Kept on both accepted-quote conversions — the buyer's convert-to-order and the operator's
 *   prepare-customer-basket — in the cart view (available, judged on its minimums, **no product
 *   link**), the checkout total preview and the placement, whether the buyer checks out or the
 *   basket is placed through `orderCommandPort.place` under the buyer's own context (D18).
 * - Dropped or refused as today: a product absent for any other reason (channel status inactive,
 *   inactive, archived, deleted, outside its window, restricted to another organisation); a line
 *   whose claimed quote does not vouch at placement (issue #167: another organisation's quote, an
 *   already-ordered one, lines that do not match); a line bound to no quote, on every placement
 *   entry; `POST /cart/from-quote-request/:id` (9b-C3); and everything with
 *   `product_visibility_rules` off or the rule detached.
 * - The storefront still hides the product and refuses the buyer's own add (FR-051).
 *
 * Every quote is the buyer's own, raised through the buyer's route, priced by the operator and
 * accepted while its products were still on the channel; a buyer's own quote is shared with them
 * from the start (`specs/192-quote-request-draft-share/` concerns an operator's quote), so no
 * share call is needed. Only then are the products taken off the channel and given their other
 * reasons (`rule-excluded-fixture.ts`).
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const BUYER = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const CHECKOUT = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};

interface CartLine {
  id: string;
  productId: string;
  unavailable: boolean;
  unavailableReason: string | null;
  productSlug: string | null;
  minOrderQuantity?: number | null;
  belowMinimum?: unknown;
}
interface Reply {
  status: number;
  raw: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the envelope as each route answers it
  body: any;
}

describe('accepted-quote lines a website rule alone leaves out are kept (spec 202, T089)', () => {
  let h: BackendServerHandle;
  let fx: RuleExcludedFixture;
  let apiToken = '';

  /** Products: kept ones, and ones absent for another reason too. */
  const p: Record<string, { id: string; sku: string; slug: string }> = {};
  /** Accepted quotes, by scenario. */
  const q: Record<string, string> = {};
  /** A configurable product the rule leaves out, quoted on its variant A. */
  let configurable: Awaited<ReturnType<RuleExcludedFixture['configurable']>>;

  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(statement, params);
  const inject = async (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown): Promise<Reply> => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);

  /** A quote of the buyer's with these lines, priced by the operator and accepted by the buyer. */
  async function acceptedQuote(
    productIds: readonly string[],
    quantity = 7,
    variantId?: string,
  ): Promise<string> {
    const line = (productId: string) => ({ productId, ...(variantId ? { variantId } : {}), quantity });
    const created = await inject('POST', '/api/v1/quote-requests', CUSTOMER, {
      items: productIds.map((productId) => ({ ...line(productId), desiredUnitPrice: 12 })),
    });
    if (created.status !== 201) throw new Error(`acceptedQuote (create): ${created.status} ${created.raw}`);
    const rfq = created.body.data as { id: string; version: number };
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${rfq.id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${rfq.version}"` },
      payload: { items: productIds.map((productId) => ({ ...line(productId), agreedUnitPrice: 11.25 })) },
    });
    if (priced.statusCode !== 200) throw new Error(`acceptedQuote (price): ${priced.statusCode} ${priced.body}`);
    const detail = await inject('GET', `/api/v1/quote-requests/${rfq.id}`, CUSTOMER);
    const accepted = await inject('POST', `/api/v1/quote-requests/${rfq.id}/accept-revision`, CUSTOMER, {
      expectedRevisionNumber: detail.body.data.currentRevisionNumber,
    });
    if (accepted.status !== 200) throw new Error(`acceptedQuote (accept): ${accepted.status} ${accepted.raw}`);
    return rfq.id;
  }

  const cartView = async (): Promise<CartLine[]> => {
    const res = await inject('GET', '/api/v1/cart', CUSTOMER);
    expect(res.status, res.raw).toBe(200);
    return res.body.data.items as CartLine[];
  };
  const lineOf = (lines: CartLine[], productId: string) => lines.find((line) => line.productId === productId);
  const checkout = () => inject('POST', '/api/v1/orders', CUSTOMER, CHECKOUT);
  const previewTotal = () =>
    inject('POST', '/api/v1/orders/preview-total', CUSTOMER, {
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
    });
  const orderLines = async (orderId: string) =>
    (await sql<{ product_id: string }>(`select "product_id" from "order_items" where "order_id" = ?`, [orderId])).map((r) => r.product_id);
  const port = () => h.container.resolve<OrderCommandPort>('orderCommandPort');
  const asBuyer = <T>(fn: () => Promise<T>) =>
    runWithTenantContext(resolveTenantContext({ kind: 'customer', customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID }), fn);

  /** The line's product is kept: available, unlinked, and placed. */
  async function expectKeptThroughCheckout(productId: string): Promise<string> {
    const line = lineOf(await cartView(), productId);
    expect(line, `no line of ${productId}`).toBeDefined();
    expect(line!.unavailable).toBe(false);
    expect(line!.unavailableReason).toBeNull();
    // D21 / FR-051 — the product page still answers 404, so the line links nowhere.
    expect(line!.productSlug).toBeNull();
    const preview = await previewTotal();
    expect(preview.status, preview.raw).toBe(200);
    expect(preview.body.data.belowMinimumLines).toEqual([]);
    const placed = await checkout();
    expect(placed.status, placed.raw).toBe(201);
    expect(await orderLines(placed.body.data.id)).toContain(productId);
    return placed.body.data.id as string;
  }

  /** Not kept: the conversion refuses, or the line is absent, or it reads unavailable and placement refuses it. */
  async function expectNotKept(quoteId: string, productId: string): Promise<void> {
    const converted = await inject('POST', `/api/v1/quote-requests/${quoteId}/convert-to-order`, CUSTOMER, {});
    if (converted.status !== 200) {
      // Archived or deleted: the conversion itself answers, as today.
      expect(converted.status, converted.raw).toBe(409);
      expect(converted.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
      return;
    }
    const line = lineOf(await cartView(), productId);
    if (line === undefined) return;
    expect(line.unavailable).toBe(true);
    expect(line.productSlug).toBeNull();
    const placed = await checkout();
    expect(placed.status, placed.raw).toBe(404);
    expect(placed.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect(placed.body.error.details.cartItemIds).toContain(line.id);
  }

  /** The basket's quote marks rewritten, as a forged or stale basket would carry them. */
  const markBasket = async (cartId: string, quoteRequestId: string) => {
    await sql(`update "carts" set "source_quote_request_id" = ? where "id" = ?`, [quoteRequestId, cartId]);
    await sql(`update "cart_items" set "quote_request_id" = ? where "cart_id" = ?`, [quoteRequestId, cartId]);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await completeActiveBaskets();
    fx = await setupRuleExcludedFixture(h);
    for (const label of [
      'member',
      'kept',
      'keptAdmin',
      'keptPort',
      'keptMinimum',
      'storedActive',
      'everyLanguageOff',
      'storedInactive',
      'outsideWindow',
      'otherAudience',
      'inactive',
      'archived',
      'deleted',
      'notVouchedOrg',
      'notVouchedOrdered',
      'notVouchedLines',
      'portNotVouched',
      'unbound',
      'fromQuoteRequest',
      'offDeactivated',
      'offPlatform',
      'detached',
      'ungovernedNonMember',
    ]) {
      p[label] = await fx.product(label);
    }
    configurable = await fx.configurable('keptVariant');
    p['keptVariant'] = configurable;
    // Accepted while every product is still on the channel.
    const single = [
      'kept',
      'keptAdmin',
      'keptPort',
      'storedActive',
      'everyLanguageOff',
      'storedInactive',
      'outsideWindow',
      'otherAudience',
      'inactive',
      'archived',
      'deleted',
      'notVouchedOrg',
      'notVouchedOrdered',
      'notVouchedLines',
      'portNotVouched',
      'unbound',
      'offDeactivated',
      'offPlatform',
      'detached',
      'ungovernedNonMember',
    ];
    for (const label of single) q[label] = await acceptedQuote([p[label]!.id]);
    q['keptVariant'] = await acceptedQuote([configurable.id], 7, configurable.variantA);
    q['keptMinimum'] = await acceptedQuote([p['keptMinimum']!.id], 5);
    q['fromQuoteRequest'] = await acceptedQuote([p['member']!.id, p['fromQuoteRequest']!.id]);

    const minted = await inject('POST', '/api/v1/admin/api-keys', ADMIN, {
      name: `Rule-excluded intake ${randomUUID().slice(0, 8)}`,
      scopes: ['orders:read', 'orders:write'],
      binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: fx.channelId, customerAccountId: TEST_CUSTOMER_ID },
    });
    expect(minted.status, minted.raw).toBe(201);
    apiToken = minted.body.data.bearerToken as string;

    // Now the rule leaves every product but `member` out of the channel …
    await fx.exclude(...Object.entries(p).filter(([label]) => label !== 'member').map(([, product]) => product.id));
    // … and some are absent for another reason too.
    await fx.channelStatus(p['storedActive']!.id, 'active');
    await fx.channelStatus(p['everyLanguageOff']!.id, 'active');
    await fx.inactiveInEveryLanguage(p['everyLanguageOff']!.id);
    await fx.channelStatus(p['storedInactive']!.id, 'inactive');
    await fx.outsideWindow(p['outsideWindow']!.id);
    await fx.otherAudience(p['otherAudience']!.id);
    await fx.inactive(p['inactive']!.id);
    await fx.archive(p['archived']!.id);
    await fx.softDelete(p['deleted']!.id);
    // A minimum the accepted quantity (5) is below: the line is judged on it, and exempt while unchanged.
    await setProductMinimum(h.em(), p['keptMinimum']!.id, 10);
  }, 10 * 60_000);

  beforeEach(async () => {
    await completeActiveBaskets();
  });

  afterAll(async () => {
    if (!h) return;
    await completeActiveBaskets();
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('kept on every accepted-quote conversion (FR-090, US4-10, D21)', () => {
    it('the buyer’s convert-to-order: available, unlinked, previewed and placed', async () => {
      await convertQuoteRequestToCart(h, q['kept']!);
      await expectKeptThroughCheckout(p['kept']!.id);
    });

    it('the operator’s prepare-customer-basket, then the buyer’s checkout', async () => {
      const prepared = await inject('POST', `/api/v1/admin/quote-requests/${q['keptAdmin']}/prepare-customer-basket`, ADMIN, {});
      expect(prepared.status, prepared.raw).toBe(200);
      await expectKeptThroughCheckout(p['keptAdmin']!.id);
    });

    it('the line is judged on its minimums: reported, and exempt while the agreed quantity is unchanged', async () => {
      await convertQuoteRequestToCart(h, q['keptMinimum']!);
      const line = lineOf(await cartView(), p['keptMinimum']!.id)!;
      expect(line.unavailable).toBe(false);
      expect(line.minOrderQuantity).toBe(10);
      expect(line.belowMinimum ?? null).toBeNull();
      await expectKeptThroughCheckout(p['keptMinimum']!.id);
    });

    it('N1 — a stored channel status of active keeps the line', async () => {
      await convertQuoteRequestToCart(h, q['storedActive']!);
      await expectKeptThroughCheckout(p['storedActive']!.id);
    });

    it('a variant line: the quote’s line on variant A is kept through convert and checkout', async () => {
      await convertQuoteRequestToCart(h, q['keptVariant']!);
      const line = (await cartView()).find((item) => item.productId === configurable.id) as (CartLine & { variantId?: string | null }) | undefined;
      expect(line, 'no line of the configurable product').toBeDefined();
      expect(line!.variantId).toBe(configurable.variantA);
      const orderId = await expectKeptThroughCheckout(configurable.id);
      const variants = await sql<{ variant_id: string | null }>(
        `select "variant_id" from "order_items" where "order_id" = ? and "product_id" = ?`,
        [orderId, configurable.id],
      );
      expect(variants.map((r) => r.variant_id)).toEqual([configurable.variantA]);
    });

    it('H2 A / US4-12 — active on the channel row, inactive in every channel language: kept', async () => {
      await convertQuoteRequestToCart(h, q['everyLanguageOff']!);
      await expectKeptThroughCheckout(p['everyLanguageOff']!.id);
    });
  });

  describe('D18 — the port places a vouched quote-bound basket', () => {
    it('orderCommandPort.place under the buyer’s context keeps the line when the quote vouches', async () => {
      await convertQuoteRequestToCart(h, q['keptPort']!);
      const record = await asBuyer(() => port().place(BUYER, CHECKOUT));
      expect(await orderLines(record.id)).toContain(p['keptPort']!.id);
    });

    it('and refuses it, as for an absent product, when the claimed quote does not vouch', async () => {
      const cartId = await convertQuoteRequestToCart(h, q['portNotVouched']!);
      await sql(`update "cart_items" set "unit_price" = "unit_price" + 1 where "cart_id" = ?`, [cartId]);
      await expect(asBuyer(() => port().place(BUYER, CHECKOUT))).rejects.toMatchObject({
        statusCode: 404,
        code: ERROR_CODES.PRODUCT_NOT_FOUND,
      });
    });
  });

  describe('dropped or refused as today (FR-090: only the website rule is bypassed)', () => {
    it('N1 / US4-13 — a stored channel status of inactive', async () => {
      await expectNotKept(q['storedInactive']!, p['storedInactive']!.id);
    });

    it('9b-C1 — outside its publication window', async () => {
      await expectNotKept(q['outsideWindow']!, p['outsideWindow']!.id);
    });

    it('9b-C1 — restricted to another organisation', async () => {
      await expectNotKept(q['otherAudience']!, p['otherAudience']!.id);
    });

    it('inactive', async () => {
      await expectNotKept(q['inactive']!, p['inactive']!.id);
    });

    it('archived', async () => {
      await expectNotKept(q['archived']!, p['archived']!.id);
    });

    it('deleted', async () => {
      await expectNotKept(q['deleted']!, p['deleted']!.id);
    });

    it('a non-member of a channel no rule governs (FR-058)', async () => {
      await fx.detach();
      try {
        await expectNotKept(q['ungovernedNonMember']!, p['ungovernedNonMember']!.id);
      } finally {
        await fx.reattach();
      }
    });
  });

  describe('the quote origin is verified at placement (issue #167)', () => {
    it('a basket naming a quote of another organisation', async () => {
      await convertQuoteRequestToCart(h, q['notVouchedOrg']!);
      const other = await makeOrganization(h.em(), 'Rule-excluded other');
      const own = (await sql<{ organization_id: string }>(`select "organization_id" from "quote_requests" where "id" = ?`, [q['notVouchedOrg']]))[0]!
        .organization_id;
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [other, q['notVouchedOrg']]);
      try {
        expect(lineOf(await cartView(), p['notVouchedOrg']!.id)).toBeDefined();
        // Today's answer, unchanged by this spec: the basket is priced at a quote that no longer
        // binds for this organisation, which issue #167 refuses before the basket's products are
        // judged (`410 QUOTE_VALIDITY_ENDED`, `withdrawn` — the same token as a quote that is gone
        // or no longer in force, so nothing about the other organisation's quote is told). The
        // line is never placed.
        const before = (await sql<{ n: number }>(`select count(*)::int as n from "orders" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n;
        const placed = await checkout();
        expect(placed.status, placed.raw).toBe(410);
        expect(placed.body.error.code).toBe(ERROR_CODES.QUOTE_VALIDITY_ENDED);
        expect(placed.body.error.details.code).toBe('withdrawn');
        const after = (await sql<{ n: number }>(`select count(*)::int as n from "orders" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n;
        expect(after).toBe(before);
      } finally {
        await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [own, q['notVouchedOrg']]);
      }
    });

    it('an already-ordered quote', async () => {
      const first = await convertQuoteRequestToCart(h, q['notVouchedOrdered']!);
      await sql(`update "carts" set "status" = 'abandoned' where "id" = ?`, [first]);
      await convertQuoteRequestToCart(h, q['notVouchedOrdered']!);
      // The second basket of the quote is placed: the quote is ordered now.
      await expectKeptThroughCheckout(p['notVouchedOrdered']!.id);
      await sql(`update "carts" set "status" = 'active' where "id" = ?`, [first]);
      const placed = await checkout();
      expect(placed.status, placed.raw).toBe(404);
      expect(placed.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    });

    it('lines that do not match the quote', async () => {
      const cartId = await convertQuoteRequestToCart(h, q['notVouchedLines']!);
      await sql(`update "cart_items" set "unit_price" = "unit_price" + 1 where "cart_id" = ?`, [cartId]);
      const placed = await checkout();
      expect(placed.status, placed.raw).toBe(404);
      expect(placed.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    });
  });

  describe('no placement entry admits a line bound to no vouched quote', () => {
    it('the checkout and orderCommandPort.place refuse a plain line of the product', async () => {
      const cartId = await convertQuoteRequestToCart(h, q['unbound']!);
      await sql(`update "carts" set "source_quote_request_id" = null where "id" = ?`, [cartId]);
      await sql(
        `update "cart_items" set "quote_request_id" = null, "agreed_quantity" = null, "agreed_unit_price" = null, "agreed_currency" = null where "cart_id" = ?`,
        [cartId],
      );
      expect(lineOf(await cartView(), p['unbound']!.id)!.unavailable).toBe(true);
      const placed = await checkout();
      expect(placed.status, placed.raw).toBe(404);
      await expect(asBuyer(() => port().place(BUYER, CHECKOUT))).rejects.toMatchObject({ statusCode: 404 });
    });

    it('a line marked with a quote that does not vouch for it (another, already ordered quote) is not admitted', async () => {
      const cartId = await convertQuoteRequestToCart(h, q['unbound']!);
      await markBasket(cartId, q['kept']!);
      const placed = await checkout();
      expect(placed.status, placed.raw).toBe(404);
    });

    it('the API-key order intake refuses the product as today', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/external/orders',
        headers: { authorization: `Bearer ${apiToken}`, 'idempotency-key': `pvr9b-${randomUUID()}` },
        payload: { lines: [{ sku: p['unbound']!.sku, quantity: 1 }], ...CHECKOUT },
      });
      expect(res.statusCode, res.body).not.toBe(201);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    });
  });

  describe('the storefront is unchanged (FR-051)', () => {
    it('the product page, the listing and the buyer’s own add still answer as for an absent product', async () => {
      const page = await inject('GET', `/api/v1/catalog/products/${p['kept']!.slug}`, CUSTOMER);
      expect(page.status, page.raw).toBe(404);
      const listing = await inject('GET', `/api/v1/catalog/products?q=${encodeURIComponent(p['kept']!.sku)}&limit=50`, CUSTOMER);
      expect(listing.status, listing.raw).toBe(200);
      expect(listing.raw).not.toContain(p['kept']!.id);
      const add = await inject('POST', '/api/v1/cart/items', CUSTOMER, { productId: p['kept']!.id, quantity: 1 });
      expect(add.status, add.raw).toBe(404);
    });

    it('9b-C3 — POST /cart/from-quote-request/:id drops the line as not purchasable', async () => {
      const res = await inject('POST', `/api/v1/cart/from-quote-request/${q['fromQuoteRequest']}`, CUSTOMER);
      expect(res.status, res.raw).toBeLessThan(300);
      expect(res.body.data.droppedLines).toEqual([
        expect.objectContaining({ productId: p['fromQuoteRequest']!.id, reason: 'not_purchasable' }),
      ]);
      expect(lineOf(await cartView(), p['fromQuoteRequest']!.id)).toBeUndefined();
    });
  });

  describe('module off or rule detached ⇒ today (FR-090, FR-073, FR-058)', () => {
    it.each([
      ['deactivated', 'offDeactivated'],
      ['platform-unavailable', 'offPlatform'],
    ] as const)('with product_visibility_rules %s the line reads unavailable and placement refuses it', async (axis, label) => {
      await convertQuoteRequestToCart(h, q[label]!);
      await withModuleOff('product_visibility_rules', axis, async () => {
        const line = lineOf(await cartView(), p[label]!.id)!;
        expect(line.unavailable).toBe(true);
        const placed = await checkout();
        expect(placed.status, placed.raw).toBe(404);
        expect(placed.body.error.details.cartItemIds).toEqual([line.id]);
      });
    });

    it('after the rule is detached the line reads unavailable and placement refuses it', async () => {
      await convertQuoteRequestToCart(h, q['detached']!);
      await fx.detach();
      try {
        const line = lineOf(await cartView(), p['detached']!.id)!;
        expect(line.unavailable).toBe(true);
        const placed = await checkout();
        expect(placed.status, placed.raw).toBe(404);
      } finally {
        await fx.reattach();
      }
    });
  });
});
