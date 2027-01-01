import { readFileSync } from 'node:fs';
import { BUILT_IN_QUOTE_TRIGGERS } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { QUOTE_TRIGGER_SENTENCES, quoteTriggerSentence, quoteTriggerSentenceIn } from './quote-trigger-sentences.js';

function bundle(locale: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`../../../i18n/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;
}

describe('quote trigger sentences', () => {
  it.each(['en', 'pl'] as const)('every built-in trigger has its %s sentence, equal to the bundle', (locale) => {
    const messages = bundle(locale);
    for (const trigger of BUILT_IN_QUOTE_TRIGGERS) {
      expect(QUOTE_TRIGGER_SENTENCES[locale][trigger]).toBe(messages[`quoteLed.trigger.${trigger}.reason`]);
    }
  });

  it('reads the default language, English for any other, none for a registered trigger', () => {
    expect(quoteTriggerSentence('expired', 'pl')).toBe(QUOTE_TRIGGER_SENTENCES.pl.expired);
    expect(quoteTriggerSentence('expired', 'pl-PL')).toBe(QUOTE_TRIGGER_SENTENCES.pl.expired);
    expect(quoteTriggerSentence('expired', 'de')).toBe(QUOTE_TRIGGER_SENTENCES.en.expired);
    expect(quoteTriggerSentence('expired', null)).toBe(QUOTE_TRIGGER_SENTENCES.en.expired);
    expect(quoteTriggerSentence('acme.signed', 'en')).toBeNull();
  });
});

/**
 * Issue #2605 — the sentence is read from this module's bundle in the platform default language's
 * translation language, whichever language that is, so a German default records a German reason
 * and an operator's override from the Translations screen applies. The table is the fallback.
 */
describe('quote trigger sentences — in any enabled language', () => {
  const GERMAN = 'Das Angebot ist abgelaufen.';
  const asked: Array<[string, string, string]> = [];
  const translate = async (moduleId: string, key: string, language: string): Promise<string> => {
    asked.push([moduleId, key, language]);
    if (language === 'de' && key === 'quoteLed.trigger.expired.reason') return GERMAN;
    // `_i18n`'s resolver answers `moduleId.key` for a key it has in no language.
    return `${moduleId}.${key}`;
  };

  it('reads the German sentence from the bundle for a German default language', async () => {
    asked.length = 0;
    await expect(quoteTriggerSentenceIn('expired', 'de', translate)).resolves.toBe(GERMAN);
    expect(asked).toEqual([['crm', 'quoteLed.trigger.expired.reason', 'de']]);
  });

  it('falls back to the table when the bundle answers its placeholder', async () => {
    await expect(quoteTriggerSentenceIn('accepted', 'de', translate)).resolves.toBe(QUOTE_TRIGGER_SENTENCES.en.accepted);
    await expect(quoteTriggerSentenceIn('accepted', 'pl', translate)).resolves.toBe(QUOTE_TRIGGER_SENTENCES.pl.accepted);
  });

  it('is the English sentence with no translate, whatever the language', async () => {
    await expect(quoteTriggerSentenceIn('expired', 'de')).resolves.toBe(QUOTE_TRIGGER_SENTENCES.en.expired);
    await expect(quoteTriggerSentenceIn('expired', 'en')).resolves.toBe(QUOTE_TRIGGER_SENTENCES.en.expired);
  });

  it('asks nothing for a registered trigger, which has no sentence', async () => {
    asked.length = 0;
    await expect(quoteTriggerSentenceIn('acme.signed', 'de', translate)).resolves.toBeNull();
    expect(asked).toEqual([]);
  });
});
