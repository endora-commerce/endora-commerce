import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveOrderConfirmationProse } from './order-confirmation.js';

/**
 * Issue #2457 — the in-code order confirmation is worded in the order's
 * language when that is an enabled translation language, so an operator's
 * German wording reaches a German buyer; a language that is not enabled reads
 * English.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

async function languagesAskedFor(orderLanguage: string): Promise<string[]> {
  const asked: string[] = [];
  await resolveOrderConfirmationProse(async (key, language) => {
    asked.push(language);
    return `orders.${key}`;
  }, orderLanguage, 'ch-order');
  return [...new Set(asked)];
}

describe('order confirmation — enabled languages', () => {
  it('asks for an enabled language by its primary subtag', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(await languagesAskedFor('de-DE')).toEqual(['de']);
    expect(await languagesAskedFor('de-AT')).toEqual(['de']);
  });

  it('asks for English when the language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await languagesAskedFor('de-DE')).toEqual(['en']);
  });
});
