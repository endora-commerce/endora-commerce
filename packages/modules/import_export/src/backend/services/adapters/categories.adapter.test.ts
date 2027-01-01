import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, parseCsv, type BulkImportReport, type CategoryImportRow } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: () => true } };
});

const { ImportExportService } = await import('../import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * Feature 214 (T045; `specs/214-category-url-keys/contracts/csv-format.md`, research R-12, ruling
 * OQ-3) — the categories file's URL-key columns over fake ports: the export writes `id` first and one
 * `urlKey@<channel code>` column per sales channel followed by one `urlKey@<channel code>/<language>`
 * per channel language, holding the category's own keys only; the import reads them with the products
 * file's grammar (channel codes and languages case-insensitive, an unknown channel, a language not
 * offered or a scope named twice refuse the whole file), `INHERIT` removes the own key, an empty cell
 * changes nothing, `NULL` is a row error, `urlKey` alone is the Global column and `slug` with
 * `urlKey` refuses the file. The database half is
 * `backend/test/integration/import_export/categories-url-keys.test.ts`.
 */
const WEB = '00000000-0000-4000-8000-0000000000b1';
const B2B = '00000000-0000-4000-8000-0000000000b2';
const TOOLS = '00000000-0000-4000-8000-000000000011';
const DRILLS = '00000000-0000-4000-8000-000000000012';

const CHANNELS = [
  // Out of code order on purpose: the export orders by code.
  { id: WEB, code: 'web', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' },
  { id: B2B, code: 'b2b', languages: [], defaultLanguage: 'pl-PL' },
];

const CATEGORIES = [
  { id: DRILLS, slug: 'drills', parentCategoryId: TOOLS, sortOrder: 2, name: { 'en-US': 'Drills' }, isActive: true },
  { id: TOOLS, slug: 'tools', parentCategoryId: null, sortOrder: 1, name: { 'en-US': 'Tools' }, isActive: false },
];

interface Rig {
  ports: Ports;
  calls: CategoryImportRow[][];
  channelReads: () => number;
}

function rig(options: { report?: (rows: readonly CategoryImportRow[]) => BulkImportReport } = {}): Rig {
  const calls: CategoryImportRow[][] = [];
  let channelReads = 0;
  const ports = {
    catalogCategories: { listAll: async () => CATEGORIES },
    salesChannels: {
      listAll: async () => {
        channelReads += 1;
        return CHANNELS;
      },
    },
    catalogBulkImport: {
      exportCategoryUrlKeys: async () => [
        { categoryId: DRILLS, channelId: WEB, languageCode: 'en-US', key: 'power-drills' },
        { categoryId: DRILLS, channelId: B2B, languageCode: null, key: 'b2b-drills' },
        { categoryId: TOOLS, channelId: WEB, languageCode: null, key: 'web-tools' },
        // An orphan (a language the channel no longer offers) has no column, so it is not exported.
        { categoryId: TOOLS, channelId: WEB, languageCode: 'de-DE', key: 'werkzeuge' },
      ],
      importCategories: async (rows: readonly CategoryImportRow[]) => {
        calls.push([...rows]);
        return options.report?.(rows) ?? { imported: rows.length, errors: [] };
      },
    },
  } as unknown as Ports;
  return { ports, calls, channelReads: () => channelReads };
}

const service = (r: Rig) => new ImportExportService(r.ports);
const csv = (...lines: string[]) => lines.join('\n');

describe('214 T045 — the categories export carries id and the URL-key columns', () => {
  it('starts the header with id and adds one column per channel, then its languages, channels by code', async () => {
    const [header] = parseCsv(await service(rig()).exportToCsv('categories'));
    expect(header).toEqual([
      'id',
      'slug',
      'parent_slug',
      'sort_order',
      'name_en',
      'is_active',
      'urlKey@b2b',
      'urlKey@b2b/pl-PL',
      'urlKey@web',
      'urlKey@web/pl-PL',
      'urlKey@web/en-US',
    ]);
  });

  it("writes every category's id and its own keys only — empty where it inherits", async () => {
    const [, ...rows] = parseCsv(await service(rig()).exportToCsv('categories'));
    expect(rows).toEqual([
      [DRILLS, 'drills', 'tools', '2', 'Drills', 'true', 'b2b-drills', '', '', '', 'power-drills'],
      [TOOLS, 'tools', '', '1', 'Tools', 'false', '', '', 'web-tools', '', ''],
    ]);
  });
});

describe('214 T045 — the categories import reads the URL-key columns', () => {
  it('passes the row id and the scoped keys, channel codes and languages compared case-insensitively', async () => {
    const r = rig();
    const report = await service(r).importFromCsv(
      'categories',
      csv(
        'id,slug,parent_slug,sort_order,name_en,urlKey@WEB,urlKey@web/EN-us,urlKey@b2b/pl-pl',
        `${TOOLS},tools,,1,Tools,Web-Tools,INHERIT,`,
        ',hammers,tools,3,Hammers,,web-hammers,b2b-hammers',
      ),
    );
    expect(report.errors).toEqual([]);
    expect(r.calls).toEqual([
      [
        {
          id: TOOLS,
          slug: 'tools',
          parentSlug: null,
          sortOrder: 1,
          name: { 'en-US': 'Tools' },
          urlKeys: [
            // Normalised (NFC, lower case); the channel's own spelling of the language.
            { channelId: WEB, languageCode: null, key: 'web-tools', column: 'urlKey@WEB' },
            { channelId: WEB, languageCode: 'en-US', key: null, column: 'urlKey@web/EN-us' },
          ],
        },
        {
          slug: 'hammers',
          parentSlug: 'tools',
          sortOrder: 3,
          name: { 'en-US': 'Hammers' },
          urlKeys: [
            { channelId: WEB, languageCode: 'en-US', key: 'web-hammers', column: 'urlKey@web/EN-us' },
            { channelId: B2B, languageCode: 'pl-PL', key: 'b2b-hammers', column: 'urlKey@b2b/pl-pl' },
          ],
        },
      ],
    ]);
  });

  it('reads no channel when the file has no URL-key column, and passes no urlKeys', async () => {
    const r = rig();
    await service(r).importFromCsv('categories', csv('slug,parent_slug,sort_order,name_en', 'tools,,1,Tools'));
    expect(r.channelReads()).toBe(0);
    expect(r.calls).toEqual([[{ slug: 'tools', parentSlug: null, sortOrder: 1, name: { 'en-US': 'Tools' } }]]);
  });

  it('reads a bare urlKey column as the Global key (an alias of slug)', async () => {
    const r = rig();
    const report = await service(r).importFromCsv('categories', csv('urlKey,parent_slug,sort_order,name_en', 'tools,,1,Tools'));
    expect(report.errors).toEqual([]);
    expect(r.calls).toEqual([[{ slug: 'tools', parentSlug: null, sortOrder: 1, name: { 'en-US': 'Tools' } }]]);
  });

  it('names the urlKey column, not slug, in a refusal of the Global key of an aliased file', async () => {
    const r = rig({ report: () => ({ imported: 1, errors: [], fieldErrors: [{ index: 0, column: 'slug', code: ERROR_CODES.CATEGORY_SLUG_TAKEN }] }) });
    const report = await service(r).importFromCsv('categories', csv(`id,urlKey,parent_slug,sort_order,name_en`, `${TOOLS},taken,,1,Tools`));
    expect(report.fieldErrors).toEqual([{ rowNumber: 2, column: 'urlKey', code: ERROR_CODES.CATEGORY_SLUG_TAKEN }]);
  });

  it('names the urlKey column, not slug, in a redirect-shadow warning of an aliased file (214 T066)', async () => {
    const warning = { kind: 'url_key_shadows_redirect' as const, index: 0, column: 'slug', key: 'tools', ruleIds: ['r-1'] };
    const r = rig({ report: () => ({ imported: 1, errors: [], warnings: [warning] }) });
    const report = await service(r).importFromCsv('categories', csv('urlKey,parent_slug,sort_order,name_en', 'tools,,1,Tools'));
    expect(report.warnings).toEqual([{ ...warning, column: 'urlKey' }]);
  });

  it.each([
    ['an unknown channel code', 'urlKey@nowhere'],
    ['a language the channel does not offer', 'urlKey@web/de-DE'],
    ['a scope named twice after normalisation', 'urlKey@web/en-US,urlKey@WEB/en-us'],
    ['a header outside the grammar', 'urlKey@web;drop'],
    ['slug and urlKey together', 'urlKey'],
  ])('refuses the whole file for %s, and writes nothing', async (_label, extra) => {
    const r = rig();
    const header = `slug,parent_slug,sort_order,name_en,${extra}`;
    const cells = extra.split(',').map(() => 'x');
    await expect(service(r).importFromCsv('categories', csv(header, ['tools', '', '1', 'Tools', ...cells].join(',')))).rejects.toMatchObject({
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
    });
    expect(r.calls).toEqual([]);
  });

  it('refuses a file with neither slug nor urlKey', async () => {
    const r = rig();
    await expect(service(r).importFromCsv('categories', csv('parent_slug,sort_order,name_en', ',1,Tools'))).rejects.toMatchObject({
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
    });
    expect(r.calls).toEqual([]);
  });

  it.each([
    ['NULL (a key is never null)', 'NULL'],
    ['a key outside the grammar', 'not a key!'],
  ])('a key cell holding %s is a row error, and the file applies nothing', async (_label, cell) => {
    const r = rig();
    const report = await service(r).importFromCsv(
      'categories',
      csv('slug,parent_slug,sort_order,name_en,urlKey@web', 'tools,,1,Tools,web-tools', `drills,tools,2,Drills,${cell}`),
    );
    expect(report.imported).toBe(0);
    expect(report.errors).toEqual([expect.objectContaining({ rowNumber: 3, code: ERROR_CODES.VALIDATION_FAILED })]);
    expect(report.errors[0]!.reason).toContain('urlKey@web');
    expect(r.calls).toEqual([]);
  });

  it('round-trips: the exported file imports as the same rows, ids and own keys, and no inherit', async () => {
    const r = rig();
    const exported = await service(r).exportToCsv('categories');
    expect(exported.startsWith('\uFEFFid,')).toBe(true);
    const report = await service(r).importFromCsv('categories', exported);
    expect(report.errors).toEqual([]);
    expect(r.calls).toEqual([
      [
        {
          id: DRILLS,
          slug: 'drills',
          parentSlug: 'tools',
          sortOrder: 2,
          name: { 'en-US': 'Drills' },
          isActive: true,
          urlKeys: [
            { channelId: B2B, languageCode: null, key: 'b2b-drills', column: 'urlKey@b2b' },
            { channelId: WEB, languageCode: 'en-US', key: 'power-drills', column: 'urlKey@web/en-US' },
          ],
        },
        {
          id: TOOLS,
          slug: 'tools',
          parentSlug: null,
          sortOrder: 1,
          name: { 'en-US': 'Tools' },
          isActive: false,
          urlKeys: [{ channelId: WEB, languageCode: null, key: 'web-tools', column: 'urlKey@web' }],
        },
      ],
    ]);
  });
});

/** Issue #3006 — a categories file saved with semicolons, as Excel on a Polish Windows writes "CSV UTF-8". */
describe('the categories import of a semicolon-separated file (#3006)', () => {
  it('reads its columns, the URL-key columns included, after a byte order mark', async () => {
    const r = rig();
    const report = await service(r).importFromCsv(
      'categories',
      '\uFEFF' + csv('slug;parent_slug;sort_order;name_en;urlKey@web', 'tools;;1;Tools, hand;web-tools'),
    );
    expect(report.errors).toEqual([]);
    expect(r.calls).toEqual([
      [
        {
          slug: 'tools',
          parentSlug: null,
          sortOrder: 1,
          name: { 'en-US': 'Tools, hand' },
          urlKeys: [{ channelId: WEB, languageCode: null, key: 'web-tools', column: 'urlKey@web' }],
        },
      ],
    ]);
  });
});
