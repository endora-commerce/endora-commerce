import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ProductAudience } from '@endora-commerce/contracts';
import {
  ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX,
  PRODUCT_COUNT_KEY_PREFIX,
  PRODUCT_COUNT_TTL_SECONDS,
  PRODUCT_COUNT_UNKNOWN_TTL_SECONDS,
  ProductCountCache,
  type ProductCountListing,
  type ProductCountRedis,
} from './product-count-cache.js';

/**
 * `specs/221-numbered-pagination/` T021 — the product count's cache (FR-013, FR-051): its key, the
 * audience it is keyed by, the five-minute lifetime, the minute an unfinished count is remembered,
 * one computation per process for concurrent misses, and a Redis that fails.
 */

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const ORG_ON_LIST = '00000000-0000-4000-8000-00000000000a';
const ORG_OFF_LIST = '00000000-0000-4000-8000-00000000000b';

const ANON: ProductAudience = { organizationId: null, authenticated: false };
const SIGNED_IN: ProductAudience = { organizationId: null, authenticated: true };
const ON_LIST: ProductAudience = { organizationId: ORG_ON_LIST, authenticated: true };
const OFF_LIST: ProductAudience = { organizationId: ORG_OFF_LIST, authenticated: true };

const LISTING: ProductCountListing = {
  channelId: CHANNEL,
  languageCode: 'pl',
  categoryIds: ['c-2', 'c-1'],
  attributeFilters: { size: ['M', 'L'], colour: ['red'] },
};

/** An in-memory Redis that records every `set`, or fails every call when `failing`. */
function fakeRedis(options: { failing?: boolean } = {}): ProductCountRedis & {
  store: Map<string, string>;
  sets: Array<{ key: string; value: string; seconds: number }>;
} {
  const store = new Map<string, string>();
  const sets: Array<{ key: string; value: string; seconds: number }> = [];
  return {
    store,
    sets,
    get: vi.fn(async (key: string) => {
      if (options.failing) throw new Error('redis: connection refused');
      return store.get(key) ?? null;
    }),
    set: vi.fn(async (key: string, value: string, _mode: 'EX', seconds: number) => {
      if (options.failing) throw new Error('redis: connection refused');
      store.set(key, value);
      sets.push({ key, value, seconds });
      return 'OK';
    }),
  };
}

function cacheWith(
  redis: ProductCountRedis | undefined,
  allowListed: readonly string[] = [ORG_ON_LIST],
): { cache: ProductCountCache; allowListedReads: ReturnType<typeof vi.fn> } {
  const allowListedReads = vi.fn(async () => allowListed);
  const cache = new ProductCountCache({
    redis,
    allowListedOrganizationIds: allowListedReads,
    log: { warn: () => undefined },
  });
  return { cache, allowListedReads };
}

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

describe("ProductCountCache — the count is taken with the key's audience (FR-013)", () => {
  it.each([
    ['a guest', ANON, ANON],
    ['a signed-in caller without an organisation', SIGNED_IN, SIGNED_IN],
    ['a buyer of an organisation on no allow-list', OFF_LIST, SIGNED_IN],
    ['a buyer of an allow-listed organisation', ON_LIST, ON_LIST],
  ])('for %s', async (_who, caller, counted) => {
    const count = vi.fn(async () => 1);
    await cacheWith(fakeRedis()).cache.totalItems(LISTING, caller, count);
    expect(count).toHaveBeenCalledWith(counted);
  });
});

describe('ProductCountCache — the key (FR-051)', () => {
  it('is the sha-256 of channel, language, audience, sorted category ids and sorted filters', () => {
    expect(ProductCountCache.keyFor(LISTING, 'anon')).toBe(
      PRODUCT_COUNT_KEY_PREFIX +
        sha([CHANNEL, 'pl', 'anon', ['c-1', 'c-2'], [['colour', ['red']], ['size', ['L', 'M']]]]),
    );
  });

  it('does not depend on the order categories, filters or their values were given in', () => {
    const reordered: ProductCountListing = {
      ...LISTING,
      categoryIds: ['c-1', 'c-2'],
      attributeFilters: { colour: ['red'], size: ['L', 'M', 'L'] },
    };
    expect(ProductCountCache.keyFor(reordered, 'anon')).toBe(ProductCountCache.keyFor(LISTING, 'anon'));
  });

  it('tells apart every part it is keyed by', () => {
    const base = ProductCountCache.keyFor(LISTING, 'anon');
    const variants = [
      ProductCountCache.keyFor({ ...LISTING, channelId: 'other' }, 'anon'),
      ProductCountCache.keyFor({ ...LISTING, languageCode: 'en' }, 'anon'),
      ProductCountCache.keyFor(LISTING, 'auth'),
      ProductCountCache.keyFor({ ...LISTING, categoryIds: null }, 'anon'),
      ProductCountCache.keyFor({ ...LISTING, categoryIds: [] }, 'anon'),
      ProductCountCache.keyFor({ ...LISTING, attributeFilters: {} }, 'anon'),
    ];
    expect(new Set([base, ...variants]).size).toBe(variants.length + 1);
  });
});

describe('ProductCountCache — the audience (FR-013)', () => {
  it('is `anon` for a guest, without reading the allow-listed set', async () => {
    const { cache, allowListedReads } = cacheWith(fakeRedis());
    expect(await cache.audienceOf(CHANNEL, ANON)).toBe('anon');
    expect(allowListedReads).not.toHaveBeenCalled();
  });

  it('is `auth` for a signed-in caller with no organisation', async () => {
    const { cache } = cacheWith(fakeRedis());
    expect(await cache.audienceOf(CHANNEL, SIGNED_IN)).toBe('auth');
  });

  it('is `org:<id>` only for an organisation named on an allow-list of the channel', async () => {
    const { cache } = cacheWith(fakeRedis());
    expect(await cache.audienceOf(CHANNEL, ON_LIST)).toBe(`org:${ORG_ON_LIST}`);
    expect(await cache.audienceOf(CHANNEL, OFF_LIST)).toBe('auth');
  });

  it('keeps the allow-listed set five minutes per channel and reads it once', async () => {
    const redis = fakeRedis();
    const { cache, allowListedReads } = cacheWith(redis);
    await cache.audienceOf(CHANNEL, ON_LIST);
    await cache.audienceOf(CHANNEL, OFF_LIST);
    expect(allowListedReads).toHaveBeenCalledTimes(1);
    expect(redis.sets).toEqual([
      {
        key: `${ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX}${CHANNEL}`,
        value: JSON.stringify([ORG_ON_LIST]),
        seconds: PRODUCT_COUNT_TTL_SECONDS,
      },
    ]);
  });
});

describe('ProductCountCache.totalItems', () => {
  it('stores a computed count for five minutes and answers the next request from it', async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    const count = vi.fn(async () => 42);

    expect(await cache.totalItems(LISTING, ANON, count)).toBe(42);
    expect(redis.sets).toEqual([
      { key: ProductCountCache.keyFor(LISTING, 'anon'), value: '42', seconds: PRODUCT_COUNT_TTL_SECONDS },
    ]);
    expect(PRODUCT_COUNT_TTL_SECONDS).toBe(300);

    expect(await cache.totalItems(LISTING, ANON, count)).toBe(42);
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('serves a hit without a count', async () => {
    const redis = fakeRedis();
    redis.store.set(ProductCountCache.keyFor(LISTING, 'auth'), '7');
    const { cache } = cacheWith(redis);
    const count = vi.fn(async () => 99);
    expect(await cache.totalItems(LISTING, SIGNED_IN, count)).toBe(7);
    expect(count).not.toHaveBeenCalled();
  });

  it('never serves one audience the count of another', async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    expect(await cache.totalItems(LISTING, ON_LIST, async () => 10)).toBe(10);
    expect(await cache.totalItems(LISTING, ANON, async () => 3)).toBe(3);
    expect(await cache.totalItems(LISTING, OFF_LIST, async () => 5)).toBe(5);
    expect(await cache.totalItems(LISTING, SIGNED_IN, async () => 6)).toBe(5);
  });

  it('runs one count for 20 concurrent misses in one process', async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    let release!: (n: number) => void;
    const count = vi.fn(() => new Promise<number>((resolve) => (release = resolve)));

    const answers = Array.from({ length: 20 }, () => cache.totalItems(LISTING, ANON, count));
    await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1));
    release(12);
    expect(await Promise.all(answers)).toEqual(Array.from({ length: 20 }, () => 12));
    expect(count).toHaveBeenCalledTimes(1);

    // Shared while in flight only: a later miss counts again.
    redis.store.clear();
    const again = cache.totalItems(LISTING, ANON, async () => 13);
    expect(await again).toBe(13);
  });

  it('answers a timed-out count null and remembers it as unknown for 60 s', async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    const count = vi.fn(async () => 'timeout' as const);

    expect(await cache.totalItems(LISTING, ANON, count)).toBeNull();
    expect(redis.sets).toEqual([
      {
        key: ProductCountCache.keyFor(LISTING, 'anon'),
        value: 'unknown',
        seconds: PRODUCT_COUNT_UNKNOWN_TTL_SECONDS,
      },
    ]);
    expect(PRODUCT_COUNT_UNKNOWN_TTL_SECONDS).toBe(60);

    // Within the minute: null again, and no second attempt.
    expect(await cache.totalItems(LISTING, ANON, count)).toBeNull();
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('counts, answers and stores nothing when Redis fails', async () => {
    const redis = fakeRedis({ failing: true });
    const { cache } = cacheWith(redis);
    const count = vi.fn(async () => 8);
    expect(await cache.totalItems(LISTING, ON_LIST, count)).toBe(8);
    expect(count).toHaveBeenCalledTimes(1);
    expect(redis.store.size).toBe(0);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('counts per request without Redis at all', async () => {
    const { cache } = cacheWith(undefined);
    const count = vi.fn(async () => 4);
    expect(await cache.totalItems(LISTING, ANON, count)).toBe(4);
    expect(await cache.totalItems(LISTING, ANON, count)).toBe(4);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('lets a failed count fail the request and stores nothing for it', async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    await expect(
      cache.totalItems(LISTING, ANON, async () => {
        throw new Error('database gone');
      }),
    ).rejects.toThrow('database gone');
    expect(redis.sets).toEqual([]);
    expect(await cache.totalItems(LISTING, ANON, async () => 2)).toBe(2);
  });
});

describe('ProductCountCache.knownTotalItems — the cache only, never a count (FR-043)', () => {
  it("answers the count cached for the caller's audience", async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    await cache.totalItems(LISTING, ANON, async () => 48);
    expect(await cache.knownTotalItems(LISTING, ANON)).toBe(48);
    expect(await cache.knownTotalItems(LISTING, SIGNED_IN)).toBeUndefined();
  });

  it('answers nothing for no cached count, a remembered unknown, or a failing Redis', async () => {
    const redis = fakeRedis();
    const { cache } = cacheWith(redis);
    expect(await cache.knownTotalItems(LISTING, ANON)).toBeUndefined();
    await cache.totalItems(LISTING, ANON, async () => 'timeout');
    expect(await cache.knownTotalItems(LISTING, ANON)).toBeUndefined();
    expect(await cacheWith(fakeRedis({ failing: true })).cache.knownTotalItems(LISTING, ANON)).toBeUndefined();
    expect(await cacheWith(undefined).cache.knownTotalItems(LISTING, ANON)).toBeUndefined();
  });

  it("reads an organisation's audience from the cached allow-listed set only", async () => {
    const redis = fakeRedis();
    const { cache, allowListedReads } = cacheWith(redis);
    redis.store.set(ProductCountCache.keyFor(LISTING, `org:${ORG_ON_LIST}`), '30');
    redis.store.set(ProductCountCache.keyFor(LISTING, 'auth'), '20');

    // The set is not cached yet: the audience is unknown, so nothing is answered and nothing is read.
    expect(await cache.knownTotalItems(LISTING, ON_LIST)).toBeUndefined();
    expect(allowListedReads).not.toHaveBeenCalled();

    redis.store.set(`${ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX}${CHANNEL}`, JSON.stringify([ORG_ON_LIST]));
    expect(await cache.knownTotalItems(LISTING, ON_LIST)).toBe(30);
    expect(await cache.knownTotalItems(LISTING, OFF_LIST)).toBe(20);
    expect(allowListedReads).not.toHaveBeenCalled();
  });
});
