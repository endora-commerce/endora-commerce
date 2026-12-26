import { describe, expect, it } from 'vitest';
import { previewEmptyKey } from '../../lib/quick-order-preview';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3384 (1) — a paste with no `sku,quantity` header row said that no row matched the catalog;
 * it says that the header row is missing, naming the columns without a literal line: a header
 * typed as `sku,quantity` above semicolon- or tab-separated rows would fail again (review of #3409).
 */
describe('the empty preview’s sentence', () => {
  it('names the missing header row when the import found none', () => {
    expect(previewEmptyKey({ missingHeader: true })).toBe('quickOrder.preview.missingHeader');
    expect(tForLocale('en-US')(previewEmptyKey({ missingHeader: true }))).toBe(
      'The first row must name the columns sku and quantity, separated the same way as your rows. Add it above your rows and try again.',
    );
    expect(tForLocale('pl-PL')(previewEmptyKey({ missingHeader: true }))).toBe(
      'Pierwszy wiersz musi zawierać nazwy kolumn sku i quantity, rozdzielone tak samo jak Twoje wiersze. Dodaj go nad wierszami i spróbuj ponownie.',
    );
  });

  it('keeps “no rows matched” otherwise', () => {
    expect(previewEmptyKey({})).toBe('quickOrder.preview.noneMatched');
  });
});
