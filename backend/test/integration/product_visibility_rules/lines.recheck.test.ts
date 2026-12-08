import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN } from './fixtures.js';

const CODE = 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY';
const QR = '/api/v1/admin/quote-requests';

/**
 * Spec 202 checkpoint 3a QA re-check — probes of the fix round that `lines.edge` does not pin:
 * malformed ids on a quote modify answer 4xx alike for any operator, a missing variant answers a
 * restricted operator as a hidden one does (quote create and modify, order create), the platform
 * administrator keeps 404/409 on order create, a paired hidden line whose product is archived keeps
 * the catalogue's 409 (FR-042), and the admin reorder and clone answer a hidden archived product
 * with the visibility refusal.
 */
describe('order and quote line checks — fix-round probes (spec 202, QA 3a re-check)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  const inject = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    cookies: Record<string, string>,
    payload?: unknown,
    version?: number,
  ) => {
    const res = await h.app.inject({
      method,
      url,
      cookies,
      ...(payload !== undefined ? { payload: payload as never } : {}),
      ...(version !== undefined ? { headers: { 'if-match': `"${version}"` } } : {}),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
  };
  const orderBody = (items: Array<Record<string, unknown>>) => ({
    customerAccountId: TEST_CUSTOMER_ID,
    salesChannelId: fx.channelId,
    items,
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
    deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
    billingAddressId: SEED_ADDRESS_BILLING_ID,
  });
  const createOrder = (cookies: Record<string, string>, items: Array<Record<string, unknown>>) =>
    inject('POST', '/api/v1/admin/orders', cookies, orderBody(items));
  const createQuote = (cookies: Record<string, string>, items: Array<Record<string, unknown>>) =>
    inject('POST', QR, cookies, { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items });
  const sharedQuote = async (items: Array<Record<string, unknown>>) => {
    const made = await createQuote(ADMIN, items);
    expect(made.status, made.raw).toBe(201);
    const shared = await inject('POST', `${QR}/${made.body.data.id}/share`, ADMIN, undefined, made.body.data.version);
    expect(shared.status, shared.raw).toBe(200);
    return shared.body.data as { id: string; version: number; items: Array<{ id: string; productId: string; variantId: string | null; quantity: number }> };
  };
  const modify = (cookies: Record<string, string>, quote: { id: string; version: number }, items: Array<Record<string, unknown>>) =>
    inject('PATCH', `${QR}/${quote.id}`, cookies, { items }, quote.version);

  const refusedPaths = (res: { status: number; body: any; raw: string }) => { // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
    expect(res.status, res.raw).toBe(422);
    expect(res.body.error.code).toBe(CODE);
    return (res.body.error.details as Array<{ path: string }>).map((d) => d.path);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
  }, 5 * 60_000);

  beforeEach(async () => {
    await completeActiveBaskets();
  });

  afterAll(async () => {
    if (!h) return;
    await completeActiveBaskets();
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  const ghost = () => randomUUID();
  const archive = (id: string, at: Date | null) => sql(`update "products" set "archived_at" = ? where "id" = ?`, [at, id]);

  it('quote modify: invalid ids (non-UUID product, variant, line id, splitFromId) are 4xx, never 5xx, and alike for any spelling', async () => {
    const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 }]);
    const bad = [
      { productId: 'not-a-uuid', quantity: 1, agreedUnitPrice: 1 },
      { productId: SEED_PRODUCT_101_ID, variantId: 'nope', quantity: 1, agreedUnitPrice: 1 },
      { id: 'nope', productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 1 },
      { productId: SEED_PRODUCT_101_ID, splitFromId: 'nope', quantity: 1, agreedUnitPrice: 1 },
      { productId: '', quantity: 1, agreedUnitPrice: 1 },
      { productId: null, quantity: 1, agreedUnitPrice: 1 },
      { productId: SEED_PRODUCT_102_ID.slice(0, 35), quantity: 1, agreedUnitPrice: 1 },
    ];
    const statuses: number[] = [];
    for (const line of bad) {
      for (const who of [fx.restricted.cookies, ADMIN]) {
        const res = await modify(who, quote, [line]);
        expect(res.status, JSON.stringify(line) + res.raw).toBeLessThan(500);
        expect(res.status).toBeGreaterThanOrEqual(400);
        statuses.push(res.status);
      }
      // `id` and `splitFromId` are modify-only keys; the create schema strips them.
      if ('id' in line || 'splitFromId' in line) continue;
      const made = await createQuote(fx.restricted.cookies, [line]);
      expect(made.status, JSON.stringify(line) + made.raw).toBeLessThan(500);
      expect(made.status).toBeGreaterThanOrEqual(400);
    }
    // the same status for a restricted operator and the platform administrator: validation precedes the check
    for (let i = 0; i < statuses.length; i += 2) expect(statuses[i]).toBe(statuses[i + 1]);
  });

  it('a missing variant of a visible product and a hidden variant answer the restricted operator alike (quote create, order create)', async () => {
    const missingVariant = [{ productId: fx.cfg.id, variantId: ghost(), quantity: 1 }];
    const hiddenVariant = [{ productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 }];
    for (const make of [createQuote, createOrder]) {
      const a = await make(fx.restricted.cookies, missingVariant);
      const b = await make(fx.restricted.cookies, hiddenVariant);
      expect(refusedPaths(a)).toEqual(['items.0']);
      expect(refusedPaths(b)).toEqual(['items.0']);
      expect(a.body.error.message).toBe(b.body.error.message);
    }
  });

  it('quote modify: a missing variant on a new line and on a paired line answers like a hidden one', async () => {
    const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 }]);
    const kept = { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 };
    const a = await modify(fx.restricted.cookies, quote, [kept, { productId: fx.cfg.id, variantId: ghost(), quantity: 1, agreedUnitPrice: 1 }]);
    const b = await modify(fx.restricted.cookies, quote, [kept, { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1, agreedUnitPrice: 1 }]);
    expect(refusedPaths(a)).toEqual(['items.1']);
    expect(refusedPaths(b)).toEqual(['items.1']);
  });

  it('order create: the platform administrator is still told 404 for a missing and 409 for an archived product', async () => {
    const missing = await createOrder(ADMIN, [{ productId: ghost(), quantity: 1 }]);
    expect(missing.status, missing.raw).toBe(404);
    expect(missing.raw).not.toContain(CODE);
    try {
      await archive(SEED_PRODUCT_102_ID, new Date());
      const archived = await createOrder(ADMIN, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      expect(archived.status, archived.raw).toBe(409);
      expect(archived.raw).not.toContain(CODE);
      // the restricted operator: 422, no product id in the body
      const r = await createOrder(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      expect(refusedPaths(r)).toEqual(['items.0']);
      expect(r.raw).not.toContain(SEED_PRODUCT_102_ID);
    } finally {
      await archive(SEED_PRODUCT_102_ID, null);
    }
  });

  it('quote modify: a paired hidden line whose product is archived is not re-checked (FR-042); the answer is the catalogue 409, and removing it succeeds', async () => {
    const quote = await sharedQuote([
      { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 9 },
      { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
    ]);
    const lines = [
      { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 9 },
      { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
    ];
    try {
      await archive(SEED_PRODUCT_102_ID, new Date());
      const resend = await modify(fx.restricted.cookies, quote, lines);
      expect(resend.status, resend.raw).toBe(409);
      expect(resend.body.error.code).toBe('PRODUCT_ARCHIVED');
      expect(resend.status).not.toBe(422);
      const drop = await modify(fx.restricted.cookies, quote, [lines[1]!]);
      expect(drop.status, drop.raw).toBe(200);
    } finally {
      await archive(SEED_PRODUCT_102_ID, null);
    }
  });

  it('admin reorder and clone: a hidden archived product in the order answers the restricted operator 422 and the platform administrator as before', async () => {
    await completeActiveBaskets();
    const placed = await createOrder(ADMIN, [
      { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      { productId: SEED_PRODUCT_102_ID, quantity: 1 },
    ]);
    expect(placed.status, placed.raw).toBe(201);
    const id = placed.body.data.id as string;
    try {
      await archive(SEED_PRODUCT_102_ID, new Date());
      for (const path of ['reorder', 'clone-to-quote']) {
        const r = await inject('POST', `/api/v1/admin/orders/${id}/${path}`, fx.restricted.cookies);
        expect(r.status, path + r.raw).toBe(422);
        expect(r.body.error.code).toBe(CODE);
        expect(r.raw).not.toContain(SEED_PRODUCT_102_ID);
        const a = await inject('POST', `/api/v1/admin/orders/${id}/${path}`, ADMIN);
        expect(a.status, path + a.raw).toBeLessThan(500);
        await completeActiveBaskets();
      }
    } finally {
      await archive(SEED_PRODUCT_102_ID, null);
    }
  });
});
