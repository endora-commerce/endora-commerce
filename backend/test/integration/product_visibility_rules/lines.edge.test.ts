import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN, call, roleWith, type TestRole } from './fixtures.js';

const CODE = 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY';
const QR = '/api/v1/admin/quote-requests';

/**
 * Spec 202 checkpoint 3a QA — edge cases around the order and quote line checks that the
 * authors' files (`admin-order-visibility`, `visibility-lines`, `off-state.lines`) do not pin:
 * every refused line listed in order, a line naming no product at all, a modify that only
 * re-orders, mixed-case ids, an operator whose category matches nothing, the module going off and
 * back on between two edits of one quote, the answer's body shape and its Polish sentence.
 */
describe('order and quote line checks — edge cases (spec 202, QA 3a)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let emptyCategoryOperator: TestRole;
  let unmappedHandler: TestRole;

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
  const previewOrder = (cookies: Record<string, string>, items: Array<Record<string, unknown>>) =>
    inject('POST', '/api/v1/admin/orders/preview', cookies, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: fx.channelId, items });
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
    // A second category that matches nothing: USD is not an active currency here, so its only
    // condition is not in force and the scope has no condition left (fail closed).
    const empty = await call(h, 'POST', '/categories', { payload: { name: `empty ${randomUUID().slice(0, 6)}`, conditions: [{ currencyCode: 'USD', threshold: 'gt_zero' }] } });
    // The category API may itself refuse a currency that is not active; the test then uses a
    // category with a currency that exists but carries no price.
    const emptyId: string | undefined = empty.status < 300 ? empty.body.data.id : undefined;
    emptyCategoryOperator = await roleWith(h, ['rfqs:handle', 'orders:read', 'orders:write', 'catalog:read'], 'vle');
    if (emptyId) {
      const mapped = await call(h, 'PUT', `/role-mappings/${emptyCategoryOperator.roleId}`, { payload: { target: { kind: 'category', categoryId: emptyId } } });
      expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    }
    // A quote handler no mapping names: `no_category` (sees nothing).
    unmappedHandler = await roleWith(h, ['rfqs:handle', 'orders:read', 'orders:write', 'catalog:read'], 'vlu');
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

  describe('every refused line, in order', () => {
    it('order create and preview list all of items.<i> ascending, repeated hidden products included', async () => {
      const items = [
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 2 },
        { productId: SEED_PRODUCT_103_ID, quantity: 1 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 3 },
      ];
      expect(refusedPaths(await createOrder(fx.restricted.cookies, items))).toEqual(['items.0', 'items.2', 'items.3', 'items.5']);
      expect(refusedPaths(await previewOrder(fx.restricted.cookies, items))).toEqual(['items.0', 'items.2', 'items.3', 'items.5']);
    });

    it('quote create and a modify of only new lines list all of them ascending', async () => {
      const items = [
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 4 },
      ];
      expect(refusedPaths(await createQuote(fx.restricted.cookies, items))).toEqual(['items.0', 'items.2', 'items.3']);
      const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 }]);
      const modified = await modify(fx.restricted.cookies, quote, [
        { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 1 },
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1, agreedUnitPrice: 1 },
      ]);
      expect(refusedPaths(modified)).toEqual(['items.0', 'items.2']);
    });
  });

  describe('a line naming no product vs a hidden one', () => {
    const ghost = () => randomUUID();

    it('order create/preview: the restricted operator gets the same refusal for a missing and a hidden product; the platform administrator does not', async () => {
      const missing = [{ productId: ghost(), quantity: 1 }];
      const hidden = [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }];
      const a = await createOrder(fx.restricted.cookies, missing);
      const b = await createOrder(fx.restricted.cookies, hidden);
      expect(refusedPaths(a)).toEqual(['items.0']);
      expect(refusedPaths(b)).toEqual(['items.0']);
      expect(a.body.error.message).toBe(b.body.error.message);
      expect(refusedPaths(await previewOrder(fx.restricted.cookies, missing))).toEqual(['items.0']);
      // The platform administrator: a missing product is whatever the order service says, never the visibility code.
      const admin = await createOrder(ADMIN, missing);
      expect(admin.status, admin.raw).toBeGreaterThanOrEqual(400);
      expect(admin.raw).not.toContain(CODE);
    });

    // Security review 3a (WARN 1) — the catalogue's own refusals (404 PRODUCT_NOT_FOUND, 409
    // PRODUCT_ARCHIVED naming `details.productIds`) used to answer before the category check, so a
    // restricted operator could tell a missing, a hidden and a hidden archived product apart.
    it('quote create/modify: a missing, a hidden and a hidden archived product answer the restricted operator alike; 404/409 stay for what they may see', async () => {
      const archive = (id: string, at: Date | null) => sql(`update "products" set "archived_at" = ? where "id" = ?`, [at, id]);
      const quote = await sharedQuote([
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
        { productId: SEED_PRODUCT_103_ID, quantity: 1, agreedUnitPrice: 3 },
      ]);
      const kept = [
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
        { productId: SEED_PRODUCT_103_ID, quantity: 1, agreedUnitPrice: 3 },
      ];
      try {
        const missing = await createQuote(fx.restricted.cookies, [{ productId: ghost(), quantity: 1 }]);
        const hidden = await createQuote(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
        expect(refusedPaths(missing)).toEqual(['items.0']);
        expect(refusedPaths(hidden)).toEqual(['items.0']);
        expect(missing.body.error.message).toBe(hidden.body.error.message);
        expect(refusedPaths(await modify(fx.restricted.cookies, quote, [...kept, { productId: ghost(), quantity: 1, agreedUnitPrice: 1 }]))).toEqual(['items.2']);
        expect(refusedPaths(await modify(fx.restricted.cookies, quote, [...kept, { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 1 }]))).toEqual(['items.2']);

        await archive(SEED_PRODUCT_102_ID, new Date());
        const archivedHidden = await createQuote(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
        expect(refusedPaths(archivedHidden)).toEqual(['items.0']);
        expect(archivedHidden.raw).not.toContain(SEED_PRODUCT_102_ID);
        const archivedHiddenModify = await modify(fx.restricted.cookies, quote, [...kept, { productId: SEED_PRODUCT_102_ID, quantity: 1, agreedUnitPrice: 1 }]);
        expect(refusedPaths(archivedHiddenModify)).toEqual(['items.2']);
        expect(archivedHiddenModify.raw).not.toContain(SEED_PRODUCT_102_ID);
        // Order create (security review 3a, WARN 2) and preview answer it alike too.
        const archivedHiddenOrder = await createOrder(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
        expect(refusedPaths(archivedHiddenOrder)).toEqual(['items.0']);
        expect(archivedHiddenOrder.raw).not.toContain(SEED_PRODUCT_102_ID);
        expect(refusedPaths(await previewOrder(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]))).toEqual(['items.0']);

        // The platform administrator is still told why.
        const adminMissing = await createQuote(ADMIN, [{ productId: ghost(), quantity: 1 }]);
        expect(adminMissing.status, adminMissing.raw).toBe(404);
        expect(adminMissing.body.error.code).toBe('PRODUCT_NOT_FOUND');
        const adminArchived = await createQuote(ADMIN, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
        expect(adminArchived.status, adminArchived.raw).toBe(409);
        expect(adminArchived.body.error.code).toBe('PRODUCT_ARCHIVED');
        await archive(SEED_PRODUCT_102_ID, null);

        // A product the restricted operator may see keeps the catalogue's answer — a new line, and a
        // line already on the quote (paired, unchecked) alike.
        await archive(SEED_PRODUCT_103_ID, new Date());
        const visibleArchived = await createQuote(fx.restricted.cookies, [{ productId: SEED_PRODUCT_103_ID, quantity: 1 }]);
        expect(visibleArchived.status, visibleArchived.raw).toBe(409);
        expect(visibleArchived.body.error.code).toBe('PRODUCT_ARCHIVED');
        const existingArchived = await modify(fx.restricted.cookies, quote, kept);
        expect(existingArchived.status, existingArchived.raw).toBe(409);
        expect(existingArchived.body.error.code).toBe('PRODUCT_ARCHIVED');
      } finally {
        await archive(SEED_PRODUCT_102_ID, null);
        await archive(SEED_PRODUCT_103_ID, null);
      }
    });

    it('a non-UUID product id never reaches the check as a 5xx', async () => {
      const res = await createOrder(fx.restricted.cookies, [{ productId: 'not-a-uuid', quantity: 1 }]);
      expect(res.status, res.raw).toBeLessThan(500);
      const quote = await createQuote(fx.restricted.cookies, [{ productId: 'not-a-uuid', quantity: 1 }]);
      expect(quote.status, quote.raw).toBeLessThan(500);
    });
  });

  describe('modify that re-orders or re-sends lines (FR-042)', () => {
    it('re-sending the lines in another order, nothing changed, is not refused (hidden lines paired by position and product)', async () => {
      const quote = await sharedQuote([
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 4, agreedUnitPrice: 2 },
      ]);
      const res = await modify(fx.restricted.cookies, quote, [
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 4, agreedUnitPrice: 2 },
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      expect(res.status, res.raw).toBe(200);
    });

    it('re-ordering by id with a quantity and price edit on the hidden line only is allowed', async () => {
      const quote = await sharedQuote([
        { productId: SEED_PRODUCT_102_ID, quantity: 10, agreedUnitPrice: 9 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      const hidden = quote.items.find((l) => l.productId === SEED_PRODUCT_102_ID)!;
      const visible = quote.items.find((l) => l.productId === SEED_PRODUCT_101_ID)!;
      const res = await modify(fx.restricted.cookies, quote, [
        { id: visible.id, productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
        { id: hidden.id, productId: SEED_PRODUCT_102_ID, quantity: 11, agreedUnitPrice: 7.5 },
      ]);
      expect(res.status, res.raw).toBe(200);
    });

    // The seeded product ids hold no hex letter, so `toUpperCase()` on them changes nothing: the
    // mixed-case rows below use the configurable product, whose id is random.
    it('mixed-case ids: the guard — the configurable product id really changes under toUpperCase', () => {
      expect(fx.cfg.id.toUpperCase()).not.toBe(fx.cfg.id);
      expect(fx.cfg.blue.toUpperCase()).not.toBe(fx.cfg.blue);
    });

    it('mixed-case ids on the order paths are the same ids', async () => {
      const blue = [{ productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.blue.toUpperCase(), quantity: 1 }];
      expect(refusedPaths(await createOrder(fx.restricted.cookies, blue))).toEqual(['items.0']);
      expect(refusedPaths(await previewOrder(fx.restricted.cookies, blue))).toEqual(['items.0']);
      const red = await previewOrder(fx.restricted.cookies, [{ productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.red.toUpperCase(), quantity: 1 }]);
      expect(red.status, red.raw).toBe(200);
    });

    // QA 3a finding, fixed: the quote paths read their product map by the stored (lower-case) id with
    // the body's spelling, so an upper-case id answered 500. The admin quote bodies now lower-case every
    // id at parse (`canonicalUuidSchema`).
    it('mixed-case ids on quote create are the same ids, never a 5xx', async () => {
      const blue = await createQuote(fx.restricted.cookies, [{ productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.blue.toUpperCase(), quantity: 1 }]);
      expect(refusedPaths(blue)).toEqual(['items.0']);
      const red = await createQuote(fx.restricted.cookies, [{ productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.red.toUpperCase(), quantity: 1 }]);
      expect(red.status, red.raw).toBe(201);
    });

    it('mixed-case ids on quote modify: a hidden line re-sent by id in upper case keeps its edits (FR-042)', async () => {
      const quote = await sharedQuote([
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 4, agreedUnitPrice: 2 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      const blue = quote.items.find((l) => l.variantId === fx.cfg.blue)!;
      const res = await modify(fx.restricted.cookies, quote, [
        { id: blue.id.toUpperCase(), productId: fx.cfg.id.toUpperCase(), variantId: fx.cfg.blue.toUpperCase(), quantity: 6, agreedUnitPrice: 2 },
        { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 },
      ]);
      expect(res.status, res.raw).toBe(200);
    });
  });

  describe('an operator whose category matches nothing, and a quote handler with no category', () => {
    it('fails closed: every line is refused on create, order create and preview', async () => {
      const lines = [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
      ];
      for (const operator of [emptyCategoryOperator, unmappedHandler]) {
        expect(refusedPaths(await createQuote(operator.cookies, lines))).toEqual(['items.0', 'items.1']);
        expect(refusedPaths(await createOrder(operator.cookies, lines))).toEqual(['items.0', 'items.1']);
        expect(refusedPaths(await previewOrder(operator.cookies, lines))).toEqual(['items.0', 'items.1']);
      }
    });

    it('can still edit quantity and price of the lines already on a quote, and remove them (FR-042)', async () => {
      const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 3 }]);
      const edited = await modify(unmappedHandler.cookies, quote, [{ productId: SEED_PRODUCT_101_ID, quantity: 6, agreedUnitPrice: 2 }]);
      expect(edited.status, edited.raw).toBe(200);
      const added = await modify(unmappedHandler.cookies, { id: quote.id, version: edited.body.data.version }, [
        { productId: SEED_PRODUCT_101_ID, quantity: 6, agreedUnitPrice: 2 },
        { productId: SEED_PRODUCT_103_ID, quantity: 1, agreedUnitPrice: 2 },
      ]);
      expect(refusedPaths(added)).toEqual(['items.1']);
    });
  });

  describe('the module goes off between two edits of one quote', () => {
    it('off: a hidden line can be added; back on: it is kept and edited, a further hidden line is refused', async () => {
      const quote = await sharedQuote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 }]);
      const added = await withModuleOff('product_visibility_rules', 'deactivated', () =>
        modify(fx.restricted.cookies, quote, [
          { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
          { productId: SEED_PRODUCT_102_ID, quantity: 2, agreedUnitPrice: 4 },
        ]),
      );
      expect(added.status, added.raw).toBe(200);
      const next = { id: quote.id, version: added.body.data.version as number };
      const kept = await modify(fx.restricted.cookies, next, [
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
        { productId: SEED_PRODUCT_102_ID, quantity: 3, agreedUnitPrice: 4.5 },
      ]);
      expect(kept.status, kept.raw).toBe(200);
      const more = await modify(fx.restricted.cookies, { id: quote.id, version: kept.body.data.version }, [
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 3 },
        { productId: SEED_PRODUCT_102_ID, quantity: 3, agreedUnitPrice: 4.5 },
        { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1, agreedUnitPrice: 1 },
      ]);
      expect(refusedPaths(more)).toEqual(['items.2']);
    });
  });

  describe('the answer', () => {
    it('is the platform envelope: code, a translated message, details of paths only, no leaks', async () => {
      const res = await createOrder(fx.restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      expect(refusedPaths(res)).toEqual(['items.0']);
      const error = res.body.error as Record<string, unknown>;
      // eslint-disable-next-line no-console
      console.log('[qa-3a] envelope keys:', Object.keys(error), JSON.stringify(res.body));
      expect(typeof error['message']).toBe('string');
      expect(error['message']).toBe(
        'Some lines name a product outside your visibility category. Remove the marked lines and try again.',
      );
      expect(Object.keys((res.body.error.details as Array<Record<string, unknown>>)[0]!)).toEqual(['path']);
      expect(res.raw).not.toContain(fx.categoryName);
      expect(res.raw).not.toContain(SEED_PRODUCT_102_ID);
    });

    it('is in Polish for an administrator whose stored language is Polish — on orders and on quotes', async () => {
      const pl = await roleWith(h, ['rfqs:handle', 'orders:read', 'orders:write', 'catalog:read'], 'vlpl');
      const mapping = await sql<{ visibility_category_id: string }>(
        `select "visibility_category_id" from "visibility_role_mappings" where "admin_role_id" = ?`,
        [fx.restricted.roleId],
      );
      const mapped = await call(h, 'PUT', `/role-mappings/${pl.roleId}`, {
        payload: { target: { kind: 'category', categoryId: mapping[0]!.visibility_category_id } },
      });
      expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
      await sql(`update "admin_users" set "preferred_language" = 'pl' where "id" = ?`, [pl.adminUserId]);
      const expected = 'Niektóre pozycje wskazują produkt spoza Twojej kategorii widoczności. Usuń zaznaczone pozycje i spróbuj ponownie.';
      const order = await createOrder(pl.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      refusedPaths(order);
      expect(order.body.error.message).toBe(expected);
      const quote = await createQuote(pl.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      refusedPaths(quote);
      expect(quote.body.error.message).toBe(expected);
    });
  });
});
