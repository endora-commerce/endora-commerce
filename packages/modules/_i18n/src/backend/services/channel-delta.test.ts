import { describe, expect, it } from 'vitest';
import {
  ChannelDeltaCache,
  translationChannelFor,
  type AmbientTranslationReader,
  type ChannelOverrideRow,
} from './channel-delta.js';

/**
 * Spec 206, T010 / T011 (FR-008, FR-052, Principle XII) — the channel delta and
 * the rule that picks the channel a reply is worded for.
 *
 * The delta is the per-process cache of **channel** overrides only, keyed
 * `(language, salesChannelId)` (`plan.md` § Cache design). It is consulted
 * before the instance snapshot and is usually empty. The property that matters
 * most is the negative one: a reader with no channel reads no channel's rows,
 * and a reader on channel B never sees channel A's — so a `null` channel can
 * only ever widen to the *less* specific instance text, never leak a sibling
 * channel's wording.
 */

const CH_A = '00000000-0000-4000-8000-00000000000a';
const CH_B = '00000000-0000-4000-8000-00000000000b';

function row(namespace: string, key: string, text: string): ChannelOverrideRow {
  return { namespace, key, shape: 'message', forms: { other: text }, status: 'current' };
}

/** A loader over a fixed table of channel rows, recording every call. */
function tableLoader(table: Record<string, Record<string, ChannelOverrideRow[]>>): {
  load: (language: string, salesChannelId: string) => Promise<ChannelOverrideRow[]>;
  calls: Array<[string, string]>;
} {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    load: async (language, salesChannelId) => {
      calls.push([language, salesChannelId]);
      return table[salesChannelId]?.[language] ?? [];
    },
  };
}

describe('ChannelDeltaCache — a null channel reads nothing (FR-008)', () => {
  it('answers an empty delta for a null channel and never calls the loader', async () => {
    const loader = tableLoader({ [CH_A]: { pl: [row('orders', 'title', 'A title')] } });
    const cache = new ChannelDeltaCache({ load: loader.load });
    const delta = await cache.get('pl', null);
    expect(delta.size).toBe(0);
    expect(loader.calls).toEqual([]);
  });

  it("never answers channel A's rows to a reader on channel B", async () => {
    const loader = tableLoader({ [CH_A]: { pl: [row('orders', 'title', 'A title')] } });
    const cache = new ChannelDeltaCache({ load: loader.load });
    // Warm A first, so a cache keyed by language alone would hand A's map to B.
    expect((await cache.get('pl', CH_A)).get('orders')?.get('title')?.forms.other).toBe('A title');
    const deltaB = await cache.get('pl', CH_B);
    expect(deltaB.get('orders')?.get('title')).toBeUndefined();
    expect(loader.calls).toEqual([
      ['pl', CH_A],
      ['pl', CH_B],
    ]);
  });

  it('keys by language as well as channel', async () => {
    const loader = tableLoader({ [CH_A]: { pl: [row('orders', 'title', 'A pl')] } });
    const cache = new ChannelDeltaCache({ load: loader.load });
    await cache.get('pl', CH_A);
    expect((await cache.get('en', CH_A)).get('orders')).toBeUndefined();
  });

  it('groups rows by namespace, then by base key', async () => {
    const loader = tableLoader({
      [CH_A]: { pl: [row('orders', 'title', 'Zamówienia A'), row('_i18n', 'nav.home', 'Start A')] },
    });
    const cache = new ChannelDeltaCache({ load: loader.load });
    const delta = await cache.get('pl', CH_A);
    expect([...delta.keys()].sort()).toEqual(['_i18n', 'orders']);
    expect(delta.get('_i18n')?.get('nav.home')?.forms.other).toBe('Start A');
  });
});

describe('ChannelDeltaCache — no database read per string; invalidation by scope', () => {
  it('serves a second read from memory', async () => {
    const loader = tableLoader({ [CH_A]: { pl: [] } });
    const cache = new ChannelDeltaCache({ load: loader.load });
    await cache.get('pl', CH_A);
    await cache.get('pl', CH_A);
    expect(loader.calls).toHaveLength(1);
  });

  it("drops only the named (language, channel) entry on a channel-scoped change", async () => {
    const loader = tableLoader({});
    const cache = new ChannelDeltaCache({ load: loader.load });
    await cache.get('pl', CH_A);
    await cache.get('pl', CH_B);
    cache.invalidate({ language: 'pl', salesChannelId: CH_A });
    await cache.get('pl', CH_A);
    await cache.get('pl', CH_B);
    expect(loader.calls).toEqual([
      ['pl', CH_A],
      ['pl', CH_B],
      ['pl', CH_A],
    ]);
  });

  it('drops nothing on an instance-scoped change — instance rows are not in the delta', async () => {
    const loader = tableLoader({});
    const cache = new ChannelDeltaCache({ load: loader.load });
    await cache.get('pl', CH_A);
    cache.invalidate({ language: 'pl', salesChannelId: null });
    await cache.get('pl', CH_A);
    expect(loader.calls).toHaveLength(1);
  });

  it('drops everything when invalidated without a scope (reconcile, malformed message)', async () => {
    const loader = tableLoader({});
    const cache = new ChannelDeltaCache({ load: loader.load });
    await cache.get('pl', CH_A);
    await cache.get('en', CH_B);
    cache.invalidate();
    await cache.get('pl', CH_A);
    await cache.get('en', CH_B);
    expect(loader.calls).toHaveLength(4);
  });

  it('shares one read between concurrent lookups of a cold (language, channel)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let loads = 0;
    const cache = new ChannelDeltaCache({
      load: async () => {
        loads += 1;
        await gate;
        return [row('orders', 'title', 'A')];
      },
    });
    const pending = [cache.get('pl', CH_A), cache.get('pl', CH_A), cache.get('pl', CH_A)];
    release();
    const deltas = await Promise.all(pending);
    expect(loads).toBe(1);
    expect(new Set(deltas).size).toBe(1);
  });

  it('does not hand a lookup after an invalidation the fill it overtook', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let loads = 0;
    const cache = new ChannelDeltaCache({
      load: async () => {
        loads += 1;
        const mine = loads;
        await gate;
        return [row('orders', 'title', `read ${mine}`)];
      },
    });
    const before = cache.get('pl', CH_A);
    cache.invalidate({ language: 'pl', salesChannelId: CH_A });
    const after = cache.get('pl', CH_A);
    release();
    await before;
    expect(loads).toBe(2);
    expect((await after).get('orders')?.get('title')?.forms.other).toBe('read 2');
  });

  it('does not cache a fill that an invalidation overtook (generation counter)', async () => {
    let release!: (rows: ChannelOverrideRow[]) => void;
    let loads = 0;
    const cache = new ChannelDeltaCache({
      load: () => {
        loads += 1;
        return loads === 1
          ? new Promise<ChannelOverrideRow[]>((resolve) => {
              release = resolve;
            })
          : Promise.resolve([]);
      },
    });
    const slow = cache.get('pl', CH_A);
    cache.invalidate({ language: 'pl', salesChannelId: CH_A });
    release([row('orders', 'title', 'stale')]);
    await slow;
    const fresh = await cache.get('pl', CH_A);
    expect(loads).toBe(2);
    expect(fresh.get('orders')).toBeUndefined();
  });
});

/**
 * T011 — research R16. The reader decides whether a reply is channel-scoped:
 *
 *  1. an explicit `options.channel` wins — a string is that channel, `null`
 *     forces instance scope;
 *  2. otherwise, inside a request, the resolved channel — unless the request is
 *     on `/api/v1/admin/*` or its actor is an administrator;
 *  3. otherwise (a worker, a CLI, a reply refused before the resolver ran)
 *     instance scope.
 */
describe('translationChannelFor — the ambient channel rule (research R16)', () => {
  const on = (
    path: string | null,
    actorKind: AmbientTranslationReader['actorKind'],
    channelId: string | null = CH_A,
  ): AmbientTranslationReader => ({ path, actorKind, channelId });

  it.each([
    ['customer', '/api/v1/store/cart'],
    ['anonymous', '/api/v1/store/products'],
    ['api_key', '/api/v1/orders'],
  ] as const)('a %s request on %s is worded for its resolved channel', (actorKind, path) => {
    expect(translationChannelFor(undefined, on(path, actorKind))).toBe(CH_A);
  });

  it('an admin path is instance scope even for a non-admin actor and a resolved (fallback) channel', () => {
    expect(translationChannelFor(undefined, on('/api/v1/admin/i18n/bundles', 'anonymous'))).toBeNull();
    expect(translationChannelFor(undefined, on('/api/v1/admin/orders?salesChannel=b2c', 'customer'))).toBeNull();
  });

  it('an admin actor is instance scope on any path', () => {
    expect(translationChannelFor(undefined, on('/api/v1/store/products', 'admin'))).toBeNull();
  });

  it('a path that merely starts with the letters "admin" is not an admin path', () => {
    expect(translationChannelFor(undefined, on('/api/v1/administrative-areas', 'anonymous'))).toBe(CH_A);
  });

  it('a request whose channel was never resolved is instance scope', () => {
    expect(translationChannelFor(undefined, on('/api/v1/store/cart', 'customer', null))).toBeNull();
  });

  it('outside a request (no ambient reader) is instance scope', () => {
    expect(translationChannelFor(undefined, null)).toBeNull();
  });

  it('an explicit channel wins over the ambient one', () => {
    expect(translationChannelFor(CH_B, on('/api/v1/store/cart', 'customer'))).toBe(CH_B);
  });

  it('an explicit channel is used by an out-of-request sender (no ambient reader)', () => {
    expect(translationChannelFor(CH_B, null)).toBe(CH_B);
  });

  it('an explicit channel is honoured on an admin path — the sender knows the record it words', () => {
    expect(translationChannelFor(CH_B, on('/api/v1/admin/orders', 'admin'))).toBe(CH_B);
  });

  it('an explicit null forces instance scope over a resolved channel', () => {
    expect(translationChannelFor(null, on('/api/v1/store/cart', 'customer'))).toBeNull();
  });
});
