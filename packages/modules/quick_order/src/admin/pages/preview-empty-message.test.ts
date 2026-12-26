import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { previewEmptyKey } from './preview-empty-message.js';

const bundle = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${lang}.json`, import.meta.url), 'utf8')) as Record<string, string>;

/** Issue #3384 (1) — the operator's import says that the header row is missing, as the buyer's does. */
describe('the operator’s empty preview', () => {
  it('names the missing header row', () => {
    expect(previewEmptyKey({ missingHeader: true })).toBe('onBehalf.preview.missingHeader');
    expect(bundle('en')['onBehalf.preview.missingHeader']).toBe(
      'The first row must be the header sku,quantity. Add it above your rows and try again.',
    );
    expect(bundle('pl')['onBehalf.preview.missingHeader']).toBe(
      'Pierwszy wiersz musi być nagłówkiem sku,quantity. Dodaj go nad wierszami i spróbuj ponownie.',
    );
  });

  it('keeps “no rows matched” otherwise', () => {
    expect(previewEmptyKey({})).toBe('onBehalf.preview.empty');
  });
});
