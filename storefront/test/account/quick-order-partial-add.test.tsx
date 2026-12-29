import { describe, expect, it } from 'vitest';
import { previewAfterBuild } from '../../lib/quick-order-after-build';
import { quickOrderBuildRejectionText } from '../../lib/batchReport';
import type { QuickOrderPreview } from '../../lib/api/quick-order-preview';

/**
 * Feature 194 (`specs/194-quick-order-partial-add/`, research R-9; FR-014 to FR-018) — after a
 * basket build, the preview keeps exactly the lines the build did not add, each where the buyer
 * can act on it, joined to the build's report by request `index`:
 *
 *  - `below_minimum` and `refused` stay recognised, with their verdict, to correct and build again;
 *  - `product_not_found` joins the rows the import could not recognise, worded as an unknown SKU;
 *  - the lines the build added are dropped, so a rebuild never sends them twice.
 */

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function preview(): QuickOrderPreview {
  return {
    recognized: [
      { line: 2, sku: 'BOLT-1', productId: P(1), variantId: null, quantity: 4 },
      // Two SKUs resolving to the same product and variant (a variant SKU and its parent).
      { line: 3, sku: 'NUT-RED', productId: P(2), variantId: P(9), quantity: 5 },
      { line: 4, sku: 'NUT-2-RED', productId: P(2), variantId: P(9), quantity: 7 },
      { line: 5, sku: 'GONE-9', productId: P(3), variantId: null, quantity: 3 },
      { line: 6, sku: 'QUOTE-1', productId: P(4), variantId: null, quantity: 1 },
    ],
    rejected: [{ line: 7, raw: 'NOPE,1', reason: 'product_not_found' }],
    summary: { recognizedCount: 5, rejectedCount: 1, mergedCount: 0, truncated: false },
  };
}

const sent = preview().recognized;
const base = (index: number) => ({
  index,
  productId: sent[index]!.productId,
  variantId: sent[index]!.variantId,
  quantity: sent[index]!.quantity,
});

describe('previewAfterBuild — the kept lines after a basket build (feature 194)', () => {
  it('(a) joins by index, not by product and variant: of two lines naming one product, only the reported one is kept (FR-017)', () => {
    const after = previewAfterBuild(preview(), [{ ...base(2), reason: 'refused', code: 'LINE_QUANTITY_EXCEEDED' }]);
    expect(after.recognized.map((row) => row.sku)).toEqual(['NUT-2-RED']);
    expect(after.recognized[0]?.notAdded).toEqual({ reason: 'refused', code: 'LINE_QUANTITY_EXCEEDED' });
  });

  it('(b) moves a product_not_found line to the unrecognised rows, worded as the import words it (FR-014)', () => {
    const after = previewAfterBuild(preview(), [{ ...base(3), reason: 'product_not_found' }]);
    expect(after.recognized).toEqual([]);
    expect(after.rejected).toEqual([{ line: 5, raw: 'GONE-9,3', reason: 'product_not_found' }]);
    expect(after.summary).toMatchObject({ recognizedCount: 0, rejectedCount: 1 });
  });

  it('(c) keeps a refused line recognised with its code, and reads a malformed code as UNKNOWN (FR-015)', () => {
    const after = previewAfterBuild(preview(), [
      { ...base(4), reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
      { ...base(0), reason: 'refused', code: 'Click <here> to win' },
      { ...base(1), reason: 'refused', code: `A${'B'.repeat(64)}` },
    ]);
    expect(after.recognized.map((row) => [row.sku, row.notAdded])).toEqual([
      ['BOLT-1', { reason: 'refused', code: 'UNKNOWN' }],
      ['NUT-RED', { reason: 'refused', code: 'UNKNOWN' }],
      ['QUOTE-1', { reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' }],
    ]);
  });

  it('keeps the build’s sentence beside a refusal code, and leaves out one past its bound (#2143)', () => {
    const refused = { reason: 'refused', code: 'OVERLAY_LIMIT' };
    const after = previewAfterBuild(preview(), [
      { ...base(0), ...refused, message: 'At most one pallet a week.' },
      { ...base(1), ...refused, message: 'x'.repeat(301) },
      { ...base(4), ...refused, message: 7 },
    ]);
    expect(after.recognized.map((row) => row.notAdded)).toEqual([
      { ...refused, message: 'At most one pallet a week.' },
      refused,
      refused,
    ]);
  });

  it('(d) keeps a below_minimum line recognised with its verdict and names cut to their bound (FR-015)', () => {
    const after = previewAfterBuild(preview(), [
      {
        ...base(0),
        reason: 'below_minimum',
        productName: 'x'.repeat(500),
        kind: 'packaging_unit',
        minimum: 2,
        packagingUnitName: 'Pallet',
      },
    ]);
    expect(after.recognized).toHaveLength(1);
    const verdict = after.recognized[0]!.notAdded!;
    expect(verdict).toMatchObject({ reason: 'below_minimum', kind: 'packaging_unit', minimum: 2, packagingUnitName: 'Pallet' });
    expect(verdict.reason === 'below_minimum' ? verdict.productName.length : 0).toBe(80);
  });

  it('(e) drops the lines the build added and the rows the import had refused (FR-016)', () => {
    const after = previewAfterBuild(preview(), [
      { ...base(1), reason: 'product_not_found' },
      { ...base(4), reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
    ]);
    expect(after.recognized.map((row) => row.line)).toEqual([6]);
    expect(after.rejected.map((row) => row.line)).toEqual([3]);
    expect(JSON.stringify(after)).not.toContain('BOLT-1');
    expect(JSON.stringify(after)).not.toContain('NOPE,1');
  });

  it('(f) an empty report leaves an empty preview', () => {
    const after = previewAfterBuild(preview(), []);
    expect(after.recognized).toEqual([]);
    expect(after.rejected).toEqual([]);
  });

  it('ignores an entry whose index names no line, a duplicate index, or an unknown reason', () => {
    const after = previewAfterBuild(preview(), [
      { ...base(0), index: 99, reason: 'product_not_found' },
      { ...base(0), index: -1, reason: 'product_not_found' },
      { ...base(0), index: 1.5, reason: 'product_not_found' },
      { ...base(0), reason: 'archived' },
      { ...base(3), reason: 'product_not_found' },
      { ...base(3), reason: 'refused', code: 'CART_PRODUCT_UNPRICED' },
      null,
      'nonsense',
    ]);
    expect(after.recognized).toEqual([]);
    expect(after.rejected).toEqual([{ line: 5, raw: 'GONE-9,3', reason: 'product_not_found' }]);
  });
});

describe('quickOrderBuildRejectionText — one sentence per reason, EN and PL (FR-013, FR-014, FR-018)', () => {
  it('words product_not_found exactly as the import words an unknown SKU, beside the typed SKU and quantity', () => {
    expect(quickOrderBuildRejectionText({ sku: 'GONE-9', quantity: 3, reason: 'product_not_found' }, 'en-US')).toBe(
      'GONE-9 × 3 — Product not found',
    );
    expect(quickOrderBuildRejectionText({ sku: 'GONE-9', quantity: 3, reason: 'product_not_found' }, 'pl-PL')).toBe(
      'GONE-9 × 3 — Nie znaleziono produktu',
    );
  });

  it('words a refused line with its commerce error sentence', () => {
    const line = { sku: 'QUOTE-1', quantity: 1, reason: 'refused' as const, code: 'CART_PRODUCT_QUOTE_ONLY' };
    expect(quickOrderBuildRejectionText(line, 'en-US')).toBe(
      'QUOTE-1 × 1 — This product is sold on request only, so it cannot be added to the cart. Ask for a quote instead.',
    );
    expect(quickOrderBuildRejectionText(line, 'pl-PL')).toBe(
      'QUOTE-1 × 1 — Ten produkt jest sprzedawany wyłącznie na zapytanie, dlatego nie można dodać go do koszyka. Wyślij zapytanie ofertowe.',
    );
  });

  it('words a refused line whose code it does not know with the generic sentence, never the code', () => {
    const line = { sku: 'ODD-1', quantity: 2, reason: 'refused' as const, code: 'UNKNOWN' };
    expect(quickOrderBuildRejectionText(line, 'en-US')).toBe('ODD-1 × 2 — Could not be added to the cart');
    expect(quickOrderBuildRejectionText(line, 'pl-PL')).toBe('ODD-1 × 2 — Nie udało się dodać do koszyka');
    // A code that names one of the page's own refusals is not an API refusal.
    expect(quickOrderBuildRejectionText({ ...line, code: 'build_failed' }, 'en-US')).toBe(
      'ODD-1 × 2 — Could not be added to the cart',
    );
  });

  it('words a code it does not know with the build’s own sentence; its own sentence comes first (#2143)', () => {
    const line = { sku: 'ODD-1', quantity: 2, reason: 'refused' as const, message: 'At most one pallet a week.' };
    expect(quickOrderBuildRejectionText({ ...line, code: 'OVERLAY_LIMIT' }, 'en-US')).toBe(
      'ODD-1 × 2 — At most one pallet a week.',
    );
    expect(quickOrderBuildRejectionText({ ...line, code: 'CART_PRODUCT_UNPRICED' }, 'en-US')).not.toContain('pallet');
  });

  it('still words a below_minimum line as before, with or without its reason', () => {
    const pieces = { sku: 'BOLT-1', productName: 'Anchor bolt', quantity: 5, kind: 'pieces' as const, minimum: 10 };
    expect(quickOrderBuildRejectionText({ ...pieces, reason: 'below_minimum' }, 'en-US')).toBe(
      'Anchor bolt (BOLT-1) × 5 — Below the minimum (10 pcs)',
    );
    expect(quickOrderBuildRejectionText(pieces, 'en-US')).toBe('Anchor bolt (BOLT-1) × 5 — Below the minimum (10 pcs)');
  });
});
