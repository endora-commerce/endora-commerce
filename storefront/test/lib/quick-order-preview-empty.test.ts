import { describe, expect, it } from 'vitest';
import { previewEmptyKey } from '../../lib/quick-order-preview';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3384 (1) — a paste with no `sku,quantity` header row said that no row matched the catalog;
 * it says that the header row is missing.
 */
describe('the empty preview’s sentence', () => {
  it('names the missing header row when the import found none', () => {
    expect(previewEmptyKey({ missingHeader: true })).toBe('quickOrder.preview.missingHeader');
    expect(tForLocale('en-US')(previewEmptyKey({ missingHeader: true }))).toBe(
      'The first row must be the header sku,quantity. Add it above your rows and try again.',
    );
    expect(tForLocale('pl-PL')(previewEmptyKey({ missingHeader: true }))).toBe(
      'Pierwszy wiersz musi być nagłówkiem sku,quantity. Dodaj go nad wierszami i spróbuj ponownie.',
    );
  });

  it('keeps “no rows matched” otherwise', () => {
    expect(previewEmptyKey({})).toBe('quickOrder.preview.noneMatched');
  });
});
