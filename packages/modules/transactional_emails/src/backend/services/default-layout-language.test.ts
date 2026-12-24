import { defaultFooterTree } from '@endora-commerce/email-components/defaults/default-footer';
import { defaultHeaderTree } from '@endora-commerce/email-components/defaults/default-header';
import { simpleEmailBodyTree } from '@endora-commerce/email-components/defaults/simple-email-body';
import type { AdminI18nTranslatePort } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { BrandingService } from './branding.service.js';
import type { ContentResolver } from './content-resolver.js';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import type { EmbedResolver } from './embed-resolver.js';
import { TransactionalEmailService } from './transactional-email.service.js';

/**
 * Issue #3076 — a customer's e-mail ends with the default footer in the
 * e-mail's language, and its plain text starts with the shop's name.
 */
let unregister: (() => void) | undefined;
beforeEach(() => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
});
afterEach(() => unregister?.());

const german = {
  translate: async (moduleId: string, key: string, language: string) =>
    language === 'de' && key === 'emailComponents.defaultFooter.reason'
      ? 'Sie erhalten diese E-Mail wegen Ihres Kontos.'
      : `${moduleId}.${key}`,
} as unknown as AdminI18nTranslatePort;

async function sent(language: string, shopName: string, translator?: AdminI18nTranslatePort) {
  const messages: Array<{ html: string; text: string }> = [];
  const asked: Array<string | null> = [];
  const service = new TransactionalEmailService({
    emFactory: () =>
      ({ findOne: async () => ({ code: 'x', active: true, languages: ['en-US', 'pl-PL'] }) }) as unknown as EntityManager,
    contentResolver: {
      resolve: async (_em: unknown, _email: unknown, opts: { language: string }) => ({
        subject: 'S',
        content: simpleEmailBodyTree({ text: 'Body' }),
        source: 'default',
        version: null,
        language: opts.language,
      }),
    } as unknown as ContentResolver,
    branding: { resolve: async () => ({ logoUrl: '', accentColor: '#000000' }) } as unknown as BrandingService,
    embeds: {
      resolve: async () => ({
        blocks: { default_email_header: defaultHeaderTree(), default_email_footer: defaultFooterTree() },
        templates: {},
      }),
    } as unknown as EmbedResolver,
    defaults: new EmailDefaultsRegistry(),
    commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
    mailer: {
      send: async (message: { html: string; text: string }) => {
        messages.push(message);
        return { status: 'sent' };
      },
    } as never,
    shopName: async (salesChannelId) => {
      asked.push(salesChannelId);
      return shopName;
    },
    ...(translator ? { translator } : {}),
  });
  await service.send({ code: 'x', to: 'b@example.com', messageId: 'm', salesChannelId: 'ch-1', language, variables: {} } as never);
  return { ...messages[0]!, asked };
}

describe('the shared layout of a transactional e-mail', () => {
  it('is Polish in a Polish e-mail, under the name of the shop on its channel', async () => {
    const { html, text, asked } = await sent('pl-PL', 'Acme & Syn');
    for (const part of [html, text]) {
      expect(part).toContain('Otrzymujesz tę wiadomość w związku z aktywnością na Twoim koncie.');
      expect(part).not.toContain('You are receiving');
      expect(part).not.toContain('Wypisz');
      expect(part).not.toContain('{{');
    }
    expect(text).toMatch(/^Acme & Syn\n/);
    expect(asked).toEqual(['ch-1']);
  });

  it('follows the bundle in every other enabled language', async () => {
    expect((await sent('de-DE', '', german)).text).toContain('Sie erhalten diese E-Mail wegen Ihres Kontos.');
  });

  it('reads nothing in the name of the shop as a directive', async () => {
    expect((await sent('en-US', '{{if nothing}}Acme')).text).toMatch(/^\{\{if nothing\}\}Acme\n/);
  });

  it('names no logo while the shop has no name', async () => {
    expect((await sent('en-US', '')).text).not.toContain('Logo');
  });
});
