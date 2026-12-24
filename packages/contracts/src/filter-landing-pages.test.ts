import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Vite's `?raw` suffix: this package type-checks with no Node or DOM types,
// so the source is read through the test runner rather than `node:fs`.
import rawSignatureSource from './filter-landing-page-signature.ts?raw';
import {
  adminFilterLandingPageListQuerySchema,
  adminFilterLandingPageSchema,
  canonicalLandingFilters,
  composeLandingRedirect,
  createFilterLandingPageRequestSchema,
  FILTER_LANDING_PAGE_ERROR_CODES,
  FILTER_LANDING_PAGE_LANGUAGES_MAX,
  FILTER_LANDING_PAGES_CHANGED_EVENT,
  filterableLandingAttributesResponseSchema,
  filterLandingPagesChangedEventSchema,
  filterLandingPageRedirectConfirmationDetailsSchema,
  filterLandingPageValidateRequestSchema,
  filterLandingPageValidateResponseSchema,
  isLandingSlug,
  normalizeLandingSlug,
  storefrontCategoryLandingIndexSchema,
  storefrontLandingResolutionSchema,
  updateFilterLandingPageRequestSchema,
  LandingFilterSyntaxError,
  landingFilterSignature,
  parseLandingFilters,
  requestLandingSignature,
  type LandingRedirectPart,
  filterLandingPageCsvRowSchema,
} from './filter-landing-pages.js';
import * as signatureSubpath from './filter-landing-page-signature.js';
import { AdminZoneNameSchema, type AdminZoneProps } from './admin-contributions.js';
import {
  LANDING_PARSE_EQUIVALENCE_VECTORS,
  LANDING_PARSE_ERROR_VECTORS,
  LANDING_REDIRECT_COMPOSITION_VECTORS,
  LANDING_REQUEST_VECTORS,
  LANDING_SIGNATURE_VECTORS,
  type LandingRedirectPartVector,
} from './filter-landing-pages.vectors.js';

/**
 * `specs/218-filter-landing-pages/` T003 — the filter landing page signature
 * (`contracts/storefront-api.md` §1, §3; research R-2, R-3; ruling OQ-4).
 *
 * The vectors are shared with the backend and the storefront tests; this file proves the pure
 * helpers against them, decoding a request's query once the way `URLSearchParams` does.
 */

/**
 * Decodes a query component exactly once, as `URLSearchParams` does: `+` is a space, then one
 * percent-decoding. (`URLSearchParams` itself is not in this package's type-check program, which
 * carries no DOM or Node types.)
 */
function decodeOnce(component: string): string {
  return decodeURIComponent(component.replace(/\+/g, ' '));
}

/** A category request's `filter[attr.<key>]` values, decoded once, as the storefront collects them. */
function collectRequest(query: string): { attributeFilters: Record<string, string[]>; hasPriceBound: boolean } {
  const attributeFilters: Record<string, string[]> = {};
  let hasPriceBound = false;
  for (const pair of query.split('&')) {
    if (pair === '') continue;
    const at = pair.indexOf('=');
    const name = decodeOnce(at === -1 ? pair : pair.slice(0, at));
    const value = at === -1 ? '' : decodeOnce(pair.slice(at + 1));
    if (name === 'minPrice' || name === 'maxPrice') hasPriceBound = true;
    const match = /^filter\[attr\.(.+)\]$/.exec(name);
    if (match) (attributeFilters[match[1]!] ??= []).push(value);
  }
  return { attributeFilters, hasPriceBound };
}

describe('canonicalLandingFilters and landingFilterSignature', () => {
  it.each(LANDING_SIGNATURE_VECTORS.map((vector) => [vector.name, vector] as const))('%s', (_name, vector) => {
    expect(canonicalLandingFilters(vector.filters)).toEqual(vector.canonical);
    expect(landingFilterSignature(vector.filters)).toBe(vector.signature);
  });

  it('is insensitive to the order of keys and values', () => {
    const a = [
      { attributeKey: 'brand', values: ['makita', 'bosch'] },
      { attributeKey: 'voltage', values: ['18v'] },
    ];
    const b = [
      { attributeKey: 'voltage', values: ['18v'] },
      { attributeKey: 'brand', values: ['bosch', 'makita'] },
    ];
    expect(landingFilterSignature(a)).toBe(landingFilterSignature(b));
  });

  it('does not change its input', () => {
    const input = [{ attributeKey: 'brand', values: ['makita', 'bosch'] }];
    canonicalLandingFilters(input);
    expect(input).toEqual([{ attributeKey: 'brand', values: ['makita', 'bosch'] }]);
  });
});

describe('parseLandingFilters', () => {
  it.each(LANDING_SIGNATURE_VECTORS.map((vector) => [vector.name, vector] as const))('reads back %s', (_name, vector) => {
    expect(parseLandingFilters(vector.signature)).toEqual(vector.canonical);
    expect(landingFilterSignature(parseLandingFilters(vector.signature))).toBe(vector.signature);
  });

  it.each(LANDING_PARSE_EQUIVALENCE_VECTORS.map((vector) => [vector.text, vector.signature] as const))(
    'reads %s as the canonical %s',
    (text, signature) => {
      expect(landingFilterSignature(parseLandingFilters(text))).toBe(signature);
    },
  );

  it.each(LANDING_PARSE_ERROR_VECTORS.map((text) => [JSON.stringify(text), text] as const))('refuses %s', (_label, text) => {
    expect(() => parseLandingFilters(text)).toThrow(LandingFilterSyntaxError);
  });
});

describe('requestLandingSignature', () => {
  it.each(LANDING_REQUEST_VECTORS.map((vector) => [vector.name, vector] as const))('%s', (_name, vector) => {
    expect(requestLandingSignature(collectRequest(vector.query))).toBe(vector.signature);
  });

  it('does not match a page stored in lower case from an upper-case request (research R-3)', () => {
    const stored = landingFilterSignature([{ attributeKey: 'brand', values: ['bosch'] }]);
    expect(requestLandingSignature(collectRequest('filter[attr.brand]=BOSCH'))).not.toBe(stored);
    expect(requestLandingSignature(collectRequest('filter[attr.brand]=%62osch'))).toBe(stored);
    expect(requestLandingSignature(collectRequest('filter[attr.brand]=%2562osch'))).not.toBe(stored);
  });

  it('answers null for an empty input', () => {
    expect(requestLandingSignature({ attributeFilters: {}, hasPriceBound: false })).toBeNull();
  });
});

describe('composeLandingRedirect (214 × resolve, research R-2 step 4)', () => {
  const part = (vector: LandingRedirectPartVector): LandingRedirectPart =>
    vector === 'none' ? { redirect: false } : { redirect: true, permanent: vector === 'permanent' };

  it.each(LANDING_REDIRECT_COMPOSITION_VECTORS.map((v) => [v.category, v.resolve, v.answer] as const))(
    '214 %s + resolve %s ⇒ %s',
    (category, resolve, answer) => {
      expect(composeLandingRedirect(part(category), part(resolve))).toBe(answer);
    },
  );
});

describe('the signature helpers are on a Zod-free subpath', () => {
  const code = (rawSignatureSource as string).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('exports the same functions as the package entry', () => {
    expect(signatureSubpath.landingFilterSignature).toBe(landingFilterSignature);
    expect(signatureSubpath.requestLandingSignature).toBe(requestLandingSignature);
    expect(signatureSubpath.parseLandingFilters).toBe(parseLandingFilters);
    expect(signatureSubpath.canonicalLandingFilters).toBe(canonicalLandingFilters);
    expect(signatureSubpath.composeLandingRedirect).toBe(composeLandingRedirect);
  });

  it('imports nothing', () => {
    expect(code).toContain('export function landingFilterSignature');
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\bimport\(/);
    expect(code).not.toMatch(/['"]zod['"]/);
  });
});

// ---------------------------------------------------------------------------
// T005 — the schemas (`contracts/admin-api.md` §1 – §2, `storefront-api.md` §2 – §3,
// `sources-and-events.md` §1)
// ---------------------------------------------------------------------------

const CHANNEL = '11111111-1111-4111-8111-111111111111';
const CATEGORY = '22222222-2222-4222-8222-222222222222';
const PAGE = '33333333-3333-4333-8333-333333333333';

const version = (overrides: Record<string, unknown> = {}) => ({
  languageCode: 'pl-PL',
  slug: 'wiertarki-bosch',
  title: 'Wiertarki Bosch',
  metaDescription: null,
  heading: 'Wiertarki Bosch',
  introContent: null,
  footerContent: null,
  ...overrides,
});

const create = (overrides: Record<string, unknown> = {}) => ({
  salesChannelId: CHANNEL,
  categoryId: CATEGORY,
  code: 'drills-bosch',
  filters: [{ attributeKey: 'brand', values: ['bosch'] }],
  languages: [version()],
  ...overrides,
});

describe('createFilterLandingPageRequestSchema', () => {
  it('accepts a page and fills the defaults', () => {
    const parsed = createFilterLandingPageRequestSchema.parse(create());
    expect(parsed).toMatchObject({ isActive: true, position: 0, acceptedRedirectWarnings: [] });
    expect(parsed.languages[0]).toMatchObject({ introContent: null, footerContent: null });
  });

  it('defaults absent documents and meta description to null', () => {
    const parsed = createFilterLandingPageRequestSchema.parse(
      create({ languages: [{ languageCode: 'pl-PL', slug: 'a', title: 'A', heading: 'A' }] }),
    );
    expect(parsed.languages[0]).toMatchObject({ metaDescription: null, introContent: null, footerContent: null });
  });

  it.each([
    ['one value', [{ attributeKey: 'brand', values: ['a'] }], true],
    ['eight values over four attributes', [
      { attributeKey: 'a', values: ['1', '2'] },
      { attributeKey: 'b', values: ['1', '2'] },
      { attributeKey: 'c', values: ['1', '2'] },
      { attributeKey: 'd', values: ['1', '2'] },
    ], true],
    ['no filter', [], false],
    ['an attribute with no value', [{ attributeKey: 'brand', values: [] }], false],
    ['nine values', [{ attributeKey: 'a', values: ['1', '2', '3', '4', '5'] }, { attributeKey: 'b', values: ['1', '2', '3', '4'] }], false],
    ['five attributes', ['a', 'b', 'c', 'd', 'e'].map((attributeKey) => ({ attributeKey, values: ['1'] })), false],
    ['an empty value', [{ attributeKey: 'brand', values: [''] }], false],
    ['an empty key', [{ attributeKey: '', values: ['a'] }], false],
  ])('filters: %s', (_name, filters, ok) => {
    expect(createFilterLandingPageRequestSchema.safeParse(create({ filters })).success).toBe(ok);
  });

  it.each([
    ['drills-bosch', true],
    ['a', true],
    ['0_x', true],
    ['a'.repeat(64), true],
    ['a'.repeat(65), false],
    ['Drills', false],
    ['-drills', false],
    ['_drills', false],
    ['wiertarki bosch', false],
    ['', false],
  ])('code %j ⇒ %s', (code, ok) => {
    expect(createFilterLandingPageRequestSchema.safeParse(create({ code })).success).toBe(ok);
  });

  it.each([
    ['slug', 'a'.repeat(160), true],
    ['slug', 'a'.repeat(161), false],
    ['slug', '', false],
    ['title', 'a'.repeat(160), true],
    ['title', 'a'.repeat(161), false],
    ['title', '', false],
    ['heading', 'a'.repeat(255), true],
    ['heading', 'a'.repeat(256), false],
    ['heading', '', false],
    ['metaDescription', 'a'.repeat(400), true],
    ['metaDescription', 'a'.repeat(401), false],
  ])('%s of length %#', (field, value, ok) => {
    expect(createFilterLandingPageRequestSchema.safeParse(create({ languages: [version({ [field]: value })] })).success).toBe(ok);
  });

  it('needs at least one version and refuses two of one language, whatever its case', () => {
    expect(createFilterLandingPageRequestSchema.safeParse(create({ languages: [] })).success).toBe(false);
    const twice = create({ languages: [version(), version({ languageCode: 'PL-pl', slug: 'b' })] });
    expect(createFilterLandingPageRequestSchema.safeParse(twice).success).toBe(false);
  });

  it('bounds position and refuses a non-uuid channel or category', () => {
    expect(createFilterLandingPageRequestSchema.safeParse(create({ position: -1 })).success).toBe(false);
    expect(createFilterLandingPageRequestSchema.safeParse(create({ position: 100_001 })).success).toBe(false);
    expect(createFilterLandingPageRequestSchema.safeParse(create({ salesChannelId: 'web' })).success).toBe(false);
    expect(createFilterLandingPageRequestSchema.safeParse(create({ categoryId: 'drills' })).success).toBe(false);
  });
});

describe('updateFilterLandingPageRequestSchema', () => {
  const update = (overrides: Record<string, unknown> = {}) => {
    const { salesChannelId: _channel, categoryId: _category, ...rest } = create();
    return { ...rest, expectedVersion: 1, ...overrides };
  };

  it('takes no channel or category: both are fixed once created', () => {
    const parsed = updateFilterLandingPageRequestSchema.parse({ ...update(), salesChannelId: CHANNEL, categoryId: CATEGORY });
    expect(parsed).not.toHaveProperty('salesChannelId');
    expect(parsed).not.toHaveProperty('categoryId');
  });

  it('requires expectedVersion of at least 1', () => {
    expect(updateFilterLandingPageRequestSchema.safeParse(update()).success).toBe(true);
    expect(updateFilterLandingPageRequestSchema.safeParse(update({ expectedVersion: 0 })).success).toBe(false);
    const { expectedVersion: _v, ...without } = update();
    expect(updateFilterLandingPageRequestSchema.safeParse(without).success).toBe(false);
  });
});

describe('the slug grammar (FR-004, ruling OQ-1)', () => {
  it('normalises to NFC lower case', () => {
    expect(normalizeLandingSlug('Wiertarki-BOSCH')).toBe('wiertarki-bosch');
    expect(normalizeLandingSlug('Z\u0307')).toBe('\u017C');
  });

  it.each([
    ['wiertarki-bosch', true],
    ['a1-b2', true],
    ['a'.repeat(160), true],
    ['a'.repeat(161), false],
    ['wiertarki--bosch', false],
    ['-wiertarki', false],
    ['wiertarki-', false],
    ['wiertarki_bosch', false],
    ['żarówki', false],
    ['Wiertarki', false],
    ['', false],
  ])('%j ⇒ %s', (slug, ok) => {
    expect(isLandingSlug(slug)).toBe(ok);
  });
});

describe('the validate shapes', () => {
  it('takes the create shape and an optional id', () => {
    expect(filterLandingPageValidateRequestSchema.safeParse(create()).success).toBe(true);
    expect(filterLandingPageValidateRequestSchema.safeParse({ ...create(), id: PAGE }).success).toBe(true);
    expect(filterLandingPageValidateRequestSchema.safeParse({ ...create(), id: 'x' }).success).toBe(false);
  });

  it('answers paths, refusals, the three warnings and approximate counts', () => {
    const answer = {
      data: {
        paths: [{ languageCode: 'pl-PL', path: '/c/wiertarki/wiertarki-bosch' }],
        refusals: [{ code: 'FILTER_LANDING_PAGE_SLUG_TAKEN', field: 'languages.0.slug', details: { holderId: PAGE } }],
        warnings: [
          { code: 'LANDING_ADDRESS_SHADOWS_REDIRECT', languageCode: 'pl-PL', ruleId: PAGE, applies: 'always' },
          { code: 'LANDING_NO_MATCHING_PRODUCTS', languageCode: 'pl-PL' },
          { code: 'LANDING_DUPLICATES_CATEGORY', languageCode: 'en-US' },
        ],
        matchingProducts: [{ languageCode: 'pl-PL', count: 0, categoryCount: 12, approximate: true }],
      },
    };
    expect(filterLandingPageValidateResponseSchema.parse(answer)).toEqual(answer);
    expect(filterLandingPageValidateResponseSchema.parse({ data: { ...answer.data, matchingProducts: null } }).data.matchingProducts).toBeNull();
    const notApproximate = { data: { ...answer.data, matchingProducts: [{ languageCode: 'pl-PL', count: 1, categoryCount: 1, approximate: false }] } };
    expect(filterLandingPageValidateResponseSchema.safeParse(notApproximate).success).toBe(false);
  });
});

describe('the admin read shapes', () => {
  const page = {
    id: PAGE,
    salesChannelId: CHANNEL,
    categoryId: CATEGORY,
    code: 'drills-bosch',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
    isActive: true,
    position: 0,
    version: 1,
    state: 'ok',
    stateReasons: [],
    languages: [{ ...version(), path: '/c/wiertarki/wiertarki-bosch', servable: true, contentChangedAt: '2026-12-22T10:00:00.000Z' }],
    createdAt: '2026-12-22T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
  };

  it('reads a page with its versions, paths and state', () => {
    expect(adminFilterLandingPageSchema.parse(page)).toEqual(page);
    expect(adminFilterLandingPageSchema.safeParse({ ...page, state: 'broken' }).success).toBe(false);
  });

  it.each(['ok', 'inactive', 'needs_attention', 'category_unavailable', 'channel_unavailable'])('state %s', (state) => {
    expect(adminFilterLandingPageSchema.safeParse({ ...page, state }).success).toBe(true);
  });

  it('lists with filters, a cursor and a limit of at most 100', () => {
    expect(adminFilterLandingPageListQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(
      adminFilterLandingPageListQuerySchema.parse({
        salesChannelId: CHANNEL,
        categoryId: CATEGORY,
        state: 'needs_attention',
        isActive: 'false',
        languageMissing: 'en-US',
        q: 'bosch',
        cursor: 'abc',
        limit: '100',
      }),
    ).toMatchObject({ isActive: false, limit: 100, state: 'needs_attention' });
    expect(adminFilterLandingPageListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(adminFilterLandingPageListQuerySchema.safeParse({ isActive: 'maybe' }).success).toBe(false);
  });

  it('lists the filterable attributes with labels and options', () => {
    const answer = {
      data: [{ attributeKey: 'brand', label: 'Brand', valueType: 'select', options: [{ value: 'bosch', label: 'Bosch' }] }],
    };
    expect(filterableLandingAttributesResponseSchema.parse(answer)).toEqual(answer);
    const notValueBased = { data: [{ ...answer.data[0], valueType: 'number' }] };
    expect(filterableLandingAttributesResponseSchema.safeParse(notValueBased).success).toBe(false);
  });
});

describe('the storefront shapes', () => {
  it('reads a category landing index', () => {
    const index = {
      categoryId: CATEGORY,
      languageCode: 'pl-PL',
      landingPages: [{ id: PAGE, signature: 'brand=bosch', path: '/c/wiertarki/wiertarki-bosch', heading: 'Wiertarki Bosch', position: 0 }],
    };
    expect(storefrontCategoryLandingIndexSchema.parse(index)).toEqual(index);
  });

  it('reads both kinds of resolution', () => {
    const landing = {
      kind: 'landing',
      id: PAGE,
      categoryId: CATEGORY,
      languageCode: 'pl-PL',
      filters: [{ attributeKey: 'brand', values: ['bosch'] }],
      title: 'Wiertarki Bosch',
      metaDescription: null,
      heading: 'Wiertarki Bosch',
      introContent: null,
      footerContent: null,
      paths: {
        canonical: '/c/wiertarki/wiertarki-bosch',
        alternates: [{ languageCode: 'pl-PL', path: '/c/wiertarki/wiertarki-bosch' }],
        xDefault: null,
      },
    };
    expect(storefrontLandingResolutionSchema.parse(landing)).toEqual(landing);
    const redirect = { kind: 'redirect', path: '/c/wiertarki/wiertarki-bosch', permanent: true };
    expect(storefrontLandingResolutionSchema.parse(redirect)).toEqual(redirect);
    expect(storefrontLandingResolutionSchema.safeParse({ kind: 'gone' }).success).toBe(false);
  });
});

describe('filter_landing_pages.changed.v1 (sources-and-events.md §1)', () => {
  it('is named and shaped', () => {
    expect(FILTER_LANDING_PAGES_CHANGED_EVENT).toBe('filter_landing_pages.changed.v1');
    const payload = {
      eventId: PAGE,
      occurredAt: '2026-12-22T10:00:00.000Z',
      landingPageIds: [PAGE],
      salesChannelIds: [CHANNEL],
      categoryIds: [CATEGORY],
      cause: 'write',
    };
    expect(filterLandingPagesChangedEventSchema.parse(payload)).toEqual(payload);
    expect(filterLandingPagesChangedEventSchema.safeParse({ ...payload, cause: 'import' }).success).toBe(false);
    expect(filterLandingPagesChangedEventSchema.safeParse({ ...payload, landingPageIds: ['x'] }).success).toBe(false);
  });
});

describe('FILTER_LANDING_PAGE_ERROR_CODES (storefront-api.md §6)', () => {
  it('lists the module\'s codes', () => {
    expect([...FILTER_LANDING_PAGE_ERROR_CODES].sort()).toEqual(
      [
        'FILTER_LANDING_PAGE_NOT_FOUND',
        'FILTER_LANDING_PAGE_DUPLICATE_FILTERS',
        'FILTER_LANDING_PAGE_SLUG_TAKEN',
        'FILTER_LANDING_PAGE_CODE_TAKEN',
        'FILTER_LANDING_PAGE_SLUG_INVALID',
        'FILTER_LANDING_PAGE_FILTER_INVALID',
        'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED',
        'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN',
        'FILTER_LANDING_PAGE_LIMIT_REACHED',
        'FILTER_LANDING_PAGE_VERSION_CONFLICT',
        'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED',
      ].sort(),
    );
  });
});

describe('the redirect confirmation (T072, admin-api.md §2)', () => {
  const shadow = { languageCode: 'pl-PL', path: '/c/wiertarki/bosch', ruleId: '21800000-0000-4000-8000-0000000007a1', applies: 'always' };

  it('names each address with its rule and when the rule applies', () => {
    expect(filterLandingPageRedirectConfirmationDetailsSchema.parse({ shadows: [shadow] })).toEqual({ shadows: [shadow] });
    expect(filterLandingPageRedirectConfirmationDetailsSchema.safeParse({ shadows: [{ ...shadow, applies: 'sometimes' }] }).success).toBe(false);
    expect(filterLandingPageRedirectConfirmationDetailsSchema.safeParse({ shadows: [{ ...shadow, ruleId: 'x' }] }).success).toBe(false);
  });
});

describe('landing page versions (review of the module core)', () => {
  it('takes a Page Builder document that is an object, and no other JSON value', () => {
    expect(createFilterLandingPageRequestSchema.safeParse(create({ languages: [version({ introContent: { root: {} }, footerContent: null })] })).success).toBe(true);
    for (const value of ['text', ['text'], 1, true]) {
      for (const key of ['introContent', 'footerContent']) {
        expect(createFilterLandingPageRequestSchema.safeParse(create({ languages: [version({ [key]: value })] })).success, `${key}: ${JSON.stringify(value)}`).toBe(false);
      }
    }
  });

  it(`takes at most ${FILTER_LANDING_PAGE_LANGUAGES_MAX} languages`, () => {
    const languages = (count: number) => Array.from({ length: count }, (_, index) => version({ languageCode: `x${index}` }));
    expect(createFilterLandingPageRequestSchema.safeParse(create({ languages: languages(FILTER_LANDING_PAGE_LANGUAGES_MAX) })).success).toBe(true);
    expect(createFilterLandingPageRequestSchema.safeParse(create({ languages: languages(FILTER_LANDING_PAGE_LANGUAGES_MAX + 1) })).success).toBe(false);
  });
});

describe('the content editor zone (admin-api.md §6, research R-6)', () => {
  it('declares filter_landing_page.content.editor, which this module renders and cms fills', () => {
    expect(AdminZoneNameSchema.options).toContain('filter_landing_page.content.editor');
  });

  it('carries the page, the slot, the language and the document in; the edited document out', () => {
    const changes: unknown[] = [];
    const props: AdminZoneProps<'filter_landing_page.content.editor'> = {
      landingPageId: null,
      slot: 'intro',
      language: 'pl-PL',
      data: null,
      onChange: (data) => changes.push(data),
    };
    props.onChange({ root: { props: {} }, content: [] });
    expect(changes).toHaveLength(1);
    // @ts-expect-error -- only the two documents a landing page version stores are slots.
    const other: AdminZoneProps<'filter_landing_page.content.editor'>['slot'] = 'body';
    expect(other).toBe('body');
  });
});

describe('filterLandingPageCsvRowSchema', () => {
  it.each([
    ['true', 'true'],
    ['TRUE', 'true'],
    ['PRAWDA', 'true'],
    ['FALSE', 'false'],
    ['Fałsz', 'false'],
    [undefined, undefined],
  ])('reads %s in the active column, as a spreadsheet may write it, as %s', (cell, active) => {
    const row = { channel: 'web', code: 'bosch', language: 'pl-PL', slug: 'bosch', title: 'Bosch', heading: 'Bosch' };
    expect(filterLandingPageCsvRowSchema.parse({ ...row, ...(cell === undefined ? {} : { active: cell }) }).active).toBe(active);
  });

  it('refuses any other word in the active column', () => {
    expect(filterLandingPageCsvRowSchema.shape.active.safeParse('tak').success).toBe(false);
  });
});
