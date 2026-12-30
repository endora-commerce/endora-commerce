import { describe, expect, it } from 'vitest';
import { cumulativeFigures, placeSent, sentKey, splitReserved, type SentRow } from './stock-figures.js';

/** Issue #3841 — what the reserved pieces of a stock row are. */
describe('splitReserved', () => {
  it('splits reserved into sent and not sent, and keeps the sum', () => {
    expect(splitReserved(10, 6, 4)).toEqual({ reserved: 6, reservedNotSent: 2, reservedSent: 4, available: 4 });
  });

  it('never counts more sent than reserved: a counter corrected by hand leaves nothing negative', () => {
    const figures = splitReserved(3, 2, 5);
    expect(figures).toEqual({ reserved: 2, reservedNotSent: 0, reservedSent: 2, available: 1 });
    expect(figures.reservedSent + figures.reservedNotSent).toBe(figures.reserved);
  });

  it('shows a backorder as a negative available', () => {
    expect(splitReserved(1, 4, 0)).toEqual({ reserved: 4, reservedNotSent: 4, reservedSent: 0, available: -3 });
  });

  it('reads no negative sent', () => {
    expect(splitReserved(5, 2, -1).reservedSent).toBe(0);
  });
});

describe('cumulativeFigures', () => {
  it('adds up the warehouses', () => {
    expect(
      cumulativeFigures([
        { reserved: 2, reservedNotSent: 1, reservedSent: 1, available: 3 },
        { reserved: 4, reservedNotSent: 4, reservedSent: 0, available: -1 },
      ]),
    ).toEqual({ cumulativeReserved: 6, cumulativeReservedNotSent: 5, cumulativeReservedSent: 1, cumulativeAvailable: 2 });
  });
});

describe('placeSent', () => {
  const PRODUCT = 'p1';
  const OTHER = 'p2';
  const rows: SentRow[] = [
    { id: 'row-product-w1', productId: PRODUCT, variantId: null, warehouseId: 'w1' },
    { id: 'row-red-w1', productId: PRODUCT, variantId: 'red', warehouseId: 'w1' },
    { id: 'row-red-w2', productId: PRODUCT, variantId: 'red', warehouseId: 'w2' },
  ];

  it('sums an allocation on the row it names, and under the variant it names', () => {
    const placed = placeSent(rows, {
      byKey: [
        { key: sentKey('row-product-w1', 'red'), quantity: 2 },
        { key: sentKey('row-product-w1', 'blue'), quantity: 1 },
        { key: sentKey('row-red-w2', 'red'), quantity: 3 },
      ],
      byLine: [],
    }, new Set([PRODUCT]));
    expect(Object.fromEntries(placed.byRow)).toEqual({ 'row-product-w1': 3, 'row-red-w2': 3 });
    expect(Object.fromEntries(placed.byVariantWarehouse)).toEqual({ 'red:w1': 2, 'blue:w1': 1, 'red:w2': 3 });
  });

  it("places an allocation that names no row on the row of its line's own key, as the release does", () => {
    const placed = placeSent(rows, {
      byKey: [],
      byLine: [
        { productId: PRODUCT, variantId: 'red', warehouseId: 'w1', quantity: 4 },
        { productId: PRODUCT, variantId: null, warehouseId: 'w1', quantity: 1 },
        // The line's own key has no row: the release decrements nothing for it, and nor is it counted here.
        { productId: PRODUCT, variantId: 'blue', warehouseId: 'w2', quantity: 5 },
        // Another product's line in the same warehouse is not this page's.
        { productId: OTHER, variantId: null, warehouseId: 'w1', quantity: 7 },
      ],
    }, new Set([PRODUCT]));
    expect(Object.fromEntries(placed.byRow)).toEqual({ 'row-red-w1': 4, 'row-product-w1': 1 });
    expect(Object.fromEntries(placed.byVariantWarehouse)).toEqual({ 'red:w1': 4, 'blue:w2': 5 });
  });

  it('ignores a key it did not make', () => {
    const placed = placeSent(rows, { byKey: [{ key: 'nonsense', quantity: 2 }], byLine: [] }, new Set([PRODUCT]));
    expect(placed.byRow.size).toBe(0);
    expect(placed.byVariantWarehouse.size).toBe(0);
  });
});
