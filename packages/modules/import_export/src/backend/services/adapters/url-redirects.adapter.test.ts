import { describe, expect, it, vi } from 'vitest';
import {
  URL_REDIRECT_CSV_COLUMNS,
  parseCsv,
  type UrlRedirectCsvRow,
  type UrlRedirectExportFilter,
  type UrlRedirectImportReport,
  type UrlRedirectImportRulesOptions,
} from '@endora-commerce/contracts';

const present = new Set<string>(['url_redirects']);

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: (id: string) => present.has(id) } };
});

const { ImportExportService } = await import('../import-export-service.js');
const { urlRedirectsAdapter } = await import('./url-redirects.adapter.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * The URL redirects file in the import/export centre (`specs/213-url-redirects/contracts/csv-format.md`,
 * 213 T077). The rules are `url_redirects`' — read through `urlRedirectRuleReadPort`, written
 * through `urlRedirectRuleCommandPort` — so what is tested here is the file: its columns, its
 * cells, its row numbers and the entity's presence. What a row means is the owner's (T075).
 */

const PRODUCT = '00000000-0000-4000-8000-0000000074b1';
const HIDDEN_PRODUCT = '00000000-0000-4000-8000-0000000074b3';

function rule(overrides: Partial<UrlRedirectCsvRow>): UrlRedirectCsvRow {
  return {
    action: 'upsert',
    channel: 'retail',
    language: '',
    match: 'exact',
    source: '/old',
    query: 'ignore',
    applies: 'always',
    status: '301',
    target_type: 'path',
    target: '/new',
    keep_remainder: 'false',
    enabled: 'true',
    note: '',
    origin: 'manual',
    id: '00000000-0000-4000-8000-000000007401',
    ...overrides,
  };
}

/** The stored rules, as `exportRows` answers them, in its order. */
const STORED: UrlRedirectCsvRow[] = [
  rule({ channel: '', source: '/all-channels', id: '00000000-0000-4000-8000-000000007400' }),
  rule({ source: '/drill', target_type: 'product', target: PRODUCT, status: '308', id: '00000000-0000-4000-8000-000000007402' }),
  rule({ source: '/formula', note: '=SUM(A1:A2)', id: '00000000-0000-4000-8000-000000007403' }),
  rule({ source: '/phone', note: '+48 campaign', id: '00000000-0000-4000-8000-000000007404' }),
  rule({ source: '/minus', note: '-old campaign', id: '00000000-0000-4000-8000-000000007405' }),
  rule({ source: '/at', note: '@spring', id: '00000000-0000-4000-8000-000000007406' }),
  rule({ source: '/gone-page', status: '410', target_type: undefined, target: undefined, id: '00000000-0000-4000-8000-000000007407' }),
  rule({ match: 'prefix', source: '/shop', target: '/store', keep_remainder: 'true', note: 'quote, "and" comma', id: '00000000-0000-4000-8000-000000007408' }),
  rule({ source: '/p/old-drill', target_type: 'product', target: PRODUCT, status: '308', applies: 'if_not_found', origin: 'product', id: '00000000-0000-4000-8000-000000007409' }),
];

interface Harness {
  ports: Ports;
  exportCalls: Array<{ filter: UrlRedirectExportFilter; cursor: string | null; limit: number }>;
  importCalls: Array<{ rows: readonly UrlRedirectCsvRow[]; options: UrlRedirectImportRulesOptions }>;
}

/**
 * Fake owner ports: the export pages {@link STORED} three rows at a time and counts one hidden
 * rule per page; the import reports a row equal to a stored one (by natural key and every
 * column) as `unchanged`, a row with a target `HIDDEN` as refused, and any other as `created`.
 */
function harness(answer?: (rows: readonly UrlRedirectCsvRow[]) => UrlRedirectImportReport): Harness {
  const exportCalls: Harness['exportCalls'] = [];
  const importCalls: Harness['importCalls'] = [];
  const sameAsStored = (row: UrlRedirectCsvRow) =>
    STORED.some((stored) => JSON.stringify({ ...stored, id: undefined }) === JSON.stringify({ ...row, id: undefined }));
  const ports = {
    urlRedirectRules: {
      async exportRows(filter: UrlRedirectExportFilter, cursor: string | null, limit: number) {
        exportCalls.push({ filter, cursor, limit });
        const at = cursor === null ? 0 : Number(cursor);
        const rows = STORED.slice(at, at + 3);
        return { rows, omittedNotVisible: 1, next: at + 3 < STORED.length ? String(at + 3) : null };
      },
    },
    urlRedirectRuleCommands: {
      async importRules(rows: readonly UrlRedirectCsvRow[], options: UrlRedirectImportRulesOptions): Promise<UrlRedirectImportReport> {
        importCalls.push({ rows, options });
        if (answer !== undefined) return answer(rows);
        const outcomes = rows.map((row, i) =>
          row.origin === 'product' || row.origin === 'blog'
            ? { line: i + 1, outcome: 'skipped_read_only' as const }
            : row.target === 'HIDDEN-1'
              ? {
                  line: i + 1,
                  outcome: 'refused' as const,
                  code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND',
                  details: { entityType: 'product', target: 'HIDDEN-1' },
                  message: 'The page this redirect points to no longer exists.',
                }
              : { line: i + 1, outcome: sameAsStored(row) ? ('unchanged' as const) : ('created' as const) },
        );
        const count = (outcome: string) => outcomes.filter((o) => o.outcome === outcome).length;
        return {
          created: count('created'),
          updated: 0,
          unchanged: count('unchanged'),
          deleted: 0,
          skipped: count('skipped_read_only'),
          refused: count('refused'),
          rows: outcomes.filter((o) => o.outcome !== 'created' && o.outcome !== 'unchanged'),
          ...(options.dryRun || count('created') === 0 ? {} : { importId: '00000000-0000-4000-8000-0000000074ff' }),
        };
      },
    },
  } as unknown as Ports;
  return { ports, exportCalls, importCalls };
}

const header = URL_REDIRECT_CSV_COLUMNS.join(',');

describe('url-redirects adapter — the entity (213 T077)', () => {
  it('is the url_redirects module\'s, gated by its read and write codes, with the columns of csv-format.md', () => {
    const adapter = urlRedirectsAdapter(harness().ports);
    expect(adapter.name).toBe('url-redirects');
    expect(adapter.owners).toEqual(['url_redirects']);
    expect(adapter.exportPermission).toBe('url_redirects:read');
    expect(adapter.importPermission).toBe('url_redirects:write');
    expect(adapter.exportHeader).toEqual(URL_REDIRECT_CSV_COLUMNS);
    // Only `source` is a column every file must carry: every other column has a default.
    expect(adapter.importHeader).toEqual(['source']);
  });

  it('is withdrawn while url_redirects is off: not listed, and its slug answers the unknown slug\'s 404', async () => {
    present.delete('url_redirects');
    try {
      const service = new ImportExportService(harness().ports);
      expect((await service.listEntities(async () => true)).map((entity) => entity.name)).not.toContain('url-redirects');
      await expect(service.exportToCsv('url-redirects')).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
      await expect(service.importFromCsv('url-redirects', `${header}\n`)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
      expect(service.exportPermissionFor('url-redirects')).toBeUndefined();
    } finally {
      present.add('url_redirects');
    }
  });

  it('is listed with both directions while url_redirects is on', async () => {
    const service = new ImportExportService(harness().ports);
    expect((await service.listEntities(async () => true)).find((entity) => entity.name === 'url-redirects')).toMatchObject({
      canExport: true,
      canImport: true,
      importHeader: ['source'],
    });
  });
});

describe('url-redirects adapter — export (213 T077)', () => {
  it('pages through the owner\'s rows in its order, entity targets by id, and counts what it left out', async () => {
    const h = harness();
    const file = await new ImportExportService(h.ports).exportFile('url-redirects', {});
    const parsed = parseCsv(file.csv);
    expect(parsed[0]).toEqual([...URL_REDIRECT_CSV_COLUMNS]);
    expect(parsed).toHaveLength(STORED.length + 1);
    expect(parsed.slice(1).map((row) => row[URL_REDIRECT_CSV_COLUMNS.indexOf('source')])).toEqual(STORED.map((row) => row.source));
    const drill = parsed.find((row) => row[URL_REDIRECT_CSV_COLUMNS.indexOf('source')] === '/drill') as string[];
    expect(drill[URL_REDIRECT_CSV_COLUMNS.indexOf('target_type')]).toBe('product');
    expect(drill[URL_REDIRECT_CSV_COLUMNS.indexOf('target')]).toBe(PRODUCT);
    // One hidden rule per page, three pages (review 11): never an id, only the number.
    expect(file.omittedNotVisible).toBe(3);
    expect(file.csv).not.toContain(HIDDEN_PRODUCT);
    expect(h.exportCalls.map((call) => call.cursor)).toEqual([null, '3', '6']);
  });

  it('writes a note beginning with =, +, - or @ so a spreadsheet shows it as text', async () => {
    const file = await new ImportExportService(harness().ports).exportFile('url-redirects', {});
    const notes = parseCsv(file.csv)
      .slice(1)
      .map((row) => row[URL_REDIRECT_CSV_COLUMNS.indexOf('note')]);
    expect(notes).toEqual(expect.arrayContaining(["'=SUM(A1:A2)", "'+48 campaign", "'-old campaign", "'@spring", 'quote, "and" comma']));
  });

  it('hands the rule list\'s filters to the owner', async () => {
    const h = harness();
    await new ImportExportService(h.ports).exportFile('url-redirects', {
      channelId: '00000000-0000-4000-8000-0000000074c1',
      languageCode: 'de',
      origin: 'import',
      enabled: 'false',
    });
    expect(h.exportCalls[0]?.filter).toEqual({
      channelId: '00000000-0000-4000-8000-0000000074c1',
      languageCode: 'de',
      origin: 'import',
      enabled: false,
    });
  });

  it('refuses a filter the rule list would refuse', async () => {
    await expect(new ImportExportService(harness().ports).exportFile('url-redirects', { origin: 'everything' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('url-redirects adapter — import (213 T077)', () => {
  it('imports its own export unchanged, notes beginning with =, +, - and @ included (US2 scenario 9)', async () => {
    const h = harness();
    const service = new ImportExportService(h.ports);
    const file = await service.exportFile('url-redirects', {});
    const report = await service.importFromCsv('url-redirects', file.csv, { dryRun: true, fileName: 'export.csv' });
    // Every cell went back through readCsvCell: the owner receives exactly what it exported.
    expect(h.importCalls[0]?.rows).toEqual(STORED);
    expect(report.summary).toEqual({ created: 0, updated: 0, unchanged: STORED.length - 1, deleted: 0, skipped: 1, refused: 0 });
    expect(report.dryRun).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it('passes a business key verbatim, a bare category Global key included (214 §7.7), and the run options', async () => {
    const h = harness();
    const csv = `source,target_type,target,status\n/tools,category,drills,\n/drill,product,DRILL-1,308\n`;
    await new ImportExportService(h.ports).importFromCsv('url-redirects', csv, { dryRun: false, flattenChains: true, fileName: 'moves.csv' });
    expect(h.importCalls[0]?.rows.map((row) => [row.target_type, row.target, row.status])).toEqual([
      ['category', 'drills', '301'],
      ['product', 'DRILL-1', '308'],
    ]);
    expect(h.importCalls[0]?.options).toEqual({ dryRun: false, flattenChains: true, fileName: 'moves.csv' });
  });

  it('hands the request\'s language to the owner, which words its sentences in it (213 T081a)', async () => {
    const h = harness();
    await new ImportExportService(h.ports).importFromCsv('url-redirects', `source,target_type,target\n/a,path,/b\n`, { fileName: 'f.csv', language: 'pl' });
    expect(h.importCalls[0]?.options).toEqual({ dryRun: false, flattenChains: false, fileName: 'f.csv', language: 'pl' });
  });

  it('carries each warning\'s code and sentence beside the codes (213 T081a)', async () => {
    const h = harness(() => ({
      created: 1,
      updated: 0,
      unchanged: 0,
      deleted: 0,
      skipped: 0,
      refused: 0,
      rows: [
        {
          line: 1,
          outcome: 'created',
          warnings: ['CHAIN_FLATTENED'],
          warningMessages: [{ code: 'CHAIN_FLATTENED', message: 'Przekierowanie łączyło się w łańcuch z innym.' }],
        },
      ],
    }));
    const report = await new ImportExportService(h.ports).importFromCsv('url-redirects', `source,target_type,target\n/a,path,/b\n`, { fileName: 'f.csv', language: 'pl' });
    expect(report.rows).toEqual([
      {
        rowNumber: 2,
        outcome: 'created',
        warnings: ['CHAIN_FLATTENED'],
        warningMessages: [{ code: 'CHAIN_FLATTENED', message: 'Przekierowanie łączyło się w łańcuch z innym.' }],
      },
    ]);
  });

  it('numbers the owner\'s rows as a spreadsheet does and carries their code, details and sentence', async () => {
    const csv = `source,target_type,target\n/a,path,/b\n/hidden,product,HIDDEN-1\n`;
    const report = await new ImportExportService(harness().ports).importFromCsv('url-redirects', csv, { fileName: 'f.csv' });
    expect(report.rows).toEqual([
      {
        rowNumber: 3,
        outcome: 'refused',
        code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND',
        details: { entityType: 'product', target: 'HIDDEN-1' },
        message: 'The page this redirect points to no longer exists.',
      },
    ]);
    expect(report.summary).toMatchObject({ created: 1, refused: 1 });
    expect(report.importId).toBe('00000000-0000-4000-8000-0000000074ff');
    expect(report.imported).toBe(1);
  });

  it('hands a row without target_type to the owner, who reads it from the target (issue #3129)', async () => {
    const h = harness();
    await new ImportExportService(h.ports).importFromCsv('url-redirects', `source,target\n/a,/b\n/c,DRILL-1\n`, { fileName: 'f.csv' });
    expect(h.importCalls[0]?.rows.map((row) => [row.source, row.target_type, row.target])).toEqual([
      ['/a', undefined, '/b'],
      ['/c', undefined, 'DRILL-1'],
    ]);
  });

  it('refuses a row the column grammar refuses, by its own row number, and hands the owner the rest', async () => {
    const h = harness();
    const csv = `source,match,target_type,target,enabled\n/a,regex,path,/b,true\n/c,exact,path,/d,yes\n/e,exact,path,/f,true\n/g,exact,,,true\n`;
    const report = await new ImportExportService(h.ports).importFromCsv('url-redirects', csv, { fileName: 'f.csv' });
    expect(h.importCalls[0]?.rows.map((row) => row.source)).toEqual(['/e']);
    expect(report.rows).toEqual([
      { rowNumber: 2, outcome: 'refused', code: 'VALIDATION_FAILED', details: { column: 'match' }, message: expect.any(String) },
      { rowNumber: 3, outcome: 'refused', code: 'VALIDATION_FAILED', details: { column: 'enabled' }, message: expect.any(String) },
      { rowNumber: 5, outcome: 'refused', code: 'VALIDATION_FAILED', details: { column: 'target' }, message: expect.any(String) },
    ]);
    expect(report.summary).toEqual({ created: 1, updated: 0, unchanged: 0, deleted: 0, skipped: 0, refused: 3 });
  });

  it('maps the owner\'s line back past the rows refused here', async () => {
    const csv = `source,match,target_type,target\n/a,regex,path,/b\n/hidden,exact,product,HIDDEN-1\n`;
    const report = await new ImportExportService(harness().ports).importFromCsv('url-redirects', csv, { fileName: 'f.csv' });
    expect(report.rows?.map((row) => [row.rowNumber, row.code])).toEqual([
      [2, 'VALIDATION_FAILED'],
      [3, 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND'],
    ]);
  });

  it('refuses a column the file format does not have', async () => {
    const h = harness();
    await expect(
      new ImportExportService(h.ports).importFromCsv('url-redirects', `source,target_type,target,regex\n/a,path,/b,x\n`),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: [{ path: 'regex', issue: 'this column is not accepted', code: 'unknown_column', column: 'regex' }],
    });
    expect(h.importCalls).toHaveLength(0);
  });

  // Issue #3130 — the codes the import screen words a refused file by.
  it('names every required column a file lacks, a repeated column, and an empty file', async () => {
    const h = harness();
    const service = new ImportExportService(h.ports);
    await expect(service.importFromCsv('url-redirects', 'note\nx\n')).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: urlRedirectsAdapter(h.ports).importHeader!.map((column) =>
        expect.objectContaining({ path: 'header', code: 'missing_column', column }),
      ),
    });
    await expect(service.importFromCsv('url-redirects', '')).rejects.toMatchObject({
      statusCode: 400,
      details: [{ path: 'body', issue: 'the file is empty', code: 'empty_file' }],
    });
    // The owner of no header check of its own: the service refuses a repeated column, 400 and not a raw error.
    await expect(service.importFromCsv('url-redirects', 'source,target,source\n/a,/b,/c\n')).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: [expect.objectContaining({ path: 'header', code: 'duplicate_column', column: 'source' })],
    });
    expect(h.importCalls).toHaveLength(0);
  });

  it('refuses a file of more than 100 000 rows before the owner is asked', async () => {
    const h = harness();
    const csv = `source\n${'/a\n'.repeat(100_001)}`;
    await expect(new ImportExportService(h.ports).importFromCsv('url-redirects', csv)).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: [expect.objectContaining({ path: 'rows', code: 'too_many_rows', rows: 100_001, max: 100_000 })],
    });
    expect(h.importCalls).toHaveLength(0);
  });

  it('lists rows past the owner\'s cap as a count', async () => {
    const report = await new ImportExportService(
      harness(() => ({ created: 0, updated: 0, unchanged: 0, deleted: 0, skipped: 0, refused: 7_000, rows: [], truncated: 2_000 })).ports,
    ).importFromCsv('url-redirects', `source,status\n/a,410\n`, { fileName: 'f.csv' });
    expect(report.rowsTruncated).toBe(2_000);
  });
});

/** Issue #3006 — a URL redirects file saved with semicolons, as Excel on a Polish Windows writes "CSV UTF-8". */
describe('url-redirects adapter — a semicolon-separated file (#3006)', () => {
  it('reads its columns, a bare comma in a note being text', async () => {
    const h = harness();
    const csv = '\uFEFFsource;target_type;target;status;note\r\n/tools;path;/narzedzia;308;wiosna, 2027\r\n';
    const report = await new ImportExportService(h.ports).importFromCsv('url-redirects', csv, { dryRun: true, fileName: 'pl.csv' });
    expect(report.errors).toEqual([]);
    expect(h.importCalls[0]?.rows.map((row) => [row.source, row.target_type, row.target, row.status, row.note])).toEqual([
      ['/tools', 'path', '/narzedzia', '308', 'wiosna, 2027'],
    ]);
  });
});
