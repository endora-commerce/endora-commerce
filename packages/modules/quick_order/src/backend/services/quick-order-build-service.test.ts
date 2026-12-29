import { describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  QUICK_ORDER_BUILD_MAX_ITEMS,
  QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS,
  type CartBatchLineOutcome,
  type CartWritePort,
  type OrganizationPermissionPort,
  type RfqCustomerPort,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { QuickOrderBuildService, type QuickOrderBuildLineInput } from './quick-order-build-service.js';
import type { QuickOrderProductVisibility } from './admin-product-visibility.js';

/**
 * Feature 155 (FR-011 (b), FR-030, FR-038; research R8, R12.2, R20; threats F1,
 * F4, F10) — the build adds a cart batch through `addItems`, reports the lines
 * below a minimum, forwards the operator's `minimums: 'warn'` on the quote
 * target only, and refuses an oversized request before any port call.
 *
 * Feature 194 (`specs/194-quick-order-partial-add/`, research R-1, R-2) — the
 * batch runs in `'report'` mode: every line that can be added is, and every
 * other line is reported by its request `index` as `below_minimum`,
 * `product_not_found` (any 404) or `refused` (+ the API error code), beside
 * `addedCount`. A module that is off still refuses the whole request.
 */

const BUYER = { customerAccountId: 'cust-1', organizationId: 'org-1', salesChannelId: 'channel-1' };
const A = '00000000-0000-4000-8000-0000000000a1';
const D = '00000000-0000-4000-8000-0000000000d1';
const RED = '00000000-0000-4000-8000-0000000000e1';

/**
 * `specs/170-organization-roles/` — a permission port answering from a fixed
 * set of held codes, refusing as the real one does (`403
 * ORGANIZATION_PERMISSION_REQUIRED` naming the code).
 */
function permissionsHolding(held: readonly string[]): OrganizationPermissionPort {
  const can = vi.fn(async (_subject: unknown, code: string) => held.includes(code));
  return {
    can,
    assert: vi.fn(async (subject, code) => {
      if (!(await can(subject, code))) {
        throw Object.assign(new Error(`permission ${code} required`), {
          statusCode: 403,
          code: ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED,
          details: { permission: code },
        });
      }
    }),
    isAdministrator: async () => false,
    effective: async () => ({ role: { id: 'role-1', kind: 'custom' }, permissions: [...held] }),
    rolesHolding: async () => [],
  };
}

const HOLDS_BOTH = ['carts.create', 'quote_requests.create'];

/**
 * Spec `product-visibility-rules` FR-104 — the operator's build names whose lines are checked. The
 * tests that are not about the check name the system scope, which asks nothing.
 */
const OPERATOR = { actor: 'operator', lineCheck: { kind: 'system' } } as const;

function doubles(
  outcomes: CartBatchLineOutcome[] = [],
  permissions = permissionsHolding(HOLDS_BOTH),
  absent: readonly string[] = [],
  visibility?: QuickOrderProductVisibility,
) {
  const addItems = vi.fn(async () => ({
    cart: { id: 'cart-1' },
    items: [],
    outcomes,
  }));
  const addItem = vi.fn(async () => {
    throw new Error('the build must not add line by line');
  });
  const getOrCreateForCustomer = vi.fn(async () => ({ id: 'cart-1' }));
  const createForCustomer = vi.fn(async () => ({ id: 'rfq-1', businessId: 'RFQ-1' }));
  const cart = { addItems, addItem, getOrCreateForCustomer } as unknown as CartWritePort;
  const rfq = { createForCustomer } as unknown as RfqCustomerPort;
  return { service: new QuickOrderBuildService(cart, rfq, permissions, (id) => !absent.includes(id), visibility),
    permissions, addItems, addItem, getOrCreateForCustomer, createForCustomer };
}

const ITEMS: QuickOrderBuildLineInput[] = [
  { productId: A, variantId: RED, quantity: 5 },
  { productId: D, variantId: null, quantity: 1 },
];

const A_BELOW: CartBatchLineOutcome = {
  index: 0,
  status: 'below_minimum',
  productId: A,
  productName: 'Anchor bolt',
  kind: 'pieces',
  minimum: 10,
};

describe('QuickOrderBuildService — target cart', () => {
  it.each([
    ['the buyer', undefined],
    ['the operator', OPERATOR],
  ])('for %s: one addItems batch with onLineError report; below_minimum lines reported in rejected[] by index', async (_who, operator) => {
    const { service, addItems, addItem } = doubles([A_BELOW, { index: 1, status: 'added' }]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS }, {
      ...(operator ?? {}),
      language: 'pl',
    });

    expect(addItem).not.toHaveBeenCalled();
    expect(addItems).toHaveBeenCalledTimes(1);
    expect(addItems).toHaveBeenCalledWith(
      { customer: BUYER },
      [
        { productId: A, variantId: RED, quantity: 5 },
        { productId: D, quantity: 1 },
      ],
      { onLineError: 'report', language: 'pl' },
    );
    expect(result).toEqual({
      target: 'cart',
      cartId: 'cart-1',
      checkoutUrl: '/checkout?cartId=cart-1',
      addedCount: 1,
      rejected: [
        {
          index: 0,
          productId: A,
          variantId: RED,
          quantity: 5,
          productName: 'Anchor bolt',
          reason: 'below_minimum',
          kind: 'pieces',
          minimum: 10,
        },
      ],
    });
  });

  it('names the packaging unit of a packaging-unit refusal (packagingUnitName)', async () => {
    const { service } = doubles([
      {
        index: 0,
        status: 'below_minimum',
        productId: A,
        productName: 'Anchor bolt',
        kind: 'packaging_unit',
        minimum: 2,
        packagingUnitName: 'Pallet',
      },
      { index: 1, status: 'added' },
    ]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected).toEqual([
      {
        index: 0,
        productId: A,
        variantId: RED,
        quantity: 5,
        productName: 'Anchor bolt',
        reason: 'below_minimum',
        kind: 'packaging_unit',
        minimum: 2,
        packagingUnitName: 'Pallet',
      },
    ]);
  });

  it('answers an empty rejected[] when every line was added', async () => {
    const { service } = doubles([{ index: 0, status: 'added' }, { index: 1, status: 'added' }]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected).toEqual([]);
    expect(result.addedCount).toBe(2);
  });
});

/**
 * Feature 194 (research R-2; data-model §1 and §3) — how each `addItems`
 * outcome becomes a report entry. These replace feature 155's "lets a
 * resolution failure propagate": in `'report'` mode `carts` returns a line's
 * refusal as a `failed` outcome instead of throwing it.
 */
describe('QuickOrderBuildService — target cart, the per-line report (feature 194)', () => {
  const failed = (
    index: number,
    status: number,
    code: string,
    extra: { message?: string; details?: unknown } = {},
  ): CartBatchLineOutcome => ({
    index,
    status: 'failed',
    error: { status, code, message: extra.message ?? `${code}.`, ...(extra.details !== undefined ? { details: extra.details } : {}) },
  });

  it('(a) maps a failed 404 to product_not_found with exactly five keys, built from the request line only (FR-003)', async () => {
    const { service } = doubles([
      { index: 0, status: 'added' },
      failed(1, 404, ERROR_CODES.PRODUCT_NOT_FOUND, {
        message: 'Product "Hidden Widget" is not available.',
        details: { productName: 'Hidden Widget', minimum: 10 },
      }),
    ]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected).toEqual([
      { index: 1, productId: D, variantId: null, quantity: 1, reason: 'product_not_found' },
    ]);
    const [entry] = result.rejected ?? [];
    expect(Object.keys(entry ?? {}).sort()).toEqual(['index', 'productId', 'quantity', 'reason', 'variantId']);
    expect(JSON.stringify(result)).not.toContain('Hidden Widget');
    expect(result.addedCount).toBe(1);
  });

  it('(a) maps every 404, whatever its code, to product_not_found', async () => {
    const { service } = doubles([
      failed(0, 404, 'PACKAGING_UNIT_NOT_FOUND'),
      failed(1, 404, ERROR_CODES.PRODUCT_NOT_FOUND),
    ]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected?.map((line) => line.reason)).toEqual(['product_not_found', 'product_not_found']);
    expect(result.rejected?.[0]).not.toHaveProperty('code');
  });

  it('(b) maps a failed 422 to refused with its code and no details or message (FR-005)', async () => {
    const { service } = doubles([
      failed(0, 422, 'CART_PRODUCT_QUOTE_ONLY', {
        message: 'This product is sold on request only.',
        details: { productId: A },
      }),
      { index: 1, status: 'added' },
    ]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected).toEqual([
      { index: 0, productId: A, variantId: RED, quantity: 5, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
    ]);
    expect(JSON.stringify(result)).not.toContain('sold on request');
  });

  it('(c) keeps below_minimum with its index (FR-004)', async () => {
    const { service } = doubles([{ index: 0, status: 'added' }, { ...A_BELOW, index: 1, productId: D }]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected).toEqual([
      {
        index: 1,
        productId: D,
        variantId: null,
        quantity: 1,
        productName: 'Anchor bolt',
        reason: 'below_minimum',
        kind: 'pieces',
        minimum: 10,
      },
    ]);
  });

  it('(d) sorts a mixed report into request order, and addedCount + rejected = items (FR-001, FR-002, FR-006)', async () => {
    const items: QuickOrderBuildLineInput[] = Array.from({ length: 6 }, (_, i) => ({
      productId: `00000000-0000-4000-8000-00000000000${i}`,
      quantity: i + 1,
    }));
    // Outcomes deliberately out of order: `carts` returns them in its own order.
    const outcomes: CartBatchLineOutcome[] = [
      failed(4, 422, 'LINE_QUANTITY_EXCEEDED', { details: { quantity: 5, maximum: 1 } }),
      { index: 0, status: 'added' },
      { ...A_BELOW, index: 3, productId: items[3]!.productId },
      failed(1, 404, ERROR_CODES.PRODUCT_NOT_FOUND),
      { index: 2, status: 'added' },
      { index: 5, status: 'added' },
    ];
    const { service } = doubles(outcomes);
    const result = await service.build(BUYER, { target: 'cart', items });
    expect(result.rejected?.map((line) => [line.index, line.reason])).toEqual([
      [1, 'product_not_found'],
      [3, 'below_minimum'],
      [4, 'refused'],
    ]);
    const added = outcomes.filter((outcome) => outcome.status === 'added').length;
    expect(result.addedCount).toBe(added);
    expect((result.addedCount ?? 0) + (result.rejected?.length ?? 0)).toBe(items.length);
  });

  it('(e) answers a build that added nothing with addedCount 0, a cartId and every line reported (OQ-1 = A, FR-007)', async () => {
    const { service } = doubles([
      failed(0, 404, ERROR_CODES.PRODUCT_NOT_FOUND),
      failed(1, 422, 'CART_PRODUCT_UNPRICED'),
    ]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result).toMatchObject({ target: 'cart', cartId: 'cart-1', checkoutUrl: '/checkout?cartId=cart-1', addedCount: 0 });
    expect(result.rejected).toHaveLength(2);
  });

  it('(e) answers every line below a minimum the same way (US2 #3)', async () => {
    const { service } = doubles([A_BELOW, { ...A_BELOW, index: 1, productId: D }]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.addedCount).toBe(0);
    expect(result.rejected?.map((line) => line.reason)).toEqual(['below_minimum', 'below_minimum']);
  });

  it('(f) lets a ModuleDisabledError from the basket refuse the whole request, with no report (FR-008)', async () => {
    const { service, addItems } = doubles();
    const off = new ModuleDisabledError('carts');
    addItems.mockRejectedValueOnce(off);
    await expect(service.build(BUYER, { target: 'cart', items: ITEMS })).rejects.toBe(off);
  });

  it('skips an outcome whose index names no request line', async () => {
    const { service } = doubles([{ index: 0, status: 'added' }, { index: 1, status: 'added' }, failed(7, 404, ERROR_CODES.PRODUCT_NOT_FOUND)]);
    const result = await service.build(BUYER, { target: 'cart', items: ITEMS });
    expect(result.rejected).toEqual([]);
    expect(result.addedCount).toBe(2);
  });
});

describe('QuickOrderBuildService — target quote_request', () => {
  it("forwards minimums 'warn' when the actor is the operator", async () => {
    const { service, createForCustomer, addItems } = doubles();
    await service.build(BUYER, { target: 'quote_request', items: ITEMS }, OPERATOR);
    expect(addItems).not.toHaveBeenCalled();
    expect(createForCustomer).toHaveBeenCalledTimes(1);
    // The RFQ context carries the buyer's identity, not the build's channel.
    const { salesChannelId: _channel, ...identity } = BUYER;
    expect(createForCustomer).toHaveBeenCalledWith(
      identity,
      {
        items: [
          { productId: A, variantId: RED, quantity: 5 },
          { productId: D, quantity: 1 },
        ],
      },
      { minimums: 'warn' },
    );
  });

  it('passes no minimums option for the buyer, only the language a refusal names a product in and the build’s channel (163)', async () => {
    const { service, createForCustomer } = doubles();
    const result = await service.build(
      { ...BUYER, salesChannelId: 'channel-1' },
      { target: 'quote_request', items: ITEMS },
      { language: 'en' },
    );
    expect(createForCustomer).toHaveBeenCalledTimes(1);
    const call = createForCustomer.mock.calls[0] as unknown[];
    expect(call).toHaveLength(3);
    expect(call[2]).toEqual({ language: 'en', salesChannelId: 'channel-1' });
    expect(result).toEqual({ target: 'quote_request', quoteRequestId: 'rfq-1', quoteRequestBusinessId: 'RFQ-1' });
    // (g) Feature 194 (FR-010) — the quote target is unchanged: no report, no count.
    expect(result).not.toHaveProperty('rejected');
    expect(result).not.toHaveProperty('addedCount');
  });

  it('forwards the request’s language tag for the lines’ scope language beside the message language (163, T155 §1.5b)', async () => {
    const { service, createForCustomer } = doubles();
    await service.build(
      { ...BUYER, salesChannelId: 'channel-1' },
      { target: 'quote_request', items: ITEMS },
      { language: 'pl', languageTag: 'de-DE' },
    );
    const call = createForCustomer.mock.calls[0] as unknown[];
    expect(call[2]).toEqual({ language: 'pl', languageTag: 'de-DE', salesChannelId: 'channel-1' });
  });
});

describe('QuickOrderBuildService — the item bound (FR-038, issue #943)', () => {
  const lines = (n: number): QuickOrderBuildLineInput[] => Array.from({ length: n }, () => ({ productId: D, quantity: 1 }));
  /** Issue #943 — a build to the cart takes 200 items, a build to a quote request 1,000. */
  const bounds = [
    ['cart', QUICK_ORDER_BUILD_MAX_ITEMS],
    ['quote_request', QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS],
  ] as const;

  it('the cart keeps 200 items; a quote request takes 1,000', () => {
    expect(QUICK_ORDER_BUILD_MAX_ITEMS).toBe(200);
    expect(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS).toBe(1000);
  });

  it.each(bounds)(
    'refuses %s with one item past its bound (%i), 422 too_many_items, before any port call',
    async (target, maximum) => {
      const { service, addItems, addItem, getOrCreateForCustomer, createForCustomer } = doubles();
      await expect(service.build(BUYER, { target, items: lines(maximum + 1) })).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
        details: { code: 'too_many_items', maximum },
      });
      expect(addItems).not.toHaveBeenCalled();
      expect(addItem).not.toHaveBeenCalled();
      expect(getOrCreateForCustomer).not.toHaveBeenCalled();
      expect(createForCustomer).not.toHaveBeenCalled();
    },
  );

  it('accepts exactly 200 items to the cart', async () => {
    const { service, addItems } = doubles();
    await service.build(BUYER, { target: 'cart', items: lines(QUICK_ORDER_BUILD_MAX_ITEMS) });
    expect(addItems).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the buyer', undefined],
    ['the operator', OPERATOR],
  ])('for %s: a quote request of exactly 1,000 items is built in one request with every line', async (_who, operator) => {
    const { service, createForCustomer } = doubles();
    const result = await service.build(
      BUYER,
      { target: 'quote_request', items: lines(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS) },
      operator ?? {},
    );
    expect(result).toMatchObject({ target: 'quote_request', quoteRequestId: 'rfq-1' });
    expect(createForCustomer).toHaveBeenCalledTimes(1);
    const call = createForCustomer.mock.calls[0] as unknown as [unknown, { items: unknown[] }];
    expect(call[1].items).toHaveLength(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS);
  });

  it('a cart build of 201 items is still refused with the cart bound', async () => {
    const { service } = doubles();
    await expect(service.build(BUYER, { target: 'cart', items: lines(QUICK_ORDER_BUILD_MAX_ITEMS + 1) })).rejects.toMatchObject({
      details: { code: 'too_many_items', maximum: QUICK_ORDER_BUILD_MAX_ITEMS },
    });
  });
});

/**
 * `specs/170-organization-roles/` WP-06 (T085; FR-030, FR-040, R-26) — a
 * buyer's build is judged by the target's create permission: `cart` needs
 * `carts.create`, `quote_request` needs `quote_requests.create`. The target is
 * in the body, so the judgement is the build's own, through `assert`, before
 * anything is resolved or written. The operator's on-behalf build is gated by
 * operator permissions only and is not judged here (R-26).
 */
describe('QuickOrderBuildService — organization permissions', () => {
  it.each([
    ['cart', 'carts.create', ['quote_requests.create']],
    ['quote_request', 'quote_requests.create', ['carts.create']],
  ] as const)('refuses a buyer building %s without %s, before any port call', async (target, code, held) => {
    const { service, addItems, createForCustomer } = doubles([], permissionsHolding(held));
    await expect(service.build(BUYER, { target, items: ITEMS })).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED,
      details: { permission: code },
    });
    expect(addItems).not.toHaveBeenCalled();
    expect(createForCustomer).not.toHaveBeenCalled();
  });

  it('judges the permission before the item bound, so a refused member learns nothing about the request', async () => {
    const { service } = doubles([], permissionsHolding([]));
    const items = Array.from({ length: QUICK_ORDER_BUILD_MAX_ITEMS + 1 }, () => ({ productId: D, quantity: 1 }));
    await expect(service.build(BUYER, { target: 'cart', items })).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED,
    });
  });

  it.each([
    ['cart', 'carts.create'],
    ['quote_request', 'quote_requests.create'],
  ] as const)('judges the buyer it builds for, for %s with %s', async (target, code) => {
    const { service, permissions } = doubles([{ index: 0, status: 'added' }, { index: 1, status: 'added' }]);
    await service.build({ ...BUYER, organizationRoleId: 'role-7' }, { target, items: ITEMS }, { language: 'pl' });
    expect(permissions.assert).toHaveBeenCalledWith(
      { customerAccountId: 'cust-1', organizationId: 'org-1', organizationRoleId: 'role-7' },
      code,
      { language: 'pl' },
    );
  });

  it.each(['cart', 'quote_request'] as const)(
    'does not judge the operator’s on-behalf build of %s (R-26)',
    async (target) => {
      const { service, permissions, addItems, createForCustomer } = doubles(
        [{ index: 0, status: 'added' }, { index: 1, status: 'added' }],
        permissionsHolding([]),
      );
      await service.build(BUYER, { target, items: ITEMS }, OPERATOR);
      expect(permissions.assert).not.toHaveBeenCalled();
      expect(permissions.can).not.toHaveBeenCalled();
      expect(addItems.mock.calls.length + createForCustomer.mock.calls.length).toBe(1);
    },
  );
});

describe('QuickOrderBuildService — the target module switched off (feature 194, FR-008)', () => {
  it.each([
    ['cart', 'carts', undefined],
    ['quote_request', 'quote_requests', undefined],
    ['cart', 'carts', 'operator'],
    ['quote_request', 'quote_requests', 'operator'],
  ] as const)(
    'answers a build of %s with %s off 503 MODULE_DISABLED, before the permission and any port call (actor %s)',
    async (target, owner, actor) => {
      const { service, permissions, addItems, createForCustomer } = doubles([], permissionsHolding([]), [owner]);
      const error = await service
        .build(BUYER, { target, items: ITEMS }, actor ? OPERATOR : {})
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ModuleDisabledError);
      expect(error).toMatchObject({
        statusCode: 503,
        code: ERROR_CODES.MODULE_DISABLED,
        details: { module: owner },
      });
      expect(permissions.assert).not.toHaveBeenCalled();
      expect(addItems).not.toHaveBeenCalled();
      expect(createForCustomer).not.toHaveBeenCalled();
    },
  );

  it('asks only about the target’s owner: quote_requests off does not refuse a build to the cart', async () => {
    const { service, addItems } = doubles(
      [{ index: 0, status: 'added' }, { index: 1, status: 'added' }],
      permissionsHolding(HOLDS_BOTH),
      ['quote_requests'],
    );
    await expect(service.build(BUYER, { target: 'cart', items: ITEMS })).resolves.toMatchObject({ addedCount: 2 });
    expect(addItems).toHaveBeenCalledTimes(1);
  });
});

/**
 * Spec `product-visibility-rules` FR-104 (D19, US5-14, US5-15; research R-26 decision 2; threat
 * TM-21) — the operator's build checks every line for the administrator the route names, for both
 * targets, after the item bound and before the target module is asked: a refusal writes nothing.
 * The administrator is named, never inferred: an operator build without `lineCheck` is a
 * programming error, and so is one whose service was composed without the check. The buyer's build
 * asks nothing (FR-097).
 */
describe('QuickOrderBuildService — the visibility-category line check (FR-104)', () => {
  const ADMIN_CHECK = { kind: 'admin', adminUserId: '00000000-0000-4000-8000-0000000000a9' } as const;
  const AS_ADMIN = { actor: 'operator', lineCheck: ADMIN_CHECK } as const;
  const refusal = Object.assign(new Error('A line names a product or variant outside your visibility category.'), {
    statusCode: 422,
    code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY',
    details: [{ path: 'items.1' }],
  });
  const visibilityStub = (refuse: boolean) => {
    const assertLinesInCategory = vi.fn(async () => {
      if (refuse) throw refusal;
    });
    const filterVisible = vi.fn(async () => {
      throw new Error('the build never filters');
    });
    return { assertLinesInCategory, filterVisible } satisfies QuickOrderProductVisibility;
  };
  const added: CartBatchLineOutcome[] = [{ index: 0, status: 'added' }, { index: 1, status: 'added' }];

  it.each(['cart', 'quote_request'] as const)(
    'refuses the whole %s build with the port’s refusal, and asks the target module nothing',
    async (target) => {
      const visibility = visibilityStub(true);
      const { service, addItems, createForCustomer, getOrCreateForCustomer } = doubles(added, undefined, [], visibility);
      await expect(service.build(BUYER, { target, items: ITEMS }, AS_ADMIN)).rejects.toBe(refusal);
      expect(visibility.assertLinesInCategory).toHaveBeenCalledTimes(1);
      expect(visibility.assertLinesInCategory).toHaveBeenCalledWith(ADMIN_CHECK, [
        { productId: A, variantId: RED, path: 'items.0' },
        { productId: D, variantId: null, path: 'items.1' },
      ]);
      expect(addItems).not.toHaveBeenCalled();
      expect(getOrCreateForCustomer).not.toHaveBeenCalled();
      expect(createForCustomer).not.toHaveBeenCalled();
    },
  );

  it.each(['cart', 'quote_request'] as const)('builds %s as today when every line is visible', async (target) => {
    const visibility = visibilityStub(false);
    const { service, addItems, createForCustomer } = doubles(added, undefined, [], visibility);
    await service.build(BUYER, { target, items: ITEMS }, AS_ADMIN);
    expect(visibility.assertLinesInCategory).toHaveBeenCalledTimes(1);
    expect(addItems.mock.calls.length + createForCustomer.mock.calls.length).toBe(1);
    expect(visibility.filterVisible).not.toHaveBeenCalled();
  });

  it('checks after the item bound: an oversized build is refused 422 too_many_items and the port is not asked', async () => {
    const visibility = visibilityStub(true);
    const { service } = doubles(added, undefined, [], visibility);
    const items = Array.from({ length: QUICK_ORDER_BUILD_MAX_ITEMS + 1 }, () => ({ productId: D, quantity: 1 }));
    await expect(service.build(BUYER, { target: 'cart', items }, AS_ADMIN)).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.VALIDATION_FAILED,
    });
    expect(visibility.assertLinesInCategory).not.toHaveBeenCalled();
  });

  it('checks after the target’s presence: the target module off answers 503 and the port is not asked', async () => {
    const visibility = visibilityStub(true);
    const { service } = doubles(added, undefined, ['carts'], visibility);
    await expect(service.build(BUYER, { target: 'cart', items: ITEMS }, AS_ADMIN)).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(visibility.assertLinesInCategory).not.toHaveBeenCalled();
  });

  it.each(['cart', 'quote_request'] as const)(
    'security review 3a — an operator build of %s without lineCheck is a programming error, and nothing is written',
    async (target) => {
      const visibility = visibilityStub(false);
      const { service, addItems, createForCustomer } = doubles(added, undefined, [], visibility);
      const unnamed = { actor: 'operator' } as unknown as typeof AS_ADMIN;
      await expect(service.build(BUYER, { target, items: ITEMS }, unnamed)).rejects.toThrow(/lineCheck/);
      expect(visibility.assertLinesInCategory).not.toHaveBeenCalled();
      expect(addItems).not.toHaveBeenCalled();
      expect(createForCustomer).not.toHaveBeenCalled();
    },
  );

  it('an administrator’s build on a service composed without the check is refused, never let through unchecked', async () => {
    const { service, addItems } = doubles(added);
    await expect(service.build(BUYER, { target: 'cart', items: ITEMS }, AS_ADMIN)).rejects.toThrow(/not composed/);
    expect(addItems).not.toHaveBeenCalled();
  });

  it.each(['cart', 'quote_request'] as const)('the buyer’s own build of %s asks nothing (FR-097)', async (target) => {
    const visibility = visibilityStub(true);
    const { service, addItems, createForCustomer } = doubles(added, undefined, [], visibility);
    await service.build(BUYER, { target, items: ITEMS });
    expect(visibility.assertLinesInCategory).not.toHaveBeenCalled();
    expect(addItems.mock.calls.length + createForCustomer.mock.calls.length).toBe(1);
  });
});
