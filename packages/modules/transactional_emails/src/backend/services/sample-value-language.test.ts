// Issue #2457 — a template variable's sample value is read in the language being
// edited when that is an enabled translation language, not only English or
// Polish; a language that is not enabled reads English.

import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort, EmailVariableDescriptor } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import type { TransactionalEmail } from '../entities/transactional-email.entity.js';
import type { BrandingService } from './branding.service.js';
import type { ContentResolver } from './content-resolver.js';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import type { EmbedResolver } from './embed-resolver.js';
import { TransactionalEmailService } from './transactional-email.service.js';

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const STATUS_LABEL: EmailVariableDescriptor = {
  key: 'statusLabel',
  label: 'Status',
  sampleValue: 'Awaiting verification',
  sampleValueKey: 'emails.newOrgRegistration.sample.statusLabel',
};

const BUNDLES: Record<string, Record<string, string>> = {
  en: { 'organizations.emails.newOrgRegistration.sample.statusLabel': 'Awaiting verification' },
  pl: { 'organizations.emails.newOrgRegistration.sample.statusLabel': 'Oczekuje na weryfikację' },
  de: { 'organizations.emails.newOrgRegistration.sample.statusLabel': 'Wartet auf Prüfung' },
};

/** The `_i18n` resolver's contract: requested language, English, placeholder. */
const translator: AdminI18nTranslatePort = {
  translatePlural: async () => {
    throw new Error('translatePlural is not used here');
  },
  translateRich: async () => {
    throw new Error('translateRich is not used here');
  },
  translate: async (moduleId, key, language) =>
    BUNDLES[language]?.[`${moduleId}.${key}`] ??
    BUNDLES['en']?.[`${moduleId}.${key}`] ??
    `${moduleId}.${key}`,
};

function email(variables: EmailVariableDescriptor[]): TransactionalEmail {
  return {
    id: 'e-1',
    code: 'new_org_registration',
    name: 'New organization registration (admin)',
    ownerModule: 'organizations',
    description: null,
    groupCode: 'organizations',
    variables,
    languages: ['en-US', 'pl-PL'],
    defaultSubject: {},
    defaultContent: {},
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as TransactionalEmail;
}

function serviceOver(
  row: TransactionalEmail,
  i18n: AdminI18nTranslatePort | null = translator,
): TransactionalEmailService {
  const em = {
    findOne: async () => row,
    count: async () => 0,
  } as unknown as EntityManager;
  const contentResolver = {
    resolve: async (_em: unknown, _email: unknown, opts: { language: string }) => ({
      subject: 'Status: {{var statusLabel}}',
      content: { root: { props: {} }, content: [] },
      source: 'default',
      version: null,
      language: opts.language,
    }),
  } as unknown as ContentResolver;
  return new TransactionalEmailService({
    emFactory: () => em,
    contentResolver,
    branding: { resolve: async () => ({ logoUrl: '', accentColor: '#000000' }) } as unknown as BrandingService,
    embeds: { resolve: async () => ({ blocks: {}, templates: {} }) } as unknown as EmbedResolver,
    defaults: new EmailDefaultsRegistry(),
    // Issue #2474 — this suite writes nothing, so a Command reaching the bus is a defect.
    commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
    ...(i18n ? { translator: i18n } : {}),
  });
}

describe('transactional_emails — sample values in enabled languages (issue #2457)', () => {
  it('previews a German e-mail with the German sample value when German is enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const out = await serviceOver(email([STATUS_LABEL])).preview('new_org_registration', {
      salesChannelId: null,
      language: 'de-DE',
    });
    expect(out.subject).toBe('Status: Wartet auf Prüfung');
  });

  it('previews it with the English sample value when German is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const out = await serviceOver(email([STATUS_LABEL])).preview('new_org_registration', {
      salesChannelId: null,
      language: 'de-DE',
    });
    expect(out.subject).toBe('Status: Awaiting verification');
  });
});
