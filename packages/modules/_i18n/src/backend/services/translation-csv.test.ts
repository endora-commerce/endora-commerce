import { describe, expect, it } from 'vitest';
import {
  ExportTranslationsQuerySchema,
  TRANSLATION_CSV_COLUMNS,
  TRANSLATION_CSV_MAX_BYTES,
  TRANSLATION_CSV_MAX_ROWS,
  parseCsv,
  serializeCsv,
  type TranslationBundleEntries,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { TranslationCatalogue, type CatalogueOverrideRow } from './translation-catalogue.js';
import {
  TranslationCsv,
  escapeSpreadsheetFormula,
  unescapeSpreadsheetFormula,
  type TranslationImportChange,
} from './translation-csv.js';

/**
 * Spec 206 WP-9, T090 (FR-070, US10) — the CSV round trip of the translations
 * editor: the export of the filtered list, with the context a translator
 * needs, and the import of the same shape, with a dry run that reports every
 * finding per row before anything is written.
 */

const CH = '00000000-0000-4000-8000-0000000000c1';
const CH_OFF = '00000000-0000-4000-8000-0000000000c2';

const BUNDLES: Record<string, Record<string, TranslationBundleEntries>> = {
  en: {
    orders: {
      'detail.title': 'Order',
      'detail.greeting': 'Hello, {name}',
      'items.count.one': '{count} item',
      'items.count.other': '{count} items',
      'link.help': 'See <b>help</b> for {name}',
      'minus.lead': '-1 day',
    },
    returns: { 'detail.title': 'Return' },
  },
  pl: {
    orders: {
      'detail.title': 'Zamówienie',
      'items.count.one': '{count} pozycja',
      'items.count.few': '{count} pozycje',
      'items.count.other': '{count} pozycji',
    },
  },
};

let nextId = 0;
function stored(
  row: Partial<CatalogueOverrideRow> & Pick<CatalogueOverrideRow, 'key' | 'language' | 'forms'>,
): CatalogueOverrideRow {
  nextId += 1;
  return {
    id: `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`,
    namespace: 'orders',
    salesChannelId: null,
    shape: 'message',
    status: 'current',
    revision: 1,
    baseFormsAtSave: null,
    ...row,
  };
}

interface Harness {
  readonly csv: TranslationCsv;
  readonly applied: Array<{ changes: readonly TranslationImportChange[]; actorId: string | null }>;
}

function harness(overrides: CatalogueOverrideRow[] = []): Harness {
  const readOverrides = async (filter: { namespace?: string; key?: string; channel: null | 'all' | string }) =>
    overrides.filter((row) => {
      if (filter.namespace !== undefined && row.namespace !== filter.namespace) return false;
      if (filter.key !== undefined && row.key !== filter.key) return false;
      if (filter.channel === null) return row.salesChannelId === null;
      if (filter.channel === 'all') return true;
      return row.salesChannelId === null || row.salesChannelId === filter.channel;
    });
  const catalogue = new TranslationCatalogue({
    snapshot: async (language) => ({
      bundles: new Map(Object.entries(BUNDLES[language] ?? {})),
      overlay: new Map(),
    }),
    isPresent: (namespace) => namespace !== 'returns',
    enabledLanguages: () => ['en', 'pl', 'de'],
    readOverrides,
  });
  const applied: Harness['applied'] = [];
  const csv = new TranslationCsv({
    // The storefront surface has its own harness below; this one is the platform's.
    catalogueFor: () => catalogue,
    readOverrides: async (surface, filter) => (surface === 'platform' ? readOverrides(filter) : []),
    isLanguageEnabled: (language) => ['en', 'pl', 'de'].includes(language),
    isChannelActive: async (id) => id === CH,
    apply: async (changes, actorId) => {
      applied.push({ changes, actorId });
    },
  });
  return { csv, applied };
}

/** The data rows of an export, as records by column. */
function records(text: string): Array<Record<string, string>> {
  const rows = parseCsv(text);
  const header = rows[0]!;
  return rows.slice(1).map((row) => Object.fromEntries(header.map((column, i) => [column, row[i] ?? ''])));
}

/** A file of the export's shape, from records. */
function file(rows: ReadonlyArray<Partial<Record<(typeof TRANSLATION_CSV_COLUMNS)[number], string>>>): string {
  return serializeCsv([
    [...TRANSLATION_CSV_COLUMNS],
    ...rows.map((row) => TRANSLATION_CSV_COLUMNS.map((column) => row[column] ?? '')),
  ]);
}

const exportQuery = (raw: Record<string, unknown>) => ExportTranslationsQuerySchema.parse(raw);

const row = (fields: Partial<Record<(typeof TRANSLATION_CSV_COLUMNS)[number], string>>) => ({
  surface: 'platform',
  namespace: 'orders',
  language: 'pl',
  channel: '',
  revision: '',
  ...fields,
});

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('cells a spreadsheet would read as a formula', () => {
  it.each(['=SUM(A1)', '+1', '-1 day', '@here', '\tindented', '\rreturn'])('are exported as text: %j gets an apostrophe', (text) => {
    expect(escapeSpreadsheetFormula(text)).toBe(`'${text}`);
  });

  it.each(['plain', '', 'a=b', "it's", "'quoted'"])('leave %j as it is', (text) => {
    expect(escapeSpreadsheetFormula(text)).toBe(text);
  });

  it('marks a text that already starts with an apostrophe before a formula lead, so the import keeps the apostrophe', () => {
    expect(escapeSpreadsheetFormula("'=x")).toBe("''=x");
    expect(escapeSpreadsheetFormula("''-x")).toBe("'''-x");
  });

  it.each(['=SUM(A1)', '-1 day', '@here', '\tindented', "'=x", "''+x", 'plain', "it's", "'", "''", ''])(
    'round-trips %j through export and import unchanged',
    (text) => {
      expect(unescapeSpreadsheetFormula(escapeSpreadsheetFormula(text))).toBe(text);
    },
  );

  it('reads an apostrophe a spreadsheet kept before a formula lead as its text marker', () => {
    expect(unescapeSpreadsheetFormula("'-1 day")).toBe('-1 day');
    expect(unescapeSpreadsheetFormula("'plain")).toBe("'plain");
  });
});

describe('TranslationCsv.export (T090)', () => {
  it('writes a UTF-8 byte order mark and the header in order', async () => {
    const { csv } = harness();
    const text = await csv.export(exportQuery({ languages: 'pl' }));
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(parseCsv(text)[0]).toEqual([...TRANSLATION_CSV_COLUMNS]);
  });

  it('writes one row per key and language, with the English source, the current text and the placeholders', async () => {
    const { csv } = harness([stored({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, revision: 4 })]);
    const rows = records(await csv.export(exportQuery({ languages: 'pl' })));
    const title = rows.find((r) => r['key'] === 'detail.title')!;
    expect(title).toEqual({
      surface: 'platform',
      namespace: 'orders',
      key: 'detail.title',
      form: 'other',
      language: 'pl',
      channel: '',
      placeholders: '',
      reference: 'Order',
      current: 'Zlecenie',
      override: 'Zlecenie',
      status: 'current',
      revision: '4',
    });
    const greeting = rows.find((r) => r['key'] === 'detail.greeting')!;
    expect(greeting).toMatchObject({ placeholders: '{name}', reference: 'Hello, {name}', current: 'Hello, {name}', override: '' });
    expect(greeting['revision']).toBe('');
    expect(greeting['status']).toBe('');
  });

  it("writes a plural group as one row per form the target language requires, each with the English form it translates", async () => {
    const { csv } = harness();
    const rows = records(await csv.export(exportQuery({ languages: 'pl' }))).filter((r) => r['key'] === 'items.count');
    expect(rows.map((r) => r['form'])).toEqual(['one', 'few', 'many', 'other']);
    expect(rows.map((r) => r['reference'])).toEqual(['{count} item', '{count} items', '{count} items', '{count} items']);
    expect(rows.map((r) => r['current'])).toEqual(['{count} pozycja', '{count} pozycje', '', '{count} pozycji']);
    expect(rows.every((r) => r['placeholders'] === '{count}')).toBe(true);
  });

  it('writes one block per language when several are asked for, and every enabled language when none is', async () => {
    const { csv } = harness();
    const two = records(await csv.export(exportQuery({ languages: ['pl', 'de'], namespace: 'orders' })));
    expect(new Set(two.map((r) => r['language']))).toEqual(new Set(['pl', 'de']));
    const de = two.filter((r) => r['language'] === 'de' && r['key'] === 'items.count');
    expect(de.map((r) => r['form'])).toEqual(['one', 'other']);
    const all = records(await csv.export(exportQuery({})));
    expect(new Set(all.map((r) => r['language']))).toEqual(new Set(['en', 'pl', 'de']));
  });

  it('applies the filters of the list: module, status and scope', async () => {
    const { csv } = harness([
      stored({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, status: 'base_changed', revision: 2 }),
      stored({ key: 'detail.greeting', language: 'pl', forms: { other: 'Cześć, {name}' } }),
      stored({ key: 'detail.greeting', language: 'pl', forms: { other: 'Witaj, {name}' }, salesChannelId: CH, revision: 5 }),
    ]);
    const needsReview = records(await csv.export(exportQuery({ languages: 'pl', filter: 'status:base_changed' })));
    expect(needsReview.map((r) => r['key'])).toEqual(['detail.title']);
    expect(records(await csv.export(exportQuery({ languages: 'pl', namespace: 'returns' })))).toEqual([]);
    const channel = records(await csv.export(exportQuery({ languages: 'pl', scope: CH, filter: 'overridden' })));
    expect(channel).toEqual([
      expect.objectContaining({ key: 'detail.greeting', channel: CH, override: 'Witaj, {name}', revision: '5', current: 'Witaj, {name}' }),
    ]);
  });

  it('exports a text a spreadsheet would read as a formula as text', async () => {
    const { csv } = harness([stored({ key: 'minus.lead', language: 'pl', forms: { other: '-1 dzień' } })]);
    const text = await csv.export(exportQuery({ languages: 'pl' }));
    const lead = parseCsv(text).find((cells) => cells[2] === 'minus.lead')!;
    expect(lead[7]).toBe("'-1 day");
    expect(lead[8]).toBe("'-1 dzień");
    expect(lead[9]).toBe("'-1 dzień");
  });

  it('leaves out an orphaned override, which has no key to import into', async () => {
    const { csv } = harness([stored({ key: 'removed.key', language: 'pl', forms: { other: 'Stare' }, status: 'orphaned' })]);
    const rows = records(await csv.export(exportQuery({ languages: 'pl', filter: 'overridden' })));
    expect(rows).toEqual([]);
  });
});

describe('TranslationCsv.import — the file (T090)', () => {
  it('accepts UTF-8 with or without a byte order mark', async () => {
    const { csv } = harness();
    const body = file([row({ key: 'detail.title', form: 'other', override: 'Zlecenie' })]);
    for (const text of [body, `﻿${body}`]) {
      const report = await csv.import(text, { dryRun: true, actorId: null });
      expect(report).toMatchObject({ rowsRead: 1, overridesChanged: 1, findings: [] });
    }
  });

  it('refuses an empty file, a missing column and a column named twice with 400 VALIDATION_FAILED', async () => {
    const { csv } = harness();
    const empty = await refusal(csv.import('', { dryRun: true, actorId: null }));
    expect([empty.statusCode, empty.code, empty.details]).toEqual([400, 'VALIDATION_FAILED', { code: 'csv_empty' }]);
    const missing = await refusal(csv.import('surface,namespace,key\nplatform,orders,detail.title\n', { dryRun: true, actorId: null }));
    expect(missing.statusCode).toBe(400);
    expect(missing.details).toEqual({ code: 'csv_columns_missing', columns: ['form', 'language', 'channel', 'override', 'revision'] });
    const twice = await refusal(csv.import(`${TRANSLATION_CSV_COLUMNS.join(',')},key\n`, { dryRun: true, actorId: null }));
    expect(twice.details).toEqual({ code: 'csv_columns_duplicate', columns: ['key'] });
  });

  it('refuses a file over 5 MB with 413', async () => {
    const { csv } = harness();
    const big = `${TRANSLATION_CSV_COLUMNS.join(',')}\n${'x'.repeat(TRANSLATION_CSV_MAX_BYTES)}`;
    const error = await refusal(csv.import(big, { dryRun: true, actorId: null }));
    expect([error.statusCode, error.code, error.details]).toEqual([413, 'VALIDATION_FAILED', { code: 'csv_too_large' }]);
  });

  it('reads only the columns it needs: the context columns may be missing or edited, an extra column is ignored', async () => {
    const { csv } = harness();
    const text = serializeCsv([
      ['note', 'surface', 'namespace', 'key', 'form', 'language', 'channel', 'override', 'revision'],
      ['for Anna', 'platform', 'orders', 'detail.title', 'other', 'pl', '', 'Zlecenie', ''],
    ]);
    expect(await csv.import(text, { dryRun: true, actorId: null })).toMatchObject({ rowsRead: 1, overridesChanged: 1, findings: [] });
  });

  it('skips a row whose override is empty: nothing is asked of it', async () => {
    const { csv } = harness();
    const report = await csv.import(
      file([row({ key: 'detail.title', form: 'other', override: '' }), row({ key: 'no.such.key', form: 'other', override: '' })]),
      { dryRun: true, actorId: null },
    );
    expect(report).toMatchObject({ rowsRead: 2, overridesChanged: 0, overridesUnchanged: 0, rowsWithErrors: 0, findings: [] });
  });
});

describe('TranslationCsv.import — every finding per row (T090)', () => {
  it('names each refused row by its spreadsheet row number, the header being row 1', async () => {
    const { csv } = harness();
    const report = await csv.import(
      file([
        row({ key: 'detail.title', form: 'other', override: 'Zlecenie' }),
        row({ surface: 'mobile', key: 'detail.title', form: 'other', override: 'x' }),
        row({ key: 'no.such.key', form: 'other', override: 'x' }),
        row({ namespace: 'returns', key: 'detail.title', form: 'other', override: 'x' }),
        row({ language: 'fr', key: 'detail.title', form: 'other', override: 'x' }),
        row({ channel: CH_OFF, key: 'detail.title', form: 'other', override: 'x' }),
        row({ channel: 'not-a-uuid', key: 'detail.title', form: 'other', override: 'x' }),
        row({ key: 'detail.greeting', form: 'few', override: 'x {name}' }),
        row({ key: 'detail.title', form: 'other', override: 'Zlecenie 2' }),
        row({ key: 'detail.greeting', form: 'other', override: 'Cześć, {name}', revision: 'two' }),
      ]),
      { dryRun: true, actorId: null },
    );
    expect(report.findings.map((f) => [f.row, f.code])).toEqual([
      [3, 'SURFACE_UNSUPPORTED'],
      [4, 'KEY_UNKNOWN'],
      [5, 'KEY_UNKNOWN'],
      [6, 'LANGUAGE_DISABLED'],
      [7, 'CHANNEL_UNKNOWN'],
      [8, 'CHANNEL_UNKNOWN'],
      [9, 'FORM_UNKNOWN'],
      [10, 'ROW_DUPLICATE'],
      [11, 'REVISION_INVALID'],
    ]);
    expect(report.findings[1]).toMatchObject({ severity: 'error', namespace: 'orders', key: 'no.such.key', language: 'pl' });
    expect(report.rowsWithErrors).toBe(9);
    expect(report.rowsRead).toBe(10);
  });

  it("validates each override with validateOverride against the English source's plural status, and puts a form's finding on that form's row", async () => {
    const { csv } = harness();
    const report = await csv.import(
      file([
        row({ key: 'items.count', form: 'one', override: '{count} rzecz' }),
        row({ key: 'items.count', form: 'few', override: '{count} rzeczy {bogus}' }),
        row({ key: 'items.count', form: 'other', override: '{count} rzeczy' }),
        row({ key: 'link.help', form: 'other', override: 'Zobacz pomoc dla {name}' }),
        row({ key: 'detail.greeting', form: 'other', override: 'Cześć' }),
      ]),
      { dryRun: true, actorId: null },
    );
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, code: 'PLACEHOLDER_UNKNOWN', severity: 'error', form: 'few', placeholder: 'bogus' }),
        // The group's missing `many` has no row of its own: it is reported on the group's first.
        expect.objectContaining({ row: 2, code: 'PLURAL_FORM_MISSING', severity: 'error', form: 'many' }),
        expect.objectContaining({ row: 5, code: 'TAG_SET_MISMATCH', severity: 'error' }),
        expect.objectContaining({ row: 6, code: 'PLACEHOLDER_OMITTED', severity: 'warning', placeholder: 'name' }),
      ]),
    );
    expect(report.rowsWithErrors).toBe(3);
    // Only the greeting passes; a warning does not block it.
    expect(report.overridesChanged).toBe(1);
  });

  it('respects the revision: a stale one, one naming an override that is gone, and none over a stored override are conflicts', async () => {
    const { csv } = harness([
      stored({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, revision: 3 }),
      stored({ key: 'detail.greeting', language: 'pl', forms: { other: 'Cześć, {name}' }, revision: 2 }),
    ]);
    const report = await csv.import(
      file([
        row({ key: 'detail.title', form: 'other', override: 'Zlecenie nowe', revision: '2' }),
        row({ key: 'detail.greeting', form: 'other', override: 'Witaj, {name}' }),
        row({ key: 'link.help', form: 'other', override: 'Zobacz <b>pomoc</b> dla {name}', revision: '1' }),
      ]),
      { dryRun: true, actorId: null },
    );
    expect(report.findings.map((f) => [f.row, f.code])).toEqual([
      [2, 'VERSION_CONFLICT'],
      [3, 'VERSION_CONFLICT'],
      [4, 'VERSION_CONFLICT'],
    ]);
    const current = await csv.import(
      file([row({ key: 'detail.title', form: 'other', override: 'Zlec.', revision: '3' })]),
      { dryRun: true, actorId: null },
    );
    expect(current).toMatchObject({ overridesChanged: 1, findings: [] });
  });

  it('counts an override whose text is already stored as unchanged, whatever its revision says', async () => {
    const { csv } = harness([stored({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, revision: 3 })]);
    const report = await csv.import(file([row({ key: 'detail.title', form: 'other', override: 'Zlecenie', revision: '1' })]), {
      dryRun: true,
      actorId: null,
    });
    expect(report).toMatchObject({ overridesChanged: 0, overridesUnchanged: 1, findings: [] });
  });

  it('takes the forms of a plural group from its rows, and a channel row to its channel', async () => {
    const { csv, applied } = harness();
    await csv.import(
      file([
        row({ key: 'items.count', form: 'one', override: '{count} rzecz', channel: CH }),
        row({ key: 'items.count', form: 'few', override: '{count} rzeczy', channel: CH }),
        row({ key: 'items.count', form: 'many', override: '{count} rzeczy', channel: CH }),
        row({ key: 'items.count', form: 'other', override: '{count} rzeczy', channel: CH }),
      ]),
      { dryRun: false, actorId: 'admin-1' },
    );
    expect(applied).toEqual([
      {
        actorId: 'admin-1',
        changes: [
          {
            identity: { surface: 'platform', namespace: 'orders', key: 'items.count', language: 'pl', salesChannelId: CH },
            forms: { one: '{count} rzecz', few: '{count} rzeczy', many: '{count} rzeczy', other: '{count} rzeczy' },
          },
        ],
      },
    ]);
  });
});

describe('TranslationCsv.import — dry run and real run (T090)', () => {
  const clean = () => file([row({ key: 'detail.title', form: 'other', override: 'Zlecenie' })]);
  const faulty = () =>
    file([row({ key: 'detail.title', form: 'other', override: 'Zlecenie' }), row({ key: 'no.such.key', form: 'other', override: 'x' })]);

  it('a dry run reports and writes nothing', async () => {
    const { csv, applied } = harness();
    const report = await csv.import(clean(), { dryRun: true, actorId: 'admin-1' });
    expect(report).toEqual({
      dryRun: true,
      applied: false,
      rowsRead: 1,
      overridesChanged: 1,
      overridesUnchanged: 0,
      rowsWithErrors: 0,
      findings: [],
    });
    expect(applied).toEqual([]);
  });

  it('a real run with any error writes nothing and answers 422 with every finding', async () => {
    const { csv, applied } = harness();
    const error = await refusal(csv.import(faulty(), { dryRun: false, actorId: 'admin-1' }));
    expect([error.statusCode, error.code]).toEqual([422, 'TRANSLATION_OVERRIDE_INVALID']);
    expect(error.details).toEqual({
      findings: [expect.objectContaining({ row: 3, code: 'KEY_UNKNOWN', severity: 'error' })],
    });
    expect(applied).toEqual([]);
  });

  it('a clean real run applies every changed override in one batch, and nothing unchanged', async () => {
    const { csv, applied } = harness([stored({ key: 'detail.greeting', language: 'pl', forms: { other: 'Cześć, {name}' }, revision: 2 })]);
    const report = await csv.import(
      file([
        row({ key: 'detail.title', form: 'other', override: 'Zlecenie' }),
        row({ key: 'detail.greeting', form: 'other', override: 'Cześć, {name}', revision: '2' }),
      ]),
      { dryRun: false, actorId: 'admin-1' },
    );
    expect(report).toMatchObject({ dryRun: false, applied: true, overridesChanged: 1, overridesUnchanged: 1 });
    expect(applied).toHaveLength(1);
    expect(applied[0]!.changes.map((change) => change.identity.key)).toEqual(['detail.title']);
  });

  it('an exported file imported unchanged changes nothing, a formula-like text included', async () => {
    const { csv } = harness([
      stored({ key: 'minus.lead', language: 'pl', forms: { other: '-1 dzień' }, revision: 2 }),
      stored({ key: 'detail.title', language: 'pl', forms: { other: "'=Zlecenie" }, revision: 1 }),
    ]);
    const exported = await csv.export(exportQuery({ languages: 'pl' }));
    const report = await csv.import(exported, { dryRun: true, actorId: null });
    expect(report).toMatchObject({ overridesChanged: 0, overridesUnchanged: 2, rowsWithErrors: 0, findings: [] });
  });
});

describe('TranslationCsv.import — review fixes (#2456)', () => {
  it('refuses a file that was not saved as UTF-8: a replacement character means bytes the decoder could not read', async () => {
    const { csv } = harness();
    // Windows-1250 "Zamówienie" read as UTF-8: the "ó" byte becomes U+FFFD.
    const text = file([row({ key: 'detail.title', form: 'other', override: 'Zam\uFFFDwienie' })]);
    const error = await refusal(csv.import(text, { dryRun: true, actorId: null }));
    expect([error.statusCode, error.code, error.details]).toEqual([400, 'VALIDATION_FAILED', { code: 'csv_encoding' }]);
  });

  it(`refuses more than ${TRANSLATION_CSV_MAX_ROWS} rows with an override, before checking any of them`, async () => {
    const { csv } = harness();
    const many = Array.from({ length: TRANSLATION_CSV_MAX_ROWS + 1 }, (_, i) => row({ key: `k.${i}`, form: 'other', override: 'x' }));
    const error = await refusal(csv.import(file(many), { dryRun: true, actorId: null }));
    expect([error.statusCode, error.code, error.details]).toEqual([
      413,
      'VALIDATION_FAILED',
      { code: 'csv_too_many_rows', maxRows: TRANSLATION_CSV_MAX_ROWS },
    ]);
    // Rows without an override do not count: a whole export with a few texts filled in imports.
    const mostlyEmpty = [
      ...Array.from({ length: TRANSLATION_CSV_MAX_ROWS + 1 }, (_, i) => row({ key: `k.${i}`, form: 'other', override: '' })),
      row({ key: 'detail.title', form: 'other', override: 'Zlecenie' }),
    ];
    expect(await csv.import(file(mostlyEmpty), { dryRun: true, actorId: null })).toMatchObject({ overridesChanged: 1, findings: [] });
  });

  it('skips an override cell holding only spaces, as an empty one, and never writes it', async () => {
    const { csv, applied } = harness();
    const report = await csv.import(file([row({ key: 'detail.title', form: 'other', override: '   ' })]), { dryRun: false, actorId: null });
    expect(report).toMatchObject({ rowsRead: 1, overridesChanged: 0, findings: [] });
    expect(applied).toEqual([]);
  });

  it('matches a channel written in upper case to its override, so the revision is not a conflict', async () => {
    const { csv, applied } = harness([
      stored({ key: 'detail.title', language: 'pl', salesChannelId: CH, forms: { other: 'Zlecenie' }, revision: 4 }),
    ]);
    const report = await csv.import(
      file([row({ key: 'detail.title', form: 'other', channel: CH.toUpperCase(), override: 'Zlec. B2B', revision: '4' })]),
      { dryRun: false, actorId: null },
    );
    expect(report).toMatchObject({ overridesChanged: 1, findings: [] });
    expect(applied[0]!.changes[0]!.identity.salesChannelId).toBe(CH);
  });

  it('names the column and the scope of each finding', async () => {
    const { csv } = harness();
    const report = await csv.import(
      file([
        row({ key: 'no.such.key', form: 'other', override: 'x' }),
        row({ channel: CH, key: 'detail.title', form: 'few', override: 'x' }),
        row({ key: 'detail.greeting', form: 'other', override: 'Cześć, {nme}' }),
        row({ key: 'detail.title', form: 'other', override: 'Zlecenie', revision: 'two' }),
      ]),
      { dryRun: true, actorId: null },
    );
    expect(report.findings.filter((f) => f.severity === 'error').map((f) => [f.row, f.code, f.column, f.salesChannelId])).toEqual([
      [2, 'KEY_UNKNOWN', 'key', null],
      [3, 'FORM_UNKNOWN', 'form', CH],
      [4, 'PLACEHOLDER_UNKNOWN', 'override', null],
      [5, 'REVISION_INVALID', 'revision', null],
    ]);
  });

  it('reads a file saved with semicolons, as a spreadsheet set to Polish writes it', async () => {
    const { csv } = harness();
    // A comma inside a cell needs no quotes when the separator is a semicolon.
    const text = 'surface;namespace;key;form;language;channel;override;revision\r\nplatform;orders;detail.title;other;pl;;Zlec, nr;\r\n';
    expect(await csv.import(text, { dryRun: true, actorId: null })).toMatchObject({ rowsRead: 1, overridesChanged: 1, findings: [] });
  });
});

describe('TranslationCsv — the storefront surface, once WP-7 serves it', () => {
  const STOREFRONT_EN = { 'cart.add': 'Add to cart', 'cart.items.one': '{count} item', 'cart.items.other': '{count} items' };

  /** Both surfaces: the module catalogue above, and a storefront catalogue of one namespace. */
  function bothSurfaces(overrides: Array<CatalogueOverrideRow & { surface?: 'platform' | 'storefront' }> = []) {
    const readOverrides = async (
      surface: 'platform' | 'storefront',
      filter: { namespace?: string; key?: string; channel: null | 'all' | string },
    ) =>
      overrides.filter((row) => {
        if ((row.surface ?? 'platform') !== surface) return false;
        if (filter.namespace !== undefined && row.namespace !== filter.namespace) return false;
        if (filter.key !== undefined && row.key !== filter.key) return false;
        if (filter.channel === null) return row.salesChannelId === null;
        if (filter.channel === 'all') return true;
        return row.salesChannelId === null || row.salesChannelId === filter.channel;
      });
    const platform = new TranslationCatalogue({
      snapshot: async (language) => ({ bundles: new Map(Object.entries(BUNDLES[language] ?? {})), overlay: new Map() }),
      isPresent: (namespace) => namespace !== 'returns',
      enabledLanguages: () => ['en', 'pl', 'de'],
      readOverrides: (filter) => readOverrides('platform', filter),
    });
    const storefront = new TranslationCatalogue({
      surface: 'storefront',
      snapshot: async (language) => ({
        bundles: new Map(language === 'en' ? [['storefront', STOREFRONT_EN]] : []),
        overlay: new Map(),
      }),
      isPresent: (namespace) => namespace === 'storefront',
      enabledLanguages: () => ['en', 'pl', 'de'],
      readOverrides: (filter) => readOverrides('storefront', filter),
    });
    const applied: Array<readonly TranslationImportChange[]> = [];
    const csv = new TranslationCsv({
      catalogueFor: (surface) => (surface === 'storefront' ? storefront : platform),
      readOverrides,
      isLanguageEnabled: (language) => ['en', 'pl', 'de'].includes(language),
      isChannelActive: async (id) => id === CH,
      apply: async (changes) => {
        applied.push(changes);
      },
    });
    return { csv, applied };
  }

  it('exports the storefront rows when the list shows that surface', async () => {
    const { csv } = bothSurfaces();
    const rows = records(await csv.export(exportQuery({ languages: 'pl', surface: 'storefront' })));
    expect(rows.map((r) => [r['surface'], r['namespace'], r['key'], r['form'], r['reference']])).toEqual([
      ['storefront', 'storefront', 'cart.add', 'other', 'Add to cart'],
      ['storefront', 'storefront', 'cart.items', 'one', '{count} item'],
      ['storefront', 'storefront', 'cart.items', 'few', '{count} items'],
      ['storefront', 'storefront', 'cart.items', 'many', '{count} items'],
      ['storefront', 'storefront', 'cart.items', 'other', '{count} items'],
    ]);
  });

  it('imports a storefront row as a storefront override, validated against the storefront English', async () => {
    const { csv, applied } = bothSurfaces();
    const report = await csv.import(
      file([
        row({ surface: 'storefront', namespace: 'storefront', key: 'cart.add', form: 'other', override: 'Do koszyka' }),
        row({ surface: 'storefront', namespace: 'storefront', key: 'cart.add', form: 'other', override: 'Dodaj', channel: CH }),
        row({ key: 'detail.title', form: 'other', override: 'Zlecenie' }),
      ]),
      { dryRun: false, actorId: null },
    );
    expect(report).toMatchObject({ overridesChanged: 3, findings: [] });
    expect(applied[0]!.map((change) => [change.identity.surface, change.identity.namespace, change.identity.key, change.identity.salesChannelId])).toEqual([
      ['storefront', 'storefront', 'cart.add', null],
      ['storefront', 'storefront', 'cart.add', CH],
      ['platform', 'orders', 'detail.title', null],
    ]);
  });

  it('refuses a storefront key the catalogue does not have, and a surface that does not exist', async () => {
    const { csv } = bothSurfaces();
    const report = await csv.import(
      file([
        row({ surface: 'storefront', namespace: 'storefront', key: 'no.such', form: 'other', override: 'x' }),
        row({ surface: 'storefront', namespace: 'orders', key: 'detail.title', form: 'other', override: 'x' }),
        row({ surface: 'mobile', key: 'detail.title', form: 'other', override: 'x' }),
      ]),
      { dryRun: true, actorId: null },
    );
    expect(report.findings.map((f) => [f.row, f.code, f.column])).toEqual([
      [2, 'KEY_UNKNOWN', 'key'],
      [3, 'KEY_UNKNOWN', 'key'],
      [4, 'SURFACE_UNSUPPORTED', 'surface'],
    ]);
  });

  it('matches a storefront override by its surface: the same namespace and key on the platform is another override', async () => {
    const { csv } = bothSurfaces([
      { ...stored({ namespace: 'storefront', key: 'cart.add', language: 'pl', forms: { other: 'Do koszyka' }, revision: 3 }), surface: 'storefront' },
    ]);
    const report = await csv.import(
      file([row({ surface: 'storefront', namespace: 'storefront', key: 'cart.add', form: 'other', override: 'Do kosza', revision: '3' })]),
      { dryRun: true, actorId: null },
    );
    expect(report).toMatchObject({ overridesChanged: 1, findings: [] });
  });
});
