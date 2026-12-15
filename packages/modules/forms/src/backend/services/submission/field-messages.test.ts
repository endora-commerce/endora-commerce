import { afterEach, describe, expect, it } from 'vitest';
import type { FormDefinition } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { fieldMessages } from './field-messages.js';

/**
 * Issue #2557 — a refused field's built-in sentence is read from the forms
 * bundle in the submission's translation language: the primary language of the
 * channel tag when it is enabled on the Languages screen (`de-DE` reads `de`),
 * English when it is not. An operator's own sentence still wins.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const enable = (...languages: string[]): void => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', ...languages]));
};

const DEFINITION = {
  sections: [
    {
      fields: [
        { id: 'f-email', key: 'email' },
        { id: 'f-name', key: 'name' },
      ],
    },
  ],
} as unknown as FormDefinition;

const ERRORS = [
  { fieldKey: 'email', code: 'required' },
  { fieldKey: 'name', code: 'required' },
] as const;

function recordingTranslate(): {
  languages: string[];
  translate: (moduleId: string, key: string, language: string) => Promise<string>;
} {
  const languages: string[] = [];
  return {
    languages,
    translate: async (moduleId, key, language) => {
      languages.push(language);
      return `${moduleId}:${key}@${language}`;
    },
  };
}

describe('fieldMessages — the language of a refused field’s built-in sentence', () => {
  it('reads an enabled language beyond English and Polish', async () => {
    enable('de');
    const { languages, translate } = recordingTranslate();
    const messages = await fieldMessages(DEFINITION, ERRORS, () => undefined, 'de-DE', translate);
    expect(languages).toEqual(['de', 'de']);
    expect(messages[0]).toEqual({
      fieldKey: 'email',
      code: 'required',
      message: 'forms:validation.required@de',
    });
  });

  it('reads English for a language that is not enabled', async () => {
    enable();
    const { languages, translate } = recordingTranslate();
    await fieldMessages(DEFINITION, ERRORS, () => undefined, 'de-DE', translate);
    expect(languages).toEqual(['en', 'en']);
  });

  it('keeps Polish and English as before', async () => {
    enable();
    const pl = recordingTranslate();
    await fieldMessages(DEFINITION, ERRORS, () => undefined, 'pl-PL', pl.translate);
    expect(pl.languages).toEqual(['pl', 'pl']);
    const en = recordingTranslate();
    await fieldMessages(DEFINITION, ERRORS, () => undefined, 'en-US', en.translate);
    expect(en.languages).toEqual(['en', 'en']);
  });

  it('uses the operator’s own sentence for a field before the bundle', async () => {
    enable('de');
    const { languages, translate } = recordingTranslate();
    const text = (id: string): string | undefined =>
      id === 'fields.f-email.errors.required' ? 'Bitte E-Mail' : undefined;
    const messages = await fieldMessages(DEFINITION, ERRORS, text, 'de-DE', translate);
    expect(messages[0]!.message).toBe('Bitte E-Mail');
    expect(languages).toEqual(['de']);
  });
});
