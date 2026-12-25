import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifest } from '../../manifest.js';
import { NEWSLETTER_CONFIRMATION_EMAIL_CODE, NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT } from './transactional-defaults.js';

const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

describe('newsletter_confirmation', () => {
  it('is declared by the module, under the name its English bundle gives', () => {
    const declared = manifest.transactionalEmails?.find((email) => email.code === NEWSLETTER_CONFIRMATION_EMAIL_CODE);
    expect(declared?.name).toBe(bundle('en')['transactionalEmails.newsletter_confirmation.name']);
    expect(bundle('pl')['transactionalEmails.newsletter_confirmation.name']).not.toBe(declared?.name);
  });

  it('cannot be switched off, and says why in English and in Polish', () => {
    const { reason } = NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT.nonDeactivatable;
    expect(bundle('en')['transactionalEmails.newsletter_confirmation.reason']).toBe(reason);
    expect(bundle('pl')['transactionalEmails.newsletter_confirmation.reason']).not.toBe(reason);
  });

  it('has a subject and the confirmation link in both languages', () => {
    const { defaultSubject, defaultContent } = NEWSLETTER_CONFIRMATION_EMAIL_DEFAULT;
    const languages = defaultContent['languages'] as Record<string, unknown>;
    for (const language of ['en-US', 'pl-PL']) {
      expect(defaultSubject[language]).toEqual(expect.any(String));
      expect(JSON.stringify(languages[language])).toContain('{{var confirmUrl}}');
    }
  });
});
