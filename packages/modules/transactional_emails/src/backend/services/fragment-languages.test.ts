// Issue #3776 — the languages an e-mail block or template may be written in come from the sales
// channels' content languages, as an e-mail's do (#2457): a new one starts in the languages of
// the channels it can be used in, its detail offers them, and a save under any other language it
// does not already hold is refused the way an e-mail's is.

import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { EmailBlockSalesChannel } from '../entities/email-block-sales-channel.entity.js';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailTemplateSalesChannel } from '../entities/email-template-sales-channel.entity.js';
import { EmailTemplate } from '../entities/email-template.entity.js';
import type { ChannelContentLanguages } from './content-language.js';
import { EmailBlockService } from './email-block.service.js';
import { EmailTemplateService } from './email-template.service.js';

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const ROW_ID = '11111111-1111-4111-8111-111111111111';
const B2B = '22222222-2222-4222-8222-222222222222';
const WEB = '33333333-3333-4333-8333-333333333333';

/** Ordered by code, as `listAll()` answers: `b2b` before `web`. */
const CHANNELS: ChannelContentLanguages[] = [
  { id: B2B, defaultLanguage: 'pl-PL', languages: ['pl-PL', 'fr-FR'] },
  { id: WEB, systemDefault: true, defaultLanguage: 'en-US', languages: ['en-US', 'pl-PL', 'de-DE'] },
];

const emptyTree = { root: { props: {} }, content: [] } as never;

function directCommandBus(em: EntityManager): Pick<CommandBus, 'run'> {
  return { run: async <T>(command: Command<T>) => (await command.run({ em } as never)).result };
}

/** An in-memory EntityManager: rows per entity, matched on every filter field. */
function fakeEm(rows: Map<unknown, Array<Record<string, unknown>>>): { em: EntityManager; flushes: () => number } {
  let flushes = 0;
  const of = (entity: unknown): Array<Record<string, unknown>> => {
    if (!rows.has(entity)) rows.set(entity, []);
    return rows.get(entity)!;
  };
  const matches = (row: Record<string, unknown>, filter: Record<string, unknown>): boolean =>
    Object.entries(filter).every(([key, value]) => row[key] === value);
  const em = {
    findOne: async (entity: unknown, filter: Record<string, unknown>) =>
      of(entity).find((row) => matches(row, filter)) ?? null,
    find: async (entity: unknown, filter: Record<string, unknown> = {}) =>
      of(entity).filter((row) => matches(row, filter)),
    create: (entity: unknown, data: Record<string, unknown>) => {
      const row = { ...data };
      of(entity).push(row);
      return row;
    },
    persist: () => em,
    remove: () => em,
    flush: async () => {
      flushes += 1;
    },
  };
  return { em: em as unknown as EntityManager, flushes: () => flushes };
}

interface Kind {
  name: string;
  entity: unknown;
  bridge: unknown;
  bridgeOf: (salesChannelId: string) => Record<string, unknown>;
  build: (
    em: EntityManager,
    channels: (() => Promise<ReadonlyArray<ChannelContentLanguages>>) | undefined,
  ) => EmailBlockService | EmailTemplateService;
}

const KINDS: Kind[] = [
  {
    name: 'block',
    entity: EmailBlock,
    bridge: EmailBlockSalesChannel,
    bridgeOf: (salesChannelId) => ({ blockId: ROW_ID, salesChannelId, code: 'footer' }),
    build: (em, channels) => new EmailBlockService(() => em, directCommandBus(em), undefined, undefined, channels),
  },
  {
    name: 'template',
    entity: EmailTemplate,
    bridge: EmailTemplateSalesChannel,
    bridgeOf: (salesChannelId) => ({ templateId: ROW_ID, salesChannelId, code: 'footer' }),
    build: (em, channels) => new EmailTemplateService(() => em, directCommandBus(em), undefined, undefined, channels),
  },
];

const stored = (languages: string[]): Record<string, unknown> => ({
  id: ROW_ID,
  code: 'footer',
  name: 'Footer',
  description: null,
  active: true,
  isSystem: false,
  languages,
  version: 1,
  content: { schema_version: 1, languages: Object.fromEntries(languages.map((tag) => [tag, emptyTree])) },
});

describe.each(KINDS)('an e-mail $name — the languages it may be written in', (kind) => {
  function harness(opts: {
    languages?: string[];
    linkedTo?: string[];
    channels?: ChannelContentLanguages[] | null;
  } = {}): { service: EmailBlockService | EmailTemplateService; rows: Map<unknown, Array<Record<string, unknown>>>; flushes: () => number } {
    const rows = new Map<unknown, Array<Record<string, unknown>>>();
    if (opts.languages) rows.set(kind.entity, [stored(opts.languages)]);
    rows.set(kind.bridge, (opts.linkedTo ?? []).map(kind.bridgeOf));
    const { em, flushes } = fakeEm(rows);
    const channels = opts.channels === null ? undefined : async () => opts.channels ?? CHANNELS;
    return { service: kind.build(em, channels), rows, flushes };
  }

  const createdLanguages = (rows: Map<unknown, Array<Record<string, unknown>>>): unknown =>
    rows.get(kind.entity)?.[0]?.['languages'];

  describe('the detail', () => {
    it("offers every channel's content languages beside its own, while each language is enabled", async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
      const detail = await harness({ languages: ['en-US', 'pl-PL'] }).service.get(ROW_ID);
      expect(detail.languages).toEqual(['en-US', 'pl-PL']);
      expect(detail.editableLanguages).toEqual(['en-US', 'pl-PL', 'fr-FR', 'de-DE']);
    });

    it('offers no language whose primary language is not enabled', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
      const detail = await harness({ languages: ['en-US', 'pl-PL'] }).service.get(ROW_ID);
      expect(detail.editableLanguages).toEqual(['en-US', 'pl-PL']);
    });

    it('offers only the languages of the channels it is linked to', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
      const detail = await harness({ languages: ['en-US'], linkedTo: [B2B] }).service.get(ROW_ID);
      expect(detail.editableLanguages).toEqual(['en-US', 'pl-PL', 'fr-FR']);
    });

    it('offers its own languages alone when no channel is known', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
      const detail = await harness({ languages: ['en-US', 'pl-PL'], channels: null }).service.get(ROW_ID);
      expect(detail.editableLanguages).toEqual(['en-US', 'pl-PL']);
    });
  });

  describe('a new one', () => {
    it('starts in the languages of every channel, the default channel’s first, when it is global', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
      const { service, rows } = harness();
      const created = await service.create({ code: 'footer', name: 'Footer' });
      expect(createdLanguages(rows)).toEqual(['en-US', 'pl-PL', 'de-DE', 'fr-FR']);
      expect(created.editableLanguages).toEqual(['en-US', 'pl-PL', 'de-DE', 'fr-FR']);
    });

    it('starts in the languages of the channels it is linked to', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de', 'fr']));
      const { service, rows } = harness();
      await service.create({ code: 'footer', name: 'Footer', salesChannelIds: [B2B] });
      expect(createdLanguages(rows)).toEqual(['pl-PL', 'fr-FR']);
    });

    it('starts in the default language when no channel is configured', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
      const { service, rows } = harness({ channels: [] });
      await service.create({ code: 'footer', name: 'Footer' });
      expect(createdLanguages(rows)).toEqual(['en-US']);
    });

    it('starts in the default language when no channel offers an enabled language', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
      const { service, rows } = harness({
        channels: [{ id: WEB, systemDefault: true, defaultLanguage: 'fr-FR', languages: ['fr-FR'] }],
      });
      await service.create({ code: 'footer', name: 'Footer' });
      expect(createdLanguages(rows)).toEqual(['en-US']);
    });

    it('keeps the languages an integrator names', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
      const { service, rows } = harness();
      await service.create({ code: 'footer', name: 'Footer', languages: ['de-DE'] });
      expect(createdLanguages(rows)).toEqual(['de-DE']);
    });
  });

  describe('a content save', () => {
    const body = { content: emptyTree, expectedVersion: 1 };

    it('adds an offered language to the ones it holds, which stay', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
      const { service } = harness({ languages: ['en-US', 'pl-PL'] });
      const saved = await service.setContent(ROW_ID, 'de-DE', body);
      expect(saved.languages).toEqual(['en-US', 'pl-PL', 'de-DE']);
    });

    it('still saves a language it holds that no channel offers', async () => {
      unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
      const { service } = harness({ languages: ['en-US', 'fr-FR'] });
      const saved = await service.setContent(ROW_ID, 'fr-FR', body);
      expect(saved.languages).toEqual(['en-US', 'fr-FR']);
    });

    it.each([
      ['es-ES', 'no channel offers', {}],
      ['de-DE', 'German is not enabled', { enabled: ['en', 'pl'] }],
      ['de-DE', 'the channel it is linked to does not offer', { linkedTo: [B2B] }],
    ] as const)('refuses %s, which %s, as an e-mail’s save is refused, and stores nothing', async (language, _why, opts) => {
      unregister = registerTranslationLanguageProvider(
        () => new Set('enabled' in opts ? opts.enabled : ['en', 'pl', 'de', 'fr', 'es']),
      );
      const { service, rows, flushes } = harness({
        languages: ['en-US', 'pl-PL'],
        ...('linkedTo' in opts ? { linkedTo: [...opts.linkedTo] } : {}),
      });
      const refusal = await service.setContent(ROW_ID, language, body).then(
        () => null,
        (err: unknown) => err,
      );
      expect(refusal).toBeInstanceOf(HttpError);
      expect((refusal as HttpError).statusCode).toBe(422);
      expect((refusal as HttpError).code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(flushes()).toBe(0);
      expect(rows.get(kind.entity)?.[0]?.['languages']).toEqual(['en-US', 'pl-PL']);
    });
  });
});

/**
 * Issue #3776 — the shipped default header and footer are blocks like any other: German can be
 * added to them, and they ship no German text of their own.
 */
describe.each(['default_email_header', 'default_email_footer'])('the shipped %s block', (code) => {
  it('may be given German beside the languages it ships', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const rows = new Map<unknown, Array<Record<string, unknown>>>([
      [EmailBlock, [{ ...stored(['en-US', 'pl-PL']), code, isSystem: true }]],
      [EmailBlockSalesChannel, []],
    ]);
    const { em } = fakeEm(rows);
    const service = new EmailBlockService(() => em, directCommandBus(em), undefined, undefined, async () => CHANNELS);
    const before = await service.get(ROW_ID);
    expect(before.languages).toEqual(['en-US', 'pl-PL']);
    expect(before.editableLanguages).toContain('de-DE');
    const saved = await service.setContent(ROW_ID, 'de-DE', { content: emptyTree, expectedVersion: 1 });
    expect(saved.languages).toEqual(['en-US', 'pl-PL', 'de-DE']);
  });
});
