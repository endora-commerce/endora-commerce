import { describe, expect, it } from 'vitest';
import { I18nService } from './i18n-service.js';
import { MissingKeyLogger } from './missing-key-logger.js';
import type { AmbientTranslationReader } from './channel-delta.js';
import type { OverrideLayer, StoredOverride } from './translation-resolver.js';
import type { TranslationSnapshot } from './translation-snapshot.js';

/**
 * Spec 206, T011 (FR-002, FR-008, research R16) — `I18nService.translate` reads
 * the channel the **reader** is on, not one the caller makes up.
 *
 * The service is built over three collaborators, each a stub here:
 *
 *   - `snapshot.get(language)` — the instance snapshot (layers 1, 3, 4);
 *   - `channelDeltas.get(language, channelId)` — layer 5 for one channel;
 *   - `ambientReader()` — what the request scope says about the current
 *     request (path, actor kind, resolved channel), or `null` outside one.
 *
 * `em` throws: after the rework no translated string reads the database
 * (FR-051), so reaching it is a failure of the case, not of the stub.
 *
 * The port signature is the one `contracts/ports-and-manifest.md` fixes:
 * `translate(moduleId, key, language, params?, options?)`, with
 * `options.channel` absent → ambient, a string → that channel, `null` → instance.
 */

const CH_A = '00000000-0000-4000-8000-00000000000a';
const CH_B = '00000000-0000-4000-8000-00000000000b';
const NS = 'orders';
const KEY = 'detail.title';

const message = (text: string): StoredOverride => ({ shape: 'message', forms: { other: text }, status: 'current' });

function snapshotOf(language: string, parts: Partial<Omit<TranslationSnapshot, 'language'>> = {}): TranslationSnapshot {
  return {
    language,
    bundleVersion: 1,
    overrideRevision: 0,
    bundles: new Map(),
    overlay: new Map(),
    overlayOwners: new Map(),
    instance: new Map(),
    ...parts,
  };
}

interface Harness {
  readonly svc: I18nService;
  /** Every `(language, channelId)` the delta was asked for. */
  readonly deltaCalls: Array<[string, string | null]>;
  setAmbient(reader: AmbientTranslationReader | null): void;
}

function build(): Harness {
  const snapshots: Record<string, TranslationSnapshot> = {
    pl: snapshotOf('pl', {
      bundles: new Map([[NS, { [KEY]: 'Zamówienie', 'detail.count.one': '{count} pozycja', 'detail.count.few': '{count} pozycje', 'detail.count.many': '{count} pozycji', 'detail.count.other': '{count} poz.' }]]),
      instance: new Map([[NS, new Map([[KEY, message('Zamówienie (instancja) {number}')]]) as OverrideLayer]]),
    }),
    en: snapshotOf('en', {
      bundles: new Map([[NS, { [KEY]: 'Order', 'detail.count.one': '{count} line', 'detail.count.other': '{count} lines' }]]),
    }),
  };
  const deltas: Record<string, Map<string, OverrideLayer>> = {
    [`pl|${CH_A}`]: new Map([
      [
        NS,
        new Map<string, StoredOverride>([
          [KEY, message('Zamówienie kanału A {number}')],
          [
            'detail.count',
            { shape: 'plural', forms: { one: 'A: {count} rzecz', few: 'A: {count} rzeczy', many: 'A: {count} rzeczy', other: 'A: {count}' }, status: 'current' },
          ],
        ]),
      ],
    ]),
    [`pl|${CH_B}`]: new Map([[NS, new Map([[KEY, message('Zamówienie kanału B {number}')]])]]),
  };
  const deltaCalls: Array<[string, string | null]> = [];
  let ambient: AmbientTranslationReader | null = null;

  const svc = new I18nService({
    em: () => {
      throw new Error('translate() must not reach the database (FR-051)');
    },
    missingKeyLogger: new MissingKeyLogger({ logger: { info: () => {} } }),
    snapshot: {
      get: async (language: string) => snapshots[language] ?? snapshotOf(language),
    },
    channelDeltas: {
      get: async (language: string, channelId: string | null) => {
        deltaCalls.push([language, channelId]);
        if (channelId === null) return new Map();
        return deltas[`${language}|${channelId}`] ?? new Map();
      },
    },
    ambientReader: () => ambient,
  });
  return {
    svc,
    deltaCalls,
    setAmbient: (reader) => {
      ambient = reader;
    },
  };
}

const params = { number: 'ZAM/1' };

describe('I18nService.translate — the channel comes from the reader (R16)', () => {
  it.each([
    ['customer', '/api/v1/store/orders/1'],
    ['anonymous', '/api/v1/store/products'],
    ['api_key', '/api/v1/orders/1'],
  ] as const)('answers a %s request on %s with its channel override', async (actorKind, path) => {
    const h = build();
    h.setAmbient({ path, actorKind, channelId: CH_A });
    expect(await h.svc.translate(NS, KEY, 'pl', params)).toBe('Zamówienie kanału A ZAM/1');
  });

  it('answers an admin path with the instance text and never reads the fallback channel', async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/admin/orders/1', actorKind: 'admin', channelId: CH_A });
    expect(await h.svc.translate(NS, KEY, 'pl', params)).toBe('Zamówienie (instancja) ZAM/1');
    expect(h.deltaCalls.filter(([, channel]) => channel !== null)).toEqual([]);
  });

  it('answers an admin actor on a storefront path with the instance text', async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/store/orders/1', actorKind: 'admin', channelId: CH_A });
    expect(await h.svc.translate(NS, KEY, 'pl', params)).toBe('Zamówienie (instancja) ZAM/1');
  });

  it('answers a non-admin actor on an admin path with the instance text', async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/admin/i18n/bundles', actorKind: 'anonymous', channelId: CH_A });
    expect(await h.svc.translate(NS, KEY, 'pl', params)).toBe('Zamówienie (instancja) ZAM/1');
  });

  it('answers outside a request (a worker) with the instance text', async () => {
    const h = build();
    h.setAmbient(null);
    expect(await h.svc.translate(NS, KEY, 'pl', params)).toBe('Zamówienie (instancja) ZAM/1');
    expect(h.deltaCalls.filter(([, channel]) => channel !== null)).toEqual([]);
  });

  it('lets an explicit options.channel win over the ambient channel', async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/store/orders/1', actorKind: 'customer', channelId: CH_A });
    expect(await h.svc.translate(NS, KEY, 'pl', params, { channel: CH_B })).toBe('Zamówienie kanału B ZAM/1');
  });

  it('lets an out-of-request sender word a record for its channel', async () => {
    const h = build();
    h.setAmbient(null);
    expect(await h.svc.translate(NS, KEY, 'pl', params, { channel: CH_A })).toBe('Zamówienie kanału A ZAM/1');
  });

  it('forces instance scope with options.channel = null', async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/store/orders/1', actorKind: 'customer', channelId: CH_A });
    expect(await h.svc.translate(NS, KEY, 'pl', params, { channel: null })).toBe('Zamówienie (instancja) ZAM/1');
    expect(h.deltaCalls.filter(([, channel]) => channel !== null)).toEqual([]);
  });

  it('a channel with no row for the key inherits what lies beneath it', async () => {
    // Channel B overrides `detail.title` only; channel A's plural override of
    // `detail.count` must not reach B's reader.
    const h = build();
    h.setAmbient({ path: '/api/v1/store/cart', actorKind: 'customer', channelId: CH_B });
    expect(await h.svc.translate(NS, 'detail.count.one', 'pl', { count: 1 })).toBe('1 pozycja');
  });

  it('keeps the existing placeholder for a key no layer of any language holds', async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/store/cart', actorKind: 'customer', channelId: CH_A });
    expect(await h.svc.translate(NS, 'nope', 'pl')).toBe(`${NS}.nope`);
  });

  it('falls back to English for a language no module ships', async () => {
    const h = build();
    expect(await h.svc.translate(NS, KEY, 'de')).toBe('Order');
  });
});

describe('I18nService.translatePlural — additive port method (T020)', () => {
  it("selects the channel's plural override with Polish rules and fills {count}", async () => {
    const h = build();
    h.setAmbient({ path: '/api/v1/store/cart', actorKind: 'customer', channelId: CH_A });
    expect(await h.svc.translatePlural(NS, 'detail.count', 3, 'pl')).toBe('A: 3 rzeczy');
  });

  it('falls back to the English group with English rules for a language without it', async () => {
    const h = build();
    expect(await h.svc.translatePlural(NS, 'detail.count', 5, 'de')).toBe('5 lines');
    expect(await h.svc.translatePlural(NS, 'detail.count', 1, 'de')).toBe('1 line');
  });

  it('answers the placeholder of the base key when no language has the group', async () => {
    const h = build();
    expect(await h.svc.translatePlural(NS, 'detail.unknown', 2, 'pl')).toBe(`${NS}.detail.unknown`);
  });

  it('without the English fallback answers only what the language has, in any layer (issue #2520)', async () => {
    const { svc } = build();
    const own = { channel: null, englishFallback: false };
    expect(await svc.translate(NS, KEY, 'pl', { number: 7 }, own)).toBe('Zamówienie (instancja) 7');
    expect(await svc.translate(NS, KEY, 'de', undefined, own)).toBe(`${NS}.${KEY}`);
    expect(await svc.translate(NS, KEY, 'de', undefined, { channel: null })).not.toBe(`${NS}.${KEY}`);
  });
});
