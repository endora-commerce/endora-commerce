import { describe, expect, it } from 'vitest';
import { QUICK_ORDER_BUILD_MAX_ITEMS } from '@endora-commerce/contracts';
import { buildReportCounts, buildStepIndices, previewAfterBuild, previewAfterStep } from '../../lib/quick-order-after-build';
import type { QuickOrderPreview } from '../../lib/api/quick-order-preview';

/**
 * Issue #943 — a preview with more lines than one build takes is added to the cart in steps of
 * `QUICK_ORDER_BUILD_MAX_ITEMS`. A step sends the first lines in preview order that carry no
 * verdict from an earlier build (sending those again would only repeat the verdict, and a list of
 * them could never empty); the preview after it is the lines the step did not add, each with its
 * verdict, followed by every line the step did not send, and the import's own rejected rows.
 */

function row(index: number, extra: Partial<QuickOrderPreview['recognized'][number]> = {}) {
  return {
    line: index + 2,
    sku: `SKU-${index}`,
    productId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    variantId: null,
    quantity: 1,
    ...extra,
  };
}

function previewOf(recognized: number, rejected = 0): QuickOrderPreview {
  return {
    recognized: Array.from({ length: recognized }, (_, index) => row(index)),
    rejected: Array.from({ length: rejected }, (_, index) => ({
      line: 10_000 + index,
      raw: `NOPE-${index},1`,
      reason: 'product_not_found' as const,
    })),
    summary: { recognizedCount: recognized, rejectedCount: rejected, mergedCount: 3, truncated: false, overflowCount: 4, rowLimit: 2000 },
  };
}

describe('buildStepIndices', () => {
  it('takes the first QUICK_ORDER_BUILD_MAX_ITEMS lines in preview order', () => {
    const indices = buildStepIndices(previewOf(450));
    expect(QUICK_ORDER_BUILD_MAX_ITEMS).toBe(200);
    expect(indices).toEqual(Array.from({ length: 200 }, (_, index) => index));
  });

  it('skips the lines an earlier build left with a verdict', () => {
    const preview = previewOf(260);
    preview.recognized[0]!.notAdded = { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' };
    preview.recognized[5]!.notAdded = { reason: 'refused', code: 'CART_PRODUCT_UNPRICED' };
    const indices = buildStepIndices(preview);
    expect(indices).toHaveLength(200);
    expect(indices).not.toContain(0);
    expect(indices).not.toContain(5);
    expect(indices[0]).toBe(1);
    expect(indices.at(-1)).toBe(201);
  });

  it('takes fewer when fewer lines are left without a verdict, and none when all have one', () => {
    const preview = previewOf(210);
    preview.recognized.slice(0, 205).forEach((line) => {
      line.notAdded = { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' };
    });
    expect(buildStepIndices(preview)).toEqual([205, 206, 207, 208, 209]);
    preview.recognized.forEach((line) => {
      line.notAdded = { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' };
    });
    expect(buildStepIndices(preview)).toEqual([]);
  });
});

describe('previewAfterStep', () => {
  it('every line added: the preview is the lines not sent, and the import’s rejected rows stay', () => {
    const preview = previewOf(450, 2);
    const step = buildStepIndices(preview);
    const after = previewAfterStep(preview, step, []);
    expect(after.recognized.map((line) => line.sku)).toEqual(preview.recognized.slice(200).map((line) => line.sku));
    expect(after.rejected).toEqual(preview.rejected);
    expect(after.summary).toMatchObject({
      recognizedCount: 250,
      rejectedCount: 2,
      mergedCount: 3,
      truncated: false,
      overflowCount: 4,
      rowLimit: 2000,
    });
  });

  it('keeps the lines the step did not add, by request index, each with its verdict and in preview order', () => {
    const preview = previewOf(260);
    preview.recognized[0]!.notAdded = { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' };
    const step = buildStepIndices(preview); // preview indices 1…200
    const after = previewAfterStep(preview, step, [
      { index: 0, productId: preview.recognized[1]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
      { index: 9, productId: preview.recognized[10]!.productId, variantId: null, quantity: 1, reason: 'product_not_found' },
      { index: 199, productId: preview.recognized[200]!.productId, variantId: null, quantity: 1, reason: 'below_minimum', kind: 'pieces', minimum: 5, productName: 'Bolt' },
      // Out of range, and a second entry for an index already taken: left out.
      { index: 200, reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
      { index: 0, reason: 'product_not_found' },
    ]);
    expect(after.recognized.map((line) => [line.sku, line.notAdded?.reason ?? null])).toEqual([
      ['SKU-0', 'refused'],
      ['SKU-1', 'refused'],
      ['SKU-200', 'below_minimum'],
      ...preview.recognized.slice(201).map((line) => [line.sku, null]),
    ]);
    expect(after.recognized[1]!.notAdded).toEqual({ reason: 'refused', code: 'CART_PRODUCT_UNPRICED' });
    expect(after.rejected).toEqual([{ line: 12, raw: 'SKU-10,1', reason: 'product_not_found' }]);
    expect(after.summary).toMatchObject({ recognizedCount: 62, rejectedCount: 1 });
  });

  it('lists the rows it moves among the import’s rejected rows in line order', () => {
    const preview = previewOf(250);
    preview.rejected = [
      { line: 1, raw: 'x', reason: 'product_not_found' },
      { line: 500, raw: 'y', reason: 'product_not_found' },
    ];
    const after = previewAfterStep(preview, buildStepIndices(preview), [{ index: 3, reason: 'product_not_found' }]);
    expect(after.rejected.map((rejected) => rejected.line)).toEqual([1, 5, 500]);
  });

  it('marks the file lines this step gave a verdict, and only those: not an earlier verdict, not a full cart, not the import’s rows', () => {
    const preview = previewOf(260, 3);
    preview.recognized[0]!.notAdded = { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' };
    preview.stepVerdictLines = [2];
    const step = buildStepIndices(preview); // preview indices 1…200
    const after = previewAfterStep(preview, step, [
      { index: 0, reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
      { index: 9, reason: 'product_not_found' },
      { index: 20, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
    ]);
    // SKU-1 (line 3) and SKU-10 (line 12).
    expect(after.stepVerdictLines).toEqual([3, 12]);
  });

  it('marks no line when the step added every line', () => {
    const preview = previewOf(450, 2);
    preview.stepVerdictLines = [2];
    expect(previewAfterStep(preview, buildStepIndices(preview), []).stepVerdictLines).toEqual([]);
  });
});

/**
 * Coordinator ruling (b) on issue #943 — the cart itself holds at most 200 different products, so a
 * step into a cart that already holds some is refused, line by line, with `CART_LINE_CAP_EXCEEDED`
 * once the cart is full. Such a line carries no verdict: it stays in the list as a line not yet
 * sent, and the next step sends it. Every other refusal stays a verdict.
 */
describe('a line refused because the cart is full', () => {
  const capRefusal = (index: number, preview: QuickOrderPreview, step: readonly number[]) => ({
    index,
    productId: preview.recognized[step[index]!]!.productId,
    variantId: null,
    quantity: 1,
    reason: 'refused',
    code: 'CART_LINE_CAP_EXCEEDED',
  });

  it('50 products already in the cart: a step adds 150, and the other 50 stay sendable, first in the next step', () => {
    const preview = previewOf(450);
    const step = buildStepIndices(preview);
    const rejected = Array.from({ length: 50 }, (_, offset) => capRefusal(150 + offset, preview, step));
    const after = previewAfterStep(preview, step, rejected);
    expect(after.recognized.map((line) => line.sku)).toEqual(preview.recognized.slice(150).map((line) => line.sku));
    expect(after.recognized.filter((line) => line.notAdded !== undefined)).toEqual([]);
    expect(after.summary).toMatchObject({ recognizedCount: 300 });
    expect(buildStepIndices(after)).toEqual(Array.from({ length: 200 }, (_, index) => index));
    expect(after.recognized[0]!.sku).toBe('SKU-150');
  });

  it('any other refusal in the same step still gets its verdict', () => {
    const preview = previewOf(260);
    const step = buildStepIndices(preview);
    const after = previewAfterStep(preview, step, [
      { index: 3, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
      capRefusal(199, preview, step),
    ]);
    expect(after.recognized.find((line) => line.sku === 'SKU-3')!.notAdded).toEqual({ reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' });
    expect(after.recognized.find((line) => line.sku === 'SKU-199')!.notAdded).toBeUndefined();
    expect(buildStepIndices(after)).toContain(after.recognized.findIndex((line) => line.sku === 'SKU-199'));
  });

  it('the last build keeps a cap-refused line without a verdict too, and drops an earlier one', () => {
    const preview = previewOf(3);
    preview.recognized[2]!.notAdded = { reason: 'refused', code: 'CART_PRODUCT_UNPRICED' };
    const after = previewAfterBuild(preview, [
      { index: 1, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
      { index: 2, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
    ]);
    expect(after.recognized.map((line) => [line.sku, line.notAdded ?? null])).toEqual([
      ['SKU-1', null],
      ['SKU-2', null],
    ]);
    expect(after.stepVerdictLines).toBeUndefined();
  });

  it('buildReportCounts counts the lines given a verdict apart from the lines the full cart refused', () => {
    expect(
      buildReportCounts(
        [
          { index: 0, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
          { index: 1, reason: 'product_not_found' },
          { index: 2, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
          { index: 3, reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
          // Out of range, unreadable, and a second entry for an index already taken: not counted.
          { index: 9, reason: 'refused', code: 'CART_LINE_CAP_EXCEEDED' },
          { index: 4, reason: 'nonsense' },
          { index: 0, reason: 'product_not_found' },
        ],
        5,
      ),
    ).toEqual({ notAdded: 2, cartFull: 2 });
  });
});
