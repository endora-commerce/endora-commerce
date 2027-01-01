import { describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { buildRedirectMap, type CompiledRedirectMap, type RedirectRuleDescriptor } from '@endora-commerce/contracts';
import {
  createUrlRedirectMapPort,
  lazySetKey,
  ownersKey,
  publicMapKey,
  RedirectMapStore,
  URL_REDIRECT_MAP_CACHE_TTL_MS,
  URL_REDIRECT_MAP_CHANGED_CHANNEL,
} from './map-store.js';

/**
 * `specs/213-url-redirects/` T034 — the serving copy of both tiers (data-model.md §6): Redis keys
 * per channel, an in-process copy dropped across processes on `b2b:url_redirects:map-changed`,
 * the `custom_fields` generation guard and TTL fallback; the port answers the public map only.
 */

const A = '21300000-0000-4000-8000-0000000000a1';
const B = '21300000-0000-4000-8000-0000000000b1';

function fakeRedis() {
  const entries = new Map<string, string>();
  const published: Array<[string, string]> = [];
  const commands: string[] = [];
  const redis = {
    async get(key: string) {
      commands.push(`get ${key}`);
      return entries.get(key) ?? null;
    },
    async set(key: string, value: string) {
      commands.push(`set ${key}`);
      entries.set(key, value);
      return 'OK';
    },
    async del(...keys: string[]) {
      commands.push(`del ${keys.join(' ')}`);
      let n = 0;
      for (const key of keys) if (entries.delete(key)) n++;
      return n;
    },
    async mget(...keys: string[]) {
      commands.push(`mget ${keys.join(' ')}`);
      return keys.map((key) => entries.get(key) ?? null);
    },
    async publish(channel: string, message: string) {
      published.push([channel, message]);
      return 1;
    },
  } as unknown as Redis;
  return { redis, entries, published, commands };
}

function rule(id: string, source: string, target: RedirectRuleDescriptor['target']): RedirectRuleDescriptor {
  return {
    id,
    scope: 'channel',
    matchType: 'exact',
    sourcePath: source,
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    target,
  };
}

function maps(channelId: string, revision: number) {
  const header = { channelId, revision, caseSensitive: false, notFoundLog: false, allowedHosts: [], languages: ['en-US'] };
  const publicMap = buildRedirectMap(header, [rule('public-rule', '/old', { kind: 'path', path: '/new' })]);
  const lazySet = buildRedirectMap({ ...header, revision: 0 }, [rule('lazy-rule', '/hidden', { kind: 'entity', entityType: 'product', entityId: 'p-1' })]);
  return { publicMap, lazySet };
}

describe('RedirectMapStore (213 T034)', () => {
  it('writes each tier under its own Redis key and reads it back', async () => {
    const { redis, entries } = fakeRedis();
    const store = new RedirectMapStore(redis);
    const { publicMap, lazySet } = maps(A, 3);
    await store.write(A, { publicMap, lazySet });
    expect(publicMapKey(A)).toBe(`url_redirects:map:${A}`);
    expect(lazySetKey(A)).toBe(`url_redirects:lazy:${A}`);
    expect(JSON.parse(entries.get(publicMapKey(A))!)).toEqual(publicMap);
    expect(JSON.parse(entries.get(lazySetKey(A))!)).toEqual(lazySet);
    expect(await store.read('public', A)).toEqual(publicMap);
    expect(await store.read('lazy', A)).toEqual(lazySet);
    expect(await store.read('public', B)).toBeNull();
  });

  it('writes only the tier it is given', async () => {
    const { redis, commands } = fakeRedis();
    const store = new RedirectMapStore(redis);
    await store.write(A, { lazySet: maps(A, 1).lazySet });
    expect(commands.filter((c) => c.startsWith('set'))).toEqual([`set ${lazySetKey(A)}`]);
  });

  it('serves the in-process copy until another process announces a change', async () => {
    const { redis, entries, published } = fakeRedis();
    const store = new RedirectMapStore(redis);
    const first = maps(A, 1);
    await store.write(A, first);
    expect(published).toEqual([[URL_REDIRECT_MAP_CHANGED_CHANNEL, JSON.stringify({ channelId: A, revision: 1 })]]);
    await store.read('public', A);
    // Another process wrote revision 2 straight into Redis.
    const second = maps(A, 2);
    entries.set(publicMapKey(A), JSON.stringify(second.publicMap));
    expect((await store.read('public', A))?.revision).toBe(1);
    store.handleMessage(JSON.stringify({ channelId: A, revision: 2 }));
    expect((await store.read('public', A))?.revision).toBe(2);
  });

  it('drops only the named channel on a message, and everything on an unreadable one', async () => {
    const { redis, entries } = fakeRedis();
    const store = new RedirectMapStore(redis);
    await store.write(A, maps(A, 1));
    await store.write(B, maps(B, 1));
    await store.read('public', A);
    await store.read('public', B);
    entries.set(publicMapKey(A), JSON.stringify(maps(A, 5).publicMap));
    entries.set(publicMapKey(B), JSON.stringify(maps(B, 5).publicMap));
    store.handleMessage(JSON.stringify({ channelId: A, revision: 5 }));
    expect((await store.read('public', A))?.revision).toBe(5);
    expect((await store.read('public', B))?.revision).toBe(1);
    store.handleMessage('not json');
    expect((await store.read('public', B))?.revision).toBe(5);
  });

  it('does not cache a fill that began before an invalidation (generation guard)', async () => {
    const { redis, entries } = fakeRedis();
    entries.set(publicMapKey(A), JSON.stringify(maps(A, 1).publicMap));
    const slow = {
      ...redis,
      get: async (key: string) => {
        const value = entries.get(key) ?? null;
        // The invalidation lands while this read is in flight.
        store.handleMessage(JSON.stringify({ channelId: A, revision: 2 }));
        entries.set(publicMapKey(A), JSON.stringify(maps(A, 2).publicMap));
        return value;
      },
    } as unknown as Redis;
    const store = new RedirectMapStore(slow);
    expect((await store.read('public', A))?.revision).toBe(1);
    // The stale fill was answered, not kept: the next read goes back to Redis.
    const fresh = new RedirectMapStore(redis);
    expect((await fresh.read('public', A))?.revision).toBe(2);
    expect((await store.read('public', A))?.revision).toBe(2);
  });

  it('expires the in-process copy after the TTL when pub/sub is down', async () => {
    const { redis, entries } = fakeRedis();
    let clock = 1_000;
    const store = new RedirectMapStore(redis, () => clock);
    await store.write(A, maps(A, 1));
    await store.read('public', A);
    entries.set(publicMapKey(A), JSON.stringify(maps(A, 2).publicMap));
    clock += URL_REDIRECT_MAP_CACHE_TTL_MS - 1;
    expect((await store.read('public', A))?.revision).toBe(1);
    clock += 2;
    expect((await store.read('public', A))?.revision).toBe(2);
  });

  it('forgets channels: their keys are deleted, so the next read is a miss', async () => {
    const { redis, entries, published } = fakeRedis();
    const store = new RedirectMapStore(redis);
    await store.write(A, maps(A, 1));
    await store.write(B, maps(B, 1));
    published.length = 0;
    await store.forget([A]);
    expect(entries.has(publicMapKey(A))).toBe(false);
    expect(entries.has(lazySetKey(A))).toBe(false);
    expect(entries.has(publicMapKey(B))).toBe(true);
    expect(await store.read('public', A)).toBeNull();
    expect(published).toEqual([[URL_REDIRECT_MAP_CHANGED_CHANNEL, JSON.stringify({ channelId: A, revision: null })]]);
  });
});

describe('urlRedirectMapPort (213 T034, T039)', () => {
  it('answers the public map only, never the lazy set', async () => {
    const { publicMap, lazySet } = maps(A, 4);
    const asked: string[] = [];
    const port = createUrlRedirectMapPort({
      publicMap: async (channelId) => {
        asked.push(channelId);
        return publicMap;
      },
    });
    const answered: CompiledRedirectMap = await port.compiledFor(A);
    expect(answered).toEqual(publicMap);
    expect(answered).not.toHaveProperty('entityTargets');
    expect(JSON.stringify(answered)).not.toContain('lazy-rule');
    expect(asked).toEqual([A]);
    expect(lazySet.rules.id).toEqual(['lazy-rule']);
  });

  it('answers booleans for sitemap candidates from public rules alone', async () => {
    const { publicMap } = maps(A, 4);
    const port = createUrlRedirectMapPort({ publicMap: async () => publicMap });
    const answer = await port.redirectSources(A, [
      { languageCode: null, logicalPath: '/old', rawPath: '/old' },
      { languageCode: 'en-US', logicalPath: '/old', rawPath: '/en/old' },
      { languageCode: null, logicalPath: '/hidden', rawPath: '/hidden' },
      { languageCode: null, logicalPath: '/other', rawPath: '/other' },
    ]);
    expect(answer).toEqual([true, false, false, false]);
  });
});

describe('RedirectMapStore and the owners a copy was compiled with (issue #3113)', () => {
  it('writes the owners beside the tiers, reads them back per channel, and forgets them with the tiers', async () => {
    const { redis, entries } = fakeRedis();
    const store = new RedirectMapStore(redis);
    await store.write(A, maps(A, 1), ['catalog', 'cms']);
    await store.write(B, maps(B, 1));
    expect(entries.get(ownersKey(A))).toBe(JSON.stringify(['catalog', 'cms']));
    expect(await store.readOwners([A, B])).toEqual([['catalog', 'cms'], null]);

    await store.forget([A]);
    expect(entries.has(ownersKey(A))).toBe(false);
    expect(await store.readOwners([A])).toEqual([null]);
  });

  it('reads a record it cannot use as none', async () => {
    const { redis, entries } = fakeRedis();
    const store = new RedirectMapStore(redis);
    entries.set(ownersKey(A), JSON.stringify({ not: 'a list' }));
    expect(await store.readOwners([A])).toEqual([null]);
  });
});
