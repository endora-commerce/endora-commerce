import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSource from './seo-page-directives.ts?raw';
import {
  SEO_CANONICAL_OVERRIDE_MAX_LENGTH,
  SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
  SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS,
  SEO_PAGE_ROBOTS_TOKENS,
  formatSeoCanonicalOverride,
  parseSeoCanonicalOverride,
  seoCanonicalInactiveReasonSchema,
  seoDirectiveStatusSchema,
  seoPageDirectivesChangedEventSchema,
  seoPageRobotsTokenSchema,
  storefrontPageDirectivesResponseSchema,
  storefrontPageDirectivesSchema,
  type SeoCanonicalOverride,
} from './seo-page-directives.js';

/** `specs/220-page-robots-canonical/` T003 — `contracts/directives-api.md` §1, §2, §4, §5. */

const PRODUCT_ID = '3f9c2a54-6c1e-4b8a-9d0f-1a2b3c4d5e6f';
const CATEGORY_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const CMS_PAGE_ID = 'c0ffee00-1234-4abc-8def-0123456789ab';
const CHANNEL_ID = '00000000-0000-4000-8000-0000000000c1';

describe('robots tokens', () => {
  it('are the four Default robots spellings, in order', () => {
    expect(SEO_PAGE_ROBOTS_TOKENS).toEqual(['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW']);
  });

  it.each(['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW'])('accept %s', (token) => {
    expect(seoPageRobotsTokenSchema.safeParse(token).success).toBe(true);
  });

  it.each(['noindex, follow', 'NOINDEX,FOLLOW', 'NOINDEX', 'NONE', ''])('refuse %j', (token) => {
    expect(seoPageRobotsTokenSchema.safeParse(token).success).toBe(false);
  });
});

describe('parseSeoCanonicalOverride — accepted cells', () => {
  it('reads self', () => {
    expect(parseSeoCanonicalOverride('self')).toEqual({ ok: true, value: { kind: 'self' } });
  });

  it.each([
    [`product:${PRODUCT_ID}`, 'product', PRODUCT_ID],
    [`category:${CATEGORY_ID}`, 'category', CATEGORY_ID],
    [`cms_page:${CMS_PAGE_ID}`, 'cms_page', CMS_PAGE_ID],
  ] as const)('reads the identity form %s', (cell, entityType, entityId) => {
    expect(parseSeoCanonicalOverride(cell)).toEqual({ ok: true, value: { kind: 'entity', entityType, entityId } });
  });

  it('reads an identity id in capitals as the lower-case id', () => {
    expect(parseSeoCanonicalOverride('product:3F9C2A54-6C1E-4B8A-9D0F-1A2B3C4D5E6F')).toEqual({
      ok: true,
      value: { kind: 'entity', entityType: 'product', entityId: '3f9c2a54-6c1e-4b8a-9d0f-1a2b3c4d5e6f' },
    });
  });

  it('keeps a language-prefixed path as written', () => {
    expect(parseSeoCanonicalOverride('/en/c/drills')).toEqual({ ok: true, value: { kind: 'path', path: '/en/c/drills' } });
  });

  it('keeps an unprefixed path as written', () => {
    expect(parseSeoCanonicalOverride('/c/Wiertarki')).toEqual({ ok: true, value: { kind: 'path', path: '/c/Wiertarki' } });
  });

  it('keeps a percent-encoded path as written', () => {
    expect(parseSeoCanonicalOverride('/pl/c/wiertarki%20udarowe')).toEqual({
      ok: true,
      value: { kind: 'path', path: '/pl/c/wiertarki%20udarowe' },
    });
  });

  it('reads the home address', () => {
    expect(parseSeoCanonicalOverride('/')).toEqual({ ok: true, value: { kind: 'path', path: '/' } });
    expect(parseSeoCanonicalOverride('/en')).toEqual({ ok: true, value: { kind: 'path', path: '/en' } });
  });

  it('reads a path of exactly 2 048 characters', () => {
    const path = `/${'a'.repeat(2047)}`;
    expect(path).toHaveLength(2048);
    expect(parseSeoCanonicalOverride(path)).toEqual({ ok: true, value: { kind: 'path', path } });
  });
});

describe('parseSeoCanonicalOverride — refusals', () => {
  it.each([
    ['https://x/y', 'malformed'],
    ['http://x', 'malformed'],
    ['', 'malformed'],
    [' /c/drills', 'malformed'],
    ['Self', 'malformed'],
    ['c/drills', 'malformed'],
    [`blog_post:${PRODUCT_ID}`, 'malformed'],
    ['product:not-a-uuid', 'malformed'],
    [`product:${PRODUCT_ID} `, 'malformed'],
    ['//x', 'unsafe_path'],
    ['/\\x', 'unsafe_path'],
    ['/a/../b', 'unsafe_path'],
    ['/%2e%2e/x', 'unsafe_path'],
    ['/a/%2E/b', 'unsafe_path'],
    ['/a\u0000b', 'unsafe_path'],
    ['/a\nb', 'unsafe_path'],
    ['/a%zzb', 'unsafe_path'],
    ['/c/drills?q', 'has_query'],
    ['/c/drills?page=2', 'has_query'],
    ['/c/drills#f', 'has_query'],
    ['/api/x', 'protected_path'],
    ['/sitemap.xml', 'protected_path'],
    ['/API/x', 'protected_path'],
    ['/_next/static/x.js', 'protected_path'],
  ] as const)('refuses %j as %s', (cell, problem) => {
    expect(parseSeoCanonicalOverride(cell)).toEqual({ ok: false, problem });
  });

  it('refuses a path of 2 049 characters as too_long', () => {
    const path = `/${'a'.repeat(2048)}`;
    expect(path).toHaveLength(2049);
    expect(SEO_CANONICAL_OVERRIDE_MAX_LENGTH).toBe(2048);
    expect(parseSeoCanonicalOverride(path)).toEqual({ ok: false, problem: 'too_long' });
  });
});

describe('formatSeoCanonicalOverride', () => {
  it.each([
    [{ kind: 'self' }, 'self'],
    [{ kind: 'entity', entityType: 'product', entityId: PRODUCT_ID }, `product:${PRODUCT_ID}`],
    [{ kind: 'entity', entityType: 'category', entityId: CATEGORY_ID }, `category:${CATEGORY_ID}`],
    [{ kind: 'entity', entityType: 'cms_page', entityId: CMS_PAGE_ID }, `cms_page:${CMS_PAGE_ID}`],
    [{ kind: 'path', path: '/en/c/drills' }, '/en/c/drills'],
  ] as const satisfies readonly (readonly [SeoCanonicalOverride, string])[])('writes %j as %s', (value, cell) => {
    expect(formatSeoCanonicalOverride(value)).toBe(cell);
  });

  it.each(['self', `product:${PRODUCT_ID}`, `category:${CATEGORY_ID}`, `cms_page:${CMS_PAGE_ID}`, '/en/c/drills', '/c/drills', '/'])(
    'round-trips %s',
    (cell) => {
      const parsed = parseSeoCanonicalOverride(cell);
      if (!parsed.ok) throw new Error(`refused ${cell}: ${parsed.problem}`);
      expect(formatSeoCanonicalOverride(parsed.value)).toBe(cell);
    },
  );
});

describe('seoCanonicalInactiveReasonSchema', () => {
  it('holds the seven reasons of page-head-resolution.md §4', () => {
    expect(seoCanonicalInactiveReasonSchema.options).toEqual([
      'target_missing',
      'target_unavailable',
      'target_self',
      'target_noindex',
      'target_canonicalised',
      'target_redirected',
      'target_language',
    ]);
  });

  it.each([
    ['SeoCanonicalInactiveReason', 'show the override as not active, without a reason.'],
    ['SeoCanonicalProblem', 'show the cell as refused, without a reason.'],
  ])('%s is a closed set marked extensible from its first release (D-302)', (name, reading) => {
    const source = rawSource as string;
    const alias = source.indexOf(`export type ${name} =`);
    expect(alias).toBeGreaterThan(0);
    const doc = source.slice(source.lastIndexOf('/**', alias), alias);
    expect(doc.endsWith('*/\n')).toBe(true);
    expect(doc).toContain(`@extensible unknown values: ${reading}`);
  });
});

describe('seoDirectiveStatusSchema', () => {
  const base = { channelId: CHANNEL_ID, languageCode: 'pl', excluded: false, isHome: false };

  it('reads no override', () => {
    expect(seoDirectiveStatusSchema.safeParse({ ...base, canonical: { state: 'none' } }).success).toBe(true);
  });

  it('reads an active identity target', () => {
    const status = {
      ...base,
      excluded: true,
      canonical: { state: 'active', path: '/pl/c/wiertarki', verified: true, target: { entityType: 'category', entityId: CATEGORY_ID } },
    };
    expect(seoDirectiveStatusSchema.parse(status)).toEqual(status);
  });

  it('reads an active unverified path with no target', () => {
    const status = { ...base, excluded: true, canonical: { state: 'active', path: '/pl/promocje', verified: false, target: null } };
    expect(seoDirectiveStatusSchema.parse(status)).toEqual(status);
  });

  it('reads an inactive override with its target and reason', () => {
    const status = {
      ...base,
      canonical: { state: 'inactive', reason: 'target_noindex', target: { entityType: 'product', entityId: PRODUCT_ID } },
    };
    expect(seoDirectiveStatusSchema.parse(status)).toEqual(status);
  });

  it('reads an inactive path with no target', () => {
    const status = { ...base, canonical: { state: 'inactive', reason: 'target_language', target: null } };
    expect(seoDirectiveStatusSchema.parse(status)).toEqual(status);
  });

  it('reads the CMS page chosen as home', () => {
    expect(seoDirectiveStatusSchema.safeParse({ ...base, isHome: true, canonical: { state: 'none' } }).success).toBe(true);
  });

  it('refuses a target of an entity type that has no directives', () => {
    const status = {
      ...base,
      canonical: { state: 'active', path: '/blog/x', verified: true, target: { entityType: 'blog_post', entityId: PRODUCT_ID } },
    };
    expect(seoDirectiveStatusSchema.safeParse(status).success).toBe(false);
  });

  it('refuses an active override without its target member', () => {
    const status = { ...base, canonical: { state: 'active', path: '/pl/c/wiertarki', verified: true } };
    expect(seoDirectiveStatusSchema.safeParse(status).success).toBe(false);
  });

  it('refuses an inactive override without a reason', () => {
    const status = { ...base, canonical: { state: 'inactive', target: null } };
    expect(seoDirectiveStatusSchema.safeParse(status).success).toBe(false);
  });
});

describe('storefrontPageDirectivesSchema', () => {
  const answer = {
    entityType: 'category',
    entityId: CATEGORY_ID,
    language: 'pl',
    defaultLanguage: 'en',
    robots: { index: false, follow: true },
    canonicalPath: null,
    excludedLanguages: ['pl'],
  };

  it('reads an answer', () => {
    expect(storefrontPageDirectivesSchema.parse(answer)).toEqual(answer);
  });

  it('reads an answer with no directive', () => {
    const none = { ...answer, robots: null, canonicalPath: null, excludedLanguages: [] };
    expect(storefrontPageDirectivesSchema.parse(none)).toEqual(none);
  });

  it('reads the response envelope', () => {
    expect(storefrontPageDirectivesResponseSchema.parse({ data: answer })).toEqual({ data: answer });
  });

  it('refuses an answer without its excluded languages', () => {
    const { excludedLanguages: _omitted, ...rest } = answer;
    expect(storefrontPageDirectivesSchema.safeParse(rest).success).toBe(false);
  });
});

describe('the directives change event', () => {
  const event = {
    eventId: 'evt-1',
    occurredAt: '2026-12-22T10:00:00.000Z',
    targets: [
      { entityType: 'product', entityId: PRODUCT_ID },
      { entityType: 'category', entityId: CATEGORY_ID },
    ],
    salesChannelIds: null,
  };

  it('is named seo.page_directives.changed', () => {
    expect(SEO_PAGE_DIRECTIVES_CHANGED_EVENT).toBe('seo.page_directives.changed');
  });

  it('reads a payload for every channel', () => {
    expect(seoPageDirectivesChangedEventSchema.parse(event)).toEqual(event);
  });

  it('reads a payload for named channels', () => {
    const named = { ...event, salesChannelIds: [CHANNEL_ID] };
    expect(seoPageDirectivesChangedEventSchema.parse(named)).toEqual(named);
  });

  it('carries 1 to 1 000 targets', () => {
    expect(SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS).toBe(1000);
    expect(seoPageDirectivesChangedEventSchema.safeParse({ ...event, targets: [] }).success).toBe(false);
    const many = Array.from({ length: 1001 }, () => ({ entityType: 'product', entityId: PRODUCT_ID }));
    expect(seoPageDirectivesChangedEventSchema.safeParse({ ...event, targets: many }).success).toBe(false);
  });

  it('refuses an unknown member', () => {
    expect(seoPageDirectivesChangedEventSchema.safeParse({ ...event, extra: true }).success).toBe(false);
  });

  it('requires salesChannelIds, null for every channel', () => {
    const { salesChannelIds: _omitted, ...rest } = event;
    expect(seoPageDirectivesChangedEventSchema.safeParse(rest).success).toBe(false);
  });
});

/**
 * `specs/220-page-robots-canonical/` T004b — the members PR-1 adds to existing contract files: the
 * barrel lines for PR-0's two files, the refusal code and its details, the upsert request members.
 */
describe('T004b — the existing contract files', () => {
  it('reach both files through the package barrel', async () => {
    const barrel = await import('./index.js');
    expect(barrel.parseSeoCanonicalOverride).toBe(parseSeoCanonicalOverride);
    expect(barrel.resolvePageHead).toBeTypeOf('function');
    expect(barrel.SEO_PAGE_DIRECTIVES_CHANGED_EVENT).toBe(SEO_PAGE_DIRECTIVES_CHANGED_EVENT);
  });

  it('declare SEO_CANONICAL_INVALID', async () => {
    const { ERROR_CODES } = await import('./errors.js');
    expect(ERROR_CODES.SEO_CANONICAL_INVALID).toBe('SEO_CANONICAL_INVALID');
  });

  it('name the refusal reason in the details: a cell problem, target_self or target_missing', async () => {
    const { seoCanonicalInvalidDetailsSchema } = await import('./seo-page-directives.js');
    for (const reason of ['malformed', 'unsafe_path', 'has_query', 'protected_path', 'too_long', 'target_self', 'target_missing']) {
      expect(seoCanonicalInvalidDetailsSchema.safeParse({ reason }).success, reason).toBe(true);
    }
    expect(seoCanonicalInvalidDetailsSchema.safeParse({ reason: 'target_noindex' }).success).toBe(false);
    expect(seoCanonicalInvalidDetailsSchema.safeParse({}).success).toBe(false);
  });

  it('let the category / CMS page upsert carry a robots directive and a canonical cell, null = inherit', async () => {
    const { upsertSeoMetaOverrideRequestSchema } = await import('./seo.js');
    expect(upsertSeoMetaOverrideRequestSchema.parse({ locale: 'pl-PL', robots: 'NOINDEX, FOLLOW', canonical: '/pl/c/x' })).toMatchObject({
      robots: 'NOINDEX, FOLLOW',
      canonical: '/pl/c/x',
    });
    expect(upsertSeoMetaOverrideRequestSchema.parse({ robots: null, canonical: null })).toEqual({ robots: null, canonical: null });
    expect(upsertSeoMetaOverrideRequestSchema.parse({})).toEqual({});
    expect(upsertSeoMetaOverrideRequestSchema.safeParse({ robots: 'noindex' }).success).toBe(false);
    // The cell is parsed by the route, so a refusal names its problem (`422 SEO_CANONICAL_INVALID`)
    // rather than failing the body schema: an over-long or malformed cell passes here.
    expect(upsertSeoMetaOverrideRequestSchema.safeParse({ canonical: `/${'a'.repeat(SEO_CANONICAL_OVERRIDE_MAX_LENGTH)}` }).success).toBe(true);
    expect(upsertSeoMetaOverrideRequestSchema.safeParse({ canonical: 'https://x/y' }).success).toBe(true);
  });
});
