import { describe, expect, it } from 'vitest';
import {
  quickOrderBuildReportLineSchema,
  quickOrderBuildResponseSchema,
  quickOrderPreviewSchema,
} from './quick-order.js';

/**
 * Feature 194 (`specs/194-quick-order-partial-add/`): a basket build adds the lines it can and
 * reports the rest, one entry per line, keyed by its request `index`
 * (`contracts/quick-order-build-api.md` §3; `data-model.md` §1 and §2).
 */
const PRODUCT = '0b4c3a52-8f0e-4a8e-9d55-6d3c9a1f2e01';
const VARIANT = '5d2e7f10-1a3b-4c5d-8e9f-0a1b2c3d4e5f';
const CART = '9f8e7d6c-5b4a-4321-8fed-cba987654321';

const belowMinimum = {
  index: 2,
  productId: PRODUCT,
  variantId: null,
  quantity: 5,
  reason: 'below_minimum',
  productName: 'Widget A',
  kind: 'pieces',
  minimum: 10,
} as const;
const notFound = {
  index: 1,
  productId: PRODUCT,
  variantId: VARIANT,
  quantity: 5,
  reason: 'product_not_found',
} as const;
const refused = {
  index: 3,
  productId: PRODUCT,
  variantId: null,
  quantity: 2,
  reason: 'refused',
  code: 'CART_PRODUCT_QUOTE_ONLY',
} as const;

describe('quickOrderBuildReportLineSchema — one line a basket build did not add (FR-002 to FR-005)', () => {
  it.each([
    ['below_minimum', belowMinimum],
    ['product_not_found', notFound],
    ['refused', refused],
  ])('parses a %s entry', (_reason, entry) => {
    expect(quickOrderBuildReportLineSchema.parse(entry)).toEqual(entry);
  });

  it('parses a below_minimum entry carrying its packaging unit name', () => {
    const entry = { ...belowMinimum, kind: 'packaging_unit', minimum: 2, packagingUnitName: 'Box' };
    expect(quickOrderBuildReportLineSchema.parse(entry)).toEqual(entry);
  });

  it('refuses a product_not_found entry carrying a product name: the causes stay indistinguishable (FR-003)', () => {
    expect(quickOrderBuildReportLineSchema.safeParse({ ...notFound, productName: 'Hidden' }).success).toBe(false);
    expect(quickOrderBuildReportLineSchema.safeParse({ ...notFound, minimum: 10 }).success).toBe(false);
  });

  it('refuses a refused entry without its code', () => {
    const { code: _code, ...withoutCode } = refused;
    expect(quickOrderBuildReportLineSchema.safeParse(withoutCode).success).toBe(false);
  });

  it('refuses a negative or fractional index', () => {
    expect(quickOrderBuildReportLineSchema.safeParse({ ...notFound, index: -1 }).success).toBe(false);
    expect(quickOrderBuildReportLineSchema.safeParse({ ...notFound, index: 0.5 }).success).toBe(false);
  });

  it('refuses an unknown reason', () => {
    expect(quickOrderBuildReportLineSchema.safeParse({ ...notFound, reason: 'archived' }).success).toBe(false);
  });
});

describe('quickOrderBuildResponseSchema — target cart (FR-006, FR-007, FR-011)', () => {
  it('accepts addedCount and a mixed report', () => {
    const body = {
      target: 'cart',
      cartId: CART,
      checkoutUrl: `/checkout?cartId=${CART}`,
      addedCount: 1,
      rejected: [notFound, belowMinimum, refused],
    };
    expect(quickOrderBuildResponseSchema.parse(body)).toEqual(body);
  });

  it('accepts a build that added nothing (OQ-1 = A)', () => {
    const body = { target: 'cart', cartId: CART, checkoutUrl: '/checkout', addedCount: 0, rejected: [notFound] };
    expect(quickOrderBuildResponseSchema.parse(body).addedCount).toBe(0);
  });

  it('refuses a negative addedCount', () => {
    expect(quickOrderBuildResponseSchema.safeParse({ target: 'cart', addedCount: -1 }).success).toBe(false);
  });

  it('still accepts a quote-request response with neither addedCount nor rejected', () => {
    expect(
      quickOrderBuildResponseSchema.safeParse({
        target: 'quote_request',
        quoteRequestId: CART,
        quoteRequestBusinessId: 'RFQ-1',
      }).success,
    ).toBe(true);
  });
});

describe('quickOrderPreviewSchema — the kept-line verdict (data-model §2, FR-015, FR-019)', () => {
  const preview = (notAdded: unknown) => ({
    recognized: [{ line: 1, sku: 'SKU-1', productId: PRODUCT, variantId: null, quantity: 5, notAdded }],
    rejected: [],
    summary: { recognizedCount: 1, rejectedCount: 0, mergedCount: 0, truncated: false },
  });

  it('reads a 0.113-era verdict, which has no reason, as below_minimum', () => {
    const parsed = quickOrderPreviewSchema.parse(
      preview({ kind: 'pieces', minimum: 10, productName: 'Widget A' }),
    );
    expect(parsed.recognized[0]?.notAdded).toEqual({
      reason: 'below_minimum',
      kind: 'pieces',
      minimum: 10,
      productName: 'Widget A',
    });
  });

  it('parses an explicit below_minimum verdict with its packaging unit', () => {
    const notAdded = { reason: 'below_minimum', kind: 'packaging_unit', minimum: 2, productName: 'W', packagingUnitName: 'Box' };
    expect(quickOrderPreviewSchema.parse(preview(notAdded)).recognized[0]?.notAdded).toEqual(notAdded);
  });

  it('parses a refused verdict with its code', () => {
    const notAdded = { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' };
    expect(quickOrderPreviewSchema.parse(preview(notAdded)).recognized[0]?.notAdded).toEqual(notAdded);
  });

  it('refuses a refused verdict whose code is 65 characters, lower-case or missing (the preview is buyer-written)', () => {
    expect(quickOrderPreviewSchema.safeParse(preview({ reason: 'refused', code: `A${'B'.repeat(64)}` })).success).toBe(false);
    expect(quickOrderPreviewSchema.safeParse(preview({ reason: 'refused', code: 'cart_product_quote_only' })).success).toBe(false);
    expect(quickOrderPreviewSchema.safeParse(preview({ reason: 'refused' })).success).toBe(false);
  });

  it('accepts a code of exactly 64 characters', () => {
    expect(quickOrderPreviewSchema.safeParse(preview({ reason: 'refused', code: `A${'B'.repeat(63)}` })).success).toBe(true);
  });

  it('has no product_not_found verdict: such a line leaves recognized for rejected', () => {
    expect(quickOrderPreviewSchema.safeParse(preview({ reason: 'product_not_found' })).success).toBe(false);
  });
});

describe('quickOrderPreviewSchema — the lines the last step of a cart build gave a verdict (issue #943)', () => {
  const preview = (stepVerdictLines: unknown) => ({
    recognized: [{ line: 2, sku: 'SKU-1', productId: PRODUCT, variantId: null, quantity: 5 }],
    rejected: [],
    summary: { recognizedCount: 1, rejectedCount: 0, mergedCount: 0, truncated: false },
    stepVerdictLines,
  });

  it('keeps the file lines, so the step report names those lines and no others', () => {
    expect(quickOrderPreviewSchema.parse(preview([2, 7])).stepVerdictLines).toEqual([2, 7]);
  });

  it('is optional', () => {
    const { stepVerdictLines: _omitted, ...withoutLines } = preview(undefined);
    expect(quickOrderPreviewSchema.parse(withoutLines).stepVerdictLines).toBeUndefined();
  });

  it('holds at most one step of lines, each a positive whole number', () => {
    expect(quickOrderPreviewSchema.safeParse(preview(Array.from({ length: 200 }, (_, i) => i + 1))).success).toBe(true);
    expect(quickOrderPreviewSchema.safeParse(preview(Array.from({ length: 201 }, (_, i) => i + 1))).success).toBe(false);
    expect(quickOrderPreviewSchema.safeParse(preview([0])).success).toBe(false);
    expect(quickOrderPreviewSchema.safeParse(preview([1.5])).success).toBe(false);
  });
});
