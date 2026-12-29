import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus, CommandContext } from '@endora-commerce/platform/commands';
import {
  makeCreateFeedCommand,
  makeDuplicateFeedCommand,
  makeRotateTokenCommand,
  type FeedWriteValues,
} from '../commands/product-feed.commands.js';
import type { ProductFeed } from '../entities/product-feed.entity.js';
import { ProductFeedService, type ProductFeedServiceDeps } from './product-feed.service.js';
import { decryptFeedToken } from './token-secret-codec.js';

/**
 * A feed's stored token is bound to the feed it belongs to: every command that
 * issues a token seals it for its own feed, a duplicate gets a token of its
 * own sealed for the copy, and the admin reveal reads nothing from a token
 * copied onto another feed.
 */
const KEY = randomBytes(32).toString('base64');

const VALUES: FeedWriteValues = {
  name: 'Google',
  slug: 'google',
  feedTemplateId: randomUUID(),
  salesChannelId: randomUUID(),
  languageCode: 'en',
  currencyCode: 'EUR',
  priceListId: null,
  pricePresentation: 'gross',
  taxCountry: null,
  selectionRule: null as unknown as FeedWriteValues['selectionRule'],
  scheduleCron: null,
  scheduleTimezone: null,
  enabled: true,
  earlyRunOnChange: false,
};

function contextWith(existing: ProductFeed | null): CommandContext {
  const em = {
    findOne: async () => existing,
    create: (_cls: unknown, data: Record<string, unknown>) => ({ ...data }),
    persist: () => ({ flush: async () => undefined }),
    flush: async () => undefined,
  } as unknown as EntityManager;
  return { em } as unknown as CommandContext;
}

function service(): ProductFeedService {
  return new ProductFeedService({
    emFactory: () => ({}) as EntityManager,
    commandBus: {} as CommandBus,
    publicBaseUrl: '',
    tokenEncryptionKey: KEY,
  } as unknown as ProductFeedServiceDeps);
}

describe('product_feeds — a stored token is bound to its feed', () => {
  it('create seals the token for the feed it persists', async () => {
    const { result } = await makeCreateFeedCommand(VALUES, KEY).run(contextWith(null));
    const feed = result.feed;
    expect(feed.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(decryptFeedToken(feed.tokenSecret, { feedId: feed.id }, KEY)).toBe(result.token.token);
    expect(service().revealTokenFor(feed)).toBe(result.token.token);
  });

  it('duplicate seals a token of its own for the copy', async () => {
    const source = (await makeCreateFeedCommand(VALUES, KEY).run(contextWith(null))).result.feed;
    const { result } = await makeDuplicateFeedCommand(
      source.id,
      { name: 'Google copy', slug: 'google-copy' },
      KEY,
    ).run(contextWith(source));
    expect(result.feed.id).not.toBe(source.id);
    expect(decryptFeedToken(result.feed.tokenSecret, { feedId: result.feed.id }, KEY)).toBe(
      result.token.token,
    );
  });

  it('rotate seals the new token for the same feed', async () => {
    const feed = (await makeCreateFeedCommand(VALUES, KEY).run(contextWith(null))).result.feed;
    const { result } = await makeRotateTokenCommand(feed.id, KEY).run(contextWith(feed));
    expect(decryptFeedToken(feed.tokenSecret, { feedId: feed.id }, KEY)).toBe(result.token);
  });

  it('reveals nothing from a token copied onto another feed', async () => {
    const source = (await makeCreateFeedCommand(VALUES, KEY).run(contextWith(null))).result.feed;
    const other = (await makeCreateFeedCommand(VALUES, KEY).run(contextWith(null))).result.feed;
    other.tokenSecret = source.tokenSecret;
    expect(service().revealTokenFor(source)).not.toBeNull();
    expect(service().revealTokenFor(other)).toBeNull();
  });
});
