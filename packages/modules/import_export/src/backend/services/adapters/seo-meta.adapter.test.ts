import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SEO_META_IMPORT_LIST_MAX,
  SEO_META_SHEET_COLUMNS,
  SEO_META_SHEET_ROWS_MAX,
  SEO_META_SHEET_VALUE_COLUMNS,
  importExportImportReportSchema,
  parseCsv,
  type SeoFileColumn,
  type SeoMetaExportRow,
  type SeoMetaImportReport,
  type SeoMetaOverrideCommandPort,
} from '@endora-commerce/contracts';

const present = new Set<string>(['seo', 'catalog', 'cms']);
vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: (id: string) => present.has(id) } };
});

const { ImportExportService } = await import('../import-export-service.js');
const { seoMetaAdapter } = await import('./seo-meta.adapter.js');

/**
 * The SEO metadata sheet in the import/export centre
 * (`specs/216-seo-metadata-import-export/contracts/seo-meta-sheet.md`; T072, T074, T120): the file's
 * header, cells, row numbers and report. What a row means is `seo`'s, behind the faked ports.
 */

const ENTITY = 'seo-meta';
const ID = '21600000-0000-4000-8000-000000000001';
const HEADER = SEO_META_SHEET_COLUMNS.join(',');
const EMPTY: SeoMetaImportReport = {
  dryRun: false,
  outcomes: { created: 0, updated: 0, removed: 0, unchanged: 0, refused: 0 },
  importId: null,
  errors: [],
  fieldErrors: [],
  warnings: [],
};

const importOverrides = vi.fn<SeoMetaOverrideCommandPort['importOverrides']>();
let stored: SeoMetaExportRow[] = [];
const ports = {
  seoMetaOverrides: {
    exportSheetRows: async (cursor: string | null) => {
      const at = Number(cursor ?? 0);
      return { rows: stored.slice(at, at + 2), next: at + 2 < stored.length ? String(at + 2) : null };
    },
  },
  seoMetaOverrideCommands: { importOverrides },
};
const service = new ImportExportService(ports as unknown as ConstructorParameters<typeof ImportExportService>[0]);
const row = (values: SeoMetaExportRow['values'], over: Partial<SeoMetaExportRow> = {}): SeoMetaExportRow => ({
  entityType: 'category',
  id: ID,
  key: 'drills',
  language: 'pl-PL',
  values,
  ...over,
});
const sent = () => importOverrides.mock.calls[0]![0];

beforeEach(() => {
  present.add('seo');
  importOverrides.mockReset();
  importOverrides.mockResolvedValue(EMPTY);
  stored = [];
});

describe('the SEO metadata entity', () => {
  it('is offered to a holder of catalog:write while seo is present, and is unknown otherwise', async () => {
    const offered = async (held: string) => (await service.listEntities(async (code) => code === held)).filter(({ name }) => name === ENTITY);
    expect(await offered('catalog:write')).toEqual([
      { name: ENTITY, exportHeader: [...SEO_META_SHEET_COLUMNS], importHeader: ['entity_type', 'language'], canExport: true, canImport: true },
    ]);
    expect(await offered('catalog:read')).toEqual([]);
    expect(service.refusedToNarrowedProductScopes(ENTITY)).toBe(false);
    present.delete('seo');
    expect(await offered('catalog:write')).toEqual([]);
    await expect(service.exportToCsv(ENTITY)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.importFromCsv(ENTITY, HEADER)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('export', () => {
  it('writes every row the owner answers, page by page, guarded, after a byte order mark', async () => {
    stored = [
      row({ title: '=SUM(A1)', description: 'NULL', ogTitle: null, ogDescription: 'a "b", c', ogImageUrl: '/a.png' }),
      row({ title: '-50%' }, { language: 'en-US' }),
      row({ robots: 'NOINDEX, FOLLOW', canonical: '/en/p/about' }, { language: 'de-DE' }),
      // Only a value the sheet has no column for: still a row.
      row({ later: 'x' }, { entityType: 'cms_page', key: 'about-us' }),
    ];
    const csv = await service.exportToCsv(ENTITY);
    expect(csv.startsWith('\uFEFFentity_type,')).toBe(true);
    expect(parseCsv(csv)).toEqual([
      [...SEO_META_SHEET_COLUMNS],
      ['category', ID, 'drills', 'pl-PL', "'=SUM(A1)", '\\NULL', '', 'a "b", c', '/a.png', '', ''],
      ['category', ID, 'drills', 'en-US', "'-50%", '', '', '', '', '', ''],
      ['category', ID, 'drills', 'de-DE', '', '', '', '', '', 'NOINDEX, FOLLOW', '/en/p/about'],
      ['cms_page', ID, 'about-us', 'pl-PL', '', '', '', '', '', '', ''],
    ]);
  });

  it('reads its own file back as it was stored', async () => {
    stored = [row({ title: '=SUM(A1)', description: 'INHERIT', ogTitle: "'quoted", ogDescription: ' two\nlines ', ogImageUrl: '/a.png', robots: 'INDEX, NOFOLLOW', canonical: 'self' }, { key: '-odd' })];
    await service.importFromCsv(ENTITY, await service.exportToCsv(ENTITY));
    const { key, entityType, id, language, values } = stored[0]!;
    expect(sent()).toEqual([
      { entityType, id, key, language, cells: Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { op: 'set', value }])) },
    ]);
  });
});

describe('the header', () => {
  it.each([
    ['a missing column', 'id,title', [{ code: 'missing_column', column: 'entity_type' }, { code: 'missing_column', column: 'language' }]],
    ['an unknown column', 'entity_type,language,hreflang', [{ code: 'unknown_column', column: 'hreflang' }]],
    ['a column twice', 'entity_type,language,title,title', [{ code: 'duplicate_column', column: 'title' }]],
  ])('refuses the whole file for %s', async (_name, header, issues) => {
    await expect(service.importFromCsv(ENTITY, `${header}\ncategory,pl-PL,A,B`)).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: issues.map((issue) => expect.objectContaining({ path: 'header', ...issue })),
    });
    expect(importOverrides).not.toHaveBeenCalled();
  });

  it('takes any order, a byte order mark, and only the columns the file has', async () => {
    await service.importFromCsv(ENTITY, '\uFEFFtitle,language,key,entity_type\nDrills,pl-PL,drills,category');
    expect(sent()).toEqual([{ entityType: 'category', key: 'drills', language: 'pl-PL', cells: { title: { op: 'set', value: 'Drills' } } }]);
  });
});

describe('import', () => {
  it('sends set and inherit, leaves an empty cell out, and refuses NULL itself', async () => {
    importOverrides.mockResolvedValue({ ...EMPTY, outcomes: { ...EMPTY.outcomes, updated: 2 }, importId: ID, fieldErrors: [{ index: 0, column: 'ogImageUrl', code: 'unsafe_url' }] });
    const report = await service.importFromCsv(ENTITY, `${HEADER}\ncategory,,drills,pl-PL,INHERIT,,NULL,\\INHERIT,x\ncategory,,saws,pl-PL,NULL,'=1,,,`, { fileName: 'seo.csv' });
    expect(sent().map(({ cells }) => cells)).toEqual([
      { title: { op: 'inherit' }, ogDescription: { op: 'set', value: 'INHERIT' }, ogImageUrl: { op: 'set', value: 'x' } },
      { description: { op: 'set', value: '=1' } },
    ]);
    expect(importOverrides.mock.calls[0]![1]).toEqual({ dryRun: false, fileName: 'seo.csv' });
    expect(report.fieldErrors).toEqual([
      { rowNumber: 2, column: 'ogTitle', code: 'not_emptyable' },
      { rowNumber: 2, column: 'ogImageUrl', code: 'unsafe_url' },
      { rowNumber: 3, column: 'title', code: 'not_emptyable' },
    ]);
  });

  it('answers the owner\'s report by spreadsheet row, in the centre\'s schema', async () => {
    importOverrides.mockResolvedValue({
      dryRun: true,
      outcomes: { created: 1, updated: 2, removed: 3, unchanged: 4, refused: 5 },
      importId: null,
      errors: [{ index: 0, code: 'not_found' }],
      fieldErrors: [{ index: 1, column: 'title', code: 'too_long' }],
      warnings: [
        { kind: 'seo_display_length', column: 'title', limit: 60, rows: 2, firstIndexes: [1, 6] },
        { kind: 'language_not_offered', language: 'de-DE', rows: 12 },
        { kind: 'key_differs', index: 38 },
      ],
    });
    const report = await service.importFromCsv(ENTITY, `${HEADER}\ncategory,,drills,pl-PL,A,,,,`, { dryRun: true });
    expect(report).toEqual({
      dryRun: true,
      imported: 6,
      outcomes: { created: 1, updated: 2, removed: 3, unchanged: 4, refused: 5 },
      importId: null,
      errors: [{ rowNumber: 2, reason: 'not_found', code: 'not_found' }],
      fieldErrors: [{ rowNumber: 3, column: 'title', code: 'too_long' }],
      warnings: [
        { kind: 'seo_display_length', column: 'title', limit: 60, rows: 2, firstRows: [3, 8] },
        { kind: 'language_not_offered', language: 'de-DE', rows: 12 },
        { kind: 'key_differs', rowNumber: 40 },
      ],
    });
    expect(importExportImportReportSchema.parse(report)).toEqual(report);
    expect(importOverrides.mock.calls[0]![1].dryRun).toBe(true);
  });

  it('refuses a file over the row limit before asking the owner', async () => {
    await expect(service.importFromCsv(ENTITY, `entity_type,language\n${'category,pl-PL\n'.repeat(SEO_META_SHEET_ROWS_MAX + 1)}`)).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(importOverrides).not.toHaveBeenCalled();
  });

  it('caps the refused cells of both and counts them all', async () => {
    importOverrides.mockResolvedValue({ ...EMPTY, truncated: { errors: 0, fieldErrors: 1_500 }, fieldErrors: Array.from({ length: SEO_META_IMPORT_LIST_MAX }, (_, index) => ({ index, column: 'title', code: 'too_long' })) });
    const report = await service.importFromCsv(ENTITY, `entity_type,language,ogTitle\n${'category,pl-PL,NULL\n'.repeat(3)}`);
    expect(report.fieldErrors).toHaveLength(SEO_META_IMPORT_LIST_MAX);
    expect(report.truncated).toEqual({ errors: 0, fieldErrors: 1_503 });
  });
});

/** FR-060, FR-064: a later column is a table row and nothing else. */
describe('the column table', () => {
  const extra: SeoFileColumn = { field: 'later', column: 'x-later', position: 5.5, nullCell: 'not_emptyable' };
  const adapter = seoMetaAdapter(ports, { columns: [...SEO_META_SHEET_VALUE_COLUMNS, extra] });

  it('gives a new row its column, guard, NULL refusal and export at its position', async () => {
    expect(adapter.exportHeader.slice(3, 7)).toEqual(['language', 'title', 'x-later', 'description']);
    stored = [row({ later: '=X' })];
    expect((await adapter.exportRows())[0]!.slice(4, 6)).toEqual(['', "'=X"]);
    const record = { entity_type: 'category', key: 'drills', language: 'pl-PL' };
    const report = await adapter.importRows!([{ ...record, 'x-later': "'=X" }, { ...record, 'x-later': 'NULL' }], { header: ['entity_type', 'key', 'language', 'x-later'] });
    expect(sent()[0]!.cells).toEqual({ later: { op: 'set', value: '=X' } });
    expect(report.fieldErrors).toEqual([{ index: 1, column: 'x-later', code: 'not_emptyable' }]);
  });

  it("sends NULL to the owner where the row's nullCell says it is a value", async () => {
    const emptyable = seoMetaAdapter(ports, { columns: [{ ...extra, nullCell: 'empty_value' }] });
    const report = await emptyable.importRows!([{ entity_type: 'category', key: 'drills', language: 'pl-PL', 'x-later': 'NULL' }], { header: ['entity_type', 'key', 'language', 'x-later'] });
    expect(sent()[0]!.cells).toEqual({ later: { op: 'empty' } });
    expect(report.fieldErrors).toEqual([]);
  });
});

/** Issue #3006 — the sheet saved with semicolons, as Excel on a Polish Windows writes "CSV UTF-8". */
describe('a semicolon-separated sheet (#3006)', () => {
  it('reads its columns after a byte order mark, a bare comma in a cell being text', async () => {
    await service.importFromCsv(ENTITY, '\uFEFFentity_type;key;language;title;description;robots\r\ncategory;drills;pl-PL;Wiertarki, wkrętarki;;NOINDEX, FOLLOW\r\n');
    expect(sent()).toEqual([
      {
        entityType: 'category',
        key: 'drills',
        language: 'pl-PL',
        cells: { title: { op: 'set', value: 'Wiertarki, wkrętarki' }, robots: { op: 'set', value: 'NOINDEX, FOLLOW' } },
      },
    ]);
  });
});
