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
  urlRedirectNotFoundEntrySchema,
  urlRedirectNotFoundListResponseSchema,
  urlRedirectNotFoundQuerySchema,
  urlRedirectTelemetryBodySchema,
  URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP,
  URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW,
  URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW,
  URL_REDIRECT_NOT_FOUND_PATH_MAX,
  URL_REDIRECT_NOT_FOUND_PER_CHANNEL,
  URL_REDIRECT_TELEMETRY_BODY_LIMIT,
  URL_REDIRECT_TELEMETRY_COUNT_MAX,
  URL_REDIRECT_TELEMETRY_HITS_MAX,
  URL_REDIRECT_TELEMETRY_STORED_MAX,
  URL_REDIRECT_TELEMETRY_NOT_FOUND_MAX,
  URL_REDIRECT_TELEMETRY_WINDOW_MS,
  URL_REDIRECT_UNDO_CONFLICT_REASONS,
  urlRedirectBulkResponseSchema,
  urlRedirectOperationListQuerySchema,
  urlRedirectOperationListResponseSchema,
  urlRedirectOperationSchema,
  urlRedirectOperationUndoResponseSchema,
  urlRedirectUndoConflictSchema,
  type UrlAddressSource,
  type UrlRedirectUndoConflict,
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
  it('takes a target without a target_type, which the import then reads from the target (issue #3129)', () => {
    expect(urlRedirectCsvRowSchema.parse({ source: '/old', target: '/new' }).target_type).toBeUndefined();
    const typeOnly = urlRedirectCsvRowSchema.safeParse({ source: '/old', target_type: 'path' });
    expect(typeOnly.error?.issues.map((issue) => issue.path)).toEqual([['target']]);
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
  // T089a: which ids an event may have moved — absent, the whole type; `[]`, none.
  it('accepts a source with or without changedIds, and refuses changedIds that are not a method', () => {
    const narrowing: UrlAddressSource = { ...base, changedIds: (_event, _payload) => [] };
    expect(parseUrlAddressSource(narrowing)).toBe(narrowing);
    expect(narrowing.changedIds?.('cms.page.updated.v1', {})).toEqual([]);
    const whole: UrlAddressSource = { ...base, changedIds: () => '*' };
    expect(whole.changedIds?.('cms.page.updated.v1', {})).toBe('*');
    // Issue #2966 — every entity on one channel.
    const channel: UrlAddressSource = { ...base, changedIds: () => ({ channelId: 'c-1' }) };
    expect(channel.changedIds?.('cms.page.updated.v1', {})).toEqual({ channelId: 'c-1' });
    expect(() => parseUrlAddressSource({ ...base, changedIds: ['a'] } as unknown as UrlAddressSource)).toThrow(/changedIds/);
  });

  it('accepts a source with or without mayChangeCompiled, and refuses one that is not a method (T144)', () => {
    expect(parseUrlAddressSource(base).mayChangeCompiled).toBeUndefined();
    const narrowing: UrlAddressSource = { ...base, mayChangeCompiled: () => false };
    expect(parseUrlAddressSource(narrowing)).toBe(narrowing);
    expect(() => parseUrlAddressSource({ ...base, mayChangeCompiled: false } as unknown as UrlAddressSource)).toThrow(/mayChangeCompiled/);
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
    // OD-1: the undo of a bulk delete (`contracts/admin-api.md` §2a).
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_OPERATION_NOT_FOUND');
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_OPERATION_ALREADY_UNDONE');
    expect(URL_REDIRECT_ERROR_CODES).toHaveLength(23);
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

describe('telemetry and the not-found log (213 T093 – T097, storefront-map.md §5, admin-api.md §3)', () => {
  const AT = '2026-12-19T10:00:00.000Z';

  it('states the bounds of the telemetry route and the log (ruling OQ-4, review 5)', () => {
    expect(URL_REDIRECT_TELEMETRY_BODY_LIMIT).toBe(64 * 1024);
    expect(URL_REDIRECT_TELEMETRY_HITS_MAX).toBe(2_000);
    expect(URL_REDIRECT_TELEMETRY_NOT_FOUND_MAX).toBe(1_000);
    expect(URL_REDIRECT_TELEMETRY_WINDOW_MS).toBe(5 * 60_000);
    expect(URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW).toBe(2_000);
    expect(URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP).toBe(200);
    expect(URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW).toBe(500);
    expect(URL_REDIRECT_NOT_FOUND_PER_CHANNEL).toBe(20_000);
    expect(URL_REDIRECT_NOT_FOUND_PATH_MAX).toBe(512);
    expect(URL_REDIRECT_TELEMETRY_COUNT_MAX).toBe(1_000_000);
    expect(URL_REDIRECT_TELEMETRY_STORED_MAX).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('takes a count, and a dropped count, of at most 1 000 000 per entry (213 T094)', () => {
    const hit = { ruleId: 'r', count: URL_REDIRECT_TELEMETRY_COUNT_MAX, lastAt: AT };
    const path = { path: '/x', count: URL_REDIRECT_TELEMETRY_COUNT_MAX, firstAt: AT, lastAt: AT };
    expect(urlRedirectTelemetryBodySchema.safeParse({ hits: [hit], notFound: [path], dropped: URL_REDIRECT_TELEMETRY_COUNT_MAX }).success).toBe(true);
    expect(urlRedirectTelemetryBodySchema.safeParse({ hits: [{ ...hit, count: URL_REDIRECT_TELEMETRY_COUNT_MAX + 1 }] }).success).toBe(false);
    expect(urlRedirectTelemetryBodySchema.safeParse({ notFound: [{ ...path, count: URL_REDIRECT_TELEMETRY_COUNT_MAX + 1 }] }).success).toBe(false);
    expect(urlRedirectTelemetryBodySchema.safeParse({ dropped: URL_REDIRECT_TELEMETRY_COUNT_MAX + 1 }).success).toBe(false);
  });

  it('accepts a flush of rule hits and not-found paths, either part alone', () => {
    const body = {
      hits: [{ ruleId: '00000000-0000-4000-8000-0000000000a1', count: 3, lastAt: AT }],
      notFound: [{ path: '/old-x', count: 40, firstAt: AT, lastAt: AT }],
      dropped: 2,
    };
    expect(urlRedirectTelemetryBodySchema.parse(body)).toEqual(body);
    expect(urlRedirectTelemetryBodySchema.parse({ hits: body.hits })).toEqual({ hits: body.hits, notFound: [] });
    expect(urlRedirectTelemetryBodySchema.parse({ notFound: body.notFound })).toEqual({ hits: [], notFound: body.notFound });
  });

  it('refuses a flush past its bounds, a count below one and anything it does not name', () => {
    const hit = { ruleId: 'r', count: 1, lastAt: AT };
    const path = { path: '/x', count: 1, firstAt: AT, lastAt: AT };
    expect(urlRedirectTelemetryBodySchema.safeParse({ hits: Array.from({ length: 2_001 }, () => hit) }).success).toBe(false);
    expect(urlRedirectTelemetryBodySchema.safeParse({ notFound: Array.from({ length: 1_001 }, () => path) }).success).toBe(false);
    expect(urlRedirectTelemetryBodySchema.safeParse({ hits: [{ ...hit, count: 0 }] }).success).toBe(false);
    expect(urlRedirectTelemetryBodySchema.safeParse({ notFound: [{ ...path, lastAt: 'yesterday' }] }).success).toBe(false);
    // No visitor data travels: a field the contract does not name is refused.
    expect(urlRedirectTelemetryBodySchema.safeParse({ notFound: [{ ...path, referrer: 'https://a.test' }] }).success).toBe(false);
    expect(urlRedirectTelemetryBodySchema.safeParse({ hits: [], ip: '192.0.2.1' }).success).toBe(false);
  });

  it('lists a channel\'s not-found paths, most requested first by default', () => {
    expect(urlRedirectNotFoundQuerySchema.parse({ channelId: CHANNEL })).toEqual({ channelId: CHANNEL, includeDismissed: false, sort: 'hits', limit: 50 });
    expect(urlRedirectNotFoundQuerySchema.parse({ channelId: CHANNEL, includeDismissed: 'true', sort: 'lastSeenAt', q: 'old', limit: '200' })).toMatchObject({
      includeDismissed: true,
      sort: 'lastSeenAt',
      q: 'old',
      limit: 200,
    });
    expect(urlRedirectNotFoundQuerySchema.safeParse({}).success).toBe(false);
    expect(urlRedirectNotFoundQuerySchema.safeParse({ channelId: 'all' }).success).toBe(false);
    expect(urlRedirectNotFoundQuerySchema.safeParse({ channelId: CHANNEL, sort: 'path' }).success).toBe(false);
  });

  it('answers an entry with its path, counts and markers, and the paths dropped in the last day', () => {
    const entry = {
      id: '00000000-0000-4000-8000-0000000000e1',
      salesChannelId: CHANNEL,
      path: '/old-x',
      truncated: false,
      hits: 40,
      firstSeenAt: AT,
      lastSeenAt: AT,
      dismissedAt: null,
      resolvedRuleId: null,
    };
    expect(urlRedirectNotFoundEntrySchema.parse(entry)).toEqual(entry);
    expect(urlRedirectNotFoundEntrySchema.safeParse({ ...entry, userAgent: 'x' }).success).toBe(false);
    const page = { data: [entry], nextCursor: null, droppedLastDay: 12 };
    expect(urlRedirectNotFoundListResponseSchema.parse(page)).toEqual(page);
  });
});

describe('bulk deletions and their undo (213 T115, owner ruling OD-1, admin-api.md §2a)', () => {
  const OPERATION = '00000000-0000-4000-8000-0000000115a1';
  const RULE = '00000000-0000-4000-8000-0000000115b1';
  const OTHER = '00000000-0000-4000-8000-0000000115b2';
  const ADMIN = '00000000-0000-4000-8000-0000000115c1';
  const AT = '2026-12-20T10:00:00.000Z';

  const conflicts: UrlRedirectUndoConflict[] = [
    { ruleId: RULE, sourceDisplay: '/Old', reason: 'source_taken', details: { ruleId: OTHER } },
    { ruleId: RULE, sourceDisplay: '/Old', reason: 'changed_since_operation' },
    { ruleId: RULE, sourceDisplay: '/Old', reason: 'loop', details: { ruleIds: [RULE, OTHER] } },
    { ruleId: RULE, sourceDisplay: '/Old', reason: 'chain', details: { chain: [OTHER, RULE] } },
    { ruleId: RULE, sourceDisplay: '/Old', reason: 'no_longer_valid', details: { code: 'URL_REDIRECT_TARGET_OFFSITE' } },
  ];

  const operation = {
    id: OPERATION,
    kind: 'bulk_delete',
    ruleCount: 300,
    requestedByAdminUserId: ADMIN,
    requestedByName: 'Ada Lovelace',
    undoStatus: 'partially_reverted',
    undoneAt: AT,
    lastConflicts: [conflicts[0]],
    expiresAt: '2027-06-18T10:00:00.000Z',
    createdAt: AT,
  };

  it('names the five conflict reasons, each with its own details', () => {
    expect([...URL_REDIRECT_UNDO_CONFLICT_REASONS]).toEqual(['source_taken', 'changed_since_operation', 'loop', 'chain', 'no_longer_valid']);
    for (const conflict of conflicts) expect(urlRedirectUndoConflictSchema.parse(conflict)).toEqual(conflict);
  });

  it('refuses an unknown reason, and details that do not belong to the reason', () => {
    expect(urlRedirectUndoConflictSchema.safeParse({ ruleId: RULE, sourceDisplay: '/Old', reason: 'shadowed' }).success).toBe(false);
    expect(urlRedirectUndoConflictSchema.safeParse({ ruleId: RULE, sourceDisplay: '/Old', reason: 'source_taken', details: { code: 'X' } }).success).toBe(false);
    expect(urlRedirectUndoConflictSchema.safeParse({ ruleId: RULE, sourceDisplay: '/Old', reason: 'loop', details: { ruleIds: ['not-a-uuid'] } }).success).toBe(false);
    expect(urlRedirectUndoConflictSchema.safeParse({ ruleId: RULE, sourceDisplay: '/Old', reason: 'no_longer_valid' }).success).toBe(false);
    // Never a target label: a restricted administrator reads the source only.
    expect(urlRedirectUndoConflictSchema.safeParse({ ...conflicts[1], targetLabel: 'Hidden product' }).success).toBe(false);
  });

  it('answers an operation row without its revert state, and refuses an unknown kind', () => {
    expect(urlRedirectOperationSchema.parse(operation)).toEqual(operation);
    expect(urlRedirectOperationSchema.parse({ ...operation, requestedByAdminUserId: null, undoStatus: 'none', undoneAt: null, lastConflicts: null })).toMatchObject({
      undoStatus: 'none',
    });
    expect(urlRedirectOperationSchema.safeParse({ ...operation, revertState: [] }).success).toBe(false);
    expect(urlRedirectOperationSchema.safeParse({ ...operation, revert_state: [] }).success).toBe(false);
    expect(urlRedirectOperationSchema.safeParse({ ...operation, kind: 'bulk_disable' }).success).toBe(false);
    expect(urlRedirectOperationSchema.safeParse({ ...operation, undoStatus: 'undone' }).success).toBe(false);
  });

  it('the operation answers requestedByName as a string or null, and the key is required', () => {
    // 213 T160: the administrator's name beside the id, null when it cannot be read.
    expect(urlRedirectOperationSchema.parse(operation).requestedByName).toBe('Ada Lovelace');
    expect(urlRedirectOperationSchema.parse({ ...operation, requestedByName: null }).requestedByName).toBeNull();
    expect(urlRedirectOperationSchema.parse({ ...operation, requestedByAdminUserId: null, requestedByName: null })).toMatchObject({ requestedByName: null });
    const { requestedByName: _omitted, ...withoutName } = operation;
    expect(urlRedirectOperationSchema.safeParse(withoutName).success).toBe(false);
    expect(urlRedirectOperationSchema.safeParse({ ...operation, requestedByName: 42 }).success).toBe(false);
  });

  it('pages the list newest first: 50 by default, at most 200, behind a cursor', () => {
    expect(urlRedirectOperationListQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(urlRedirectOperationListQuerySchema.parse({ limit: '200', cursor: 'abc' })).toEqual({ limit: 200, cursor: 'abc' });
    expect(urlRedirectOperationListQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(urlRedirectOperationListQuerySchema.safeParse({ kind: 'bulk_delete' }).success).toBe(false);
    const page = { data: [operation], nextCursor: null };
    expect(urlRedirectOperationListResponseSchema.parse(page)).toEqual(page);
  });

  it('answers an undo with the status over the whole operation, the rules restored now and the rest as conflicts', () => {
    const answer = { operationId: OPERATION, undoStatus: 'partially_reverted', restored: 299, conflicts: [conflicts[0]] };
    expect(urlRedirectOperationUndoResponseSchema.parse(answer)).toEqual(answer);
    expect(urlRedirectOperationUndoResponseSchema.safeParse({ ...answer, restored: -1 }).success).toBe(false);
  });

  it('answers a bulk action with the operation it recorded, null when it recorded none', () => {
    expect(urlRedirectBulkResponseSchema.parse({ affected: 20, operationId: OPERATION })).toEqual({ affected: 20, operationId: OPERATION });
    expect(urlRedirectBulkResponseSchema.parse({ affected: 0, operationId: null })).toEqual({ affected: 0, operationId: null });
    expect(urlRedirectBulkResponseSchema.safeParse({ affected: 3 }).success).toBe(false);
  });
});
