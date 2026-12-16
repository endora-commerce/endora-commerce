import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupVisibilityLinesFixture, tier, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { setupRuleExcludedFixture, type RuleExcludedFixture } from '../../helpers/rule-excluded-fixture.js';
import { ADMIN, settleFlags } from '../product_visibility_rules/fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T090 — FR-091 (Q3, 9b-C1, 9b-C2, US4-12, US4-13): the
 * administrator's order paths accept a product absent from the order's channel **only** because
 * its website rule leaves it out, and nothing else.
 *
 * - Accepted (Q3): admin order create (its working basket and its placement), the admin preview
 *   and the admin clone-to-quote; so is a product active on the channel row and inactive in every
 *   channel language (H2 A / US4-12).
 * - Admin reorder seeds it, as today (no channel filter), and the customer's own later checkout of
 *   that basket refuses it, as today (9b-C2).
 * - Still refused, with today's answer, on create, preview and clone: a stored channel status of
 *   inactive (US4-13), outside the publication window and restricted to another organisation
 *   (9b-C1), and an inactive product.
 * - A restricted administrator meets the visibility-category check first (FR-091, FR-037, FR-039).
 * - With `product_visibility_rules` off, on either axis, every path answers as today.
 *
 * The orders cloned and reordered here were placed while their products were still on the
 * channel; only then are the products taken off it (`rule-excluded-fixture.ts`).
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const NOT_OFFERED = ['PRODUCT_NOT_IN_SALES_CHANNEL', 'PRODUCT_NOT_VISIBLE_TO_CUSTOMER', 'PRODUCT_NOT_FOUND'];

interface Reply {
  status: number;
  raw: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the envelope as each route answers it
  body: any;
}

describe('admin order paths accept a product only the website rule leaves out (spec 202, T090)', () => {
  let h: BackendServerHandle;
  let lines: VisibilityLinesFixture;
  let fx: RuleExcludedFixture;
  const p: Record<string, { id: string; sku: string }> = {};
  /** Orders placed before the products left the channel, by product label. */
  const o: Record<string, string> = {};

  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(statement, params);
  const inject = async (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown): Promise<Reply> => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  const orderCount = async () =>
    (await sql<{ n: number }>(`select count(*)::int as n from "orders" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n;

  const create = (productId: string, cookies: Record<string, string> = ADMIN) =>
    inject('POST', '/api/v1/admin/orders', cookies, {
      customerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: fx.channelId,
      items: [{ productId, quantity: 1 }],
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
    });
  const preview = (productId: string) =>
    inject('POST', '/api/v1/admin/orders/preview', ADMIN, {
      customerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: fx.channelId,
      items: [{ productId, quantity: 1 }],
    });
  const cloneToQuote = (orderId: string) => inject('POST', `/api/v1/admin/orders/${orderId}/clone-to-quote`, ADMIN);
  const orderLines = async (orderId: string) =>
    (await sql<{ product_id: string }>(`select "product_id" from "order_items" where "order_id" = ?`, [orderId])).map((r) => r.product_id);
  const quoteLines = async (quoteRequestId: string) =>
    (await sql<{ product_id: string }>(`select "product_id" from "quote_request_items" where "quote_request_id" = ?`, [quoteRequestId])).map(
      (r) => r.product_id,
    );

  async function expectAccepted(label: string): Promise<void> {
    const id = p[label]!.id;
    const created = await create(id);
    expect(created.status, created.raw).toBe(201);
    expect(await orderLines(created.body.data.id)).toEqual([id]);
    await completeActiveBaskets();

    const previewed = await preview(id);
    expect(previewed.status, previewed.raw).toBe(200);
    expect(previewed.body.data.messages ?? []).toEqual([]);

    const cloned = await cloneToQuote(o[label]!);
    expect(cloned.status, cloned.raw).toBeLessThan(300);
    expect(await quoteLines(cloned.body.data.quoteRequestId)).toEqual([id]);
  }

  async function expectRefusedAsToday(label: string): Promise<void> {
    const id = p[label]!.id;
    const before = await orderCount();
    const created = await create(id);
    expect(created.status, created.raw).toBe(404);
    expect(created.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
    expect(await orderCount()).toBe(before);
    await completeActiveBaskets();

    const previewed = await preview(id);
    expect(previewed.status, previewed.raw).toBe(200);
    const messages = (previewed.body.data.messages ?? []) as Array<{ productId: string; code: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0]!.productId).toBe(id);
    expect(NOT_OFFERED).toContain(messages[0]!.code);

    const cloned = await cloneToQuote(o[label]!);
    expect(cloned.status, cloned.raw).toBe(404);
    expect(cloned.body.error.code).toBe(ERROR_CODES.PRODUCT_NOT_FOUND);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await completeActiveBaskets();
    lines = await setupVisibilityLinesFixture(h);
    fx = await setupRuleExcludedFixture(h);
    const labels = [
      'kept',
      'everyLanguageOff',
      'reordered',
      'storedInactive',
      'outsideWindow',
      'otherAudience',
      'inactive',
      'restricted',
      'offDeactivated',
      'offPlatform',
    ];
    for (const label of labels) {
      p[label] = await fx.product(label);
      const placed = await create(p[label]!.id);
      if (placed.status !== 201) throw new Error(`admin-order-rule-excluded (order ${label}): ${placed.status} ${placed.raw}`);
      o[label] = placed.body.data.id as string;
      await completeActiveBaskets();
    }
    await fx.exclude(...labels.map((label) => p[label]!.id));
    await fx.channelStatus(p['everyLanguageOff']!.id, 'active');
    await fx.inactiveInEveryLanguage(p['everyLanguageOff']!.id);
    await fx.channelStatus(p['storedInactive']!.id, 'inactive');
    await fx.outsideWindow(p['outsideWindow']!.id);
    await fx.otherAudience(p['otherAudience']!.id);
    await fx.inactive(p['inactive']!.id);
  }, 10 * 60_000);

  beforeEach(async () => {
    await completeActiveBaskets();
  });

  afterAll(async () => {
    if (!h) return;
    await completeActiveBaskets();
    await fx?.teardown();
    await lines?.teardown();
    await teardownBackendServer(h);
  });

  it('Q3 — create, preview and clone-to-quote accept a product only the rule leaves out', async () => {
    await expectAccepted('kept');
  });

  it('H2 A / US4-12 — active on the channel row, inactive in every channel language: accepted', async () => {
    await expectAccepted('everyLanguageOff');
  });

  it('9b-C2 — admin reorder seeds it, and the customer’s own later checkout refuses it as today', async () => {
    const reordered = await inject('POST', `/api/v1/admin/orders/${o['reordered']}/reorder`, ADMIN);
    expect(reordered.status, reordered.raw).toBe(200);
    const basket = await inject('GET', '/api/v1/cart', CUSTOMER);
    const line = (basket.body.data.items as Array<{ id: string; productId: string; unavailable: boolean }>).find(
      (item) => item.productId === p['reordered']!.id,
    );
    expect(line, basket.raw).toBeDefined();
    expect(line!.unavailable).toBe(true);
    const placed = await inject('POST', '/api/v1/orders', CUSTOMER, {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
    expect(placed.status, placed.raw).toBe(404);
    expect(placed.body.error.details.cartItemIds).toEqual([line!.id]);
  });

  describe('still refused as today (FR-091: only the website rule is bypassed)', () => {
    it('R4 / US4-13 — a stored channel status of inactive', async () => {
      await expectRefusedAsToday('storedInactive');
    });

    it('9b-C1 — outside its publication window', async () => {
      await expectRefusedAsToday('outsideWindow');
    });

    it('9b-C1 — restricted to another organisation', async () => {
      await expectRefusedAsToday('otherAudience');
    });

    it('an inactive product', async () => {
      await expectRefusedAsToday('inactive');
    });
  });

  it('a restricted administrator meets the visibility-category check first (FR-037, FR-039)', async () => {
    const id = p['restricted']!.id;
    // No EUR price: outside the "EUR > 0" category.
    const refused = await create(id, lines.restricted.cookies);
    expect(refused.status, refused.raw).toBe(422);
    expect(refused.body.error.code).toBe('PRODUCT_NOT_IN_VISIBILITY_CATEGORY');
    await completeActiveBaskets();
    await lines.setBase(id, 'EUR', { product: tier('5'), variants: {} });
    await settleFlags(h);
    try {
      const accepted = await create(id, lines.restricted.cookies);
      expect(accepted.status, accepted.raw).toBe(201);
    } finally {
      await lines.setBase(id, 'EUR', { product: [], variants: {} });
      await settleFlags(h);
    }
  });

  it.each([
    ['deactivated', 'offDeactivated'],
    ['platform-unavailable', 'offPlatform'],
  ] as const)('with product_visibility_rules %s every path answers as today', async (axis, label) => {
    await withModuleOff('product_visibility_rules', axis, async () => {
      await expectRefusedAsToday(label);
    });
  });
});
