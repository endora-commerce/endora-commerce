import { describe, expect, it } from 'vitest';
import type { CatalogCategoryRecord, CmsPageRecord, SeoMetaSheetRow } from '@endora-commerce/contracts';
import { SEO_META_SHEET_ROWS_MAX, SEO_META_SHEET_VALUE_COLUMNS } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { SeoMetaImportService, type SeoMetaImportServiceDeps, type StoredOverride } from './seo-meta-import.service.js';
import { SEO_COLUMN_BINDINGS, seoColumnBinding } from './seo-file-columns.js';

/**
 * Spec 216 (`contracts/seo-meta-sheet.md` §2 – §6) — how the sheet's rows are settled and reported,
 * over faked owners. What the Command writes, records and announces is in
 * `backend/test/integration/seo/seo-meta-import-command.test.ts`.
 */

const uuid = (n: number) => `21600000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VALVES = uuid(1);
const LODZ = uuid(2);
const ABOUT = uuid(11);
const ABOUT_CHILD = uuid(12);
const CONTACT = uuid(13);

const blank = { title: null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null, robots: null, canonical: null };
const stored = (entityId: string, locale: string, values: Record<string, unknown> = {}): StoredOverride => ({
  entityId,
  locale,
  state: { entityType: 'category', entityId, channelId: null, locale, ...blank, ...values },
});

interface World {
  categories?: ReadonlyArray<{ id: string; slug: string; isActive?: boolean }>;
  overrides?: readonly StoredOverride[];
  deps?: Partial<SeoMetaImportServiceDeps>;
}

function world(input: World = {}) {
  const calls = { listAll: [] as unknown[], findByIds: [] as string[][], listBySlugs: [] as string[][], commands: [] as Array<Command<unknown>> };
  const categories = input.categories ?? [{ id: VALVES, slug: 'valves' }, { id: LODZ, slug: 'łódź', isActive: false }];
  const pages = [{ id: ABOUT, slug: 'about' }, { id: ABOUT_CHILD, slug: 'about' }, { id: CONTACT, slug: 'contact' }];
  const service = new SeoMetaImportService({
    emFactory: () => {
      throw new Error('the service reads the database only through its reader here');
    },
    commandBus: {
      run: async (command) => {
        calls.commands.push(command as Command<unknown>);
        return { importId: uuid(99), outcomes: { created: 1, updated: 0, removed: 0, unchanged: 0, refused: 0 } } as never;
      },
    },
    categories: {
      listAll: async (options) => (calls.listAll.push(options), categories as unknown as CatalogCategoryRecord[]),
      findByIds: async (ids) => categories.filter((c) => ids.includes(c.id)) as unknown as CatalogCategoryRecord[],
    },
    pages: {
      findByIds: async (ids) => (calls.findByIds.push([...ids]), pages.filter((p) => ids.includes(p.id)) as unknown as CmsPageRecord[]),
      listBySlugs: async (slugs) => (calls.listBySlugs.push([...slugs]), pages.filter((p) => slugs.includes(p.slug)) as unknown as CmsPageRecord[]),
    },
    channels: {
      listAll: async () =>
        [
          { code: 'b', languages: ['pl-pl', 'es-419', 'zh-Hant'] },
          { code: 'a', languages: ['pl-PL', 'en-US'] },
        ] as never,
    },
    lookup: async () => new Set<string>(),
    announcers: [],
    adminNames: async () => new Map(),
    cmsPresent: () => true,
    readImportedPages: async () => [],
    readOverrides: async (_type, ids) => (input.overrides ?? []).filter((o) => ids.includes(o.entityId)),
    ...input.deps,
  });
  const dry = (rows: readonly SeoMetaSheetRow[]) => service.importOverrides(rows, { dryRun: true });
  return { service, calls, dry };
}

const row = (over: Partial<SeoMetaSheetRow> = {}): SeoMetaSheetRow => ({
  entityType: 'category',
  key: 'valves',
  language: 'pl-PL',
  cells: { title: { op: 'set', value: 'Zawory' } },
  ...over,
});

describe('the conflicts of an undo', () => {
  it('name a CMS page by its id alone while CMS is off, whose port is not asked then', async () => {
    const conflicts = [{ entityType: 'cms_page', entityId: ABOUT, language: 'pl-PL', reason: 'changed_since_operation' }];
    const { service, calls } = world({
      deps: { cmsPresent: () => false, commandBus: { run: async () => ({ reverted: 0, conflictCount: 1, conflicts, undoStatus: 'none' }) as never } },
    });
    expect((await service.revertImport(uuid(99))).conflicts.map((c) => c.key)).toEqual([null]);
    expect(calls.findByIds).toEqual([]);
  });

  it('asks which of the import’s pages still exist, each once, and not about CMS pages while CMS is off', async () => {
    const asked: Array<[string, readonly string[]]> = [];
    const deps = (cms: boolean): Partial<SeoMetaImportServiceDeps> => ({
      cmsPresent: () => cms,
      readImportedPages: async () => [{ entityType: 'category', entityId: LODZ }, { entityType: 'cms_page', entityId: ABOUT }],
      lookup: async (entityType, ids) => (asked.push([entityType, ids]), new Set(ids)),
      commandBus: { run: async () => ({ reverted: 2, conflictCount: 0, conflicts: [], undoStatus: 'reverted' }) as never },
    });
    await world({ deps: deps(false) }).service.revertImport(uuid(99));
    expect(asked.splice(0)).toEqual([['category', [LODZ]]]);
    await world({ deps: deps(true) }).service.revertImport(uuid(99));
    expect(asked).toEqual([['category', [LODZ]], ['cms_page', [ABOUT]]]);
  });

  it('name each page by the key the export writes, null where the page is gone', async () => {
    const gone = uuid(98);
    const conflict = (entityType: string, entityId: string, language = 'pl-PL') => ({ entityType, entityId, language, reason: 'changed_since_operation' });
    const conflicts = [conflict('category', LODZ), conflict('category', LODZ, 'en-US'), conflict('cms_page', ABOUT), conflict('category', gone), conflict('cms_page', gone)];
    const { service, calls } = world({
      deps: { commandBus: { run: async () => ({ reverted: 0, conflictCount: 5, conflicts, undoStatus: 'none' }) as never } },
    });
    const result = await service.revertImport(uuid(99));
    expect(result.conflicts.map((c) => c.key)).toEqual(['łódź', 'łódź', 'about', null, null]);
    expect(calls.findByIds).toEqual([[ABOUT, gone]]);
  });
});

describe('which page a row names', () => {
  it('a category by its key, normalised as the key is stored: NFC, lower case', async () => {
    const { dry, calls } = world();
    const report = await dry([row({ key: 'Ło\u0301dz\u0301' }), row({ key: 'VALVES' })]);
    expect(report.errors).toEqual([]);
    expect(report.outcomes.created).toBe(2);
    // Not deleted, whether active or not.
    expect(calls.listAll).toEqual([{ liveOnly: true }]);
  });

  it('by id within its own page type, the id winning over another key', async () => {
    const report = await world().dry([
      row({ id: VALVES.toUpperCase(), key: 'łódź' }),
      row({ id: LODZ }),
      row({ entityType: 'cms_page', id: VALVES }),
      row({ id: CONTACT }),
      row({ id: 'not-a-uuid' }),
      row({ entityType: 'cms_page', id: 'not-a-uuid' }),
    ]);
    expect(report.outcomes).toMatchObject({ created: 2, refused: 4 });
    expect(report.errors.map((e) => [e.index, e.code])).toEqual([2, 3, 4, 5].map((index) => [index, 'not_found']));
    expect(report.warnings).toEqual([
      { kind: 'key_differs', index: 0 },
      { kind: 'key_differs', index: 1 },
    ]);
  });

  it('a CMS page by its slug, which two pages may share', async () => {
    const cms = { entityType: 'cms_page' };
    const report = await world().dry([row({ ...cms, key: 'contact' }), row({ ...cms, key: 'about' }), row({ ...cms, key: 'about', id: ABOUT }), row({ ...cms, key: 'nowhere' }), row({ ...cms, key: '' })]);
    expect(report.outcomes).toMatchObject({ created: 2, refused: 3 });
    expect(report.errors).toEqual([
      { index: 1, code: 'ambiguous_key' },
      { index: 3, code: 'not_found' },
      { index: 4, code: 'missing_identity' },
    ]);
    expect(report.warnings).toEqual([]);
  });

  it('refuses a product, another page type and a language the editor would not take', async () => {
    const report = await world().dry([
      row({ entityType: 'product' }),
      row({ entityType: 'Category' }),
      row({ language: 'p' }),
      row({ language: 'pl-PL-extra' }),
      row({ language: 'es-419' }),
      row({ language: 'zh-Hant' }),
    ]);
    expect(report.errors.map((e) => e.code)).toEqual(['product_in_products_file', 'invalid_entity_type', 'invalid_language', 'invalid_language']);
    expect(report.outcomes).toMatchObject({ created: 2, refused: 4 });
  });
});

describe('which override a row addresses', () => {
  it('the exact spelling, else the one that differs in case, else none: ambiguous', async () => {
    const { dry } = world({ overrides: [stored(VALVES, 'pl-PL', { title: 'A' }), stored(VALVES, 'pl-pl', { title: 'B' }), stored(LODZ, 'pl-pl', { title: 'C' })] });
    const title = (value: string) => ({ title: { op: 'set' as const, value } });
    const report = await dry([
      row({ language: 'pl-PL', cells: title('A') }),
      row({ language: 'pl-pl', cells: title('B') }),
      row({ language: 'PL-PL', cells: title('A') }),
      row({ key: 'łódź', language: 'PL-pl', cells: title('C') }),
    ]);
    expect(report.outcomes).toMatchObject({ unchanged: 3, refused: 1 });
    expect(report.errors).toEqual([{ index: 2, code: 'ambiguous_language' }]);
  });

  it('a new one is spelt as the first channel, by code, spells the language', async () => {
    const { service, calls } = world();
    await service.importOverrides([row({ language: 'PL-pl' })], { dryRun: false, source: 'test' });
    expect(calls.commands).toHaveLength(1);
    expect(calls.commands[0]).toMatchObject({ action: 'seo_meta_override.import', objectType: 'seo_meta_import', callerSource: 'test' });
    // Two spellings of one language nobody stored are the same new override.
    const report = await service.importOverrides([row({ language: 'PL-pl' }), row(), row({ language: 'xx-XX' }), row({ language: 'xx-xx' })], { dryRun: true });
    expect(report.errors.map((e) => e.code)).toEqual(Array(4).fill('DUPLICATE_IN_FILE'));
  });

  it('refuses every row of one override, whether named by id or by key', async () => {
    const report = await world().dry([row(), row({ key: 'łódź' }), row({ id: VALVES, key: 'other' })]);
    // A refused row is not warned about as well.
    expect(report.warnings).toEqual([]);
    expect(report.errors).toEqual([
      { index: 0, code: 'DUPLICATE_IN_FILE' },
      { index: 2, code: 'DUPLICATE_IN_FILE' },
    ]);
    expect(report.outcomes).toMatchObject({ created: 1, refused: 2 });
  });

  it('writes a language no channel offers, and warns once', async () => {
    const report = await world().dry([row({ language: 'de-DE' }), row({ key: 'łódź', language: 'de-DE' }), row()]);
    expect(report.outcomes.created).toBe(3);
    expect(report.warnings).toEqual([{ kind: 'language_not_offered', language: 'de-DE', rows: 2 }]);
  });
});

describe('what a row does', () => {
  const set = (value: string) => ({ op: 'set' as const, value });
  const inherit = { op: 'inherit' as const };

  it('creates, updates, removes or leaves an override, judged over its whole row', async () => {
    const pages = Array.from({ length: 7 }, (_, i) => ({ id: uuid(100 + i), slug: `c${i}` }));
    const { dry } = world({
      categories: pages,
      overrides: [
        stored(uuid(101), 'pl-PL', { title: 'Old' }),
        stored(uuid(102), 'pl-PL', { title: 'Old' }),
        // A value the row does not name is kept, and keeps the override.
        stored(uuid(103), 'pl-PL', { title: 'Old', ogImageUrl: '/a.png' }),
        stored(uuid(104), 'pl-PL', { ogImageUrl: '/a.png' }),
        // An override that holds nothing is not removed by a row that changes nothing.
        stored(uuid(105), 'pl-PL'),
      ],
    });
    const outcomes: Record<string, unknown>[] = [];
    const cells = [{ title: set('New') }, { title: set('New') }, { title: inherit }, { title: inherit }, {}, { title: inherit, description: inherit }, { title: inherit }];
    for (const [i, c] of cells.entries()) outcomes.push((await dry([row({ key: `c${i}`, cells: c })])).outcomes);
    const only = (outcome: string) => ({ created: 0, updated: 0, removed: 0, unchanged: 0, refused: 0, [outcome]: 1 });
    expect(outcomes).toEqual(['created', 'updated', 'removed', 'updated', 'unchanged', 'unchanged', 'unchanged'].map(only));
  });

  it('a value without a column in the file’s table counts too', async () => {
    const { dry } = world({
      overrides: [stored(VALVES, 'pl-PL', { title: 'Old', ogImageUrl: '/a.png' })],
      deps: { columns: SEO_META_SHEET_VALUE_COLUMNS.filter((c) => c.field !== 'ogImageUrl') },
    });
    expect((await dry([row({ cells: { title: inherit } })])).outcomes.updated).toBe(1);
    expect((await dry([row({ cells: { ogImageUrl: inherit } })])).fieldErrors).toEqual([{ index: 0, column: 'ogImageUrl', code: 'not_supported' }]);
  });

  it('refuses a bad cell on its own and applies the row’s others', async () => {
    const report = await world().dry([
      row({ cells: { title: set('x'.repeat(161)), description: set('Good'), ogImageUrl: set('javascript:alert(1)'), ogTitle: { op: 'empty' } as never, ogDescription: set('') } }),
      row({ key: 'łódź', cells: { ogImageUrl: set('https://user:pass@img.test/a.png') } }),
    ]);
    expect(report.fieldErrors).toEqual([
      { index: 0, column: 'title', code: 'too_long' },
      { index: 0, column: 'ogImageUrl', code: 'unsafe_url' },
      { index: 0, column: 'ogTitle', code: 'not_emptyable' },
      { index: 0, column: 'ogDescription', code: 'invalid' },
      { index: 1, column: 'ogImageUrl', code: 'unsafe_url' },
    ]);
    expect(report.outcomes).toEqual({ created: 1, updated: 0, removed: 0, unchanged: 1, refused: 0 });
  });

  it('checks the robots directive and the canonical page, and leaves one stored in its own form unchanged (220)', async () => {
    const gone = uuid(77);
    const { dry } = world({
      overrides: [stored(VALVES, 'pl-PL', { robots: 'NOINDEX, FOLLOW', canonical: `category:${LODZ}` })],
      deps: { lookup: async (_type, ids) => new Set(ids.filter((id) => id === LODZ)) },
    });
    const outcome = async (cells: SeoMetaSheetRow['cells']) => (await dry([row({ cells })])).outcomes;
    expect(await outcome({ robots: set('noindex, follow'), canonical: set(`category:${LODZ.toUpperCase()}`) })).toMatchObject({ unchanged: 1 });
    expect(await outcome({ robots: set('index, nofollow') })).toMatchObject({ updated: 1 });
    expect(await outcome({ robots: inherit })).toMatchObject({ updated: 1 });
    expect(await outcome({ robots: inherit, canonical: inherit })).toMatchObject({ removed: 1 });
    // A path is taken as written: which page it leads to is not asked here.
    expect(await outcome({ canonical: set('/en/c/drills') })).toMatchObject({ updated: 1 });

    const refusal = async (cells: SeoMetaSheetRow['cells']) => (await dry([row({ cells: { title: set('New'), ...cells } })])).fieldErrors.map(({ column, code }) => [column, code]);
    expect(await refusal({ robots: set('noindex') })).toEqual([['robots', 'invalid_robots']]);
    for (const [cell, code] of [
      ['https://shop.test/c/drills', 'canonical_malformed'],
      ['//evil.test', 'canonical_unsafe_path'],
      ['/en/c/drills?page=2', 'canonical_has_query'],
      ['/api/v1/x', 'canonical_protected_path'],
      [`/${'a'.repeat(2_048)}`, 'canonical_too_long'],
      [`category:${VALVES}`, 'canonical_target_self'],
      [`category:${gone}`, 'canonical_target_missing'],
    ] as const) {
      expect(await refusal({ canonical: set(cell) }), cell.slice(0, 40)).toEqual([['canonical', code]]);
    }
  });

  it('warns once per column about texts longer than they are displayed', async () => {
    const report = await world().dry([
      row({ cells: { title: set('x'.repeat(61)), description: set('x'.repeat(160)) } }),
      row({ key: 'łódź', cells: { title: set('x'.repeat(61)) } }),
    ]);
    expect(report.warnings).toEqual([{ kind: 'seo_display_length', column: 'title', limit: 60, rows: 2, firstIndexes: [0, 1] }]);
  });
});

describe('the run', () => {
  it('a dry run runs no Command, nor does a file without an accepted row', async () => {
    const { service, calls } = world();
    expect(await service.importOverrides([row({ key: 'łódź' })], { dryRun: true })).toMatchObject({ dryRun: true, importId: null });
    expect(await service.importOverrides([row({ key: 'none' })], { dryRun: false })).toMatchObject({ dryRun: false, importId: null, outcomes: { refused: 1 } });
    expect(calls.commands).toEqual([]);
  });

  it('a row found unchanged is still the Command’s to decide', async () => {
    const { service } = world({ overrides: [stored(VALVES, 'pl-PL', { title: 'Zawory' })] });
    expect((await service.importOverrides([row()], { dryRun: true })).outcomes).toMatchObject({ unchanged: 1 });
    // The Command here answers that the override was gone by then.
    expect((await service.importOverrides([row()], { dryRun: false })).outcomes).toMatchObject({ created: 1, unchanged: 0 });
  });

  it('refuses more rows than a file may hold, before it reads anything', async () => {
    const { dry, calls } = world();
    await expect(dry(Array(SEO_META_SHEET_ROWS_MAX + 1).fill(row()))).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(calls.listAll).toEqual([]);
  });

  it('lists at most 1 000 refusals of a kind and counts them all', async () => {
    const report = await world().dry([...Array(1_200).fill(row({ key: 'nowhere' })), row({ cells: { nope: { op: 'inherit' } } })]);
    expect(report.errors).toHaveLength(1_000);
    expect(report.outcomes.refused).toBe(1_200);
    expect(report.truncated).toEqual({ errors: 1_200, fieldErrors: 1 });
  });

  it('gives each check the row’s page and language, and looks each page type up once per 1 000 rows', async () => {
    const pages = Array.from({ length: 2_500 }, (_, i) => ({ id: uuid(10_000 + i), slug: `c${i}` }));
    const lookups: number[] = [];
    const seen: unknown[] = [];
    const target = { entityType: 'category' as const, entityId: VALVES };
    const { dry, calls } = world({
      categories: pages,
      deps: {
        lookup: async (_type, ids) => (lookups.push(ids.length), new Set(ids)),
        bindings: new Map([
          ...SEO_COLUMN_BINDINGS,
          [
            'title',
            seoColumnBinding('title', {
              needs: () => [target],
              check: (cell, facts) => {
                if (seen.length === 0) seen.push(cell.page, cell.scope);
                return facts.pageExists(target) ? { ok: true, op: cell.op } : { ok: false, code: 'target_missing' };
              },
            }),
          ],
        ]),
      },
    });
    const report = await dry(pages.map((page) => row({ key: page.slug, language: 'PL-pl' })));
    expect(report.outcomes.created).toBe(2_500);
    expect(lookups).toEqual([1, 1, 1]);
    expect(seen).toEqual([{ entityType: 'category', entityId: pages[0]!.id }, { kind: 'language', language: 'pl-PL' }]);
    expect(calls.listAll).toHaveLength(1);
  });

  it('reads CMS pages by at most 1 000 slugs or ids at a time', async () => {
    const { dry, calls } = world();
    await dry(Array.from({ length: 1_500 }, (_, i) => row({ entityType: 'cms_page', key: `p${i}` })));
    expect(calls.listBySlugs.map((c) => c.length)).toEqual([1_000, 500]);
    expect(calls.findByIds).toEqual([]);
  });
});
