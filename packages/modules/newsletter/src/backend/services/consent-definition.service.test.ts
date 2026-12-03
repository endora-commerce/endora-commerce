import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { InlineRichText, LanguageRecord } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { NewsletterConsentDefinitionService } from './consent-definition.service.js';

/**
 * `specs/196-newsletter-consents/` T021 — every committed definition write
 * drops the storefront's cached public read (`newsletter:consents`, FR-005),
 * best effort: a storefront that cannot be told never fails the write, and a
 * write that failed tells it nothing.
 */

const ID = '19400000-0000-4000-8000-000000002101';
const CHANNEL = '19400000-0000-4000-8000-00000000c021';

function text(words: string): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] };
}

function definition(): NewsletterConsentDefinition {
  return Object.assign(new NewsletterConsentDefinition(), {
    id: ID,
    code: 'privacy_policy',
    type: 'privacy',
    texts: { 'en-US': text('x') },
    required: true,
    active: true,
    position: 0,
    reviewedAt: new Date('2026-12-02T10:00:00Z'),
    firstGrantedAt: null,
    version: 1,
    createdAt: new Date('2026-12-02T10:00:00Z'),
    updatedAt: new Date('2026-12-02T10:00:00Z'),
  });
}

function harness(options: { failCommand?: boolean; failRevalidate?: boolean } = {}) {
  const ran: string[] = [];
  const revalidate = vi.fn(async (_tags: readonly string[]) => {
    if (options.failRevalidate) throw new Error('storefront unreachable');
  });
  const warn = vi.fn();
  const em = {
    async find() {
      return [definition()];
    },
    async findOne() {
      return definition();
    },
  } as unknown as EntityManager;
  const service = new NewsletterConsentDefinitionService({
    emFactory: () => em,
    commandBus: {
      async run<T>(command: Command<T>): Promise<T> {
        ran.push(command.action);
        if (options.failCommand) throw new Error('write failed');
        return definition() as unknown as T;
      },
    },
    membership: {
      listChannelsForEntity: async () => [],
      replaceChannelsForEntity: async () => ({}) as never,
      clearChannelsForEntity: async () => ({}) as never,
    },
    languages: {
      list: async () => [{ code: 'en-US' }, { code: 'pl-PL' }] as LanguageRecord[],
      listActive: async () => [{ code: 'en-US' }, { code: 'pl-PL' }] as LanguageRecord[],
      getDefault: async () => ({ code: 'en-US' }) as LanguageRecord,
    },
    channelExists: async (id) => id === CHANNEL,
    revalidate,
    log: { warn },
  });
  return { service, ran, revalidate, warn };
}

const writes = [
  ['create', (s: NewsletterConsentDefinitionService) =>
    s.create({ code: 'privacy_policy', type: 'privacy', texts: { 'en-US': text('x') }, required: true, active: true, salesChannelIds: [CHANNEL] })],
  ['update', (s: NewsletterConsentDefinitionService) => s.update(ID, { expectedVersion: 1, required: false })],
  ['move', (s: NewsletterConsentDefinitionService) => s.move(ID, { position: 0, expectedVersion: 1 })],
  ['delete', (s: NewsletterConsentDefinitionService) => s.delete(ID)],
] as const;

describe('NewsletterConsentDefinitionService — storefront revalidation (T021)', () => {
  it.each(writes)('%s drops newsletter:consents after the Command commits', async (action, write) => {
    const h = harness();
    await write(h.service);
    expect(h.ran).toEqual([`newsletter_consent_definition.${action}`]);
    expect(h.revalidate).toHaveBeenCalledTimes(1);
    expect(h.revalidate).toHaveBeenCalledWith(['newsletter:consents']);
  });

  it.each(writes)('%s still succeeds when the storefront cannot be told, and logs it', async (_action, write) => {
    const h = harness({ failRevalidate: true });
    await write(h.service);
    expect(h.warn).toHaveBeenCalled();
  });

  it.each(writes)('%s tells the storefront nothing when the write failed', async (_action, write) => {
    const h = harness({ failCommand: true });
    await expect(write(h.service)).rejects.toThrow('write failed');
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it('refuses an unknown channel before any Command runs', async () => {
    const h = harness();
    await expect(
      h.service.create({
        code: 'a',
        type: 'privacy',
        texts: { 'en-US': text('x') },
        required: false,
        active: true,
        salesChannelIds: ['19400000-0000-4000-8000-0000000000ff'],
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
      details: [{ path: 'salesChannelIds', issue: 'unknown_channel' }],
    });
    expect(h.ran).toEqual([]);
  });
});

describe('NewsletterConsentDefinitionService.list (T021)', () => {
  it('derives reviewed, granted, channels and the untranslated active languages', async () => {
    const h = harness();
    const list = await h.service.list();
    expect(list.defaultLanguage).toBe('en-US');
    expect(list.languages).toEqual(['en-US', 'pl-PL']);
    expect(list.items).toEqual([
      expect.objectContaining({
        id: ID,
        code: 'privacy_policy',
        reviewed: true,
        granted: false,
        salesChannelIds: [],
        untranslatedLanguages: ['pl-PL'],
        createdAt: '2026-12-02T10:00:00.000Z',
      }),
    ]);
  });
});
