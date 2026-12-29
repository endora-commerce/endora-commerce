// Issue #2457 (ruling Q1) — the transactional e-mail editor offers every content
// language of a sales channel whose primary language is enabled, beside the
// e-mail's own languages, and a save under any other tag is refused.

import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { TransactionalEmail } from '../entities/transactional-email.entity.js';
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

const email = {
  id: 'e-1',
  code: 'order_confirmation',
  name: 'Order confirmation',
  ownerModule: 'orders',
  description: null,
  groupCode: 'orders',
  variables: [],
  languages: ['en-US', 'pl-PL'],
  defaultSubject: { 'en-US': 'Order', 'pl-PL': 'Zamówienie' },
  defaultContent: { schema_version: 1, languages: {} },
  active: true,
} as unknown as TransactionalEmail;

const CHANNELS = [
  { defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'] },
  { defaultLanguage: 'de-DE', languages: ['de-DE', 'de-AT'] },
];

/**
 * Issue #2474 — the writes run as Commands. This suite is about what a write
 * stores, not about its audit entry, so the Command runs straight on the
 * suite's own EntityManager.
 */
function directCommandBus(em: EntityManager): Pick<CommandBus, 'run'> {
  return { run: async <T>(command: Command<T>) => (await command.run({ em } as never)).result };
}

function harness(): { service: TransactionalEmailService; flushes: () => number } {
  let flushes = 0;
  const em = {
    findOne: async (entity: unknown) => (entity === TransactionalEmail ? email : null),
    find: async () => [],
    count: async () => 0,
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    flush: async () => {
      flushes += 1;
    },
  } as unknown as EntityManager;
  const contentResolver = {
    resolve: async (_em: unknown, _email: unknown, opts: { language: string }) => ({
      subject: 'Order',
      content: { root: { props: {} }, content: [] },
      source: 'default',
      version: null,
      language: opts.language,
    }),
    // Issue #3779 — the detail lists the languages with text at the scope.
    storedLanguages: async () => ['en-US', 'pl-PL'],
  } as unknown as ContentResolver;
  const service = new TransactionalEmailService({
    emFactory: () => em,
    contentResolver,
    branding: {} as unknown as BrandingService,
    embeds: {} as unknown as EmbedResolver,
    defaults: new EmailDefaultsRegistry(),
    commandBus: directCommandBus(em),
    salesChannels: async () => CHANNELS,
  });
  return { service, flushes: () => flushes };
}

const body = { subject: 'Bestellung', content: { root: { props: {} }, content: [] } as never };

describe('TransactionalEmailService — the languages an e-mail may be edited in', () => {
  it("offers a German channel's content languages while German is enabled", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const detail = await harness().service.getDetail('order_confirmation', null, 'de-DE');
    expect(detail.editableLanguages).toEqual(['en-US', 'pl-PL', 'de-DE', 'de-AT']);
  });

  it('offers no German while German is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const detail = await harness().service.getDetail('order_confirmation', null, 'en-US');
    expect(detail.editableLanguages).toEqual(['en-US', 'pl-PL']);
  });

  it('stores a body under an offered tag', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { service, flushes } = harness();
    await service.saveContent('order_confirmation', { salesChannelId: null, language: 'de-AT' }, body);
    expect(flushes()).toBe(1);
  });

  it.each(['fr-FR', 'de-CH'])('refuses a body under %s, which no channel offers, and stores nothing', async (language) => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
    const { service, flushes } = harness();
    const refusal = await service
      .saveContent('order_confirmation', { salesChannelId: null, language }, body)
      .then(() => null, (err: unknown) => err);
    expect(refusal).toBeInstanceOf(HttpError);
    expect((refusal as HttpError).statusCode).toBe(422);
    expect((refusal as HttpError).code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(flushes()).toBe(0);
  });

  it('refuses a German body while German is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const { service, flushes } = harness();
    const refusal = await service
      .saveContent('order_confirmation', { salesChannelId: null, language: 'de-DE' }, body)
      .then(() => null, (err: unknown) => err);
    expect((refusal as HttpError).statusCode).toBe(422);
    expect(flushes()).toBe(0);
  });
});
