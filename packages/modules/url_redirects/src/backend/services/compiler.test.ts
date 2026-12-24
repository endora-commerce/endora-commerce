import { describe, expect, it } from 'vitest';
import {
  addressClassKey,
  compiledRedirectMapSchema,
  lazyRedirectSetSchema,
  matchRedirect,
  type CompiledEntityAddresses,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import { compileChannel, type CompilerChannel, type CompilerRule, type CompilerSources, type CompileResult } from './compiler.js';

/**
 * `specs/213-url-redirects/` T033 — the two-tier compile (`contracts/storefront-map.md` §2,
 * research R-20, ruling OQ-6 as amended; review B1, 3, 8b, 16), over a fake address-source registry.
 */

const A = '21300000-0000-4000-8000-0000000000a1';
const B = '21300000-0000-4000-8000-0000000000b1';
const C = '21300000-0000-4000-8000-0000000000c1';
const ALLOWED = ['a.example', 'partner.example'];

function channel(id: string, overrides: Partial<CompilerChannel> = {}): CompilerChannel {
  return {
    id,
    active: true,
    anonymousAccess: true,
    defaultLanguage: 'en-US',
    prefixDefaultLanguage: false,
    languages: ['en-US', 'pl-PL'],
    caseSensitive: false,
    notFoundLog: true,
    ...overrides,
  };
}

let seq = 0;
function rule(id: string, source: string, target: string | null, overrides: Partial<CompilerRule> = {}): CompilerRule {
  seq += 1;
  const kind = target === null ? 'none' : target.startsWith('https://') ? 'url' : 'path';
  return {
    id,
    salesChannelId: A,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: target === null ? 410 : 301,
    targetKind: kind,
    targetPath: kind === 'path' ? target : null,
    targetUrl: kind === 'url' ? target : null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    ...overrides,
  };
}

function entityRule(id: string, source: string, entityType: string, entityId: string, overrides: Partial<CompilerRule> = {}): CompilerRule {
  return rule(id, source, '/', { targetKind: 'entity', targetPath: null, targetEntityType: entityType, targetEntityId: entityId, ...overrides });
}

interface FakeEntity {
  readonly visibility: 'public' | 'restricted';
  readonly paths: Record<string, string>;
  /** Channels the entity is on; default every channel. */
  readonly channels?: readonly string[];
}

/** A fake source: `entities` answers `compileAddresses`; `deleted` answers `missing`; `live` answers `classifyPaths`. */
function fakeSource(entityType: string, state: { entities: Record<string, FakeEntity>; deleted?: string[]; live?: string[] }): UrlAddressSource {
  return {
    entityType,
    changeEvents: [],
    tracksMoves: false,
    compileAddresses: async (channelId, ids) => {
      const out = new Map<string, CompiledEntityAddresses>();
      for (const id of ids) {
        const entity = state.entities[id];
        if (entity === undefined || (entity.channels !== undefined && !entity.channels.includes(channelId))) continue;
        out.set(id, { visibility: entity.visibility, paths: new Map(Object.entries(entity.paths)) });
      }
      return out;
    },
    visibleAddress: async () => null,
    classifyPaths: async (_channelId, items) => {
      const out = new Map<string, 'live' | 'former'>();
      for (const item of items) {
        const key = addressClassKey(item.languageCode, item.logicalPath);
        if ((state.live ?? []).includes(key)) out.set(key, 'live');
      }
      return out;
    },
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async (ids) => new Set(ids.filter((id) => (state.deleted ?? []).includes(id))),
    formerAddresses: async () => ({ items: [], next: null }),
  };
}

function registry(...sources: UrlAddressSource[]): CompilerSources {
  return {
    list: () => sources.map((source) => ({ source })),
    lookup: (entityType) => {
      const source = sources.find((s) => s.entityType === entityType);
      return source === undefined ? null : { source };
    },
  };
}

const PRODUCTS = {
  entities: {
    'p-public': { visibility: 'public', paths: { 'en-US': '/p/public-key', 'pl-PL': '/p/klucz-publiczny' } },
    'p-restricted': { visibility: 'restricted', paths: { 'en-US': '/p/secret-key', 'pl-PL': '/p/tajny-klucz' } },
    'p-elsewhere': { visibility: 'public', paths: { 'en-US': '/p/elsewhere' }, channels: [B] },
  },
  deleted: ['p-deleted'],
  live: [addressClassKey('en-US', '/live-page')],
} satisfies { entities: Record<string, FakeEntity>; deleted: string[]; live: string[] };

const productSources = () => registry(fakeSource('product', PRODUCTS));

async function compile(rules: CompilerRule[], options: { channel?: CompilerChannel; sources?: CompilerSources; previous?: CompileResult | null } = {}) {
  const previous = options.previous ?? null;
  return compileChannel({
    channel: options.channel ?? channel(A),
    rules,
    allowedHosts: ALLOWED,
    sources: options.sources ?? productSources(),
    previous: previous === null ? null : { revision: previous.revision, publicHash: previous.publicHash, lazyHash: previous.lazyHash },
  });
}

const publicIds = (result: CompileResult) => [...result.publicMap.rules.id];
const lazyIds = (result: CompileResult) => [...result.lazySet.rules.id];
const codesOf = (result: CompileResult, ruleId: string) => result.warnings.filter((w) => w.ruleId === ruleId).map((w) => w.code);
const req = (rawPath: string, language: { code: string; logicalPath: string; prefix: string } | null = null) => ({ rawPath, search: '', language });

describe('compileChannel — public output (213 T033)', () => {
  it('writes the columnar public map with every bucket in the §3.1 order', async () => {
    const result = await compile([
      rule('all-a', '/a', '/from-all', { salesChannelId: null }),
      rule('chan-a', '/a', '/from-channel'),
      rule('pattern-short', '/shop/*', '/s/$1', { matchType: 'pattern' }),
      rule('pattern-long', '/shop/*/x', '/sx/$1', { matchType: 'pattern' }),
      rule('prefix', '/old', '/new', { matchType: 'prefix', keepRemainder: true }),
      rule('gone', '/gone-page', null),
      rule('lang', '/a', '/pl-target', { languageCode: 'pl-PL' }),
    ]);
    const map = compiledRedirectMapSchema.parse(result.publicMap);
    expect(map.formatVersion).toBe(1);
    expect(map.channelId).toBe(A);
    expect(map.caseSensitive).toBe(false);
    expect(map.notFoundLog).toBe(true);
    expect(map.allowedHosts).toEqual(ALLOWED);
    expect(map.languages).toEqual(['en-US', 'pl-PL']);
    // Scope first: the channel's rule before the all-channels rule under one key.
    expect(map.exact['/a']!.map((i) => map.rules.id[i])).toEqual(['chan-a', 'all-a']);
    // More literal segments first among patterns.
    expect(map.patterns['shop']!.map((i) => map.rules.id[i])).toEqual(['pattern-long', 'pattern-short']);
    expect(map.prefixes['/old']!.map((i) => map.rules.id[i])).toEqual(['prefix']);
    // Indexes ascend inside every bucket.
    for (const bucket of [...Object.values(map.exact), ...Object.values(map.patterns), ...Object.values(map.prefixes)]) {
      expect([...bucket]).toEqual([...bucket].sort((x, y) => x - y));
    }
    const gone = map.rules.id.indexOf('gone');
    expect(map.rules.status[gone]).toBe(410);
    expect(map.rules.target[gone]).toBe(-1);
    expect(matchRedirect(result.publicMap, req('/a'))).toMatchObject({ kind: 'redirect', ruleId: 'chan-a', location: '/from-channel' });
    expect(matchRedirect(result.publicMap, req('/pl/a', { code: 'pl-PL', logicalPath: '/a', prefix: '/pl' }))).toMatchObject({
      ruleId: 'lang',
      location: '/pl/pl-target',
    });
    expect(result.publicMap).not.toHaveProperty('entityTargets');
    expect(result.counts).toEqual({ rules: 7, exact: 4, pattern: 2, prefix: 1 });
    expect(result.byteSize).toBe(Buffer.byteLength(JSON.stringify(result.publicMap)));
  });
});

describe('compileChannel — tiers (213 T033, research R-20)', () => {
  it('puts path, URL, 410 and public entity targets in the public map on an open channel', async () => {
    const result = await compile([
      rule('path', '/x', '/y'),
      rule('url', '/ext', 'https://partner.example/z'),
      rule('gone', '/old-gone', null),
      entityRule('entity-public', '/old-product', 'product', 'p-public'),
    ]);
    expect(publicIds(result).sort()).toEqual(['entity-public', 'gone', 'path', 'url']);
    expect(lazyIds(result)).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('puts restricted, missing, off-channel and absent-owner entity targets in the lazy set', async () => {
    const result = await compile([
      entityRule('restricted', '/old-secret', 'product', 'p-restricted'),
      entityRule('deleted', '/old-deleted', 'product', 'p-deleted'),
      entityRule('elsewhere', '/old-elsewhere', 'product', 'p-elsewhere'),
      entityRule('absent-owner', '/old-page', 'cms_page', 'page-1'),
    ]);
    expect(publicIds(result)).toEqual([]);
    expect(lazyIds(result).sort()).toEqual(['absent-owner', 'deleted', 'elsewhere', 'restricted']);
    const lazy = lazyRedirectSetSchema.parse(result.lazySet);
    const index = lazy.rules.id.indexOf('restricted');
    expect(lazy.entityTargets?.[index]).toEqual({ entityType: 'product', entityId: 'p-restricted' });
    expect(codesOf(result, 'restricted')).toEqual([]);
    expect(codesOf(result, 'deleted')).toEqual(['target_missing']);
    expect(codesOf(result, 'elsewhere')).toEqual(['target_unavailable']);
    expect(codesOf(result, 'absent-owner')).toEqual(['target_unavailable']);
    expect(matchRedirect(result.lazySet, req('/old-secret'))).toMatchObject({ kind: 'entity', entityType: 'product', entityId: 'p-restricted' });
  });

  it('puts every rule in the lazy set on a channel closed to anonymous visitors', async () => {
    const closed = channel(A, { anonymousAccess: false });
    const result = await compile(
      [rule('path', '/x', '/y'), rule('gone', '/old-gone', null), entityRule('entity-public', '/old-product', 'product', 'p-public')],
      { channel: closed },
    );
    expect(publicIds(result)).toEqual([]);
    expect(lazyIds(result).sort()).toEqual(['entity-public', 'gone', 'path']);
  });

  it('serves a path target equal to an automatic rule source in one hop, in the tier of that entity, flagged target_moved', async () => {
    const result = await compile([
      entityRule('auto-public', '/c/old-public', 'product', 'p-public', { origin: 'automatic', languageCode: 'en-US' }),
      entityRule('auto-restricted', '/c/old-secret', 'product', 'p-restricted', { origin: 'automatic', languageCode: 'en-US' }),
      rule('to-public', '/legacy-1', '/c/old-public', { languageCode: 'en-US' }),
      rule('to-restricted', '/legacy-2', '/c/old-secret', { languageCode: 'en-US' }),
    ]);
    expect(publicIds(result).sort()).toEqual(['auto-public', 'to-public']);
    expect(lazyIds(result).sort()).toEqual(['auto-restricted', 'to-restricted']);
    expect(codesOf(result, 'to-public')).toEqual(['target_moved']);
    expect(codesOf(result, 'to-restricted')).toEqual(['target_moved']);
    expect(matchRedirect(result.publicMap, req('/legacy-1', { code: 'en-US', logicalPath: '/legacy-1', prefix: '' }))).toMatchObject({
      ruleId: 'to-public',
      location: '/p/public-key',
    });
    const lazy = result.lazySet;
    expect(lazy.entityTargets?.[lazy.rules.id.indexOf('to-restricted')]).toEqual({ entityType: 'product', entityId: 'p-restricted' });
  });
});

describe('compileChannel — automatic rules are marked', () => {
  it('marks the rules the module wrote itself, and no rule an operator wrote or imported', async () => {
    const result = await compile([
      entityRule('auto', '/c/old', 'product', 'p-public', { origin: 'automatic', languageCode: 'en-US' }),
      entityRule('by-hand', '/c/older', 'product', 'p-public', { languageCode: 'en-US' }),
      rule('imported', '/x', '/y', { origin: 'import' }),
    ]);
    expect(result.publicMap.automatic?.map((index) => result.publicMap.rules.id[index])).toEqual(['auto']);
  });
});

describe('compileChannel — entity target addresses (213 T033)', () => {
  it('resolves a language-less rule to the default language full browser path, a language rule to the logical path', async () => {
    const rules = [entityRule('raw', '/old-raw', 'product', 'p-public'), entityRule('pl', '/stary', 'product', 'p-public', { languageCode: 'pl-PL' })];
    const unprefixed = await compile(rules);
    expect(matchRedirect(unprefixed.publicMap, req('/old-raw'))).toMatchObject({ location: '/p/public-key' });
    expect(matchRedirect(unprefixed.publicMap, req('/pl/stary', { code: 'pl-PL', logicalPath: '/stary', prefix: '/pl' }))).toMatchObject({
      location: '/pl/p/klucz-publiczny',
    });
    const t = unprefixed.publicMap.targets;
    expect(t).toContain('/p/klucz-publiczny');

    const prefixed = await compile(rules, { channel: channel(A, { prefixDefaultLanguage: true }) });
    expect(matchRedirect(prefixed.publicMap, req('/old-raw'))).toMatchObject({ location: '/en/p/public-key' });
  });
});

describe('compileChannel — what the public payload never contains (213 T033, review B1)', () => {
  it('holds no source, id or target of a lazy rule, nor a former address of a restricted entity', async () => {
    const result = await compile([
      rule('visible-rule', '/visible-source', '/visible-target'),
      entityRule('hidden-rule-id', '/hidden-source', 'product', 'p-restricted'),
      entityRule('auto-hidden-id', '/c/former-secret-category', 'product', 'p-restricted', { origin: 'automatic', languageCode: 'en-US' }),
      entityRule('missing-rule-id', '/missing-source', 'product', 'p-deleted'),
    ]);
    const json = JSON.stringify(result.publicMap);
    expect(json).toContain('visible-rule');
    for (const secret of [
      'hidden-rule-id',
      'hidden-source',
      'auto-hidden-id',
      'former-secret-category',
      'secret-key',
      'tajny-klucz',
      'p-restricted',
      'missing-rule-id',
      'missing-source',
      'p-deleted',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it('answers on a closed channel a map equal, apart from channelId, to a channel with no rules', async () => {
    const closed = await compile([rule('path', '/x', '/y'), entityRule('e', '/old', 'product', 'p-public')], {
      channel: channel(A, { anonymousAccess: false }),
    });
    const empty = await compile([], { channel: channel(C) });
    expect(JSON.stringify({ ...closed.publicMap, channelId: '' })).toBe(JSON.stringify({ ...empty.publicMap, channelId: '' }));
  });
});

describe('compileChannel — revision (213 T033, review 3)', () => {
  it('starts at revision 1', async () => {
    expect((await compile([])).revision).toBe(1);
  });

  it('leaves the revision and the public bytes alone for every lazy-only change, and bumps them for a public one', async () => {
    const base = [rule('path', '/x', '/y'), entityRule('restricted', '/old-secret', 'product', 'p-restricted')];
    const first = await compile(base);

    const same = await compile(base, { previous: first });
    expect(same.revision).toBe(first.revision);
    expect(same.publicChanged).toBe(false);
    expect(same.lazyChanged).toBe(false);

    const variants: Array<{ name: string; rules: CompilerRule[]; sources?: CompilerSources }> = [
      { name: 'lazy rule added', rules: [...base, entityRule('restricted-2', '/old-secret-2', 'product', 'p-restricted')] },
      {
        name: 'lazy rule changed',
        rules: [base[0]!, entityRule('restricted', '/old-secret-renamed', 'product', 'p-restricted', { createdAt: base[1]!.createdAt })],
      },
      { name: 'lazy rule removed', rules: [base[0]!] },
      {
        name: 'target went missing',
        rules: base,
        sources: registry(fakeSource('product', { entities: {}, deleted: ['p-restricted'] })),
      },
      {
        name: 'restricted target moved to another address',
        rules: base,
        sources: registry(
          fakeSource('product', {
            entities: { 'p-restricted': { visibility: 'restricted', paths: { 'en-US': '/p/moved-secret' } } },
          }),
        ),
      },
    ];
    for (const variant of variants) {
      const next = await compile(variant.rules, { previous: first, ...(variant.sources ? { sources: variant.sources } : {}) });
      expect(next.revision, variant.name).toBe(first.revision);
      expect(JSON.stringify(next.publicMap), variant.name).toBe(JSON.stringify(first.publicMap));
      expect(next.publicChanged, variant.name).toBe(false);
    }
    const added = await compile([...base, entityRule('restricted-2', '/old-secret-2', 'product', 'p-restricted')], { previous: first });
    expect(added.lazyChanged).toBe(true);

    const publicChange = await compile([...base, rule('path-2', '/x2', '/y2')], { previous: first });
    expect(publicChange.revision).toBe(first.revision + 1);
    expect(publicChange.publicChanged).toBe(true);
    expect(publicChange.publicMap.revision).toBe(first.revision + 1);
  });

  it('moves a rule to the lazy set when its public target becomes restricted, bumping the public revision once', async () => {
    const rules = [entityRule('e', '/old', 'product', 'p-x')];
    const open = registry(fakeSource('product', { entities: { 'p-x': { visibility: 'public', paths: { 'en-US': '/p/x' } } } }));
    const hidden = registry(fakeSource('product', { entities: { 'p-x': { visibility: 'restricted', paths: { 'en-US': '/p/x' } } } }));
    const first = await compile(rules, { sources: open });
    const second = await compile(rules, { sources: hidden, previous: first });
    expect(second.revision).toBe(first.revision + 1);
    const third = await compile(rules, { sources: hidden, previous: second });
    expect(third.revision).toBe(second.revision);
  });
});

describe('compileChannel — channel scope (213 T033, review 16)', () => {
  it('keeps channel A rules out of both tiers of channel B; an all-channels rule is in both', async () => {
    const rules = [
      rule('a-only', '/a-only', '/t'),
      entityRule('a-lazy', '/a-lazy', 'product', 'p-restricted'),
      rule('everywhere', '/everywhere', '/t', { salesChannelId: null }),
    ];
    const onA = await compile(rules, { channel: channel(A) });
    const onB = await compile(rules, { channel: channel(B) });
    expect(publicIds(onA).sort()).toEqual(['a-only', 'everywhere']);
    expect(lazyIds(onA)).toEqual(['a-lazy']);
    expect(publicIds(onB)).toEqual(['everywhere']);
    expect(lazyIds(onB)).toEqual([]);
    const jsonB = JSON.stringify([onB.publicMap, onB.lazySet, onB.warnings]);
    expect(jsonB).not.toContain('a-only');
    expect(jsonB).not.toContain('a-lazy');
  });
});

describe('compileChannel — dropped rules and flags (213 T033)', () => {
  it('drops a disabled rule', async () => {
    const result = await compile([rule('off', '/x', '/y', { enabled: false })]);
    expect(publicIds(result)).toEqual([]);
    expect(lazyIds(result)).toEqual([]);
    expect(codesOf(result, 'off')).toEqual(['disabled']);
  });

  it('drops an if_not_found rule over a live address and flags always rules over one', async () => {
    const result = await compile([
      rule('shadowed', '/live-page', '/y', { applies: 'if_not_found', languageCode: 'en-US' }),
      rule('shadows', '/live-page', '/z', { languageCode: 'en-US', sourceQuery: [['a', '1']], queryHandling: 'match' }),
      entityRule('lazy-over-live', '/live-page', 'product', 'p-restricted', { languageCode: 'en-US', queryHandling: 'pass' }),
      rule('raw-over-live', '/live-page', '/w', { salesChannelId: null }),
    ]);
    expect(codesOf(result, 'shadowed')).toEqual(['shadowed_by_live_page']);
    expect(publicIds(result)).not.toContain('shadowed');
    expect(lazyIds(result)).not.toContain('shadowed');
    expect(codesOf(result, 'shadows')).toEqual(['shadows_live_page']);
    expect(publicIds(result)).toContain('shadows');
    expect(codesOf(result, 'lazy-over-live')).toEqual(['lazy_only_when_not_found']);
    expect(lazyIds(result)).toContain('lazy-over-live');
    // A raw rule on the unprefixed default language's address is parsed as that language.
    expect(codesOf(result, 'raw-over-live')).toEqual(['shadows_live_page']);
  });

  it('drops a rule whose language the channel does not serve', async () => {
    const result = await compile([rule('de', '/x', '/y', { languageCode: 'de-DE' })]);
    expect(codesOf(result, 'de')).toEqual(['language_not_served']);
    expect(publicIds(result)).toEqual([]);
  });

  it('drops every rule of an inactive channel', async () => {
    const result = await compile([rule('one', '/x', '/y'), entityRule('two', '/old', 'product', 'p-restricted')], {
      channel: channel(A, { active: false }),
    });
    expect(publicIds(result)).toEqual([]);
    expect(lazyIds(result)).toEqual([]);
    expect(codesOf(result, 'one')).toEqual(['channel_inactive']);
    expect(codesOf(result, 'two')).toEqual(['channel_inactive']);
  });

  it('drops the members of a loop, and a loop a dropped member exposed', async () => {
    const result = await compile([
      rule('l1', '/l1', '/l2'),
      rule('l2', '/l2', '/l3'),
      rule('l3', '/l3', '/l1'),
      rule('outside', '/feeder', '/l1'),
      rule('fine', '/fine', '/elsewhere'),
    ]);
    for (const id of ['l1', 'l2', 'l3']) expect(codesOf(result, id)).toEqual(['dropped_loop']);
    expect(publicIds(result).sort()).toEqual(['fine', 'outside']);

    // N1: C masks /b for Y; X → /b → Y → /a is a loop only once C is out (here: disabled).
    const exposed = await compile([
      rule('x', '/a', '/b'),
      rule('y', '/b', '/a', { matchType: 'prefix' }),
      rule('c', '/b', '/c', { enabled: false }),
    ]);
    expect(codesOf(exposed, 'x')).toEqual(['dropped_loop']);
    expect(codesOf(exposed, 'y')).toEqual(['dropped_loop']);
  });

  it('drops a rule whose target fails the safety check', async () => {
    const result = await compile([rule('unsafe', '/x', 'https://elsewhere.example/'), rule('scheme', '/y', '//evil.example/')]);
    expect(codesOf(result, 'unsafe')).toEqual(['unsafe_target']);
    expect(codesOf(result, 'scheme')).toEqual(['unsafe_target']);
    expect(publicIds(result)).toEqual([]);
  });

  it('keeps at most 1 000 warnings and counts the rest', async () => {
    const rules = Array.from({ length: 1_005 }, (_, i) => rule(`off-${i}`, `/x${i}`, '/y', { enabled: false }));
    const result = await compile(rules);
    expect(result.warnings).toHaveLength(1_000);
    expect(result.truncatedWarnings).toBe(5);
  });
});
