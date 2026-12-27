import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  addressClassKey,
  matchRedirect,
  type CompiledEntityAddresses,
  type SitemapCandidate,
  type UrlAddressSource,
  type UrlRedirectMapPort,
} from '@endora-commerce/contracts';
import { compileChannel, type CompilerChannel, type CompilerRule, type CompilerSources } from './compiler.js';
import { createUrlRedirectMapPort } from './map-store.js';

/**
 * `specs/213-url-redirects/` T058a — `urlRedirectMapPort.redirectSources`, the backend sitemap's
 * one question (`contracts/events-and-ports.md` §2, research R-11). It answers booleans about the
 * **public** rules in force on the channel and nothing else: a lazy rule's source answers `false`
 * (ruling R2, 2026-12-17) — the live page it sits over stays in the sitemap — and neither the value
 * nor its type carries a rule, a target or a tier.
 *
 * Built over the real two-tier compile, so which tier a rule lands in is the compiler's decision and
 * not this test's.
 */

const OPEN = '21300000-0000-4000-8000-0000000058a1';
const CLOSED = '21300000-0000-4000-8000-0000000058a2';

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
function rule(id: string, source: string, overrides: Partial<CompilerRule> = {}): CompilerRule {
  seq += 1;
  return {
    id,
    salesChannelId: null,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    targetKind: 'path',
    targetPath: '/elsewhere',
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    ...overrides,
  };
}

const toProduct = (entityId: string): Partial<CompilerRule> => ({
  targetKind: 'entity',
  targetPath: null,
  targetEntityType: 'product',
  targetEntityId: entityId,
});

/** Live addresses of the channel, as the category/CMS owner would classify them. */
const LIVE = [
  addressClassKey('en-US', '/c/tools'),
  addressClassKey('en-US', '/c/garden'),
  addressClassKey('en-US', '/about-us'),
  addressClassKey('pl-PL', '/o-nas'),
];

function source(): UrlAddressSource {
  const products: Record<string, CompiledEntityAddresses> = {
    'p-public': { visibility: 'public', paths: new Map([['en-US', '/p/public-key']]) },
    'p-restricted': { visibility: 'restricted', paths: new Map([['en-US', '/p/secret-key']]) },
  };
  return {
    entityType: 'product',
    changeEvents: [],
    tracksMoves: false,
    compileAddresses: async (_channelId, ids) => new Map(ids.flatMap((id) => (products[id] ? [[id, products[id]!] as const] : []))),
    visibleAddress: async () => null,
    classifyPaths: async (_channelId, items) => {
      const out = new Map<string, 'live' | 'former'>();
      for (const item of items) {
        const key = addressClassKey(item.languageCode, item.logicalPath);
        if (LIVE.includes(key)) out.set(key, 'live');
      }
      return out;
    },
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async () => new Set(),
    formerAddresses: async () => ({ items: [], next: null }),
  };
}

const sources: CompilerSources = {
  list: () => [{ source: source() }],
  lookup: (entityType) => (entityType === 'product' ? { source: source() } : null),
};

const RULES: CompilerRule[] = [
  // Public: an "always" path rule over a live category page.
  rule('always-path', '/c/tools'),
  // Public: an "always" rule to a product anonymous visitors may see, over a live CMS page (English only).
  rule('always-public-entity', '/about-us', { languageCode: 'en-US', ...toProduct('p-public') }),
  // Lazy: an "always" rule to a restricted product over a live category page (ruling R2).
  rule('always-restricted-entity', '/c/garden', toProduct('p-restricted')),
  // Lazy: a restricted target over an address that is not a live page.
  rule('restricted-elsewhere', '/old-secret', toProduct('p-restricted')),
  // Dropped: "only when not found" over a live page.
  rule('if-not-found-over-live', '/o-nas', { languageCode: 'pl-PL', applies: 'if_not_found' }),
];

const CANDIDATES: SitemapCandidate[] = [
  { languageCode: 'en-US', logicalPath: '/c/tools', rawPath: '/c/tools' },
  { languageCode: 'pl-PL', logicalPath: '/c/tools', rawPath: '/pl/c/tools' },
  { languageCode: 'en-US', logicalPath: '/about-us', rawPath: '/about-us' },
  { languageCode: 'en-US', logicalPath: '/c/garden', rawPath: '/c/garden' },
  { languageCode: 'en-US', logicalPath: '/old-secret', rawPath: '/old-secret' },
  { languageCode: 'pl-PL', logicalPath: '/o-nas', rawPath: '/pl/o-nas' },
  { languageCode: null, logicalPath: '/c/tools', rawPath: '/c/tools' },
];

async function portFor(channelId: string, anonymousAccess = true) {
  const result = await compileChannel({
    channel: channel(channelId, { anonymousAccess }),
    rules: RULES,
    allowedHosts: [], ownHosts: [],
    sources,
    previous: null,
  });
  // Wired as the composition wires it: over the public tier the compile service serves.
  const port = createUrlRedirectMapPort({ publicMap: async () => result.publicMap });
  return { port, result };
}

describe('urlRedirectMapPort.redirectSources (213 T058a, ruling R2)', () => {
  it('answers true only for addresses a public rule in force redirects', async () => {
    const { port } = await portFor(OPEN);
    expect(await port.redirectSources(OPEN, CANDIDATES)).toEqual([
      true, // always-path, raw `/c/tools`
      false, // the raw rule does not cover `/pl/c/tools`
      true, // always-public-entity, English language rule
      false, // always-restricted-entity: lazy, so the live page stays listed (R2)
      false, // restricted-elsewhere: lazy
      false, // if-not-found-over-live: dropped at compile
      true, // a language-less candidate is matched on its raw path
    ]);
  });

  it('answers false for a lazy rule\'s source although the rule is in force in the lazy set', async () => {
    const { port, result } = await portFor(OPEN);
    // The rule exists and would answer a signed-in visitor's would-be 404 …
    expect(matchRedirect(result.lazySet, { rawPath: '/c/garden', search: '', language: null })).toMatchObject({
      kind: 'entity',
      ruleId: 'always-restricted-entity',
    });
    // … but the sitemap is told nothing about it.
    expect(await port.redirectSources(OPEN, [{ languageCode: 'en-US', logicalPath: '/c/garden', rawPath: '/c/garden' }])).toEqual([false]);
  });

  it('answers false for every address of a channel closed to anonymous visitors (every rule is lazy there)', async () => {
    const { port, result } = await portFor(CLOSED, false);
    expect(result.publicMap.rules.id).toEqual([]);
    expect(await port.redirectSources(CLOSED, CANDIDATES)).toEqual(CANDIDATES.map(() => false));
  });

  it('answers one boolean per candidate and nothing else — no rule, target or tier', async () => {
    const { port } = await portFor(OPEN);
    const answer = await port.redirectSources(OPEN, CANDIDATES);
    expect(Array.isArray(answer)).toBe(true);
    expect(answer).toHaveLength(CANDIDATES.length);
    expect(answer.every((value) => typeof value === 'boolean')).toBe(true);
    expect(Object.keys(answer)).toEqual(CANDIDATES.map((_, i) => String(i)));
    const serialised = JSON.stringify(answer);
    for (const id of RULES.map((r) => r.id)) expect(serialised).not.toContain(id);
    expect(serialised).not.toMatch(/elsewhere|secret|public|lazy/u);
    expectTypeOf<Awaited<ReturnType<UrlRedirectMapPort['redirectSources']>>>().toEqualTypeOf<boolean[]>();
  });

  it('answers an empty list for no candidates', async () => {
    const { port } = await portFor(OPEN);
    expect(await port.redirectSources(OPEN, [])).toEqual([]);
  });
});
