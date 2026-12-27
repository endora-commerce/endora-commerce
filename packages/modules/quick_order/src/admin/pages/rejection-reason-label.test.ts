import { describe, expect, it } from 'vitest';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };
import { rejectionReasonLabel } from './rejection-reason-label.js';

const bundles: Record<string, Record<string, string>> = { en, pl };
const translator =
  (lang: string) =>
  (key: string, params?: Record<string, string | number>): string =>
    Object.entries(params ?? {}).reduce(
      (text, [name, value]) => text.replace(`{${name}}`, String(value)),
      bundles[lang]?.[key] ?? key,
    );

/** Issue #3410 — the operator's preview says why a SKU in another letter case was not matched. */
describe('the operator’s rejected-row reason', () => {
  const ambiguous = { line: 4, raw: 'Demo-X,1', reason: 'product_not_found' as const, ambiguousLetterCase: true };

  it('says that more than one product has the SKU in a different letter case, in English and Polish', () => {
    expect(rejectionReasonLabel(ambiguous, translator('en'))).toBe(
      'More than one product has this SKU in a different letter case. Enter the SKU exactly as it is written.',
    );
    expect(rejectionReasonLabel(ambiguous, translator('pl'))).toBe(
      'Więcej niż jeden produkt ma ten SKU zapisany inną wielkością liter. Wpisz SKU dokładnie tak, jak jest zapisany.',
    );
  });

  it('keeps “Product not found” for an unknown SKU, and the minimum’s detail', () => {
    expect(rejectionReasonLabel({ line: 2, raw: 'NOPE,1', reason: 'product_not_found' }, translator('en'))).toBe(
      'Product not found',
    );
    expect(
      rejectionReasonLabel({ line: 2, raw: 'A,1', reason: 'below_minimum', minimum: 10, productTotal: 7 }, translator('en')),
    ).toBe('Below minimum (10 pcs; 7 pcs in the file)');
  });
});
