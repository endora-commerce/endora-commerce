/**
 * `specs/205-quote-conversion-line-consolidation/` — the pure merge behind a quote's conversion to
 * a basket (`contracts/consolidation.md` §2; data-model §3, invariants I-1 – I-5).
 */
import { describe, expect, it } from 'vitest';
import { LINE_QUANTITY_MAX } from '@endora-commerce/contracts';
import { consolidateSeedLines, type ConversionSeedLine } from './conversion-consolidation.js';

const X = 'product-x';
const Y = 'product-y';
const Z = 'product-z';

function line(productId: string, quantity: number, unitPrice = '10.0000', extra: Partial<ConversionSeedLine> = {}): ConversionSeedLine {
  return { productId, quantity, unitPrice, currency: 'PLN', ...extra };
}

const on = { consolidate: true } as const;

function sumByProductAndPrice(lines: readonly ConversionSeedLine[]): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const l of lines) {
    const key = `${l.productId}|${l.variantId ?? ''}|${Number(l.unitPrice)}|${l.currency}`;
    sums[key] = (sums[key] ?? 0) + l.quantity;
  }
  return sums;
}

describe('consolidateSeedLines', () => {
  it('returns the very same array when the setting is off (I-1, FR-020)', () => {
    const lines = [line(X, 5), line(X, 3)];
    expect(consolidateSeedLines(lines, { consolidate: false })).toBe(lines);
  });

  it('merges two lines of one product at one price into one, quantities summed (US1-1)', () => {
    expect(consolidateSeedLines([line(X, 5), line(X, 3)], on)).toEqual([line(X, 8)]);
  });

  it('merges three lines of one key into one (US1-8)', () => {
    expect(consolidateSeedLines([line(X, 2), line(X, 3), line(X, 4)], on)).toEqual([line(X, 9)]);
  });

  it('keeps lines at different prices apart (US1-6, FR-012)', () => {
    const lines = [line(X, 5, '10.0000'), line(X, 3, '9.5000')];
    expect(consolidateSeedLines(lines, on)).toEqual(lines);
  });

  it('keeps different variants apart, and a variant apart from no variant', () => {
    const variants = [line(X, 5, '10', { variantId: 'v1' }), line(X, 3, '10', { variantId: 'v2' })];
    expect(consolidateSeedLines(variants, on)).toEqual(variants);
    const mixed = [line(X, 5, '10'), line(X, 3, '10', { variantId: 'v1' })];
    expect(consolidateSeedLines(mixed, on)).toEqual(mixed);
  });

  it('merges lines of one variant', () => {
    const lines = [line(X, 5, '10', { variantId: 'v1' }), line(X, 3, '10', { variantId: 'v1' })];
    expect(consolidateSeedLines(lines, on)).toEqual([line(X, 8, '10', { variantId: 'v1' })]);
  });

  it('keeps different currencies apart', () => {
    const lines = [line(X, 5, '10', { currency: 'PLN' }), line(X, 3, '10', { currency: 'EUR' })];
    expect(consolidateSeedLines(lines, on)).toEqual(lines);
  });

  it('compares the price as a value and keeps the first line’s text (US1-7)', () => {
    expect(consolidateSeedLines([line(X, 5, '10.5'), line(X, 3, '10.5000')], on)).toEqual([line(X, 8, '10.5')]);
  });

  it('emits each merged line at its first member’s position (FR-013)', () => {
    const input = [line(X, 5, '10'), line(Y, 2, '4'), line(X, 3, '10'), line(X, 8, '9.5')];
    expect(consolidateSeedLines(input, on)).toEqual([line(X, 8, '10'), line(Y, 2, '4'), line(X, 8, '9.5')]);
  });

  it('keeps a key unmerged at its own positions when its sum would pass LINE_QUANTITY_MAX, while another key merges (R-5)', () => {
    const half = Math.floor(LINE_QUANTITY_MAX / 2) + 1;
    const input = [line(X, half), line(Y, 2, '4'), line(X, half), line(Z, 1, '3'), line(Y, 3, '4')];
    expect(consolidateSeedLines(input, on)).toEqual([line(X, half), line(Y, 5, '4'), line(X, half), line(Z, 1, '3')]);
  });

  it('merges a key whose sum is exactly LINE_QUANTITY_MAX', () => {
    const input = [line(X, LINE_QUANTITY_MAX - 1), line(X, 1)];
    expect(consolidateSeedLines(input, on)).toEqual([line(X, LINE_QUANTITY_MAX)]);
  });

  it('preserves the total quantity of every key (I-3)', () => {
    const input = [
      line(X, 5, '10'),
      line(Y, 2, '4'),
      line(X, 3, '10.00'),
      line(X, 8, '9.5'),
      line(Y, 7, '4.0000'),
      line(Z, 1, '3', { variantId: 'v' }),
      line(Z, 4, '3'),
    ];
    expect(sumByProductAndPrice(consolidateSeedLines(input, on))).toEqual(sumByProductAndPrice(input));
  });

  it('does not mutate its input', () => {
    const input = [line(X, 5), line(Y, 2, '4'), line(X, 3)];
    const snapshot = structuredClone(input);
    consolidateSeedLines(input, on);
    expect(input).toEqual(snapshot);
  });

  it('passes a line that merges with nothing through as the very same object', () => {
    const lone = line(Y, 2, '4');
    const [, kept] = consolidateSeedLines([line(X, 5), lone, line(X, 3)], on);
    expect(kept).toBe(lone);
  });

  it('keeps every other field of the first member on a merged line', () => {
    type Tagged = ConversionSeedLine & { readonly tag: string };
    const first: Tagged = { ...line(X, 5), tag: 'first' };
    const second: Tagged = { ...line(X, 3), tag: 'second' };
    expect(consolidateSeedLines([first, second], on)).toEqual([{ ...line(X, 8), tag: 'first' }]);
  });

  it('carries no variantId key on a merged line that had none', () => {
    const [merged] = consolidateSeedLines([line(X, 5), line(X, 3)], on);
    expect(merged).toBeDefined();
    expect(Object.keys(merged!)).not.toContain('variantId');
  });
});
