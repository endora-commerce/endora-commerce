import { describe, expect, it } from 'vitest';
import {
  URL_REDIRECT_ERROR_CODES,
  URL_REDIRECT_LISTED_ORIGINS,
  URL_REDIRECT_ORIGINS,
  URL_REDIRECTS_MAP_COMPILED_EVENT,
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  compiledRedirectMapSchema,
  lazyRedirectSetSchema,
  parseUrlAddressSource,
  urlRedirectCsvRowSchema,
  urlRedirectEntityTypeSchema,
  urlRedirectHealthSchema,
  urlRedirectListQuerySchema,
  urlRedirectRuleSchema,
  urlRedirectTargetEntityTypeListResponseSchema,
  urlRedirectMapCompiledEventSchema,
  urlRedirectResolveAnswerSchema,
  urlRedirectResolveRequestSchema,
  urlRedirectRuleInputSchema,
  urlRedirectRulesChangedEventSchema,
  type UrlAddressSource,
} from './url-redirects.js';
import { matcherVectors } from './url-redirect-matcher.vectors.js';

const MATCHER_VECTORS = matcherVectors();

/** `specs/213-url-redirects/` T009 — the schemas of `contracts/admin-api.md`, `storefront-map.md`, `events-and-ports.md`. */

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const ENTITY = '00000000-0000-4000-8000-0000000000e1';

function input(overrides: Record<string, unknown> = {}) {
  return {
    salesChannelId: CHANNEL,
    languageCode: null,
    matchType: 'exact',
    source: '/old',
    queryHandling: 'ignore',
    applies: 'always',
    target: { kind: 'path', path: '/new' },
    enabled: true,
    ...overrides,
  };
}

describe('urlRedirectRuleInputSchema', () => {
  it('accepts a rule and defaults the status to 301 (FR-004)', () => {
    const parsed = urlRedirectRuleInputSchema.parse(input());
    expect(parsed.statusCode).toBe(301);
    expect(parsed.note ?? null).toBeNull();
  });

  it('accepts every target kind and an all-channels rule', () => {
    expect(urlRedirectRuleInputSchema.safeParse(input({ salesChannelId: null })).success).toBe(true);
    expect(urlRedirectRuleInputSchema.safeParse(input({ target: { kind: 'url', url: 'https://shop.example/x' } })).success).toBe(true);
    expect(
      urlRedirectRuleInputSchema.safeParse(input({ target: { kind: 'entity', entityType: 'landing_page', entityId: ENTITY } })).success,
    ).toBe(true);
    expect(urlRedirectRuleInputSchema.safeParse(input({ statusCode: 410, target: { kind: 'none' } })).success).toBe(true);
  });

  it('refuses what is wrong by its shape alone (admin-api.md §5)', () => {
    const refused = [
      input({ source: '' }),
      input({ source: `/${'a'.repeat(2048)}` }),
      input({ statusCode: 410 }),
      input({ statusCode: 301, target: { kind: 'none' } }),
      input({ statusCode: 303 }),
      input({ matchType: 'regex' }),
      input({ target: { kind: 'path', path: '/new', keepRemainder: true } }),
      input({ queryHandling: 'match', matchType: 'prefix' }),
      input({ note: 'x'.repeat(501) }),
      input({ salesChannelId: 'not-a-uuid' }),
      input({ target: { kind: 'entity', entityType: 'Product', entityId: ENTITY } }),
    ];
    for (const body of refused) expect(urlRedirectRuleInputSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
  });

  it('accepts keepRemainder on a prefix rule', () => {
    const parsed = urlRedirectRuleInputSchema.safeParse(
      input({ matchType: 'prefix', target: { kind: 'path', path: '/blog', keepRemainder: true } }),
    );
    expect(parsed.success).toBe(true);
  });
});

describe('urlRedirectEntityTypeSchema — an open, validated string, never an enum', () => {
  it.each(['product', 'category', 'cms_page', 'blog_post', 'blog_category', 'landing_page', 'x1'])('accepts %s', (type) => {
    expect(urlRedirectEntityTypeSchema.safeParse(type).success).toBe(true);
  });
  it.each(['', 'a', 'Product', '1abc', 'with-dash', 'a'.repeat(33)])('refuses %s', (type) => {
    expect(urlRedirectEntityTypeSchema.safeParse(type).success).toBe(false);
  });
});

describe('urlRedirectCsvRowSchema (contracts/csv-format.md)', () => {
  it('fills the defaults', () => {
    expect(urlRedirectCsvRowSchema.parse({ source: '/old', target_type: 'path', target: '/new' })).toMatchObject({
      action: 'upsert',
      channel: '',
      language: '',
      match: 'exact',
      query: 'ignore',
      applies: 'always',
      status: '301',
      keep_remainder: 'false',
      enabled: 'true',
      note: '',
    });
  });
  it('requires a target unless the status is 410', () => {
    expect(urlRedirectCsvRowSchema.safeParse({ source: '/old' }).success).toBe(false);
    expect(urlRedirectCsvRowSchema.safeParse({ source: '/old', status: '410' }).success).toBe(true);
  });
  it('refuses an unknown column', () => {
    expect(urlRedirectCsvRowSchema.safeParse({ source: '/old', status: '410', colour: 'blue' }).success).toBe(false);
  });
});

describe('compiledRedirectMapSchema (ruling OQ-6 as amended)', () => {
  it('parses every public vector map', () => {
    for (const vector of MATCHER_VECTORS) {
      expect(compiledRedirectMapSchema.safeParse(vector.map).success, vector.name).toBe(true);
    }
  });
  it('refuses a map carrying entityTargets — the lazy set never reaches the public payload', () => {
    const lazy = MATCHER_VECTORS.find((v) => v.lazy?.entityTargets !== undefined)?.lazy;
    expect(lazy).toBeDefined();
    expect(compiledRedirectMapSchema.safeParse(lazy).success).toBe(false);
    expect(lazyRedirectSetSchema.safeParse(lazy).success).toBe(true);
  });
  it('refuses an unknown format version', () => {
    expect(compiledRedirectMapSchema.safeParse({ ...MATCHER_VECTORS[0]!.map, formatVersion: 2 }).success).toBe(false);
  });
});

describe('the lazy resolve endpoint (storefront-map.md §7.2)', () => {
  it('bounds the request', () => {
    expect(urlRedirectResolveRequestSchema.safeParse({ path: '/a', search: '', language: null }).success).toBe(true);
    expect(
      urlRedirectResolveRequestSchema.safeParse({ path: '/a', search: '?x', language: { code: 'en', logicalPath: '/a', prefix: '/en' } }).success,
    ).toBe(true);
    expect(urlRedirectResolveRequestSchema.safeParse({ path: `/${'a'.repeat(2048)}`, search: '', language: null }).success).toBe(false);
    expect(urlRedirectResolveRequestSchema.safeParse({ path: '/a', search: `?${'a'.repeat(1024)}`, language: null }).success).toBe(false);
    expect(
      urlRedirectResolveRequestSchema.safeParse({ path: '/a', search: '', language: { code: 'en', logicalPath: `/${'a'.repeat(4096)}`, prefix: '' } })
        .success,
    ).toBe(false);
  });
  it('answers redirect, gone or none — nothing else', () => {
    expect(urlRedirectResolveAnswerSchema.safeParse({ kind: 'redirect', status: 308, location: '/x' }).success).toBe(true);
    expect(urlRedirectResolveAnswerSchema.safeParse({ kind: 'gone' }).success).toBe(true);
    expect(urlRedirectResolveAnswerSchema.safeParse({ kind: 'none' }).success).toBe(true);
    expect(urlRedirectResolveAnswerSchema.safeParse({ kind: 'none', reason: 'hidden' }).success).toBe(false);
    expect(urlRedirectResolveAnswerSchema.safeParse({ kind: 'entity' }).success).toBe(false);
  });
});

describe('events (events-and-ports.md §1)', () => {
  const envelope = { eventId: '6f1e2a34-0000-4000-8000-000000000001', occurredAt: '2026-12-17T10:00:00.000Z' };
  it('names the two events', () => {
    expect(URL_REDIRECTS_RULES_CHANGED_EVENT).toBe('url_redirects.rules.changed.v1');
    expect(URL_REDIRECTS_MAP_COMPILED_EVENT).toBe('url_redirects.map.compiled.v1');
  });
  it('rules.changed carries channel ids or null', () => {
    expect(urlRedirectRulesChangedEventSchema.safeParse({ ...envelope, salesChannelIds: [CHANNEL] }).success).toBe(true);
    expect(urlRedirectRulesChangedEventSchema.safeParse({ ...envelope, salesChannelIds: null }).success).toBe(true);
    expect(urlRedirectRulesChangedEventSchema.safeParse({ ...envelope }).success).toBe(false);
  });
  it('map.compiled carries the channel and no revision', () => {
    expect(urlRedirectMapCompiledEventSchema.safeParse({ ...envelope, salesChannelId: CHANNEL }).success).toBe(true);
    expect(urlRedirectMapCompiledEventSchema.safeParse({ ...envelope, salesChannelId: CHANNEL, revision: 3 }).success).toBe(false);
  });
});

describe('UrlAddressSource (research R-19)', () => {
  const base: UrlAddressSource = {
    entityType: 'cms_page',
    changeEvents: ['cms.page.updated.v1'],
    tracksMoves: false,
    compileAddresses: async () => new Map(),
    visibleAddress: async () => null,
    classifyPaths: async () => new Map(),
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async () => new Set(),
    formerAddresses: async () => ({ items: [], next: null }),
  };
  it('accepts a source that does not track moves', () => {
    expect(parseUrlAddressSource(base)).toBe(base);
  });
  it('refuses a source tracking moves without both tracking methods', () => {
    expect(() => parseUrlAddressSource({ ...base, tracksMoves: true })).toThrow(/addressesOf/);
    expect(() => parseUrlAddressSource({ ...base, tracksMoves: true, addressesOf: async () => [] })).toThrow(/listAddresses/);
    const tracking = { ...base, tracksMoves: true, addressesOf: async () => [], listAddresses: async () => ({ items: [], next: null }) };
    expect(parseUrlAddressSource(tracking)).toBe(tracking);
  });
  it('refuses an entity type that is not a lower-case identifier', () => {
    expect(() => parseUrlAddressSource({ ...base, entityType: 'CmsPage' })).toThrow();
  });
  // T159: the names are optional — a source without them leaves `targetLabel` absent.
  it('accepts a source with or without labels, and refuses labels that are not a method', () => {
    const named = { ...base, labels: async () => new Map<string, string>() };
    expect(parseUrlAddressSource(named)).toBe(named);
    expect(() => parseUrlAddressSource({ ...base, labels: 'names' } as unknown as UrlAddressSource)).toThrow(/labels/);
  });
});

describe('error codes', () => {
  // Each code joins with the phase that raises it: `check:error-translations` refuses a declared
  // code nothing raises. The tester's two joined with Phase 11 (T105).
  it('lists the rule codes of admin-api.md §5', () => {
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED');
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_RULE_NOT_FOUND');
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_IMPORT_NOT_REVERTIBLE');
    // T082 ruling: a writer that cannot take `url_redirects:rules` within its lock timeout.
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_BULK_CHANGE_IN_PROGRESS');
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_TEST_HOST_NOT_ALLOWED');
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_TEST_LIMIT_REACHED');
    expect(URL_REDIRECT_ERROR_CODES).toHaveLength(21);
  });
});

describe('read-only former keys in the rule list (213 T155, admin-api.md §1)', () => {
  const row = (origin: string, health = 'kept_by_owner') => ({
    id: ENTITY,
    salesChannelId: CHANNEL,
    languageCode: 'en',
    matchType: 'exact',
    source: '/p/old',
    sourceDisplay: '/p/old',
    queryHandling: 'ignore',
    applies: 'if_not_found',
    statusCode: 308,
    target: { kind: 'entity', entityType: 'product', entityId: ENTITY },
    enabled: true,
    note: null,
    origin,
    tier: 'none',
    importId: null,
    hitCount: 0,
    lastHitAt: null,
    version: 1,
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
    health,
  });

  it('keeps the stored origins as they are and lists product and blog besides them', () => {
    expect(URL_REDIRECT_ORIGINS).toEqual(['manual', 'import', 'automatic', 'not_found_log']);
    expect(URL_REDIRECT_LISTED_ORIGINS).toEqual([...URL_REDIRECT_ORIGINS, 'product', 'blog']);
  });

  it('answers a former key as a rule row with origin product or blog and health kept_by_owner', () => {
    for (const origin of ['product', 'blog']) expect(urlRedirectRuleSchema.safeParse(row(origin)).success).toBe(true);
    expect(urlRedirectRuleSchema.safeParse(row('catalog')).success).toBe(false);
    expect(urlRedirectHealthSchema.parse('kept_by_owner')).toBe('kept_by_owner');
    expect(urlRedirectListQuerySchema.parse({ origin: 'blog', health: 'kept_by_owner' })).toMatchObject({ origin: 'blog', health: 'kept_by_owner' });
  });
});

describe('the entity target types (213 T157, admin-api.md §1)', () => {
  it('answers each registered type by its open, validated name', () => {
    const answer = { data: [{ entityType: 'blog_post' }, { entityType: 'landing_page' }] };
    expect(urlRedirectTargetEntityTypeListResponseSchema.parse(answer)).toEqual(answer);
    expect(urlRedirectTargetEntityTypeListResponseSchema.safeParse({ data: [{ entityType: 'Blog Post' }] }).success).toBe(false);
    expect(urlRedirectTargetEntityTypeListResponseSchema.safeParse({ data: [{ entityType: 'cms_page', extra: 1 }] }).success).toBe(false);
  });
});
