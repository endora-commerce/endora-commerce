/**
 * Issue #2457 — the new-registration e-mail goes to configured addresses whose
 * readers' language nobody recorded, so it is written in the system-default
 * sales channel's default language reduced to an enabled translation language,
 * not only English or Polish; a language that is not enabled is English.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { RecordAdminNotificationInput, TranslationLanguage } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { OrgRegistrationNotifier } from './org-registration-notifier.js';
import { registrationEmailLanguage } from './registration-email-language.js';

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const channels = (defaultLanguage: string) => ({ getSystemDefault: async () => ({ defaultLanguage }) });

describe('registrationEmailLanguage — the language the new-registration e-mail is written in', () => {
  it("is the system-default channel's language while it is enabled", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(await registrationEmailLanguage(channels('de-DE'))).toBe('de');
    expect(await registrationEmailLanguage(channels('pl-PL'))).toBe('pl');
  });

  it('is English while that language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await registrationEmailLanguage(channels('de-DE'))).toBe('en');
  });
});

describe('OrgRegistrationNotifier — a German system channel', () => {
  it('composes the fallback e-mail and the status label in German', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const GERMAN: Record<string, string> = {
      'notifications.newRegistration.title': 'Neue Organisation: {name}',
      'notifications.newRegistration.status.active': 'Aktiv',
      'notifications.newRegistration.email.body': 'Status: {status}',
    };
    const asked: TranslationLanguage[] = [];
    const mails: { subject: string; text: string }[] = [];
    const statusLabels: unknown[] = [];
    const notifier = new OrgRegistrationNotifier({
      emFactory: () =>
        ({ findOne: async () => ({ id: 'org-1', name: 'Acme GmbH', taxId: 'DE123456789', status: 'active' }) }) as never,
      adminNotificationService: { record: async (_input: RecordAdminNotificationInput) => undefined } as never,
      mailer: {
        send: async (input: { subject: string; text: string }) => {
          mails.push({ subject: input.subject, text: input.text });
          return { status: 'sent' };
        },
      } as never,
      resolveRecipients: async () => ['ops@example.com'],
      adminBaseUrl: () => null,
      templateEmail: {
        trySend: async (input) => {
          statusLabels.push(input.variables['statusLabel']);
          return false;
        },
      },
      translate: async (key, language, params) => {
        asked.push(language);
        const template = language === 'de' ? GERMAN[key] : undefined;
        if (template === undefined) return `organizations.${key}`;
        return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''));
      },
      resolveLanguage: () => registrationEmailLanguage(channels('de-DE')),
      onError: (err) => {
        throw err;
      },
    });

    await notifier.handleRegistered('org-1');

    expect(new Set(asked)).toEqual(new Set(['de']));
    expect(mails).toEqual([{ subject: 'Neue Organisation: Acme GmbH', text: 'Status: Aktiv' }]);
    expect(statusLabels).toEqual(['Aktiv']);
  });
});
