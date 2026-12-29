// Issue #3776 — the preview of an e-mail shows its blocks and templates as the send does: the
// embeds are looked up in the language of the body that answered, with the e-mail's first
// language as the safety net, in both.

import type { EntityManager } from '@mikro-orm/postgresql';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { BrandingService } from './branding.service.js';
import type { ContentResolver } from './content-resolver.js';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import type { EmbedResolver } from './embed-resolver.js';
import { TransactionalEmailService } from './transactional-email.service.js';

let unregister: (() => void) | undefined;
beforeEach(() => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
});
afterEach(() => unregister?.());

const body = { root: { props: {} }, content: [] };

function harness(): { service: TransactionalEmailService; asked: Array<Record<string, unknown>> } {
  const asked: Array<Record<string, unknown>> = [];
  const service = new TransactionalEmailService({
    emFactory: () =>
      ({
        findOne: async () => ({ code: 'x', active: true, languages: ['en-US', 'pl-PL'], variables: [] }),
      }) as unknown as EntityManager,
    // No German body: English answers a German reader.
    contentResolver: {
      resolve: async () => ({ subject: 'S', content: body, source: 'default', version: null, language: 'en-US' }),
    } as unknown as ContentResolver,
    branding: { resolve: async () => ({ logoUrl: '', accentColor: '#000000' }) } as unknown as BrandingService,
    embeds: {
      resolve: async (_em: unknown, _tree: unknown, opts: Record<string, unknown>) => {
        asked.push(opts);
        return { blocks: {}, templates: {} };
      },
      resolveAll: async (_em: unknown, opts: Record<string, unknown>) => {
        asked.push(opts);
        return { blocks: { footer: { content: body, language: 'pl-PL' } }, templates: {} };
      },
    } as unknown as EmbedResolver,
    defaults: new EmailDefaultsRegistry(),
    commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
    mailer: { send: async () => ({ status: 'sent' }) } as never,
    shopName: async () => 'Acme',
  });
  return { service, asked };
}

describe('the preview of an e-mail and its send', () => {
  it('look its embeds up in the same language', async () => {
    const sent = harness();
    await sent.service.send({ code: 'x', to: 'b@example.com', messageId: 'm', salesChannelId: null, language: 'de-DE', variables: {} } as never);
    const previewed = harness();
    await previewed.service.preview('x', { salesChannelId: null, language: 'de-DE' });
    expect(previewed.asked).toEqual(sent.asked);
    expect(sent.asked[0]).toMatchObject({ language: 'en-US', fallbackLanguage: 'en-US' });
  });
});

describe('the embeds the admin preview draws', () => {
  it('are every block and template, picked as a send picks them', async () => {
    const { service, asked } = harness();
    const embeds = await service.previewEmbeds({ salesChannelId: null, language: 'de-DE', fallbackLanguage: 'pl-PL' });
    expect(asked).toEqual([{ salesChannelId: null, language: 'de-DE', fallbackLanguage: 'pl-PL' }]);
    expect(embeds).toEqual({ blocks: { footer: { content: body, language: 'pl-PL' } }, templates: {} });
  });
});
