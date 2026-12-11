import { readFileSync } from 'node:fs';
import { BUILT_IN_QUOTE_TRIGGERS } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { QUOTE_TRIGGER_SENTENCES, quoteTriggerSentence } from './quote-trigger-sentences.js';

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
