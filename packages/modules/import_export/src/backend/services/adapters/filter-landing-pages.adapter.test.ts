import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FILTER_LANDING_PAGE_CSV_COLUMNS,
  FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX,
  FILTER_LANDING_PAGE_IMPORT_ROWS_MAX,
  parseCsv,
  type FilterLandingPageCsvRow,
  type FilterLandingPageImportReport,
} from '@endora-commerce/contracts';

const present = new Set<string>(['filter_landing_pages']);

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: (id: string) => present.has(id) } };
});

const { ImportExportService } = await import('../import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * The filter landing pages file in the import/export centre (`specs/218-filter-landing-pages/`
 * T082; `contracts/csv-format.md`): its columns, cells, row numbers and size, and the entity's
 * presence. What a row means is the owner's (T080).
 */

const ENTITY = 'filter-landing-pages';
const row: FilterLandingPageCsvRow = {
  channel: 'web',
  code: 'bosch',
  language: 'pl-PL',
  category: '22222222-2222-4222-8222-222222222222',
  filters: 'brand=bosch',
  active: 'true',
  position: 0,
  slug: 'bosch',
  title: 'Bosch',
  metaDescription: null,
  heading: 'Wiertarki Bosch',
};
const EMPTY: FilterLandingPageImportReport = { created: 0, updated: 0, unchanged: 0, refused: 0, warned: 0, rows: [] };

const exportRows = vi.fn();
const importRows = vi.fn();
const service = new ImportExportService({ filterLandingPages: { exportRows }, filterLandingPageCommands: { importRows } } as unknown as Ports);

beforeEach(() => {
  present.add('filter_landing_pages');
  exportRows.mockReset().mockResolvedValue({ rows: [row], next: null });
  importRows.mockReset().mockResolvedValue(EMPTY);
});

describe('the export', () => {
  it('writes the columns in order, paging until the owner has no more', async () => {
    exportRows.mockResolvedValueOnce({ rows: [row], next: 'more' }).mockResolvedValueOnce({ rows: [{ ...row, language: 'en-US', active: 'false', position: 12 }], next: null });
    const lines = parseCsv(await service.exportToCsv(ENTITY));
    expect(lines).toEqual([
      ['channel', 'code', 'language', 'category', 'filters', 'active', 'position', 'slug', 'title', 'metaDescription', 'heading'],
      ['web', 'bosch', 'pl-PL', row.category, 'brand=bosch', 'true', '0', 'bosch', 'Bosch', '', 'Wiertarki Bosch'],
      ['web', 'bosch', 'en-US', row.category, 'brand=bosch', 'false', '12', 'bosch', 'Bosch', '', 'Wiertarki Bosch'],
    ]);
    expect(exportRows.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'more']);
  });

  it('takes the channel, the category and the active flag as filters', async () => {
    await service.exportFile(ENTITY, { salesChannelId: row.category, isActive: 'false', other: 'x' });
    expect(exportRows).toHaveBeenCalledWith({ salesChannelId: row.category, isActive: false }, null, expect.any(Number));
    await expect(service.exportFile(ENTITY, { categoryId: 'drills' })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('the import', () => {
  it('reads back exactly the cells an export wrote', async () => {
    const odd = { ...row, title: '=SUM(A1)', heading: '+ 1, "quoted"', metaDescription: '-10% \n@all ', slug: '-x', filters: 'brand=a%3Bb | c ' };
    exportRows.mockResolvedValue({ rows: [odd], next: null });
    await service.importFromCsv(ENTITY, await service.exportToCsv(ENTITY), { dryRun: true });
    expect(importRows).toHaveBeenCalledWith([odd], expect.objectContaining({ dryRun: true }));
  });

  it('says nothing for an empty shared cell or an absent column, and "none" for an empty description', async () => {
    await service.importFromCsv(ENTITY, 'channel,code,language,slug,title,heading,active,category\nweb,a,pl-PL,a,A,A,,\n');
    expect(importRows.mock.calls[0]![0]).toEqual([{ channel: 'web', code: 'a', language: 'pl-PL', slug: 'a', title: 'A', heading: 'A' }]);
    await service.importFromCsv(ENTITY, 'channel,code,language,slug,title,heading,metaDescription\nweb,a,pl-PL,a,A,A,\n');
    expect(importRows.mock.calls[1]![0]).toEqual([expect.objectContaining({ metaDescription: null })]);
  });

  it('refuses a cell outside the grammar by its row number and hands over the rest', async () => {
    importRows.mockResolvedValue({
      ...EMPTY,
      created: 1,
      refused: 1,
      warned: 1,
      importId: 'import-1',
      rows: [
        { line: 1, outcome: 'created', warnings: [{ code: 'no_matching_products', message: 'Nothing.' }] },
        { line: 2, outcome: 'refused', code: 'duplicate_row', details: { line: 1 }, message: 'Again.' },
      ],
    });
    const csv = 'channel,code,language,slug,title,heading,active\nweb,a,pl-PL,a,A,A,maybe\nweb,b,pl-PL,b,B,B,true\nweb,b,pl-PL,c,C,C,true\nweb,d,pl-PL,d,,D,\n';
    const report = await service.importFromCsv(ENTITY, csv, { fileName: 'pages.csv', language: 'pl' });
    expect(importRows).toHaveBeenCalledWith(expect.any(Array), { dryRun: false, fileName: 'pages.csv', language: 'pl' });
    expect(report).toMatchObject({ imported: 1, errors: [], importId: 'import-1', summary: { created: 1, updated: 0, unchanged: 0, refused: 3 } });
    expect(report.rows).toEqual([
      expect.objectContaining({ rowNumber: 2, outcome: 'refused', code: 'VALIDATION_FAILED', details: { column: 'active' } }),
      { rowNumber: 3, outcome: 'created', warnings: ['no_matching_products'], warningMessages: [{ code: 'no_matching_products', message: 'Nothing.' }] },
      { rowNumber: 4, outcome: 'refused', code: 'duplicate_row', details: { rowNumber: 3 }, message: 'Again.' },
      expect.objectContaining({ rowNumber: 5, outcome: 'refused', code: 'VALIDATION_FAILED', details: { column: 'title' } }),
    ]);
  });

  it('refuses a column the format does not have and a file without a required one', async () => {
    await expect(service.importFromCsv(ENTITY, `${FILTER_LANDING_PAGE_CSV_COLUMNS.join(',')},intro\n`)).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.importFromCsv(ENTITY, 'channel,code\nweb,a\n')).rejects.toMatchObject({ statusCode: 400 });
    expect(importRows).not.toHaveBeenCalled();
  });

  it(`holds at most ${FILTER_LANDING_PAGE_IMPORT_ROWS_MAX} rows, and lists at most ${FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX} it refused itself`, async () => {
    const file = (rows: number) => `channel,code,language,slug,title,heading\n${'web,a,pl-PL,a,,A\n'.repeat(rows)}`;
    await expect(service.importFromCsv(ENTITY, file(FILTER_LANDING_PAGE_IMPORT_ROWS_MAX + 1))).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    const report = await service.importFromCsv(ENTITY, file(FILTER_LANDING_PAGE_IMPORT_ROWS_MAX));
    expect(report.rows).toHaveLength(FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX);
    expect(report.rowsTruncated).toBe(FILTER_LANDING_PAGE_IMPORT_ROWS_MAX - FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX);
    expect(importRows).not.toHaveBeenCalled();
  });

  it('keeps the cap over its own refusals and the owner’s together, refused rows first', async () => {
    const owned = Array.from({ length: FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX }, (_, i) => ({ line: i + 1, outcome: i === 999 ? ('refused' as const) : ('created' as const) }));
    importRows.mockResolvedValue({ ...EMPTY, created: 1_499, refused: 1, rows: owned, truncated: 500 });
    const report = await service.importFromCsv(ENTITY, `channel,code,language,slug,title,heading\n${'web,a,pl-PL,a,A,A\n'.repeat(1_500)}web,a,pl-PL,a,,A\nweb,a,pl-PL,a,,A\n`);
    expect(report.rows).toHaveLength(FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX);
    expect(report.rowsTruncated).toBe(502);
    expect(report.rows!.filter(({ outcome }) => outcome === 'refused').map(({ rowNumber }) => rowNumber)).toEqual([1_001, 1_502, 1_503]);
  });
});

/** Issue #3006 — a landing pages file saved with semicolons, as Excel on a Polish Windows writes "CSV UTF-8". */
describe('a semicolon-separated file (#3006)', () => {
  it('reads its columns, a bare comma and a quoted semicolon in a cell being text', async () => {
    const csv =
      '\uFEFFchannel;code;language;category;filters;slug;title;heading\r\n' +
      `web;bosch;pl-PL;${row.category};brand=bosch;bosch;"Bosch; wiertarki";Wiertarki, Bosch\r\n`;
    const report = await service.importFromCsv(ENTITY, csv, { dryRun: true });
    expect(report.errors).toEqual([]);
    expect(importRows.mock.calls[0]![0]).toEqual([
      { channel: 'web', code: 'bosch', language: 'pl-PL', category: row.category, filters: 'brand=bosch', slug: 'bosch', title: 'Bosch; wiertarki', heading: 'Wiertarki, Bosch' },
    ]);
  });

  it('reads back exactly the cells an export wrote, re-saved with semicolons', async () => {
    const exported = parseCsv(await service.exportToCsv(ENTITY));
    const quote = (cell: string): string => (/[;"\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
    const resaved = exported.map((line) => line.map(quote).join(';')).join('\r\n');
    await service.importFromCsv(ENTITY, resaved, { dryRun: true });
    expect(importRows).toHaveBeenCalledWith([row], expect.objectContaining({ dryRun: true }));
  });
});

describe('who is offered the entity', () => {
  it('gates the export on :read and the import on :write', async () => {
    const offered = async (code: string) => (await service.listEntities(async (held) => held === code)).map(({ name, canExport, canImport }) => ({ name, canExport, canImport }));
    expect(await offered('filter_landing_pages:read')).toEqual([{ name: ENTITY, canExport: true, canImport: false }]);
    expect(await offered('filter_landing_pages:write')).toEqual([{ name: ENTITY, canExport: false, canImport: true }]);
  });

  it('withdraws it while filter_landing_pages is off', async () => {
    present.delete('filter_landing_pages');
    expect(await service.listEntities(async () => true)).toEqual([]);
    await expect(service.exportToCsv(ENTITY)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.importFromCsv(ENTITY, 'channel\n')).rejects.toMatchObject({ statusCode: 404 });
  });
});
