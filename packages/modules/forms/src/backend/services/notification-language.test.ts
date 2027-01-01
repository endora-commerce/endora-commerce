import { afterEach, describe, expect, it } from 'vitest';
import type { AdminI18nTranslatePort } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { bundleTranslate } from './notification-dispatch.js';

/**
 * Issue #2457 — a form's e-mails (the shop message and the submitter's
 * confirmation) are worded in the entry's language when that is an enabled
 * translation language, so an operator's German wording reaches a German
 * submitter; a language that is not enabled reads English.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

async function languageAskedFor(tag: string): Promise<string> {
  let asked = '';
  const i18n: Pick<AdminI18nTranslatePort, 'translateRich'> = {
    translateRich: async (_moduleId, key, language) => {
      asked = language;
      return [{ kind: 'text', text: key }];
    },
  };
  await bundleTranslate(i18n)(tag, 'email.confirmation.subject', null);
  return asked;
}

describe('forms e-mails — enabled languages', () => {
  it('asks for an enabled language by its primary subtag', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(await languageAskedFor('de-DE')).toBe('de');
    expect(await languageAskedFor('de-AT')).toBe('de');
  });

  it('asks for English when the language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await languageAskedFor('de-DE')).toBe('en');
  });
});
