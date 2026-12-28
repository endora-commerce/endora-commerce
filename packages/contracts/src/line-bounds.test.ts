import { describe, expect, it } from 'vitest';
import {
  ADMIN_ORDER_MAX_ITEMS,
  ERROR_CODES,
  LINE_QUANTITY_EXCEEDED,
  createPackagingUnitRequestSchema,
  isAmountPrecisionIssue,
  isLineQuantityExceededIssue,
  updateCartItemRequestSchema,
  updatePackagingUnitRequestSchema,
  LINE_QUANTITY_MAX,
  ORDER_LINE_ITEMS_MAX,
  ORDER_MINIMUM_MAX,
  QUICK_ORDER_BUILD_MAX_ITEMS,
  QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS,
  QUOTE_REQUEST_LINE_ITEMS_MAX,
  REQUEST_LINE_ITEMS_MAX,
  quickOrderBuildMaxItems,
  addCartItemRequestSchema,
  addShoppingListItemRequestSchema,
  adminCreateOrderRequestSchema,
  adminCreateQuoteRequestSchema,
  adminOrderPreviewRequestSchema,
  adminPatchQuoteRequestSchema,
  apiPlaceOrderRequestSchema,
  cartSnapshotSchema,
  catalogBulkPriceRequestSchema,
  createQuoteRequestSchema,
  createGuestComplaintRequestSchema,
  createReturnCaseRequestSchema,
  guestTrackingAttachmentFieldsSchema,
  lineQuantitySchema,
  submitWithdrawalRequestSchema,
  patchQuoteRequestSchema,
  quickOrderBuildRequestSchema,
  quickOrderOneClickRequestSchema,
  updateCartItemRequestStrictSchema,
  updateShoppingListItemRequestSchema,
} from './index.js';

/**
 * Issue #351 — one upper bound for a line quantity in every request schema that
 * carries one, so an out-of-range quantity is a validation failure (400) and
 * never reaches the integer column it is stored in; and one item-count bound
 * for the request line arrays.
 */

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

describe('lineQuantitySchema (issue #351)', () => {
  it('is the order-minimum ceiling, so the largest minimum is still orderable', () => {
    expect(LINE_QUANTITY_MAX).toBe(1_000_000);
    expect(LINE_QUANTITY_MAX).toBe(ORDER_MINIMUM_MAX);
  });

  it('accepts 1 and the bound', () => {
    expect(lineQuantitySchema.safeParse(1).success).toBe(true);
    expect(lineQuantitySchema.safeParse(LINE_QUANTITY_MAX).success).toBe(true);
  });

  it.each([
    ['one above the bound', LINE_QUANTITY_MAX + 1],
    ['the int4 ceiling', 2 ** 31],
    ['past 2^53', 2 ** 53 + 2],
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1.5],
  ])('refuses %s', (_label, value) => {
    expect(lineQuantitySchema.safeParse(value).success).toBe(false);
  });

  // Architect ruling R1 on PR #1009 — a refusal of its own, tagged like the
  // money-precision issue, so the envelope answers the translated
  // `LINE_QUANTITY_EXCEEDED` instead of `VALIDATION_FAILED`.
  it('refuses past the bound with the one issue tagged LINE_QUANTITY_EXCEEDED', () => {
    const issues = lineQuantitySchema.safeParse(LINE_QUANTITY_MAX + 1).error?.issues ?? [];
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toBe(LINE_QUANTITY_EXCEEDED);
    expect(isLineQuantityExceededIssue(issues[0])).toBe(true);
    expect(isAmountPrecisionIssue(issues[0])).toBe(false);
    expect(ERROR_CODES.LINE_QUANTITY_EXCEEDED).toBe(LINE_QUANTITY_EXCEEDED);
  });

  it('keeps the floor and the whole-number rule as plain issues', () => {
    for (const value of [0, 1.5]) {
      const issues = lineQuantitySchema.safeParse(value).error?.issues ?? [];
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.some(isLineQuantityExceededIssue)).toBe(false);
    }
  });

  it('recognises the Fastify-wrapped form, whose params carry the issue', () => {
    expect(isLineQuantityExceededIssue({ params: { params: { code: LINE_QUANTITY_EXCEEDED } } })).toBe(true);
    expect(isLineQuantityExceededIssue({ params: { code: 'too_big' } })).toBe(false);
    expect(isLineQuantityExceededIssue(null)).toBe(false);
  });
});

describe('REQUEST_LINE_ITEMS_MAX (issue #351)', () => {
  it('is the one 200-line cap the order and quick-order intakes already apply', () => {
    expect(REQUEST_LINE_ITEMS_MAX).toBe(200);
    expect(ADMIN_ORDER_MAX_ITEMS).toBe(REQUEST_LINE_ITEMS_MAX);
    expect(QUICK_ORDER_BUILD_MAX_ITEMS).toBe(REQUEST_LINE_ITEMS_MAX);
  });
});

describe('QUOTE_REQUEST_LINE_ITEMS_MAX (issue #943)', () => {
  it('is 1,000 lines, a bound of its own: the shared 200-line cap does not move', () => {
    expect(QUOTE_REQUEST_LINE_ITEMS_MAX).toBe(1000);
    expect(REQUEST_LINE_ITEMS_MAX).toBe(200);
  });

  it('a quick-order build to a quote request takes the quote bound; a build to the cart keeps 200', () => {
    expect(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS).toBe(QUOTE_REQUEST_LINE_ITEMS_MAX);
    expect(quickOrderBuildMaxItems('quote_request')).toBe(QUOTE_REQUEST_LINE_ITEMS_MAX);
    expect(quickOrderBuildMaxItems('cart')).toBe(QUICK_ORDER_BUILD_MAX_ITEMS);
  });
});

/** Every request schema carrying a line quantity, built around one quantity. */
const address = { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-001', country: 'PL' };
const bodies: Record<string, { schema: { safeParse(v: unknown): { success: boolean } }; body: (q: number) => unknown }> = {
  'carts add item': { schema: addCartItemRequestSchema, body: (q) => ({ productId: ID, quantity: q }) },
  'carts update item (strict)': { schema: updateCartItemRequestStrictSchema, body: (q) => ({ quantity: q }) },
  'quote request create': {
    schema: createQuoteRequestSchema,
    body: (q) => ({ items: [{ productId: ID, quantity: q }] }),
  },
  'quote request draft edit': {
    schema: patchQuoteRequestSchema,
    body: (q) => ({ items: [{ productId: ID, quantity: q }] }),
  },
  'admin quote request create': {
    schema: adminCreateQuoteRequestSchema,
    body: (q) => ({
      organizationId: ID,
      customerAccountId: ID2,
      items: [{ productId: ID, quantity: q, agreedUnitPrice: 1 }],
    }),
  },
  'admin quote request edit': {
    schema: adminPatchQuoteRequestSchema,
    body: (q) => ({ items: [{ productId: ID, quantity: q }] }),
  },
  'admin order create': {
    schema: adminCreateOrderRequestSchema,
    body: (q) => ({
      customerAccountId: ID,
      salesChannelId: ID2,
      items: [{ productId: ID, quantity: q }],
      deliveryMethodId: ID,
      paymentMethodId: ID,
      deliveryAddress: { ...address, saveToAddressBook: false },
      billingAddress: { ...address, saveToAddressBook: false },
    }),
  },
  'admin order preview': {
    schema: adminOrderPreviewRequestSchema,
    body: (q) => ({ customerAccountId: ID, salesChannelId: ID2, items: [{ productId: ID, quantity: q }] }),
  },
  'external order intake': {
    schema: apiPlaceOrderRequestSchema,
    body: (q) => ({
      lines: [{ sku: 'SKU', quantity: q }],
      deliveryMethodId: ID,
      paymentMethodId: ID,
      deliveryAddressId: ID,
      billingAddressId: ID,
    }),
  },
  'quick order build': {
    schema: quickOrderBuildRequestSchema,
    body: (q) => ({ target: 'cart', items: [{ productId: ID, quantity: q }] }),
  },
  'quick order one-click': { schema: quickOrderOneClickRequestSchema, body: (q) => ({ productId: ID, quantity: q }) },
  'shopping list add item': { schema: addShoppingListItemRequestSchema, body: (q) => ({ productId: ID, quantity: q }) },
  'shopping list update item': { schema: updateShoppingListItemRequestSchema, body: (q) => ({ quantity: q }) },
  'return create': {
    schema: createReturnCaseRequestSchema,
    body: (q) => ({ orderId: ID, kind: 'return', lines: [{ orderItemId: ID2, quantity: q, reasonId: ID }] }),
  },
  'external bulk pricing': {
    schema: catalogBulkPriceRequestSchema,
    body: (q) => ({ lines: [{ sku: 'SKU', quantity: q }] }),
  },
  'promotions preview': {
    schema: cartSnapshotSchema,
    body: (q) => ({
      organizationId: null,
      customerGroupId: null,
      currency: 'PLN',
      deliveryTotal: 0,
      lines: [{ productId: ID, variantId: null, categoryIds: [], quantity: q, unitPrice: { amount: 1, currency: 'PLN' } }],
    }),
  },
};

describe.each(Object.entries(bodies))('%s — line quantity bound (issue #351)', (_name, { schema, body }) => {
  it('accepts a quantity at the bound', () => {
    expect(schema.safeParse(body(LINE_QUANTITY_MAX))).toMatchObject({ success: true });
  });

  it('refuses a quantity one above the bound', () => {
    expect(schema.safeParse(body(LINE_QUANTITY_MAX + 1)).success).toBe(false);
  });
});

describe('line arrays bounded at their caps (issues #351, #943)', () => {
  const quoteLine = { productId: ID, quantity: 1 };
  const adminQuoteLine = { productId: ID, quantity: 1, agreedUnitPrice: 1 };
  const offPlatformLine = { modelName: 'Drill X200', quantity: 1, reasonId: ID, description: 'Battery swells' };
  const purchase = { date: '2026-10-01' };
  const returnAddress = { name: 'Ewa Nowak', street: 'Prosta 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };
  const offPlatform = {
    orderId: null,
    kind: 'complaint',
    lines: [offPlatformLine],
    purchase,
    contact: { name: 'Ewa Nowak', email: 'ewa@example.test' },
    returnAddress,
  };
  const guest = { kind: 'complaint', lines: [offPlatformLine], purchase, contact: { name: 'Ewa Nowak' }, returnAddress };
  const lines = <T>(line: T, n: number): T[] => Array.from({ length: n }, () => line);
  type Case = [string, (n: number) => unknown, { safeParse(v: unknown): { success: boolean } }, number];
  const cases: Case[] = [
    // Issue #943 — the four quote request line arrays take up to 1,000 lines.
    ['quote request create', (n) => ({ items: lines(quoteLine, n) }), createQuoteRequestSchema, QUOTE_REQUEST_LINE_ITEMS_MAX],
    ['quote request draft edit', (n) => ({ items: lines(quoteLine, n) }), patchQuoteRequestSchema, QUOTE_REQUEST_LINE_ITEMS_MAX],
    [
      'admin quote request create',
      (n) => ({ organizationId: ID, customerAccountId: ID2, items: lines(adminQuoteLine, n) }),
      adminCreateQuoteRequestSchema,
      QUOTE_REQUEST_LINE_ITEMS_MAX,
    ],
    ['admin quote request edit', (n) => ({ items: lines(quoteLine, n) }), adminPatchQuoteRequestSchema, QUOTE_REQUEST_LINE_ITEMS_MAX],
    // Issue #943 — a complaint without a platform order names no order's lines: it keeps 200.
    [
      'off-platform complaint',
      (n) => ({ ...offPlatform, lines: lines(offPlatformLine, n) }),
      createReturnCaseRequestSchema,
      REQUEST_LINE_ITEMS_MAX,
    ],
    ['guest complaint', (n) => ({ ...guest, lines: lines(offPlatformLine, n) }), createGuestComplaintRequestSchema, REQUEST_LINE_ITEMS_MAX],
  ];

  it.each(cases)('%s accepts the cap and refuses one more', (_name, body, schema, cap) => {
    expect(schema.safeParse(body(cap))).toMatchObject({ success: true });
    expect(schema.safeParse(body(cap + 1)).success).toBe(false);
  });

  it("a complaint without a platform order ties a photo to one of its 200 lines at most", () => {
    const photo = (line: number) => ({ ...offPlatform, attachments: [{ uploadId: ID, line }] });
    expect(createReturnCaseRequestSchema.safeParse(photo(REQUEST_LINE_ITEMS_MAX - 1)).success).toBe(true);
    expect(createReturnCaseRequestSchema.safeParse(photo(REQUEST_LINE_ITEMS_MAX)).success).toBe(false);
    expect(createGuestComplaintRequestSchema.safeParse({ ...guest, attachments: [{ uploadId: ID, line: REQUEST_LINE_ITEMS_MAX }] }).success).toBe(false);
    expect(guestTrackingAttachmentFieldsSchema.safeParse({ type: 'photo', lineIndex: REQUEST_LINE_ITEMS_MAX - 1 }).success).toBe(true);
    expect(guestTrackingAttachmentFieldsSchema.safeParse({ type: 'photo', lineIndex: REQUEST_LINE_ITEMS_MAX }).success).toBe(false);
  });
});

/**
 * Issue #943 — a request that names lines of one platform order takes as many as the order can
 * hold: a return or complaint against it, a consumer's withdrawal from part of it, and the line a
 * photo belongs to. A quote of up to 1,000 lines becomes one order, so a customer who picks 201
 * or more of its lines must not be refused.
 */
describe('ORDER_LINE_ITEMS_MAX (issue #943)', () => {
  const returnLine = { orderItemId: ID2, quantity: 1, reasonId: ID };
  const withdrawalLine = { orderItemId: ID2, quantity: 1 };
  const lines = <T>(line: T, n: number): T[] => Array.from({ length: n }, () => line);
  const withdrawal = (n: number) => ({
    submissionId: ID,
    consumerName: 'Ewa Nowak',
    confirmationEmail: 'ewa@example.test',
    scope: 'lines',
    lines: lines(withdrawalLine, n),
    confirm: true,
  });

  it('is what an order can hold: 1,000 lines, more than any other request carries', () => {
    expect(ORDER_LINE_ITEMS_MAX).toBe(1000);
    expect(ORDER_LINE_ITEMS_MAX).toBeGreaterThanOrEqual(REQUEST_LINE_ITEMS_MAX);
  });

  it('is at least what a quote request may carry, since an approved quote becomes one order whole', () => {
    expect(ORDER_LINE_ITEMS_MAX).toBeGreaterThanOrEqual(QUOTE_REQUEST_LINE_ITEMS_MAX);
  });

  it.each<[string, (n: number) => unknown, { safeParse(v: unknown): { success: boolean } }]>([
    ['return create', (n) => ({ orderId: ID, kind: 'return', lines: lines(returnLine, n) }), createReturnCaseRequestSchema],
    ['complaint about an order', (n) => ({ orderId: ID, kind: 'complaint', lines: lines(returnLine, n) }), createReturnCaseRequestSchema],
    ['withdrawal from some lines', withdrawal, submitWithdrawalRequestSchema],
  ])('%s accepts the bound and refuses one more', (_name, body, schema) => {
    expect(schema.safeParse(body(REQUEST_LINE_ITEMS_MAX + 1))).toMatchObject({ success: true });
    expect(schema.safeParse(body(ORDER_LINE_ITEMS_MAX))).toMatchObject({ success: true });
    expect(schema.safeParse(body(ORDER_LINE_ITEMS_MAX + 1)).success).toBe(false);
  });

  it("ties a photo to any line of an order's return, up to the bound", () => {
    const photo = (line: number) => ({
      orderId: ID,
      kind: 'complaint',
      lines: lines(returnLine, ORDER_LINE_ITEMS_MAX),
      attachments: [{ uploadId: ID, line }],
    });
    expect(createReturnCaseRequestSchema.safeParse(photo(ORDER_LINE_ITEMS_MAX - 1)).success).toBe(true);
    expect(createReturnCaseRequestSchema.safeParse(photo(ORDER_LINE_ITEMS_MAX)).success).toBe(false);
  });
});

describe('the cart line edit and the packaging unit base quantity (ruling R3)', () => {
  it('a cart line edit takes 0 (remove) up to the bound, past 999', () => {
    for (const quantity of [0, 999, 5000, LINE_QUANTITY_MAX]) {
      expect(updateCartItemRequestSchema.safeParse({ quantity }).success, String(quantity)).toBe(true);
    }
    const issues = updateCartItemRequestSchema.safeParse({ quantity: LINE_QUANTITY_MAX + 1 }).error?.issues ?? [];
    expect(issues.map(isLineQuantityExceededIssue)).toEqual([true]);
    expect(updateCartItemRequestSchema.safeParse({ quantity: -1 }).success).toBe(false);
  });

  it('a packaging unit base quantity is a line quantity: past the bound it is refused', () => {
    const create = (baseQuantity: number) => createPackagingUnitRequestSchema.safeParse({ name: 'Pallet', baseQuantity });
    expect(create(LINE_QUANTITY_MAX).success).toBe(true);
    expect((create(LINE_QUANTITY_MAX + 1).error?.issues ?? []).map(isLineQuantityExceededIssue)).toEqual([true]);
    expect(updatePackagingUnitRequestSchema.safeParse({ baseQuantity: LINE_QUANTITY_MAX }).success).toBe(true);
    expect(updatePackagingUnitRequestSchema.safeParse({ baseQuantity: LINE_QUANTITY_MAX + 1 }).success).toBe(false);
  });
});
