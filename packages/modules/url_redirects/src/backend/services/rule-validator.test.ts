import { describe, expect, it } from 'vitest';
import type { AddressClass, CompiledEntityAddresses, UrlAddressSource, UrlRedirectRuleInput } from '@endora-commerce/contracts';
import { addressClassKey, PROTECTED_STOREFRONT_SEGMENTS } from '@endora-commerce/contracts';
import { UrlAddressSourceRegistry } from './address-source-registry.js';
import { naturalKeyHash } from './natural-key.js';
import { RuleValidator, type RuleValidatorChannel, type RuleValidatorDeps } from './rule-validator.js';

/**
 * `specs/213-url-redirects/` T016 — every refusal of `contracts/admin-api.md` §5 the validator
 * owns, the warnings, and the regex-looking refusal of ruling OQ-2, over a fake address-source
 * registry, fake settings and a fake rule store.
 */

const CHANNEL_A = '21300000-0000-4000-8000-00000000000a';
const CHANNEL_B = '21300000-0000-4000-8000-00000000000b';
const CLOSED = '21300000-0000-4000-8000-00000000000c';
const PRODUCT = '21300000-0000-4000-8000-0000000000f1';
const HIDDEN_PRODUCT = '21300000-0000-4000-8000-0000000000f2';
const GONE_PRODUCT = '21300000-0000-4000-8000-0000000000f3';

const CHANNELS: RuleValidatorChannel[] = [
  { id: CHANNEL_A, active: true, anonymousAccess: true, defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US', 'pl-PL'] },
  { id: CHANNEL_B, active: true, anonymousAccess: true, defaultLanguage: 'de-DE', prefixDefaultLanguage: false, languages: ['de-DE'] },
  { id: CLOSED, active: true, anonymousAccess: false, defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US'] },
];

interface FakeOptions {
  readonly reserved?: string[];
  readonly blogPrefix?: string;
  readonly allowedExternalHosts?: string;
  readonly storefrontUrls?: Record<string, string>;
  readonly taken?: Map<string, string>;
  readonly counts?: Record<string, { rules: number; patterns: number }>;
  /** `channel|language|path` → class */
  readonly classes?: Record<string, AddressClass>;
  /** Channels whose `url_redirects.case_sensitive` is on. */
  readonly caseSensitive?: readonly string[];
  /** Enabled rules of the same scope, language, match type and query whose folded source is the asked one. */
  readonly variants?: Array<{ id: string; sourcePath: string; salesChannelId: string | null; sourcePathFolded: string }>;
  /** Every `url_redirects.case_sensitive` read: the channel and the entity manager it named, if any. */
  readonly caseReads?: Array<{ channelId: string | null; em: unknown }>;
  /** The channels the validator knows; {@link CHANNELS} when absent. */
  readonly channels?: RuleValidatorChannel[];
}

function productSource(classes: Record<string, AddressClass>): UrlAddressSource {
  return {
    entityType: 'product',
    changeEvents: [],
    tracksMoves: false,
    compileAddresses: async (_channelId, ids) => {
      const out = new Map<string, CompiledEntityAddresses>();
      for (const id of ids) {
        if (id === PRODUCT) out.set(id, { visibility: 'public', paths: new Map([['en-US', '/p/drill']]) });
        if (id === HIDDEN_PRODUCT) out.set(id, { visibility: 'restricted', paths: new Map([['en-US', '/p/secret']]) });
      }
      return out;
    },
    visibleAddress: async () => null,
    classifyPaths: async (channelId, items) => {
      const out = new Map<string, AddressClass>();
      for (const item of items) {
        const cls = classes[`${channelId}|${item.languageCode}|${item.logicalPath}`];
        if (cls !== undefined) out.set(addressClassKey(item.languageCode, item.logicalPath), cls);
      }
      return out;
    },
    resolveKeys: async () => new Map(),
    visibleToAdmin: async (ids) => new Set(ids),
    missing: async (ids) => new Set(ids.filter((id) => id === GONE_PRODUCT)),
    formerAddresses: async () => ({ items: [], next: null }),
  };
}

function validator(options: FakeOptions = {}): RuleValidator {
  const registry = new UrlAddressSourceRegistry();
  registry.register(productSource(options.classes ?? {}), 'catalog');
  const storefrontUrls = options.storefrontUrls ?? { [CHANNEL_A]: 'https://a.example', [CHANNEL_B]: 'https://b.example' };
  const deps: RuleValidatorDeps = {
    channels: async () => options.channels ?? CHANNELS,
    settings: {
      getMany: async (codes, channelId, read?: { em?: unknown }) => {
        if (codes.includes('url_redirects.case_sensitive')) options.caseReads?.push({ channelId, em: read?.em });
        const values: Record<string, unknown> = {
          'cms.reserved_slug_segments': options.reserved ?? ['cart', 'checkout', 'p', 'c', 'blog', 'account'],
          'blog.url_prefix': options.blogPrefix ?? 'blog',
          'blog.url_prefix_by_language': {},
          'url_redirects.allowed_external_hosts': options.allowedExternalHosts ?? 'partner.example',
          'sales_channels.storefront_url': channelId === null ? '' : (storefrontUrls[channelId] ?? ''),
          'url_redirects.case_sensitive': channelId !== null && (options.caseSensitive ?? []).includes(channelId),
        };
        return new Map(codes.map((code) => [code, code in values ? { ok: true as const, value: values[code] } : { ok: false as const, error: 'not_registered' as const }]));
      },
    },
    registry,
    store: {
      findIdByNaturalKeyHash: async (hash) => options.taken?.get(hash) ?? null,
      countInForce: async (channelIds) =>
        new Map(channelIds.map((id) => [id, options.counts?.[id] ?? { rules: 0, patterns: 0 }])),
      findCaseVariants: async (key, excludeId) =>
        (options.variants ?? [])
          .filter((v) => v.salesChannelId === key.salesChannelId && v.sourcePathFolded === key.sourcePathFolded)
          .filter((v) => v.id !== excludeId && v.sourcePath !== key.sourcePath)
          .map((v) => ({ id: v.id, sourcePath: v.sourcePath })),
    },
  };
  return new RuleValidator(deps);
}

function rule(overrides: Partial<UrlRedirectRuleInput> = {}): UrlRedirectRuleInput {
  return {
    salesChannelId: CHANNEL_A,
    languageCode: null,
    matchType: 'exact',
    source: '/old-page',
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    target: { kind: 'path', path: '/new-page' },
    enabled: true,
    note: null,
    ...overrides,
  };
}

const codes = (issues: readonly { code: string }[]) => issues.map((issue) => issue.code);

describe('RuleValidator — regex-looking sources (213 T016, ruling OQ-2)', () => {
  it.each([
    ['^/a', '^'],
    ['/a$', '$'],
    ['/a/.*', '.*'],
    ['/a\\d+', '\\d'],
    ['/(a|b)', '(a|b)'],
    ['/[a-z]', '[a-z]'],
    ['/a{2}', '{2}'],
    ['(?i)/a', '(?'],
  ])('refuses %s naming the token', async (source) => {
    const result = await validator().validate(rule({ source }));
    expect(codes(result.refusals)).toEqual(['URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED']);
    expect(typeof result.refusals[0]?.details?.['token']).toBe('string');
    expect(String(result.refusals[0]?.details?.['token']).length).toBeGreaterThan(0);
  });

  it.each(['/a%28b%29', '/a+b', '/a$b', '/price%24'])('accepts the literal address %s', async (source) => {
    const result = await validator().validate(rule({ source }));
    expect(result.refusals).toEqual([]);
    expect(result.normalized?.sourcePath).toBeTruthy();
  });
});

describe('RuleValidator — the source (213 T016)', () => {
  it.each(['', '/', 'old-page', '/a/../b', '/a/./b', '/%E0%A4%A'])('refuses the source %j as invalid', async (source) => {
    const result = await validator().validate(rule({ source }));
    expect(codes(result.refusals)).toContain('URL_REDIRECT_SOURCE_INVALID');
  });

  it('refuses a source longer than 2 048 characters', async () => {
    const result = await validator().validate(rule({ source: `/${'a'.repeat(2048)}` }));
    expect(codes(result.refusals)).toContain('URL_REDIRECT_SOURCE_INVALID');
  });

  it('refuses a technical address and a reserved storefront area, naming the segment', async () => {
    for (const [source, segment] of [['/api/x', 'api'], ['/_next/static/a.js', '_next'], ['/cart', 'cart'], ['/Checkout/step', 'checkout']] as const) {
      const result = await validator().validate(rule({ source }));
      expect(result.refusals).toEqual([{ code: 'URL_REDIRECT_SOURCE_PROTECTED', details: { segment } }]);
    }
  });

  it('refuses the checkout on a fresh installation, whose reserved-segments setting is empty', async () => {
    const fresh = validator({ reserved: [] });
    const cases: Array<[Partial<UrlRedirectRuleInput>, string]> = [
      [{ source: '/checkout' }, 'checkout'],
      [{ source: '/Checkout' }, 'checkout'],
      [{ source: '/checkout/' }, 'checkout'],
      [{ source: '/pl/checkout' }, 'checkout'],
      [{ source: '/PL/Checkout/' }, 'checkout'],
      [{ source: '/pl/checkout', salesChannelId: null }, 'checkout'],
      [{ source: '/checkout', languageCode: 'pl-PL' }, 'checkout'],
      [{ source: '/checkout', matchType: 'prefix' }, 'checkout'],
      [{ source: '/checkout/*', matchType: 'pattern' }, 'checkout'],
      [{ source: '/pl/cart/**', matchType: 'pattern' }, 'cart'],
    ];
    for (const [input, segment] of cases) {
      const result = await fresh.validate(rule(input));
      expect(result.refusals, JSON.stringify(input)).toEqual([{ code: 'URL_REDIRECT_SOURCE_PROTECTED', details: { segment } }]);
    }
  });

  it('looks behind a language prefix only where the channel has that language', async () => {
    const result = await validator({ reserved: [] }).validate(rule({ salesChannelId: CHANNEL_B, source: '/pl/checkout' }));
    expect(result.refusals).toEqual([]);
  });

  it('refuses a source of the deployment\u2019s own reserved area behind a language prefix too', async () => {
    const result = await validator({ reserved: ['members'] }).validate(rule({ source: '/pl/members/area' }));
    expect(result.refusals).toEqual([{ code: 'URL_REDIRECT_SOURCE_PROTECTED', details: { segment: 'members' } }]);
  });

  it('keeps the built-in areas out of the not-found log whatever the setting holds', async () => {
    expect(await validator({ reserved: [] }).reservedStorefrontSegments()).toEqual([...PROTECTED_STOREFRONT_SEGMENTS]);
  });

  it('lets a rule name the entity-addressed segments p and c and the blog prefixes', async () => {
    for (const source of ['/p/old-drill', '/c/tools', '/blog/old-post', '/news/old-post']) {
      const result = await validator({ blogPrefix: 'news', reserved: ['cart', 'p', 'c', 'news', 'blog'] }).validate(rule({ source }));
      // `/blog/…` stays allowed only while it is a prefix; with `news` as the prefix it is reserved.
      if (source.startsWith('/blog/')) expect(codes(result.refusals)).toEqual(['URL_REDIRECT_SOURCE_PROTECTED']);
      else expect(result.refusals).toEqual([]);
    }
  });

  it('refuses a source another rule already holds, naming that rule', async () => {
    const hash = naturalKeyHash({ salesChannelId: CHANNEL_A, languageCode: null, matchType: 'exact', sourcePath: '/Old-Page', sourceQueryKey: '' });
    const result = await validator({ taken: new Map([[hash, 'other-rule']]) }).validate(rule({ source: '/Old-Page/' }));
    expect(result.refusals).toEqual([{ code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: 'other-rule' } }]);
    // The rule itself is not "another rule".
    const own = await validator({ taken: new Map([[hash, 'own']]) }).validate(rule(), { id: 'own' });
    expect(own.refusals).toEqual([]);
  });

  it.each([
    ['/*/x', 'no_leading_literal'],
    ['/a/**/b', 'double_star_not_last'],
    ['/a/*x*', 'two_wildcards_in_segment'],
    ['/a/*/*/*/*/*/*/*/*/*', 'too_many_wildcards'],
  ])('refuses the pattern %s', async (source, reason) => {
    const result = await validator().validate(rule({ matchType: 'pattern', source }));
    expect(result.refusals).toEqual([{ code: 'URL_REDIRECT_PATTERN_INVALID', details: { reason } }]);
  });

  it('normalises the source with its case kept, and computes the natural key hash on that (owner ruling OD-2)', async () => {
    const result = await validator().validate(rule({ source: '/Old-Page/', languageCode: 'pl-PL' }));
    expect(result.normalized).toMatchObject({
      sourcePath: '/Old-Page',
      sourcePathFolded: '/old-page',
      sourceDisplay: '/Old-Page/',
      sourceQuery: null,
      sourceQueryKey: '',
      naturalKeyHash: naturalKeyHash({ salesChannelId: CHANNEL_A, languageCode: 'pl-PL', matchType: 'exact', sourcePath: '/Old-Page', sourceQueryKey: '' }),
    });
    const match = await validator().validate(rule({ source: '/list?b=2&a=1', queryHandling: 'match' }));
    expect(match.normalized).toMatchObject({ sourcePath: '/list', sourceQuery: [['a', '1'], ['b', '2']], sourceQueryKey: 'a=1&b=2' });
  });
});

describe('RuleValidator — the target (213 T016)', () => {
  it.each([
    [{ kind: 'path', path: 'new-page' }, 'URL_REDIRECT_TARGET_INVALID'],
    [{ kind: 'path', path: '//evil.example/x' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'path', path: '/\\evil.example' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'url', url: 'http://a.example/x' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'url', url: 'https://evil.example/x' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'url', url: 'https://user@a.example/x' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'url', url: 'https://a.example:8443/x' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'url', url: 'https://10.0.0.1/x' }, 'URL_REDIRECT_TARGET_OFFSITE'],
    [{ kind: 'url', url: 'not a url' }, 'URL_REDIRECT_TARGET_INVALID'],
  ] as const)('refuses %j', async (target, code) => {
    const result = await validator().validate(rule({ target }));
    expect(codes(result.refusals)).toEqual([code]);
  });

  it('accepts a path, a channel storefront host, an allowed external host (IDNA-folded) and a capture within the pattern', async () => {
    for (const target of [
      { kind: 'path', path: '/new' },
      { kind: 'url', url: 'https://b.example/x' },
      { kind: 'url', url: 'https://PARTNER.example/x' },
    ] as const) {
      expect((await validator().validate(rule({ target }))).refusals).toEqual([]);
    }
    const idn = await validator({ allowedExternalHosts: '\u017C\u00F3\u0142w.example' }).validate(rule({ target: { kind: 'url', url: 'https://\u017C\u00F3\u0142w.example/a' } }));
    expect(idn.refusals).toEqual([]);
    expect(idn.normalized?.targetUrl).toBe('https://xn--w-uga1v8h.example/a');
    const capture = await validator().validate(rule({ matchType: 'pattern', source: '/shop/*/*.html', target: { kind: 'path', path: '/p/$2' } }));
    expect(capture.refusals).toEqual([]);
  });

  it.each(['/..//other.example/x', '/.//other.example', '/%2e%2e//other.example', '/a/..//other.example', '/a/%2E'])(
    'refuses the path target %s: a `.` or `..` segment, plain or percent-encoded',
    async (path) => {
      const result = await validator().validate(rule({ target: { kind: 'path', path } }));
      expect(result.refusals).toEqual([{ code: 'URL_REDIRECT_TARGET_INVALID', details: { reason: 'dot_segment' } }]);
    },
  );

  it('refuses an address whose path has a dot segment, and one whose path starts with //', async () => {
    const dotted = await validator().validate(rule({ target: { kind: 'url', url: 'https://b.example/..//other.example/x' } }));
    expect(dotted.refusals).toEqual([{ code: 'URL_REDIRECT_TARGET_INVALID', details: { reason: 'dot_segment' } }]);
    const doubled = await validator().validate(rule({ target: { kind: 'url', url: 'https://b.example//other.example/x' } }));
    expect(codes(doubled.refusals)).toEqual(['URL_REDIRECT_TARGET_OFFSITE']);
  });

  it('keeps a path target whose dots are not a whole segment, or sit in the query', async () => {
    for (const path of ['/a/.b', '/a/..b', '/a?next=/../x']) {
      expect((await validator().validate(rule({ target: { kind: 'path', path } }))).refusals, path).toEqual([]);
    }
  });

  it('refuses a capture the pattern does not produce, and a capture in the first segment', async () => {
    const beyond = await validator().validate(rule({ matchType: 'pattern', source: '/shop/*', target: { kind: 'path', path: '/p/$2' } }));
    expect(codes(beyond.refusals)).toEqual(['URL_REDIRECT_TARGET_INVALID']);
    const exact = await validator().validate(rule({ target: { kind: 'path', path: '/p/$1' } }));
    expect(codes(exact.refusals)).toEqual(['URL_REDIRECT_TARGET_INVALID']);
    const first = await validator().validate(rule({ matchType: 'pattern', source: '/shop/*', target: { kind: 'path', path: '/$1' } }));
    expect(codes(first.refusals)).toEqual(['URL_REDIRECT_TARGET_INVALID']);
  });

  it('refuses an entity of an unregistered type and an entity its source reports missing', async () => {
    const unknown = await validator().validate(rule({ target: { kind: 'entity', entityType: 'landing_page', entityId: PRODUCT } }));
    expect(unknown.refusals).toEqual([{ code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', details: { entityType: 'landing_page' } }]);
    const missing = await validator().validate(rule({ target: { kind: 'entity', entityType: 'product', entityId: GONE_PRODUCT } }));
    expect(codes(missing.refusals)).toEqual(['URL_REDIRECT_TARGET_ENTITY_NOT_FOUND']);
    const ok = await validator().validate(rule({ target: { kind: 'entity', entityType: 'product', entityId: PRODUCT } }));
    expect(ok.refusals).toEqual([]);
  });
});

describe('RuleValidator — language and limits (213 T016)', () => {
  it('refuses a language the channel does not serve; an all-channels rule may use any channel language', async () => {
    const result = await validator().validate(rule({ languageCode: 'de-DE' }));
    expect(result.refusals).toEqual([{ code: 'URL_REDIRECT_LANGUAGE_NOT_SERVED', details: { languageCode: 'de-DE' } }]);
    expect((await validator().validate(rule({ salesChannelId: null, languageCode: 'de-DE' }))).refusals).toEqual([]);
    expect(codes((await validator().validate(rule({ salesChannelId: null, languageCode: 'fr-FR' }))).refusals)).toEqual([
      'URL_REDIRECT_LANGUAGE_NOT_SERVED',
    ]);
  });

  it('refuses an unknown channel', async () => {
    const result = await validator().validate(rule({ salesChannelId: '21300000-0000-4000-8000-0000000000ff' }));
    expect(codes(result.refusals)).toEqual(['UNKNOWN_SALES_CHANNEL']);
  });

  it('refuses the 100 001st rule and the 1 001st prefix or pattern of a channel, counting all-channels rules', async () => {
    const full = await validator({ counts: { [CHANNEL_A]: { rules: 100_000, patterns: 0 } } }).validate(rule());
    expect(full.refusals).toEqual([{ code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'rules', max: 100_000 } }]);
    const patterns = await validator({ counts: { [CHANNEL_A]: { rules: 10, patterns: 1_000 } } }).validate(
      rule({ matchType: 'prefix', source: '/old-blog' }),
    );
    expect(patterns.refusals).toEqual([{ code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'patterns', max: 1_000 } }]);
    // An exact rule does not count against the pattern limit.
    expect((await validator({ counts: { [CHANNEL_A]: { rules: 10, patterns: 1_000 } } }).validate(rule())).refusals).toEqual([]);
    // An all-channels rule counts against every channel.
    const all = await validator({ counts: { [CHANNEL_B]: { rules: 100_000, patterns: 0 } } }).validate(rule({ salesChannelId: null }));
    expect(codes(all.refusals)).toEqual(['URL_REDIRECT_LIMIT_REACHED']);
    // An update that keeps its scope and match type does not add a rule.
    expect(
      (
        await validator({ counts: { [CHANNEL_A]: { rules: 100_000, patterns: 0 } } }).validate(rule(), {
          id: 'own',
          existing: { salesChannelId: CHANNEL_A, matchType: 'exact' },
        })
      ).refusals,
    ).toEqual([]);
  });

  it('checks the limits again when an update changes the match type or the scope (review item 5)', async () => {
    // exact → pattern on a channel at its pattern limit.
    const toPattern = await validator({ counts: { [CHANNEL_A]: { rules: 10, patterns: 1_000 } } }).validate(
      rule({ matchType: 'pattern', source: '/old/*', target: { kind: 'path', path: '/new/$1' } }),
      { id: 'own', existing: { salesChannelId: CHANNEL_A, matchType: 'exact' } },
    );
    expect(toPattern.refusals).toEqual([{ code: 'URL_REDIRECT_LIMIT_REACHED', details: { limit: 'patterns', max: 1_000 } }]);
    // prefix → pattern already counts as a pattern.
    const stillPattern = await validator({ counts: { [CHANNEL_A]: { rules: 10, patterns: 1_000 } } }).validate(
      rule({ matchType: 'pattern', source: '/old/*', target: { kind: 'path', path: '/new/$1' } }),
      { id: 'own', existing: { salesChannelId: CHANNEL_A, matchType: 'prefix' } },
    );
    expect(stillPattern.refusals).toEqual([]);
    // channel A → all channels, while channel B is full.
    const toAll = await validator({ counts: { [CHANNEL_B]: { rules: 100_000, patterns: 0 } } }).validate(rule({ salesChannelId: null }), {
      id: 'own',
      existing: { salesChannelId: CHANNEL_A, matchType: 'exact' },
    });
    expect(codes(toAll.refusals)).toEqual(['URL_REDIRECT_LIMIT_REACHED']);
  });
});

describe('RuleValidator — stored lengths and the stored target (review items 2 and 3)', () => {
  it('refuses a source whose normalised form outgrows its column', async () => {
    const long = await validator().validate(rule({ source: `/${'\u017C'.repeat(700)}` }));
    expect(long.refusals).toEqual([{ code: 'URL_REDIRECT_SOURCE_INVALID', details: { reason: 'too_long' } }]);
    expect(long.normalized).toBeNull();
  });

  it('refuses a query condition whose normalised key outgrows its column', async () => {
    const long = await validator().validate(rule({ source: `/a?x=${'\u017C'.repeat(300)}`, queryHandling: 'match' }));
    expect(long.refusals).toEqual([{ code: 'URL_REDIRECT_SOURCE_INVALID', details: { reason: 'too_long' } }]);
  });

  it('stores the target path as validated: trimmed', async () => {
    const result = await validator().validate(rule({ target: { kind: 'path', path: '  /new-page ' } }));
    expect(result.refusals).toEqual([]);
    expect(result.normalized?.targetPath).toBe('/new-page');
  });
});

describe('RuleValidator — live pages and warnings (213 T016)', () => {
  const live = { [`${CHANNEL_A}|en-US|/old-page`]: 'live' as const };

  it('refuses an "always" rule over a live address unless confirmed', async () => {
    const result = await validator({ classes: live }).validate(rule());
    expect(codes(result.refusals)).toEqual(['URL_REDIRECT_SHADOWS_LIVE_PAGE']);
    const confirmed = await validator({ classes: live }).validate(rule(), { confirmShadowing: true });
    expect(confirmed.refusals).toEqual([]);
  });

  it('warns SHADOWED_BY_LIVE_PAGE for an "if not found" rule over a live address', async () => {
    const result = await validator({ classes: live }).validate(rule({ applies: 'if_not_found' }));
    expect(result.refusals).toEqual([]);
    expect(codes(result.warnings)).toEqual(['SHADOWED_BY_LIVE_PAGE']);
  });

  it('warns LAZY_RULE_OVER_LIVE_PAGE for an entity target the source reports restricted over a live address', async () => {
    const result = await validator({ classes: live }).validate(
      rule({ target: { kind: 'entity', entityType: 'product', entityId: HIDDEN_PRODUCT } }),
    );
    expect(result.refusals).toEqual([]);
    expect(codes(result.warnings)).toEqual(['LAZY_RULE_OVER_LIVE_PAGE']);
  });

  it('warns OVERRIDES_ENTITY_REDIRECT for a source that is a former key an owner keeps', async () => {
    const result = await validator({ classes: { [`${CHANNEL_A}|en-US|/old-page`]: 'former' } }).validate(rule());
    expect(result.refusals).toEqual([]);
    expect(codes(result.warnings)).toEqual(['OVERRIDES_ENTITY_REDIRECT']);
  });

  it('finds one rule in the two spellings of an accented source (issue #3147)', async () => {
    const taken = new Map([
      [naturalKeyHash({ salesChannelId: CHANNEL_A, languageCode: null, matchType: 'exact', sourcePath: '/z%C5%BC%C3%B3%C5%82te', sourceQueryKey: '' }), 'stored'],
    ]);
    for (const source of ['/z\u017c\u00f3\u0142te', '/zz\u0307o\u0301\u0142te', '/zz%CC%87o%CC%81%C5%82te']) {
      const result = await validator({ taken }).validate(rule({ source }));
      expect(result.refusals, source).toEqual([{ code: 'URL_REDIRECT_SOURCE_TAKEN', details: { ruleId: 'stored' } }]);
    }
    // The operator's own text and the target stay as they were written.
    const kept = await validator().validate(rule({ source: '/cafe\u0301', target: { kind: 'path', path: '/nowe\u0301' } }));
    expect(kept.normalized).toMatchObject({ sourcePath: '/caf%C3%A9', sourceDisplay: '/cafe\u0301', targetPath: '/nowe\u0301' });
  });

  it('warns TARGET_UNAVAILABLE for an entity the channel does not offer', async () => {
    const result = await validator().validate(
      rule({ salesChannelId: CHANNEL_B, target: { kind: 'entity', entityType: 'product', entityId: GONE_PRODUCT.replace('f3', 'f4') } }),
    );
    expect(result.refusals).toEqual([]);
    expect(codes(result.warnings)).toEqual(['TARGET_UNAVAILABLE']);
  });
});

describe('RuleValidator.targetIsNoPage (issue #3131)', () => {
  const none = (path: string, options: FakeOptions = {}, overrides: Partial<UrlRedirectRuleInput> = {}) =>
    validator(options).targetIsNoPage(rule({ target: { kind: 'path', path }, ...overrides }));

  it('is true for an address no owner has a page at', async () => {
    expect(await none('/new-page')).toBe(true);
    expect(await none('/p/unknown')).toBe(true);
    expect(await none('/blog/unknown')).toBe(true);
  });

  it('is false for a live page, a former key, and a page on any channel an all-channels rule covers', async () => {
    expect(await none('/new-page', { classes: { [`${CHANNEL_A}|en-US|/new-page`]: 'live' } })).toBe(false);
    expect(await none('/new-page', { classes: { [`${CHANNEL_A}|en-US|/new-page`]: 'former' } })).toBe(false);
    expect(await none('/new-page', { classes: { [`${CHANNEL_B}|de-DE|/new-page`]: 'live' } }, { salesChannelId: null })).toBe(false);
    expect(await none('/new-page', { classes: { [`${CHANNEL_B}|de-DE|/new-page`]: 'live' } })).toBe(true);
  });

  it('is false for what the storefront serves itself, for the deployment\'s own areas, and where it cannot be said', async () => {
    for (const path of ['/', '/cart', '/catalog', '/search?q=x', '/returns/new', '/blog', '/pl/catalog', '/robots.txt']) expect(await none(path), path).toBe(false);
    expect(await none('/dealers/list', { reserved: ['dealers'] })).toBe(false);
    expect(await none('/p/$1', {}, { matchType: 'pattern', source: '/old/*' })).toBe(false);
  });
});

describe('RuleValidator — a lazy rule behind the language redirect (213 T153, ruling 2 on #2750)', () => {
  // Both channels prefix their default language; one is closed, so every rule on it is lazy.
  const PREFIXED_OPEN = '21300000-0000-4000-8000-0000000000d1';
  const PREFIXED_CLOSED = '21300000-0000-4000-8000-0000000000d2';
  const prefixed: RuleValidatorChannel[] = [
    ...CHANNELS,
    { id: PREFIXED_OPEN, active: true, anonymousAccess: true, defaultLanguage: 'en-US', prefixDefaultLanguage: true, languages: ['en-US', 'pl-PL'] },
    { id: PREFIXED_CLOSED, active: true, anonymousAccess: false, defaultLanguage: 'en-US', prefixDefaultLanguage: true, languages: ['en-US', 'pl-PL'] },
  ];
  const check = (overrides: Partial<UrlRedirectRuleInput>) => validator({ channels: prefixed }).validate(rule(overrides));
  const CODE = 'LAZY_RULE_BEHIND_LANGUAGE_REDIRECT';

  it('warns for a rule with no language and an unprefixed source that can only answer in the lazy tier, naming the prefixed source and the language', async () => {
    const result = await check({ salesChannelId: PREFIXED_CLOSED });
    expect(result.refusals).toEqual([]);
    expect(result.warnings).toEqual([
      { code: CODE, details: { salesChannelId: PREFIXED_CLOSED, prefixedSource: '/en/old-page', languageCode: 'en-US' } },
    ]);
    expect(result.normalized).not.toBeNull();
  });

  it('warns for a restricted entity target on an open channel: the compile puts that rule in the lazy tier too', async () => {
    const result = await check({ salesChannelId: PREFIXED_OPEN, target: { kind: 'entity', entityType: 'product', entityId: HIDDEN_PRODUCT } });
    expect(result.refusals).toEqual([]);
    expect(result.warnings).toEqual([
      { code: CODE, details: { salesChannelId: PREFIXED_OPEN, prefixedSource: '/en/old-page', languageCode: 'en-US' } },
    ]);
  });

  it('warns for a prefix rule too, keeping the case of the source', async () => {
    const result = await check({ salesChannelId: PREFIXED_CLOSED, matchType: 'prefix', source: '/Old-Shop' });
    expect(result.warnings).toEqual([
      { code: CODE, details: { salesChannelId: PREFIXED_CLOSED, prefixedSource: '/en/Old-Shop', languageCode: 'en-US' } },
    ]);
  });

  it('names the channel an all-channels rule is lazy on', async () => {
    const result = await check({ salesChannelId: null });
    expect(result.warnings.filter((w) => w.code === CODE)).toEqual([
      { code: CODE, details: { salesChannelId: PREFIXED_CLOSED, prefixedSource: '/en/old-page', languageCode: 'en-US' } },
    ]);
  });

  it('does not warn for a rule with a language', async () => {
    expect(codes((await check({ salesChannelId: PREFIXED_CLOSED, languageCode: 'en-US' })).warnings)).not.toContain(CODE);
  });

  it('does not warn for a source that carries a language prefix', async () => {
    expect(codes((await check({ salesChannelId: PREFIXED_CLOSED, source: '/en/old-page' })).warnings)).not.toContain(CODE);
    expect(codes((await check({ salesChannelId: PREFIXED_CLOSED, source: '/pl/old-page' })).warnings)).not.toContain(CODE);
  });

  it('does not warn on a channel whose default language has no prefix', async () => {
    expect(codes((await check({ salesChannelId: CLOSED })).warnings)).not.toContain(CODE);
  });

  it('does not warn for a rule that can answer in the public tier', async () => {
    expect(codes((await check({ salesChannelId: PREFIXED_OPEN })).warnings)).not.toContain(CODE);
    expect(
      codes((await check({ salesChannelId: PREFIXED_OPEN, target: { kind: 'entity', entityType: 'product', entityId: PRODUCT } })).warnings),
    ).not.toContain(CODE);
  });
});

describe('RuleValidator — a language rule whose target repeats a language prefix (issue #3263)', () => {
  const PREFIXED = '21300000-0000-4000-8000-0000000000d1';
  const UNPREFIXED = '21300000-0000-4000-8000-0000000000d3';
  const channel = { active: true, anonymousAccess: true, defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'] };
  const channels: RuleValidatorChannel[] = [
    { ...channel, id: UNPREFIXED, prefixDefaultLanguage: false },
    { ...channel, id: PREFIXED, prefixDefaultLanguage: true },
  ];
  const CODE = 'TARGET_REPEATS_LANGUAGE_PREFIX';
  const warned = async (path: string, overrides: Partial<UrlRedirectRuleInput> = {}) => {
    const result = await validator({ channels }).validate(
      rule({ salesChannelId: PREFIXED, languageCode: 'en-US', target: { kind: 'path', path }, ...overrides }),
    );
    expect(result.refusals).toEqual([]);
    return result.warnings.filter((w) => w.code === CODE).map((w) => w.details);
  };

  it.each([
    ['/en/c/tools', '/c/tools'],
    ['/EN/c/tools', '/c/tools'],
    ['/en', '/'],
    ['/en?a=1', '/?a=1'],
    ['/en/c/tools?a=/x#y', '/c/tools?a=/x#y'],
    // Another language's prefix: the rule would send to /en/pl/c/tools.
    ['/pl/c/tools', '/c/tools'],
  ])('warns for %s and names %s', async (path, targetPath) => {
    expect(await warned(path)).toEqual([{ salesChannelId: PREFIXED, targetPath, languageCode: 'en-US' }]);
  });

  it.each(['/c/tools', '/', '/english/tools', '/c/en'])('does not warn for %s', async (path) => {
    expect(await warned(path)).toEqual([]);
  });

  it('does not warn without a language: the address is sent as written', async () => {
    expect(await warned('/en/c/tools', { languageCode: null })).toEqual([]);
  });

  it('does not warn where the rule\'s language has no prefix, so nothing is added', async () => {
    expect(await warned('/en/c/tools', { salesChannelId: UNPREFIXED, languageCode: 'pl-PL' })).toEqual([]);
  });

  it('names the channel of an all-channels rule that adds the prefix', async () => {
    expect(await warned('/pl/c/tools', { salesChannelId: null, languageCode: 'pl-PL' })).toEqual([
      { salesChannelId: PREFIXED, targetPath: '/c/tools', languageCode: 'pl-PL' },
    ]);
  });
});

describe('RuleValidator — case variants per channel (owner ruling OD-2, ruling Q4)', () => {
  const variantOnA = [{ id: 'lower', sourcePath: '/foo', salesChannelId: CHANNEL_A, sourcePathFolded: '/foo' }];

  it('lets /Foo and /foo coexist on a case-sensitive channel', async () => {
    const result = await validator({ caseSensitive: [CHANNEL_A], variants: variantOnA }).validate(rule({ source: '/Foo' }));
    expect(result.refusals).toEqual([]);
  });

  it('refuses /Foo beside /foo on a case-insensitive channel, naming the rule and the channel', async () => {
    const result = await validator({ variants: variantOnA }).validate(rule({ source: '/Foo' }));
    expect(result.refusals).toEqual([
      { code: 'URL_REDIRECT_SOURCE_CASE_VARIANT', details: { ruleId: 'lower', sourcePath: '/foo', salesChannelIds: [CHANNEL_A] } },
    ]);
    // A disabled rule is not in force, so it collides with nothing yet; enabling it is checked.
    expect((await validator({ variants: variantOnA }).validate(rule({ source: '/Foo', enabled: false }))).refusals).toEqual([]);
    // Editing a rule is not a variant of itself.
    expect((await validator({ variants: variantOnA }).validate(rule({ source: '/FOO' }), { id: 'lower' })).refusals).toEqual([]);
  });

  it('checks an all-channels rule on each case-insensitive channel it covers', async () => {
    const variants = [{ id: 'all-lower', sourcePath: '/foo', salesChannelId: null, sourcePathFolded: '/foo' }];
    const mixed = await validator({ caseSensitive: [CHANNEL_A, CHANNEL_B], variants }).validate(rule({ salesChannelId: null, source: '/Foo' }));
    expect(mixed.refusals).toEqual([
      { code: 'URL_REDIRECT_SOURCE_CASE_VARIANT', details: { ruleId: 'all-lower', sourcePath: '/foo', salesChannelIds: [CLOSED] } },
    ]);
    const sensitive = await validator({ caseSensitive: [CHANNEL_A, CHANNEL_B, CLOSED], variants }).validate(
      rule({ salesChannelId: null, source: '/Foo' }),
    );
    expect(sensitive.refusals).toEqual([]);
  });
});

describe('RuleValidator — case sensitivity under the rules\' lock (review of #2726, finding 3)', () => {
  const variantOnA = [{ id: 'lower', sourcePath: '/foo', salesChannelId: CHANNEL_A, sourcePathFolded: '/foo' }];
  const key = {
    salesChannelId: CHANNEL_A,
    languageCode: null,
    matchType: 'exact' as const,
    sourcePath: '/Foo',
    sourcePathFolded: '/foo',
    sourceQueryKey: '',
  };

  it('reads `case_sensitive` on the write transaction it is handed, past the cache', async () => {
    const caseReads: Array<{ channelId: string | null; em: unknown }> = [];
    const tx = { marker: 'rule write transaction' };
    const issue = await validator({ variants: variantOnA, caseReads }).caseVariantIssue(key, null, undefined, [], tx as never);
    expect(issue?.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
    expect(caseReads).toEqual([{ channelId: CHANNEL_A, em: tx }]);
  });

  it('reads through the cache when it is handed none', async () => {
    const caseReads: Array<{ channelId: string | null; em: unknown }> = [];
    await validator({ variants: variantOnA, caseReads }).caseVariantIssue(key, null);
    expect(caseReads).toEqual([{ channelId: CHANNEL_A, em: undefined }]);
    caseReads.length = 0;
    await validator({ caseReads }).caseSensitivity([CHANNEL_A, CHANNEL_B], { marker: 'tx' } as never);
    expect(caseReads.map((read) => read.em)).toEqual([{ marker: 'tx' }, { marker: 'tx' }]);
  });
});
