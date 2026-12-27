import { describe, expect, it } from 'vitest';
import { quickOrderRejectionLabel } from '../../lib/batchReport';

/** Issue #3410 — the buyer's preview says why a SKU in another letter case was not matched. */
describe('quick-order preview — a SKU ambiguous in letter case', () => {
  const row = { line: 4, raw: 'Demo-X,1', reason: 'product_not_found' as const, ambiguousLetterCase: true };

  it('says that more than one product has the SKU in a different letter case, in English and Polish', () => {
    expect(quickOrderRejectionLabel(row, 'en-US')).toBe(
      'More than one product has this SKU in a different letter case. Enter the SKU exactly as it is written.',
    );
    expect(quickOrderRejectionLabel(row, 'pl-PL')).toBe(
      'Więcej niż jeden produkt ma ten SKU zapisany inną wielkością liter. Wpisz SKU dokładnie tak, jak jest zapisany.',
    );
  });

  it('keeps the unknown-SKU sentence without the flag', () => {
    const { ambiguousLetterCase: _flag, ...unknown } = row;
    expect(quickOrderRejectionLabel(unknown, 'en-US')).toBe(quickOrderRejectionLabel({ ...unknown, ambiguousLetterCase: false }, 'en-US'));
    expect(quickOrderRejectionLabel(unknown, 'en-US')).not.toMatch(/letter case/);
  });
});
