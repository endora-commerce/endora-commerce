import { afterEach, describe, expect, it } from 'vitest';
import type { AdminI18nTranslatePort, EmailMailerSendInput, EmailMailerSendOutcome } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { ContactFormService, type ContactFormChannel } from './contact-form.service.js';

/**
 * Issue #2457 — the contact-form e-mail is worded in the channel's default
 * language when that is an enabled translation language (English otherwise),
 * and it names the channel in the operator-text order: the exact language, the
 * same primary language, then English.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const SUBMISSION = {
  email: 'shopper@example.com',
  message: 'Please call me back about the order.',
  privacyConsent: true as const,
  subject: 'Typed subject',
  name: 'Ada',
};

async function submitOn(channel: ContactFormChannel): Promise<{ languages: string[]; subject: string }> {
  const languages: string[] = [];
  const sent: EmailMailerSendInput[] = [];
  const translator: AdminI18nTranslatePort = {
    translatePlural: async () => {
      throw new Error('translatePlural is not used here');
    },
    async translateRich(_moduleId, key, language) {
      languages.push(language);
      return key.endsWith('mail.subject')
        ? [
            { kind: 'text', text: `${key}|` },
            { kind: 'placeholder', name: 'channel' },
          ]
        : [{ kind: 'text', text: key }];
    },
    translate: async () => {
      throw new Error('translate is not used here');
    },
  };
  const service = new ContactFormService({
    mailer: {
      async send(input: EmailMailerSendInput): Promise<EmailMailerSendOutcome> {
        sent.push(input);
        return { status: 'sent' };
      },
    },
    translator,
    readRecipients: async () => ['sales@example.com'],
  });
  await service.submit(SUBMISSION, channel);
  return { languages: [...new Set(languages)], subject: sent[0]?.subject ?? '' };
}

const CHANNEL: ContactFormChannel = {
  id: '00000000-0000-4000-8000-0000000000c1',
  name: { en: 'Acme Store', de: 'Acme Laden' },
  defaultLanguage: 'de-AT',
};

describe('contact form e-mail — enabled languages', () => {
  it("is worded in the channel's enabled language", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect((await submitOn(CHANNEL)).languages).toEqual(['de']);
  });

  it('is worded in English when the language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect((await submitOn(CHANNEL)).languages).toEqual(['en']);
  });

  it('names the channel by its primary language before English', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect((await submitOn(CHANNEL)).subject).toContain('Acme Laden');
  });

  it('names the channel in English when nothing in its language is stored', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'fr']));
    expect((await submitOn({ ...CHANNEL, defaultLanguage: 'fr-FR' })).subject).toContain('Acme Store');
  });
});
