import { describe, expect, it } from 'vitest';
import {
  FILTER_LANDING_PAGES_PER_CHANNEL_MAX,
  PAGE_BUILDER_CONTENT_MAX_BYTES,
  createFilterLandingPageRequestSchema,
  updateFilterLandingPageRequestSchema,
  type CatalogAttributeView,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  LandingPageWriter,
  planVersions,
  type LandingPageHolder,
  type LandingPageStore,
  type LandingWriterChannel,
} from './landing-page-writer.js';

/**
 * `specs/218-filter-landing-pages/` T011 — the landing page writer: what a create or an update must
 * hold before its Command writes (FR-001 – FR-005; rulings OQ-1, OQ-4; `contracts/admin-api.md` §2).
 * The store, the channel and the catalogue are in-memory doubles; the database half of uniqueness is
 * the migration's (T010a) and the admin API's (T015).
 */

const CHANNEL = '11111111-1111-4111-8111-111111111111';
const OTHER_CHANNEL = '11111111-1111-4111-8111-111111111112';
const CATEGORY = '22222222-2222-4222-8222-222222222222';
const DELETED_CATEGORY = '22222222-2222-4222-8222-222222222223';
const PAGE = '33333333-3333-4333-8333-333333333333';
const HOLDER = '44444444-4444-4444-8444-444444444444';

const VISIBLE_ASSET = '55555555-5555-4555-8555-555555555551';
const HIDDEN_ASSET = '55555555-5555-4555-8555-555555555552';

const channel: LandingWriterChannel = { id: CHANNEL, code: 'web', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };

function attribute(key: string, valueType: CatalogAttributeView['valueType'], options: string[] = [], isFilterable = true): CatalogAttributeView {
  return {
    id: `attr-${key}`,
    customFieldDefinitionId: `def-${key}`,
    key,
    label: { 'en-US': key },
    labelDefault: key,
    valueType,
    isRequired: false,
    options: options.map((value, index) => ({
      id: `${key}-${value}`,
      value,
      label: { 'en-US': value },
      labelDefault: value,
      isDefault: false,
      sortOrder: index,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })),
    isSearchable: false,
    isFilterable,
    isVariantAxis: false,
    displayAsSlider: false,
    isComparable: false,
    quickSearchable: false,
    isPromoRule: false,
    isPriceRule: false,
    filterPosition: 0,
    isVisibleOnProductPage: false,
    scopable: false,
    scopeLevels: [],
    massEditable: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

const ATTRIBUTES = [
  attribute('brand', 'select', ['bosch', 'makita', 'BOSCH']),
  attribute('colour', 'multiselect', ['red', 'blue']),
  attribute('voltage', 'enum', ['12v', '18v']),
  attribute('cordless', 'boolean'),
  attribute('weight', 'number'),
  attribute('note', 'string'),
  attribute('hidden', 'select', ['x'], false),
];

class FakeStore implements LandingPageStore {
  codes = new Map<string, LandingPageHolder>();
  signatures = new Map<string, LandingPageHolder>();
  slugs = new Map<string, LandingPageHolder>();
  count = 0;

  async holderOfCode(channelId: string, code: string, exceptId: string | null) {
    const holder = this.codes.get(`${channelId}|${code}`) ?? null;
    return holder !== null && holder.id !== exceptId ? holder : null;
  }

  async holderOfSignature(channelId: string, categoryId: string, signature: string, exceptId: string | null) {
    const holder = this.signatures.get(`${channelId}|${categoryId}|${signature}`) ?? null;
    return holder !== null && holder.id !== exceptId ? holder : null;
  }

  async holdersOfSlugs(
    channelId: string,
    categoryId: string,
    slugs: ReadonlyArray<{ languageCode: string; slug: string }>,
    exceptId: string | null,
  ) {
    return slugs.flatMap(({ languageCode, slug }) => {
      const holder = this.slugs.get(`${channelId}|${categoryId}|${languageCode.toLowerCase()}|${slug}`);
      return holder !== undefined && holder.id !== exceptId ? [{ languageCode, slug, ...holder }] : [];
    });
  }

  readonly documents = new Map<string, unknown[]>();

  async storedDocuments(pageId: string) {
    return this.documents.get(pageId) ?? [];
  }

  async countInChannel(channelId: string) {
    return channelId === CHANNEL ? this.count : 0;
  }
}

function writer(store = new FakeStore()): { writer: LandingPageWriter; store: FakeStore } {
  return {
    store,
    writer: new LandingPageWriter({
      store,
      channel: async (id) => (id === CHANNEL ? channel : id === OTHER_CHANNEL ? { ...channel, id: OTHER_CHANNEL, languages: ['en-US'] } : null),
      categoryExists: async (id) => id === CATEGORY,
      attributes: async () => ATTRIBUTES,
      assets: { visibleToCaller: async (ids) => new Set(ids.filter((id) => id === VISIBLE_ASSET)) },
    }),
  };
}

const version = (overrides: Record<string, unknown> = {}) => ({
  languageCode: 'pl-PL',
  slug: 'wiertarki-bosch',
  title: 'Wiertarki Bosch',
  heading: 'Wiertarki Bosch',
  ...overrides,
});

const create = (overrides: Record<string, unknown> = {}) =>
  createFilterLandingPageRequestSchema.parse({
    salesChannelId: CHANNEL,
    categoryId: CATEGORY,
    code: 'drills-bosch',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    languages: [version()],
    ...overrides,
  });

const update = (overrides: Record<string, unknown> = {}) =>
  updateFilterLandingPageRequestSchema.parse({
    code: 'drills-bosch',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    languages: [version()],
    expectedVersion: 1,
    ...overrides,
  });

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('a valid create', () => {
  it('is prepared with canonical filters, its signature and normalised slugs in the channel\'s spelling', async () => {
    const { writer: w } = writer();
    const prepared = await w.prepareCreate(
      create({
        filters: [
          { attributeKey: 'voltage', values: ['18v', '12v'] },
          { attributeKey: 'brand', values: ['makita', 'bosch'] },
        ],
        languages: [version({ languageCode: 'PL-pl', slug: 'Wiertarki-Bosch' }), version({ languageCode: 'en-us', slug: 'drills-bosch' })],
      }),
    );
    expect(prepared).toMatchObject({
      salesChannelId: CHANNEL,
      categoryId: CATEGORY,
      code: 'drills-bosch',
      filters: [
        { attributeKey: 'brand', values: ['bosch', 'makita'] },
        { attributeKey: 'voltage', values: ['12v', '18v'] },
      ],
      filterSignature: 'brand=bosch|makita;voltage=12v|18v',
      isActive: true,
      position: 0,
    });
    expect(prepared.languages.map((l) => [l.languageCode, l.slug])).toEqual([
      ['pl-PL', 'wiertarki-bosch'],
      ['en-US', 'drills-bosch'],
    ]);
  });

  it('accepts every value-based type: select, multiselect, enum and boolean', async () => {
    const { writer: w } = writer();
    await expect(
      w.prepareCreate(
        create({
          filters: [
            { attributeKey: 'brand', values: ['bosch'] },
            { attributeKey: 'colour', values: ['red'] },
            { attributeKey: 'voltage', values: ['18v'] },
            { attributeKey: 'cordless', values: ['true'] },
          ],
        }),
      ),
    ).resolves.toBeDefined();
  });

  it('keeps a value\'s case: BOSCH is its own option (research R-3)', async () => {
    const { writer: w } = writer();
    const prepared = await w.prepareCreate(create({ filters: [{ attributeKey: 'brand', values: ['BOSCH'] }] }));
    expect(prepared.filterSignature).toBe('brand=BOSCH');
  });
});

describe('slugs (FR-004, ruling OQ-1)', () => {
  it.each(['wiertarki_bosch', 'wiertarki--bosch', '-bosch', 'żarówki', 'a b', 'a'.repeat(161)])('refuses %j with SLUG_INVALID', async (slug) => {
    const { writer: w } = writer();
    const raw = { salesChannelId: CHANNEL, categoryId: CATEGORY, code: 'c', filters: [{ attributeKey: 'brand', values: ['bosch'] }] };
    const input = createFilterLandingPageRequestSchema.safeParse({ ...raw, languages: [version({ slug })] });
    if (!input.success) return; // over 160: the schema already refuses it
    const error = await refusal(w.prepareCreate(input.data));
    expect(error).toMatchObject({ statusCode: 422, code: 'FILTER_LANDING_PAGE_SLUG_INVALID' });
    expect(error.details).toMatchObject({ languageCode: 'pl-PL' });
  });

  it('refuses a slug another page of the category holds in that language, naming the holder', async () => {
    const { writer: w, store } = writer();
    store.slugs.set(`${CHANNEL}|${CATEGORY}|pl-pl|wiertarki-bosch`, { id: HOLDER, code: 'other' });
    const error = await refusal(w.prepareCreate(create({ languages: [version({ slug: 'Wiertarki-Bosch' })] })));
    expect(error).toMatchObject({ statusCode: 409, code: 'FILTER_LANDING_PAGE_SLUG_TAKEN' });
    expect(error.details).toMatchObject({ languageCode: 'pl-PL', holderId: HOLDER, holderCode: 'other' });
  });

  it('allows the same slug in another language, and the page\'s own slug on update', async () => {
    const { writer: w, store } = writer();
    store.slugs.set(`${CHANNEL}|${CATEGORY}|en-us|wiertarki-bosch`, { id: HOLDER, code: 'other' });
    await expect(w.prepareCreate(create())).resolves.toBeDefined();
    store.slugs.set(`${CHANNEL}|${CATEGORY}|pl-pl|wiertarki-bosch`, { id: PAGE, code: 'drills-bosch' });
    await expect(w.prepareUpdate({ id: PAGE, salesChannelId: CHANNEL, categoryId: CATEGORY }, update())).resolves.toBeDefined();
  });
});

describe('codes and filter sets (FR-001, FR-003)', () => {
  it('refuses a code another page of the channel holds', async () => {
    const { writer: w, store } = writer();
    store.codes.set(`${CHANNEL}|drills-bosch`, { id: HOLDER, code: 'drills-bosch' });
    const error = await refusal(w.prepareCreate(create()));
    expect(error).toMatchObject({ statusCode: 409, code: 'FILTER_LANDING_PAGE_CODE_TAKEN' });
    expect(error.details).toMatchObject({ holderId: HOLDER });
  });

  it('refuses a filter set another page of the channel and category holds — in any order — naming it', async () => {
    const { writer: w, store } = writer();
    store.signatures.set(`${CHANNEL}|${CATEGORY}|brand=bosch|makita`, { id: HOLDER, code: 'other' });
    const error = await refusal(w.prepareCreate(create({ filters: [{ attributeKey: 'brand', values: ['makita', 'bosch', 'bosch'] }] })));
    expect(error).toMatchObject({ statusCode: 409, code: 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS' });
    expect(error.details).toMatchObject({ holderId: HOLDER, holderCode: 'other' });
  });

  it('does not count the page itself as a holder on update', async () => {
    const { writer: w, store } = writer();
    store.codes.set(`${CHANNEL}|drills-bosch`, { id: PAGE, code: 'drills-bosch' });
    store.signatures.set(`${CHANNEL}|${CATEGORY}|brand=bosch`, { id: PAGE, code: 'drills-bosch' });
    await expect(w.prepareUpdate({ id: PAGE, salesChannelId: CHANNEL, categoryId: CATEGORY }, update())).resolves.toBeDefined();
  });
});

describe('filters against the catalogue (FR-002, ruling OQ-4)', () => {
  it.each([
    ['an unknown attribute', { attributeKey: 'size', values: ['xl'] }, 'attribute_missing'],
    ['an attribute that is not filterable', { attributeKey: 'hidden', values: ['x'] }, 'attribute_not_filterable'],
    ['a numeric attribute', { attributeKey: 'weight', values: ['10'] }, 'attribute_type_unsupported'],
    ['a text attribute', { attributeKey: 'note', values: ['a'] }, 'attribute_type_unsupported'],
    ['a value that is no option', { attributeKey: 'brand', values: ['festool'] }, 'value_missing'],
    ['a value in another case than the option', { attributeKey: 'brand', values: ['Bosch'] }, 'value_missing'],
    ['a boolean value other than true / false', { attributeKey: 'cordless', values: ['yes'] }, 'value_missing'],
  ])('refuses %s with FILTER_INVALID', async (_name, filter, reason) => {
    const { writer: w } = writer();
    const error = await refusal(w.prepareCreate(create({ filters: [filter] })));
    expect(error).toMatchObject({ statusCode: 422, code: 'FILTER_LANDING_PAGE_FILTER_INVALID' });
    expect(error.details).toMatchObject({ attributeKey: filter.attributeKey, reason });
  });
});

describe('the channel, its languages and the category', () => {
  it('refuses a language the channel does not offer', async () => {
    const { writer: w } = writer();
    const error = await refusal(w.prepareCreate(create({ languages: [version(), version({ languageCode: 'de-DE', slug: 'bohrer' })] })));
    expect(error).toMatchObject({ statusCode: 422, code: 'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED' });
    expect(error.details).toMatchObject({ languageCode: 'de-DE' });
  });

  it('refuses an unknown category, and a deleted one', async () => {
    const { writer: w } = writer();
    for (const categoryId of [DELETED_CATEGORY, '99999999-9999-4999-8999-999999999999']) {
      const error = await refusal(w.prepareCreate(create({ categoryId })));
      expect(error).toMatchObject({ statusCode: 422, code: 'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN' });
    }
  });

  it('refuses an unknown channel', async () => {
    const { writer: w } = writer();
    const error = await refusal(w.prepareCreate(create({ salesChannelId: '99999999-9999-4999-8999-999999999999' })));
    expect(error).toMatchObject({ statusCode: 422, code: 'UNKNOWN_SALES_CHANNEL' });
  });
});

describe('limits (FR-005)', () => {
  it(`refuses the ${FILTER_LANDING_PAGES_PER_CHANNEL_MAX + 1}st page of a channel, naming the limit`, async () => {
    const { writer: w, store } = writer();
    store.count = FILTER_LANDING_PAGES_PER_CHANNEL_MAX - 1;
    await expect(w.prepareCreate(create())).resolves.toBeDefined();
    store.count = FILTER_LANDING_PAGES_PER_CHANNEL_MAX;
    const error = await refusal(w.prepareCreate(create()));
    expect(error).toMatchObject({ statusCode: 409, code: 'FILTER_LANDING_PAGE_LIMIT_REACHED' });
    expect(error.details).toMatchObject({ limit: FILTER_LANDING_PAGES_PER_CHANNEL_MAX });
  });

  it('does not count against the limit on update', async () => {
    const { writer: w, store } = writer();
    store.count = FILTER_LANDING_PAGES_PER_CHANNEL_MAX;
    await expect(w.prepareUpdate({ id: PAGE, salesChannelId: CHANNEL, categoryId: CATEGORY }, update())).resolves.toBeDefined();
  });

  it('refuses a Page Builder document over the size limit', async () => {
    const { writer: w } = writer();
    const big = { root: { props: {} }, content: [{ type: 'Text', props: { text: 'x'.repeat(PAGE_BUILDER_CONTENT_MAX_BYTES) } }] };
    const error = await refusal(w.prepareCreate(create({ languages: [version({ footerContent: big })] })));
    expect(error).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
  });
});

describe('updates', () => {
  it('keeps the channel and the category: both are fixed once created', async () => {
    const { writer: w } = writer();
    const prepared = await w.prepareUpdate({ id: PAGE, salesChannelId: CHANNEL, categoryId: CATEGORY }, update());
    expect(prepared).toMatchObject({ salesChannelId: CHANNEL, categoryId: CATEGORY });
  });

  it('checks languages against the page\'s own channel', async () => {
    const { writer: w } = writer();
    const error = await refusal(w.prepareUpdate({ id: PAGE, salesChannelId: OTHER_CHANNEL, categoryId: CATEGORY }, update()));
    expect(error).toMatchObject({ code: 'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED' });
  });

  it('takes languages as the complete set: a language left out is deleted', () => {
    const existing = [
      { id: 'v-pl', languageCode: 'pl-PL' },
      { id: 'v-en', languageCode: 'en-US' },
    ];
    expect(planVersions(existing, [{ languageCode: 'PL-pl' }, { languageCode: 'de-DE' }])).toEqual({
      update: [{ id: 'v-pl', index: 0 }],
      create: [{ index: 1 }],
      remove: ['v-en'],
    });
  });
});

describe('collecting every refusal for validate', () => {
  it('answers all refusals with their fields, not only the first', async () => {
    const { writer: w, store } = writer();
    store.codes.set(`${CHANNEL}|drills-bosch`, { id: HOLDER, code: 'drills-bosch' });
    const result = await w.check(
      create({
        filters: [{ attributeKey: 'brand', values: ['festool'] }],
        languages: [version({ slug: 'bad_slug' }), version({ languageCode: 'de-DE', slug: 'bohrer' })],
      }),
      null,
    );
    expect(result.refusals.map((r) => [r.code, r.field])).toEqual(
      expect.arrayContaining([
        ['FILTER_LANDING_PAGE_FILTER_INVALID', 'filters.0.values.0'],
        ['FILTER_LANDING_PAGE_SLUG_INVALID', 'languages.0.slug'],
        ['FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED', 'languages.1.languageCode'],
        ['FILTER_LANDING_PAGE_CODE_TAKEN', 'code'],
      ]),
    );
  });
});

describe('the Page Builder documents hold what other page content holds (specs 166 and 195)', () => {
  const styled = (customCss: string) => ({ root: { props: {} }, content: [{ type: 'Text', props: { id: 't', customCss } }] });
  const image = (assetId: string) => ({ root: { props: {} }, content: [{ type: 'cms.Image', props: { id: 'i', nested: [{ iconAssetId: assetId }] } }] });
  const existing = { id: PAGE, salesChannelId: CHANNEL, categoryId: CATEGORY };

  it.each(['introContent', 'footerContent'] as const)('refuses block CSS in %s that leaves its block', async (key) => {
    const { writer: w } = writer();
    const input = create({ languages: [version({ [key]: styled('color: red; } body { display: none') })] });
    const error = await refusal(w.prepareCreate(input));
    expect(error).toMatchObject({ statusCode: 422, code: 'PAGE_BUILDER_BLOCK_CSS_INVALID' });
    expect(error.details).toMatchObject({ languageCode: 'pl-PL', blockType: 'Text' });
    expect((await w.check(input, null)).refusals).toMatchObject([{ code: 'PAGE_BUILDER_BLOCK_CSS_INVALID', field: `languages.0.${key}` }]);
  });

  it('accepts block CSS the render keeps', async () => {
    const { writer: w } = writer();
    await expect(w.prepareCreate(create({ languages: [version({ introContent: styled('color: red;') })] }))).resolves.toBeDefined();
  });

  it.each(['introContent', 'footerContent'] as const)('refuses a file in %s the caller may not see as a missing one', async (key) => {
    const { writer: w } = writer();
    const error = await refusal(w.prepareCreate(create({ languages: [version({ [key]: image(HIDDEN_ASSET) })] })));
    expect(error).toMatchObject({ statusCode: 404, code: 'ASSET_NOT_FOUND', message: `Asset ${HIDDEN_ASSET} not found.`, details: { assetId: HIDDEN_ASSET } });
    await expect(w.prepareCreate(create({ languages: [version({ [key]: image(VISIBLE_ASSET) })] }))).resolves.toBeDefined();
  });

  it('keeps a file the page already stores, and refuses one it does not', async () => {
    const { writer: w, store } = writer();
    const input = update({ languages: [version({ introContent: image(HIDDEN_ASSET) })] });
    expect(await refusal(w.prepareUpdate(existing, input))).toMatchObject({ code: 'ASSET_NOT_FOUND' });
    store.documents.set(PAGE, [image(HIDDEN_ASSET)]);
    await expect(w.prepareUpdate(existing, input)).resolves.toBeDefined();
  });
});

describe('a save refusal names the field it concerns (the editor places it under that field)', () => {
  it('carries the request path of the refused input in its details, as validate does', async () => {
    const { writer: w, store } = writer();
    store.slugs.set(`${CHANNEL}|${CATEGORY}|en-us|drills-bosch`, { id: HOLDER, code: 'other' });
    const taken = await refusal(
      w.prepareCreate(create({ languages: [version(), version({ languageCode: 'en-US', slug: 'drills-bosch' })] })),
    );
    expect(taken.details).toMatchObject({ field: 'languages.1.slug', languageCode: 'en-US', holderCode: 'other' });

    const css = await refusal(
      w.prepareCreate(
        create({
          languages: [version({ footerContent: { root: { props: {} }, content: [{ type: 'Text', props: { id: 't', customCss: '} body {' } }] } })],
        }),
      ),
    );
    expect(css.details).toMatchObject({ field: 'languages.0.footerContent', languageCode: 'pl-PL' });

    const asset = await refusal(
      w.prepareCreate(
        create({
          languages: [
            version({ introContent: { root: { props: {} }, content: [{ type: 'cms.Image', props: { id: 'i', nested: [{ iconAssetId: HIDDEN_ASSET }] } }] } }),
          ],
        }),
      ),
    );
    expect(asset.details).toMatchObject({ field: 'languages.0.introContent', assetId: HIDDEN_ASSET });
  });
});
