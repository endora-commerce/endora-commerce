import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AdminProductVisibilityPort } from '@endora-commerce/contracts';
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
import { setupVisibilityLinesFixture, tier, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN, call, flagsOf, roleWith, scopePort, settleFlags, type TestRole } from './fixtures.js';

const CODE = 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY';
const QR = '/api/v1/admin/quote-requests';
const AXES = ['deactivated', 'platform-unavailable'] as const;
const PORT_METHODS = ['resolveScope', 'checkLines', 'assertLinesInCategory', 'noFixedPrice', 'filterVisible'] as const;
const CATALOG_MARK = 'line-catalog';

/**
 * Spec 202 T088 (FR-073, SC-003; Constitution XVII) — with `product_visibility_rules` off, on
 * either axis, the order paths (admin create, preview, reorder, clone-to-quote) and the operator
 * quote create and modify refuse nothing a restricted administrator sends, and no answer carries a
 * `noFixedPrice` field. The `orders` and `quote_requests` shells decide the owner's absence in front
 * of the port: not one port method is called while the module is off. Present but failing, the
 * check answers 5xx — never an unchecked write (TM-3 (4)).
 *
 * T088 (extended with T085): the "no fixed price" marker. An operator mapped to an "EUR ≥ 0"
 * category sees `103` (EUR 0) marked on the catalog list and detail and on an admin quote line
 * while the module is on; off, on either axis, none of those answers carries `noFixedPrice` and the
 * catalog and `quote_requests` shells ask the port nothing.
 */
describe('off state — order and quote lines are not checked with the module off (spec 202, T088)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let orderId: string;
  /** Mapped to "EUR ≥ 0": sees `103` at EUR 0 with the marker. */
  let marker: TestRole;
  let markedQuoteId: string;
  const calls: string[] = [];
  let restore: (() => void) | undefined;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  const inject = async (method: 'POST' | 'PATCH', url: string, payload?: unknown, version?: number) => {
    const res = await h.app.inject({
      method,
      url,
      cookies: fx.restricted.cookies,
      ...(payload !== undefined ? { payload: payload as never } : {}),
      ...(version !== undefined ? { headers: { 'if-match': `"${version}"` } } : {}),
    });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null };
  };
  const hiddenLines = () => [
    { productId: SEED_PRODUCT_102_ID, quantity: 1 },
    { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 1 },
  ];

  /** Every path of 9a-1, as the restricted administrator, with lines outside the category. */
  const everyPath = async () => {
    await completeActiveBaskets();
    const answers: Array<{ path: string; status: number; raw: string }> = [];
    const keep = (path: string, res: { status: number; raw: string }) => answers.push({ path, status: res.status, raw: res.raw });
    keep(
      'create',
      await inject('POST', '/api/v1/admin/orders', {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: fx.channelId,
        items: hiddenLines(),
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      }),
    );
    await completeActiveBaskets();
    keep('preview', await inject('POST', '/api/v1/admin/orders/preview', { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: fx.channelId, items: hiddenLines() }));
    keep('reorder', await inject('POST', `/api/v1/admin/orders/${orderId}/reorder`));
    await completeActiveBaskets();
    keep('clone-to-quote', await inject('POST', `/api/v1/admin/orders/${orderId}/clone-to-quote`));
    const quote = await inject('POST', QR, { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items: hiddenLines() });
    keep('quote create', quote);
    if (quote.status === 201) {
      keep(
        'quote modify',
        await inject(
          'PATCH',
          `${QR}/${quote.body.data.id}`,
          { items: [...hiddenLines(), { productId: SEED_PRODUCT_102_ID, quantity: 5 }] },
          quote.body.data.version,
        ),
      );
    }
    return answers;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: ADMIN,
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: fx.channelId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }, ...hiddenLines()],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
    });
    expect(placed.statusCode, placed.body).toBe(201);
    orderId = placed.json().data.id;

    // T088 (marker half): an "EUR ≥ 0" operator, and `103` at EUR 0. `103` is not on any path above,
    // so the "> 0" operator's baseline is unchanged; the teardown puts its EUR price back.
    const category = await call(h, 'POST', '/categories', {
      payload: { name: `EUR>=0 ${Date.now()}`, conditions: [{ currencyCode: 'EUR', threshold: 'gte_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBeLessThan(300);
    marker = await roleWith(h, ['rfqs:handle', 'catalog:read'], 'offnfp');
    const mapped = await call(h, 'PUT', `/role-mappings/${marker.roleId}`, {
      payload: { target: { kind: 'category', categoryId: category.body.data.id } },
    });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    await fx.setBase(SEED_PRODUCT_103_ID, 'EUR', { product: tier('0'), variants: {} });
    await flagsOf(h).requestRebuild(['EUR']);
    await settleFlags(h);

    // Record every call the port gets: the shells must not make one while the module is off.
    const port = scopePort(h) as unknown as Record<string, (...args: unknown[]) => unknown>;
    const originals = Object.fromEntries(PORT_METHODS.map((name) => [name, port[name]!]));
    for (const name of PORT_METHODS) {
      port[name] = function (this: unknown, ...args: unknown[]) {
        calls.push(name);
        return originals[name]!.apply(this, args);
      };
    }
    restore = () => {
      for (const name of PORT_METHODS) port[name] = originals[name]!;
    };
  }, 5 * 60_000);

  beforeEach(() => {
    calls.length = 0;
  });

  afterAll(async () => {
    restore?.();
    if (!h) return;
    await completeActiveBaskets();
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('on: every path refuses the out-of-category lines (the baseline the off state is measured against)', async () => {
    const answers = await everyPath();
    for (const answer of answers) {
      expect(answer.status, `${answer.path}: ${answer.raw}`).toBe(422);
      expect(answer.raw, answer.path).toContain(CODE);
    }
    expect(answers.map((a) => a.path)).toEqual(['create', 'preview', 'reorder', 'clone-to-quote', 'quote create']);
    expect(calls).toContain('assertLinesInCategory');
  });

  it.each(AXES)('%s: every path accepts the lines, carries no marker, and never calls the port', async (axis) => {
    const answers = await withModuleOff('product_visibility_rules', axis, everyPath);
    expect(answers.map((a) => a.path)).toEqual(['create', 'preview', 'reorder', 'clone-to-quote', 'quote create', 'quote modify']);
    for (const answer of answers) {
      expect(answer.status, `${answer.path}: ${answer.raw}`).toBeLessThan(300);
      expect(answer.raw, answer.path).not.toContain(CODE);
      expect(answer.raw, answer.path).not.toContain('noFixedPrice');
    }
    expect(calls).toEqual([]);
  });

  /** The marker's reads as the "EUR ≥ 0" operator: the catalog list and detail, and the quote. */
  const markerReads = async () => {
    const get = async (url: string) => {
      const res = await h.app.inject({ method: 'GET', url, cookies: marker.cookies });
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      return res.body;
    };
    return {
      list: await get('/api/v1/admin/catalog/products?pageSize=100'),
      detail: await get(`/api/v1/admin/catalog/products/${SEED_PRODUCT_103_ID}`),
      quote: await get(`${QR}/${markedQuoteId}`),
    };
  };

  it('on: the "EUR ≥ 0" operator sees the marker on the catalog and on the quote line (the baseline)', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: marker.cookies,
      payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items: [{ productId: SEED_PRODUCT_103_ID, quantity: 1 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    markedQuoteId = created.json().data.id;
    const reads = await markerReads();
    for (const [name, raw] of Object.entries(reads)) expect(raw, name).toContain('"noFixedPrice":true');
    expect(calls).toContain('noFixedPrice');
    expect(calls).toContain('checkLines');
  });

  it.each(AXES)('%s: no catalog or quote answer carries noFixedPrice, and the port is not asked', async (axis) => {
    const reads = await withModuleOff('product_visibility_rules', axis, markerReads);
    // Off, the list is the whole catalogue (its first page need not hold `103`); the detail and the quote do.
    expect(reads.detail).toContain(SEED_PRODUCT_103_ID);
    expect(reads.quote).toContain(SEED_PRODUCT_103_ID);
    for (const [name, raw] of Object.entries(reads)) expect(raw, name).not.toContain('noFixedPrice');
    expect(calls).toEqual([]);
  });

  it('TM-3 (4): present but failing, the check answers 5xx — never an unchecked write', async () => {
    const port = scopePort(h) as AdminProductVisibilityPort;
    const original = port.resolveScope;
    port.resolveScope = async () => {
      throw new Error('visibility scope unreadable (test)');
    };
    try {
      const answers = await everyPath();
      for (const answer of answers) expect(answer.status, `${answer.path}: ${answer.raw}`).toBeGreaterThanOrEqual(500);
    } finally {
      port.resolveScope = original;
    }
  });
  /**
   * `specs/208-quote-line-editing/` T041 (R-7 *Failure and absence*) — the two line-catalogue routes
   * through the same shell: off, on either axis, the restricted administrator reads what the
   * platform administrator reads and the port is not asked; present but failing, both answer 5xx —
   * never an unfiltered reply.
   */
  const catalogLines = () => [
    { productId: SEED_PRODUCT_101_ID, variantId: null },
    ...hiddenLines().map((line) => ({ productId: line.productId, variantId: line.variantId ?? null })),
  ];
  let catalogQuoteId: string | undefined;
  const lineCatalogReads = async (cookies: Record<string, string>) => {
    if (!catalogQuoteId) {
      const created = await h.app.inject({
        method: 'POST',
        url: QR,
        cookies: ADMIN,
        payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }, ...hiddenLines()] },
      });
      expect(created.statusCode, created.body).toBe(201);
      catalogQuoteId = created.json().data.id as string;
    }
    const get = await h.app.inject({ method: 'GET', url: `${QR}/${catalogQuoteId}/${CATALOG_MARK}`, cookies });
    const post = await h.app.inject({ method: 'POST', url: `${QR}/${CATALOG_MARK}`, cookies, payload: { lines: catalogLines() } });
    return { get: { status: get.statusCode, raw: get.body }, post: { status: post.statusCode, raw: post.body } };
  };

  it('on: the line catalogue shows the restricted administrator neutral entries for the hidden lines (the baseline)', async () => {
    const restricted = await lineCatalogReads(fx.restricted.cookies);
    const admin = await lineCatalogReads(ADMIN);
    for (const reads of [restricted, admin]) {
      expect(reads.get.status, reads.get.raw).toBe(200);
      expect(reads.post.status, reads.post.raw).toBe(200);
    }
    expect(restricted.get.raw).not.toBe(admin.get.raw);
    expect(restricted.post.raw).not.toBe(admin.post.raw);
    expect(restricted.post.raw).toContain('"exists":false');
    expect(calls).toContain('checkLines');
  });

  it.each(AXES)('%s: the line catalogue answers the restricted administrator as the platform administrator, and never calls the port', async (axis) => {
    const { restricted, admin } = await withModuleOff('product_visibility_rules', axis, async () => ({
      restricted: await lineCatalogReads(fx.restricted.cookies),
      admin: await lineCatalogReads(ADMIN),
    }));
    for (const reads of [restricted, admin]) {
      expect(reads.get.status, reads.get.raw).toBe(200);
      expect(reads.post.status, reads.post.raw).toBe(200);
    }
    expect(restricted.get.raw).toBe(admin.get.raw);
    expect(restricted.post.raw).toBe(admin.post.raw);
    expect(restricted.post.raw).not.toContain('"exists":false');
    expect(calls).toEqual([]);
  });

  it('TM-3 (4): present but failing, both line-catalogue routes answer 5xx — never an unfiltered reply', async () => {
    await lineCatalogReads(ADMIN);
    const port = scopePort(h) as AdminProductVisibilityPort;
    const original = port.resolveScope;
    port.resolveScope = async () => {
      throw new Error('visibility scope unreadable (test)');
    };
    try {
      const reads = await lineCatalogReads(fx.restricted.cookies);
      expect(reads.get.status, reads.get.raw).toBeGreaterThanOrEqual(500);
      expect(reads.post.status, reads.post.raw).toBeGreaterThanOrEqual(500);
      expect(reads.get.raw).not.toContain('"exists"');
      expect(reads.post.raw).not.toContain('"exists"');
    } finally {
      port.resolveScope = original;
    }
  });
});
