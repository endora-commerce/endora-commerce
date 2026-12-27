import { describe, expect, it } from 'vitest';
import type { QuickOrderBuildReportLine } from '@endora-commerce/contracts';
import type { QuickOrderImportResponse } from '../api/quick-order-client.js';
import { buildStepIndices, isCartFullRefusal, previewAfterStep } from './build-step.js';

/**
 * Issue #943 — the on-behalf screen adds a preview of more than 200 lines to the customer's cart
 * in steps, as the storefront does. A step sends the first 200 lines in preview order that no
 * earlier step left out; the preview after it holds the lines it did not add (a
 * `product_not_found` line among the rejected rows, any other kept and marked as left out),
 * followed by every line it did not send.
 */

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function previewOf(recognized: number, rejected = 0): QuickOrderImportResponse {
  return {
    recognized: Array.from({ length: recognized }, (_, index) => ({
      line: index + 2,
      sku: `SKU-${index}`,
      productId: P(index),
      variantId: null,
      quantity: index + 1,
    })),
    rejected: Array.from({ length: rejected }, (_, index) => ({
      line: 10_000 + index,
      raw: `NOPE-${index},1`,
      reason: 'product_not_found' as const,
    })),
    summary: { recognizedCount: recognized, rejectedCount: rejected, mergedCount: 2, truncated: false },
  };
}

describe('buildStepIndices', () => {
  it('takes the first 200 lines in preview order', () => {
    expect(buildStepIndices(previewOf(450).recognized, new Set())).toEqual(Array.from({ length: 200 }, (_, index) => index));
  });

  it('skips the lines an earlier step left out, and takes none when every line was', () => {
    const preview = previewOf(205);
    // The set names file lines: lines 2 and 3 are the first two rows.
    expect(buildStepIndices(preview.recognized, new Set([2, 3]))).toEqual(Array.from({ length: 200 }, (_, index) => index + 2));
    const all = new Set(preview.recognized.map((line) => line.line));
    expect(buildStepIndices(preview.recognized, all)).toEqual([]);
  });
});

describe('previewAfterStep', () => {
  it('every line added: the preview is the lines not sent, the rejected rows unchanged', () => {
    const preview = previewOf(450, 1);
    const { preview: after, leftOut } = previewAfterStep(preview, buildStepIndices(preview.recognized, new Set()), [], new Set());
    expect(after.recognized.map((line) => line.sku)).toEqual(preview.recognized.slice(200).map((line) => line.sku));
    expect(after.rejected).toEqual(preview.rejected);
    expect(after.summary).toMatchObject({ recognizedCount: 250, rejectedCount: 1, mergedCount: 2 });
    expect([...leftOut]).toEqual([]);
  });

  it('keeps a refused or below-minimum line, marked, and moves a product_not_found line to the rejected rows', () => {
    const preview = previewOf(260);
    const step = buildStepIndices(preview.recognized, new Set([2]));
    const base = (index: number) => ({ index, productId: P(step[index]!), variantId: null, quantity: 1 });
    const rejected: QuickOrderBuildReportLine[] = [
      { ...base(0), reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
      { ...base(4), reason: 'product_not_found' },
      { ...base(199), reason: 'below_minimum', kind: 'pieces', minimum: 5, productName: 'Bolt' },
    ];
    const { preview: after, leftOut } = previewAfterStep(preview, step, rejected, new Set([2]));
    // Line 2 (SKU-0) was left out earlier and not sent; line 3 (SKU-1) refused now; SKU-200 below its minimum.
    expect(after.recognized.slice(0, 3).map((line) => line.sku)).toEqual(['SKU-0', 'SKU-1', 'SKU-200']);
    expect(after.recognized.slice(3).map((line) => line.sku)).toEqual(preview.recognized.slice(201).map((line) => line.sku));
    expect([...leftOut].sort((a, b) => a - b)).toEqual([2, 3, 202]);
    expect(after.rejected).toEqual([{ line: 7, raw: 'SKU-5,6', reason: 'product_not_found' }]);
    expect(after.summary).toMatchObject({ recognizedCount: 62, rejectedCount: 1 });
  });
});

/**
 * Coordinator ruling (b) on issue #943 — the customer's cart holds at most 200 different products.
 * A line the full cart refuses (`CART_LINE_CAP_EXCEEDED`) is not left out: it stays on the preview
 * as a line not yet sent, and the next step sends it. Every other refusal is left out, as built.
 */
describe('a line refused because the cart is full', () => {
  it('50 products already in the cart: a step adds 150, and the other 50 stay, first in the next step', () => {
    const preview = previewOf(450);
    const step = buildStepIndices(preview.recognized, new Set());
    const rejected: QuickOrderBuildReportLine[] = Array.from({ length: 50 }, (_, offset) => ({
      index: 150 + offset,
      productId: P(150 + offset),
      variantId: null,
      quantity: 1,
      reason: 'refused',
      code: 'CART_LINE_CAP_EXCEEDED',
    }));
    const { preview: after, leftOut } = previewAfterStep(preview, step, rejected, new Set());
    expect(after.recognized.map((line) => line.sku)).toEqual(preview.recognized.slice(150).map((line) => line.sku));
    expect([...leftOut]).toEqual([]);
    expect(buildStepIndices(after.recognized, leftOut)).toEqual(Array.from({ length: 200 }, (_, index) => index));
  });

  it('another refusal in the same step is still left out', () => {
    const preview = previewOf(260);
    const step = buildStepIndices(preview.recognized, new Set());
    const { leftOut } = previewAfterStep(
      preview,
      step,
      [
        { index: 3, productId: P(3), variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
        { index: 4, productId: P(4), variantId: null, quantity: 1, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
      ],
      new Set(),
    );
    expect([...leftOut]).toEqual([5]);
  });

  it('isCartFullRefusal names only the full cart', () => {
    const base = { index: 0, productId: P(0), variantId: null, quantity: 1 };
    expect(isCartFullRefusal({ ...base, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' })).toBe(true);
    expect(isCartFullRefusal({ ...base, reason: 'refused', code: 'CART_PRODUCT_UNPRICED' })).toBe(false);
    expect(isCartFullRefusal({ ...base, reason: 'product_not_found' })).toBe(false);
  });
});
