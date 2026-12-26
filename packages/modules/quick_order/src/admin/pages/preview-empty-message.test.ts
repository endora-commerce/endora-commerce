import { describe, expect, it } from 'vitest';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };
import { previewEmptyKey } from './preview-empty-message.js';

const bundles: Record<string, Record<string, string>> = { en, pl };
const bundle = (lang: string): Record<string, string> => bundles[lang] ?? {};

/** Issue #3384 (1) — the operator's import says that the header row is missing, as the buyer's does. */
describe('the operator’s empty preview', () => {
  it('names the missing header row', () => {
    expect(previewEmptyKey({ missingHeader: true })).toBe('onBehalf.preview.missingHeader');
    expect(bundle('en')['onBehalf.preview.missingHeader']).toBe(
      'The first row must name the columns sku and quantity, separated the same way as your rows. Add it above your rows and try again.',
    );
    expect(bundle('pl')['onBehalf.preview.missingHeader']).toBe(
      'Pierwszy wiersz musi zawierać nazwy kolumn sku i quantity, rozdzielone tak samo jak Twoje wiersze. Dodaj go nad wierszami i spróbuj ponownie.',
    );
  });

  it('keeps “no rows matched” otherwise', () => {
    expect(previewEmptyKey({})).toBe('onBehalf.preview.empty');
  });
});
