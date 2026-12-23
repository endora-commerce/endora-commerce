import { describe, expect, it } from 'vitest';
import {
  FILTER_LANDING_PAGES_PER_CHANNEL_MAX,
  landingFilterSignature,
  parseLandingFilters,
  type CatalogAttributeView,
  type FilterLandingPageCsvRow,
} from '@endora-commerce/contracts';
import {
  planLandingImport,
  type LandingImportReferences,
  type LandingImportStore,
  type StoredImportPage,
} from './landing-page-import-plan.js';

/**
 * `specs/218-filter-landing-pages/` T080 — what a file comes to (`contracts/csv-format.md` §2 – §3):
 * the page a row belongs to, the shared columns, every refusal, and uniqueness judged on the state
 * after the file. The stored pages are an in-memory double.
 */

const WEB = '11111111-1111-4111-8111-111111111111';
const DRILLS = '22222222-2222-4222-8222-222222222221';
const SAWS = '22222222-2222-4222-8222-222222222222';

const attribute = (key: string, values: string[], isFilterable = true, valueType = 'select') =>
  ({ key, valueType, isFilterable, options: values.map((value) => ({ value })) }) as unknown as CatalogAttributeView;

const references: LandingImportReferences = {
  channels: new Map([['web', { id: WEB, languages: ['pl-PL', 'en-US'] }]]),
  categories: new Map([
    ['drills', DRILLS],
    [DRILLS, DRILLS],
    ['tools/saws', SAWS],
  ]),
  attributes: [
    attribute('brand', ['bosch', 'makita', 'a;b', ...Array.from({ length: 9 }, (_, i) => `v${i}`)]),
    attribute('colour', ['red', 'blue']),
    attribute('hidden', ['x'], false),
    attribute('weight', [], true, 'number'),
  ],
};

function page(code: string, filters: string, versions: Record<string, string>, overrides: Partial<StoredImportPage> = {}): StoredImportPage {
  const parsed = parseLandingFilters(filters);
  return {
    id: `page-${code}`,
    salesChannelId: WEB,
    categoryId: DRILLS,
    code,
    filters: parsed,
    filterSignature: landingFilterSignature(parsed),
    isActive: true,
    position: 0,
    versions: Object.entries(versions).map(([languageCode, slug]) => ({
      id: `version-${code}-${languageCode}`,
      languageCode,
      slug,
      title: `Title ${slug}`,
      metaDescription: null,
      heading: `Heading ${slug}`,
    })),
    ...overrides,
  };
}

function store(pages: StoredImportPage[], count = pages.length): LandingImportStore {
  return {
    pages: async (keys) => pages.filter((stored) => keys.some((key) => key.channelId === stored.salesChannelId && key.code === stored.code)),
    holdersOfSlugs: async (addresses) =>
      pages.flatMap((stored) =>
        stored.versions
          .map((version) => ({ channelId: stored.salesChannelId, categoryId: stored.categoryId, languageCode: version.languageCode, slug: version.slug, pageId: stored.id, code: stored.code }))
          .filter((held) => addresses.some((asked) => asked.categoryId === held.categoryId && asked.languageCode.toLowerCase() === held.languageCode.toLowerCase() && asked.slug === held.slug)),
      ),
    holdersOfSignatures: async (addresses) =>
      pages
        .map((stored) => ({ channelId: stored.salesChannelId, categoryId: stored.categoryId, signature: stored.filterSignature, pageId: stored.id, code: stored.code }))
        .filter((held) => addresses.some((asked) => asked.categoryId === held.categoryId && asked.signature === held.signature)),
    countInChannels: async (ids) => new Map(ids.map((id) => [id, count])),
  };
}

/** A complete row of a new page; the slug names its texts, as {@link page} does. */
function row(code: string, language: string, slug: string, cells: Partial<FilterLandingPageCsvRow> = {}): FilterLandingPageCsvRow {
  return { channel: 'web', code, language, category: 'drills', filters: 'brand=bosch', slug, title: `Title ${slug}`, metaDescription: null, heading: `Heading ${slug}`, ...cells };
}

/** The row an export writes for a stored version. */
function exported(stored: StoredImportPage, cells: Partial<FilterLandingPageCsvRow> = {}): FilterLandingPageCsvRow[] {
  return stored.versions.map((version) =>
    row(stored.code, version.languageCode, version.slug, {
      category: stored.categoryId,
      filters: stored.filterSignature,
      active: stored.isActive ? 'true' : 'false',
      position: stored.position,
      ...cells,
    }),
  );
}

const plan = (rows: FilterLandingPageCsvRow[], stored: StoredImportPage[] = [], count?: number) => planLandingImport(rows, references, store(stored, count));
const outcomes = async (rows: FilterLandingPageCsvRow[], stored: StoredImportPage[] = [], count?: number) =>
  (await plan(rows, stored, count)).rows.map((planned) => planned.code ?? planned.outcome);

describe('planLandingImport — pages and versions', () => {
  it('groups the rows of one page and writes it once, with the defaults of a new page', async () => {
    const { rows, pages } = await plan([row('bosch', 'pl', 'bosch'), row('bosch', 'EN-us', 'bosch-en')].map((cells, i) => (i === 0 ? { ...cells, language: 'PL-pl' } : cells)));
    expect(rows.map(({ outcome }) => outcome)).toEqual(['created', 'created']);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ isNew: true, code: 'bosch', categoryId: DRILLS, filterSignature: 'brand=bosch', isActive: true, position: 0 });
    expect(pages[0]!.versions.map(({ languageCode, slug, isNew }) => [languageCode, slug, isNew])).toEqual([
      ['pl-PL', 'bosch', true],
      ['en-US', 'bosch-en', true],
    ]);
  });

  it('leaves an exported file unchanged, also when its attribute, category or language is gone', async () => {
    const stored = [
      page('one', 'brand=bosch', { 'pl-PL': 'one', 'en-US': 'one-en' }),
      page('gone', 'deleted=x', { 'pl-PL': 'gone', 'de-DE': 'gone-de' }, { categoryId: '22222222-2222-4222-8222-22222222dead', isActive: false, position: 7 }),
    ];
    const { rows, pages } = await plan(stored.flatMap((one) => exported(one)), stored);
    expect(rows.map(({ outcome }) => outcome)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged']);
    expect(rows.map(({ warnings }) => warnings)).toEqual([[], [], [], ['language_not_offered_any_more']]);
    expect(pages).toEqual([]);
  });

  it('compares the filters as a set', async () => {
    const stored = page('two', 'brand=bosch|makita;colour=red', { 'pl-PL': 'two' });
    expect(await outcomes(exported(stored, { filters: 'colour=red;brand=makita|bosch' }), [stored])).toEqual(['unchanged']);
  });

  it('writes only the version that changed, and never a language the file leaves out', async () => {
    const stored = page('one', 'brand=bosch', { 'pl-PL': 'one', 'en-US': 'one-en' });
    const [first] = exported(stored, { title: 'New title' });
    const { rows, pages } = await plan([first!], [stored]);
    expect(rows[0]!.outcome).toBe('updated');
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ isNew: false, signatureChanged: false, touchesEveryVersion: false });
    expect(pages[0]!.versions).toEqual([expect.objectContaining({ id: 'version-one-pl-PL', title: 'New title', isNew: false, slugChanged: false })]);
  });

  it('keeps what an absent column or an empty shared cell says nothing about', async () => {
    const stored = page('one', 'brand=bosch', { 'pl-PL': 'one' }, { isActive: false, position: 3 });
    const version = { ...stored.versions[0]!, metaDescription: 'Kept' };
    const { category: _c, filters: _f, metaDescription: _m, ...cells } = row('one', 'pl-PL', 'one');
    const held = { ...stored, versions: [version] };
    expect(await outcomes([cells], [held])).toEqual(['unchanged']);
    // An empty cell of a column the file has: no description.
    const { pages } = await plan([{ ...cells, metaDescription: null }], [held]);
    expect(pages[0]!.versions[0]!.metaDescription).toBeNull();
  });

  it('counts every row of a page as updated when a shared column changes', async () => {
    const stored = page('one', 'brand=bosch', { 'pl-PL': 'one', 'en-US': 'one-en' });
    const { rows, pages } = await plan(exported(stored, { active: 'false' }), [stored]);
    expect(rows.map(({ outcome }) => outcome)).toEqual(['updated', 'updated']);
    expect(pages[0]).toMatchObject({ isActive: false, touchesEveryVersion: true, versions: [] });
  });
});

describe('planLandingImport — refusals', () => {
  it.each<[string, FilterLandingPageCsvRow, Record<string, unknown>]>([
    ['unknown_channel', row('a', 'pl-PL', 'a', { channel: 'nowhere' }), { channel: 'nowhere' }],
    ['code_invalid', row('A b', 'pl-PL', 'a'), { code: 'A b' }],
    ['language_not_offered', row('a', 'de-DE', 'a'), { language: 'de-DE' }],
    ['unknown_category', row('a', 'pl-PL', 'a', { category: 'saws' }), { category: 'saws' }],
    ['filters_syntax', row('a', 'pl-PL', 'a', { filters: 'brand' }), {}],
    ['attribute_not_filterable', row('a', 'pl-PL', 'a', { filters: 'hidden=x' }), { attributeKey: 'hidden' }],
    ['attribute_not_filterable', row('a', 'pl-PL', 'a', { filters: 'weight=1' }), { attributeKey: 'weight' }],
    ['attribute_not_filterable', row('a', 'pl-PL', 'a', { filters: 'nothing=1' }), { attributeKey: 'nothing' }],
    ['unknown_value', row('a', 'pl-PL', 'a', { filters: 'brand=BOSCH' }), { attributeKey: 'brand', value: 'BOSCH' }],
    ['too_many_values', row('a', 'pl-PL', 'a', { filters: `brand=${Array.from({ length: 9 }, (_, i) => `v${i}`).join('|')}` }), { values: 8, attributes: 4 }],
    ['slug_invalid', row('a', 'pl-PL', 'wiertarki bosch'), { slug: 'wiertarki bosch' }],
  ])('%s', async (code, cells, details) => {
    const { rows, pages } = await plan([cells]);
    expect(rows).toEqual([expect.objectContaining({ line: 1, outcome: 'refused', code, details })]);
    expect(pages).toEqual([]);
  });

  it('needs a category and filters for a new page only', async () => {
    const { category: _c, ...withoutCategory } = row('a', 'pl-PL', 'a');
    const { filters: _f, ...withoutFilters } = row('b', 'pl-PL', 'b');
    expect(await outcomes([withoutCategory, withoutFilters])).toEqual(['unknown_category', 'filters_syntax']);
  });

  it('refuses the whole page when its rows disagree, naming the columns', async () => {
    const { rows } = await plan([row('a', 'pl-PL', 'a', { position: 1 }), row('a', 'en-US', 'a-en', { position: 2, filters: 'brand=makita' })]);
    expect(rows.map(({ code, details }) => [code, details])).toEqual(Array(2).fill(['conflicting_page_columns', { columns: 'filters, position' }]));
  });

  it('refuses another category than the page has', async () => {
    const stored = page('one', 'brand=bosch', { 'pl-PL': 'one' });
    expect(await outcomes(exported(stored, { category: 'tools/saws' }), [stored])).toEqual(['category_mismatch']);
  });

  it('refuses the second row of one version, and writes the first', async () => {
    const { rows, pages } = await plan([row('a', 'pl-PL', 'a'), row('a', 'PL-pl', 'b')]);
    expect(rows.map(({ code, outcome }) => code ?? outcome)).toEqual(['created', 'duplicate_row']);
    expect(rows[1]!.details).toEqual({ line: 1 });
    expect(pages[0]!.versions.map(({ slug }) => slug)).toEqual(['a']);
  });

  it('refuses only the row at fault when the fault is the version’s own', async () => {
    expect(await outcomes([row('a', 'pl-PL', 'a'), row('a', 'en-US', '-')])).toEqual(['created', 'slug_invalid']);
  });
});

describe('planLandingImport — uniqueness after the file', () => {
  it('names the stored page that holds a slug or a filter set', async () => {
    const stored = page('one', 'brand=bosch', { 'pl-PL': 'one' });
    const { rows } = await plan([row('new', 'pl-PL', 'one', { filters: 'brand=makita' }), row('new2', 'pl-PL', 'new2')], [stored]);
    expect(rows.map(({ code, details }) => [code, details])).toEqual([
      ['slug_taken', { slug: 'one', holderCode: 'one' }],
      ['duplicate_filters', { holderCode: 'one' }],
    ]);
  });

  it('keeps the first of two rows of the file that want one slug or one filter set', async () => {
    expect(
      await outcomes([row('a', 'pl-PL', 'same'), row('b', 'pl-PL', 'same', { filters: 'brand=makita' }), row('c', 'pl-PL', 'c')]),
    ).toEqual(['created', 'slug_taken', 'duplicate_filters']);
  });

  it('lets one slug stand in two languages and in two categories', async () => {
    expect(await outcomes([row('a', 'pl-PL', 'same'), row('a', 'en-US', 'same'), row('b', 'pl-PL', 'same', { category: 'tools/saws' })])).toEqual(['created', 'created', 'created']);
  });

  it('lets two pages exchange their slugs and their filters', async () => {
    const stored = [page('one', 'brand=bosch', { 'pl-PL': 'one' }), page('two', 'brand=makita', { 'pl-PL': 'two' })];
    const swapped = [row('one', 'pl-PL', 'two', { filters: 'brand=makita' }), row('two', 'pl-PL', 'one', { filters: 'brand=bosch' })];
    const { rows, pages } = await plan(swapped, stored);
    expect(rows.map(({ outcome }) => outcome)).toEqual(['updated', 'updated']);
    expect(pages.map(({ signatureChanged, versions }) => [signatureChanged, versions[0]!.slugChanged])).toEqual([[true, true], [true, true]]);
  });

  it('refuses the row that wanted the slug of a row that could not give it up', async () => {
    const stored = [
      page('one', 'brand=bosch', { 'pl-PL': 'one' }),
      page('two', 'brand=makita', { 'pl-PL': 'two' }),
      page('three', 'colour=red', { 'pl-PL': 'three' }),
    ];
    // one → two → three, and `three` stays: nobody can move.
    const { rows } = await plan([row('one', 'pl-PL', 'two', { filters: 'brand=bosch' }), row('two', 'pl-PL', 'three', { filters: 'brand=makita' })], stored);
    expect(rows.map(({ code, details }) => [code, details?.['holderCode']])).toEqual([['slug_taken', 'two'], ['slug_taken', 'three']]);
  });

  it('gives a page its stored filters back when none of its rows is accepted', async () => {
    const stored = [page('one', 'brand=bosch', { 'pl-PL': 'one' }), page('two', 'brand=makita', { 'pl-PL': 'two' })];
    const { rows } = await plan([row('one', 'pl-PL', 'two', { filters: 'colour=red' }), row('new', 'pl-PL', 'new', { filters: 'brand=bosch' })], stored);
    expect(rows.map(({ code }) => code)).toEqual(['slug_taken', 'duplicate_filters']);
  });

  it('stops at the channel’s limit, in file order', async () => {
    const rows = [row('a', 'pl-PL', 'a'), row('b', 'pl-PL', 'b', { filters: 'brand=makita' })];
    expect(await outcomes(rows, [], FILTER_LANDING_PAGES_PER_CHANNEL_MAX - 1)).toEqual(['created', 'limit_reached']);
  });

  it('settles a long chain of moves in one pass over it', async () => {
    const size = 20_000;
    const stored = Array.from({ length: size }, (_, i) => page(`p${i}`, `brand=v${i}`, { 'pl-PL': `s${i}` }));
    const inMemory = store([]);
    const chain = await planLandingImport(
      stored.slice(0, -1).map((one, i) => row(one.code, 'pl-PL', `s${i + 1}`, { filters: one.filterSignature })),
      references,
      {
        ...inMemory,
        pages: async () => stored.slice(0, -1),
        holdersOfSlugs: async () => [{ channelId: WEB, categoryId: DRILLS, languageCode: 'pl-PL', slug: `s${size - 1}`, pageId: 'last', code: 'last' }],
      },
    );
    expect(chain.rows.every(({ code }) => code === 'slug_taken')).toBe(true);
  }, 10_000);
});
