import {
  ERROR_CODES,
  PLURAL_CATEGORIES,
  TRANSLATION_CSV_COLUMNS,
  TRANSLATION_CSV_IMPORT_COLUMNS,
  TRANSLATION_CSV_MAX_BYTES,
  TRANSLATION_CSV_MAX_ROWS,
  TRANSLATION_SURFACES,
  TranslationLanguageSchema,
  parseCsv,
  requiredCategories,
  serializeCsv,
  validateOverride,
  type ExportTranslationsQuery,
  type TranslationCsvColumn,
  type TranslationCsvFileRefusal,
  type TranslationFinding,
  type TranslationImportFinding,
  type TranslationImportReport,
  type TranslationImportRowCode,
  type TranslationOverrideIdentity,
  type TranslationSurface,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { i18nErrorCodes } from '../../manifest.js';
import type { CatalogueKey, CatalogueOverrideFilter, CatalogueOverrideRow, TranslationCatalogue } from './translation-catalogue.js';

/**
 * Spec 206 WP-9 (FR-070, US10) — the translations editor's CSV round trip.
 *
 * **Export** writes the filtered list, one row per key, plural form, language
 * and scope, with what a translator needs beside the text: the English source
 * of the form, the key's placeholders, the text readers get today, and the
 * stored override with its status and revision (`TRANSLATION_CSV_COLUMNS`).
 * The file starts with a UTF-8 byte order mark, so a spreadsheet opens it as
 * UTF-8.
 *
 * **Import** reads the same shape — the identity, `override` and `revision`
 * columns; the context columns may be missing or edited. A row whose override
 * is empty is skipped: an import never removes an override (Revert does). The
 * rows of one override (the forms of a plural group) are put together and
 * validated with `validateOverride`, as a save is; a finding on one form is
 * reported on that form's row. The dry run reports every finding per row and
 * writes nothing; a real run with any error answers 422 and writes nothing;
 * a clean one hands the changed overrides to one batch of Commands.
 *
 * **Concurrency**: the export carries each override's revision. A row must
 * still find the stored override at that revision — or none, when it names
 * none — else it is a `VERSION_CONFLICT`, as a save from the editor is. An
 * override whose stored text the file repeats is unchanged and is not checked.
 *
 * **Cells a spreadsheet would read as a formula** are exported as text: a text
 * starting with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading
 * apostrophe, which the import drops again. A text that itself starts with
 * apostrophes before such a character gets one more, so every text survives
 * an export and an import unchanged ({@link escapeSpreadsheetFormula}).
 *
 * **The file as a whole** (the review of #2456): it must be UTF-8 — bytes that
 * are not arrive as U+FFFD and the file is refused (`csv_encoding`) rather
 * than imported garbled; its columns are separated by commas, or by
 * semicolons when the header row has semicolons and no comma, as a
 * spreadsheet set to Polish saves it; and at most
 * `TRANSLATION_CSV_MAX_ROWS` of its rows may carry an override text.
 */

/**
 * A lead a spreadsheet reads as the start of a formula.
 *
 * Why not contracts' `neutraliseSpreadsheetCell` / `readCsvCell`: they prefix
 * only a cell that starts with the lead itself, so a text such as `'=x` is
 * written unchanged and read back as `=x`. Matching apostrophes before the
 * lead, as this pair does, would change the bytes `import_export`, `catalog`
 * and `product_feeds` export for such a value, and an override must come back
 * exactly as it was written; so the exact pair stays local to this file.
 */
const FORMULA_LEAD = /^'*[=+\-@\t\r]/;

/**
 * The cell a text is exported as: an apostrophe before a text a spreadsheet
 * would read as a formula — and before one that already starts with
 * apostrophes followed by such a character, so that the import, which drops
 * exactly one, gives the text back.
 */
export function escapeSpreadsheetFormula(text: string): string {
  return FORMULA_LEAD.test(text) ? `'${text}` : text;
}

/** The text an imported cell holds: the apostrophe {@link escapeSpreadsheetFormula} added is dropped. */
export function unescapeSpreadsheetFormula(cell: string): string {
  return cell.startsWith("'") && FORMULA_LEAD.test(cell.slice(1)) ? cell.slice(1) : cell;
}

const BYTE_ORDER_MARK = '﻿';

type Forms = Readonly<Record<string, string>>;

/** One override an import writes: who it is, its forms, and the revision the file names. */
export interface TranslationImportChange {
  readonly identity: TranslationOverrideIdentity;
  readonly forms: Forms;
  readonly revision?: number;
}

export interface TranslationCsvDeps {
  /** The catalogue of a surface: module bundles, or the storefront's (spec 206 WP-7). */
  readonly catalogueFor: (surface: TranslationSurface) => TranslationCatalogue;
  /** The stored override rows (the catalogue's reader). */
  readonly readOverrides: (surface: TranslationSurface, filter: CatalogueOverrideFilter) => Promise<CatalogueOverrideRow[]>;
  readonly isLanguageEnabled: (language: string) => boolean;
  /** Whether a sales channel exists and is active. */
  readonly isChannelActive: (salesChannelId: string) => Promise<boolean>;
  /** Writes the changes in one batch: one Command each, one transaction. */
  readonly apply: (changes: readonly TranslationImportChange[], actorId: string | null) => Promise<void>;
}

/** One data row as read. */
interface ParsedRow {
  readonly row: number;
  readonly cells: Readonly<Record<(typeof TRANSLATION_CSV_IMPORT_COLUMNS)[number], string>>;
}

/** The rows of one override. */
interface Group {
  readonly identity: TranslationOverrideIdentity;
  readonly key: CatalogueKey;
  readonly rows: Array<{ row: number; form: string; text: string; revision: number | undefined }>;
  failed: boolean;
}

export class TranslationCsv {
  constructor(private readonly deps: TranslationCsvDeps) {}

  /** `GET …/translations/export.csv` — the filtered list as a file. */
  async export(query: ExportTranslationsQuery): Promise<string> {
    const languages = query.languages ?? [];
    const rows = await this.deps.catalogueFor(query.surface).exportRows(query);
    const channel = query.scope === 'instance' ? '' : query.scope;
    const lines: string[][] = [[...TRANSLATION_CSV_COLUMNS]];
    for (const { row, english } of rows) {
      const placeholders = (row.shape === 'plural' ? [...new Set([...row.placeholders, 'count'])].sort() : row.placeholders)
        .map((name) => `{${name}}`)
        .join(' ');
      const shown = languages.length > 0 ? languages : Object.keys(row.perLanguage);
      for (const language of shown) {
        const cell = row.perLanguage[language];
        if (cell === undefined) continue;
        const forms = row.shape === 'plural' ? requiredCategories(language) : ['other'];
        for (const form of forms) {
          const values: Record<TranslationCsvColumn, string> = {
            surface: row.surface,
            namespace: row.namespace,
            key: row.key,
            form,
            language,
            channel,
            placeholders,
            reference: english[form] ?? english['other'] ?? '',
            current: (cell.effective as Forms | null)?.[form] ?? '',
            override: (cell.override?.forms as Forms | undefined)?.[form] ?? '',
            status: cell.override?.status ?? '',
            revision: cell.override === undefined ? '' : String(cell.override.revision),
          };
          lines.push(TRANSLATION_CSV_COLUMNS.map((column) => escapeSpreadsheetFormula(values[column])));
        }
      }
    }
    return BYTE_ORDER_MARK + serializeCsv(lines);
  }

  /**
   * `POST …/translations/import` — the report of a dry run, or of a real run
   * that wrote. A real run with any error throws 422 and writes nothing.
   */
  async import(csv: string, options: { readonly dryRun: boolean; readonly actorId: string | null }): Promise<TranslationImportReport> {
    const rows = this.read(csv);
    const findings: TranslationImportFinding[] = [];
    const groups = await this.group(rows, findings);

    const stored = new Map<string, CatalogueOverrideRow>();
    for (const surface of TRANSLATION_SURFACES) {
      for (const override of await this.deps.readOverrides(surface, { channel: 'all' })) {
        stored.set(identityKey({ ...override, surface }), override);
      }
    }

    const changes: TranslationImportChange[] = [];
    let unchanged = 0;
    for (const group of groups.values()) {
      if (group.failed) continue;
      const forms = Object.fromEntries(group.rows.map((entry) => [entry.form, entry.text]));
      const existing = stored.get(identityKey(group.identity));
      if (existing !== undefined && sameForms(existing.forms, forms)) {
        unchanged += 1;
        continue;
      }
      const first = group.rows[0]!;
      const revision = first.revision;
      if ((existing?.revision ?? undefined) !== revision) {
        findings.push(rowFinding(first.row, 'VERSION_CONFLICT', group.identity));
        continue;
      }
      const reference = await this.deps.catalogueFor(group.identity.surface).referenceFor(group.key, group.identity.language);
      const result = validateOverride({ language: group.identity.language, shape: group.key.shape, forms, reference });
      for (const finding of [...result.errors, ...result.warnings]) {
        const at = group.rows.find((entry) => entry.form === finding.form) ?? first;
        findings.push(validationFinding(at.row, finding, group.identity));
      }
      if (result.errors.length > 0) continue;
      changes.push({ identity: group.identity, forms, ...(revision === undefined ? {} : { revision }) });
    }

    findings.sort((a, b) => a.row - b.row);
    const rowsWithErrors = new Set(findings.filter((finding) => finding.severity === 'error').map((finding) => finding.row)).size;
    const report: TranslationImportReport = {
      dryRun: options.dryRun,
      applied: false,
      rowsRead: rows.length,
      overridesChanged: changes.length,
      overridesUnchanged: unchanged,
      rowsWithErrors,
      findings,
    };
    if (options.dryRun) return report;
    if (rowsWithErrors > 0) {
      throw new HttpError(422, i18nErrorCodes.TRANSLATION_OVERRIDE_INVALID, 'The file was not imported: some rows have errors.', {
        findings: findings.filter((finding) => finding.severity === 'error'),
      });
    }
    if (changes.length > 0) await this.deps.apply(changes, options.actorId);
    return { ...report, applied: true };
  }

  // -------------------------------------------------------------------------

  /** The data rows of the file, by the columns an import reads. Refuses a file it cannot read. */
  private read(csv: string): ParsedRow[] {
    if (Buffer.byteLength(csv, 'utf8') > TRANSLATION_CSV_MAX_BYTES) throw fileRefused(413, 'csv_too_large');
    // Bytes that are not UTF-8 were decoded to U+FFFD on the way in.
    if (csv.includes(REPLACEMENT_CHARACTER)) throw fileRefused(400, 'csv_encoding');
    const table = parseCsv(csv, { delimiter: delimiterOf(csv) });
    const header = table[0]?.map((column) => column.trim()) ?? [];
    if (header.length === 0 || header.every((column) => column === '')) throw fileRefused(400, 'csv_empty');
    const twice = [...new Set(header.filter((column, i) => column !== '' && header.indexOf(column) !== i))];
    if (twice.length > 0) throw fileRefused(400, 'csv_columns_duplicate', twice);
    const missing = TRANSLATION_CSV_IMPORT_COLUMNS.filter((column) => !header.includes(column));
    if (missing.length > 0) throw fileRefused(400, 'csv_columns_missing', missing);

    const rows: ParsedRow[] = [];
    table.slice(1).forEach((cells, index) => {
      if (cells.every((cell) => cell === '')) return;
      const read = Object.fromEntries(
        TRANSLATION_CSV_IMPORT_COLUMNS.map((column) => [column, unescapeSpreadsheetFormula(cells[header.indexOf(column)] ?? '')]),
      ) as ParsedRow['cells'];
      // The header is the spreadsheet's row 1.
      rows.push({ row: index + 2, cells: read });
    });
    if (rows.filter((entry) => entry.cells.override.trim() !== '').length > TRANSLATION_CSV_MAX_ROWS) {
      throw fileRefused(413, 'csv_too_many_rows');
    }
    return rows;
  }

  /** The rows that carry an override, checked one by one and put together per override. */
  private async group(rows: readonly ParsedRow[], findings: TranslationImportFinding[]): Promise<Map<string, Group>> {
    const groups = new Map<string, Group>();
    const refused = new Set<string>();
    const channels = new Map<string, boolean>();
    const keys = new Map<string, CatalogueKey | null>();
    for (const { row, cells } of rows) {
      // A cell of spaces is as empty: an import never writes a blank text.
      if (cells.override.trim() === '') continue;
      const language = cells.language.trim();
      // A channel id compares in lower case, as Postgres writes a uuid.
      const channel = cells.channel.trim().toLowerCase();
      const surfaceCell = cells.surface.trim();
      const surface = (TRANSLATION_SURFACES as readonly string[]).includes(surfaceCell)
        ? (surfaceCell as TranslationSurface)
        : null;
      const identity: TranslationOverrideIdentity = {
        surface: surface ?? 'platform',
        namespace: cells.namespace.trim(),
        key: cells.key.trim(),
        language,
        salesChannelId: channel === '' ? null : channel,
      };
      const id = identityKey(identity);
      const refuse = (code: TranslationImportRowCode): void => {
        findings.push(rowFinding(row, code, identity));
        refused.add(id);
      };

      // Since WP-7 serves it, the storefront surface imports like the platform (spec 206 plan, WP-9).
      if (surface === null) {
        refuse('SURFACE_UNSUPPORTED');
        continue;
      }
      if (!TranslationLanguageSchema.safeParse(language).success || !this.deps.isLanguageEnabled(language)) {
        refuse('LANGUAGE_DISABLED');
        continue;
      }
      if (channel !== '') {
        if (!channels.has(channel)) channels.set(channel, UUID.test(channel) && (await this.deps.isChannelActive(channel)));
        if (!channels.get(channel)) {
          refuse('CHANNEL_UNKNOWN');
          continue;
        }
      }
      const keyId = `${surface}\u0000${identity.namespace}\u0000${identity.key}`;
      if (!keys.has(keyId)) {
        keys.set(
          keyId,
          identity.namespace === '' || identity.key === '' ? null : await this.deps.catalogueFor(surface).keyOf(identity.namespace, identity.key),
        );
      }
      const key = keys.get(keyId)!;
      if (key === null) {
        refuse('KEY_UNKNOWN');
        continue;
      }
      const form = cells.form.trim() === '' && key.shape === 'message' ? 'other' : cells.form.trim();
      if (key.shape === 'message' ? form !== 'other' : !(PLURAL_CATEGORIES as readonly string[]).includes(form)) {
        refuse('FORM_UNKNOWN');
        continue;
      }
      const revisionCell = cells.revision.trim();
      if (revisionCell !== '' && !/^[1-9]\d{0,9}$/.test(revisionCell)) {
        refuse('REVISION_INVALID');
        continue;
      }
      const revision = revisionCell === '' ? undefined : Number(revisionCell);

      const group = groups.get(id) ?? { identity, key, rows: [], failed: false };
      groups.set(id, group);
      if (group.rows.some((entry) => entry.form === form)) {
        refuse('ROW_DUPLICATE');
        continue;
      }
      if (group.rows.length > 0 && group.rows[0]!.revision !== revision) {
        refuse('REVISION_INVALID');
        continue;
      }
      group.rows.push({ row, form, text: cells.override, revision });
    }
    // A group with a refused row is not validated: its findings would only
    // repeat the refusal (a form missing because its row was refused).
    for (const id of refused) {
      const group = groups.get(id);
      if (group !== undefined) group.failed = true;
    }
    return groups;
  }
}

// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function identityKey(identity: { surface: string; namespace: string; key: string; language: string; salesChannelId: string | null }): string {
  return [identity.surface, identity.namespace, identity.key, identity.language, identity.salesChannelId ?? ''].join('\u0000');
}

function sameForms(a: Forms, b: Forms): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((form) => a[form] === b[form]);
}

/** The column a row refusal asks the operator to correct. */
const COLUMN_OF: Record<TranslationImportRowCode, TranslationCsvColumn> = {
  SURFACE_UNSUPPORTED: 'surface',
  KEY_UNKNOWN: 'key',
  LANGUAGE_DISABLED: 'language',
  CHANNEL_UNKNOWN: 'channel',
  FORM_UNKNOWN: 'form',
  ROW_DUPLICATE: 'form',
  REVISION_INVALID: 'revision',
  VERSION_CONFLICT: 'revision',
};

function rowFinding(row: number, code: TranslationImportRowCode, identity: TranslationOverrideIdentity): TranslationImportFinding {
  return withIdentity({ row, code, severity: 'error', column: COLUMN_OF[code] }, identity);
}

/** A validator finding is about the text: the `override` column. */
function validationFinding(row: number, finding: TranslationFinding, identity: TranslationOverrideIdentity): TranslationImportFinding {
  return withIdentity({ ...stripUndefined(finding), row, column: 'override' }, identity);
}

/** The finding with the namespace, key, language and scope of its override, as the file named them. */
function withIdentity(finding: TranslationImportFinding, identity: TranslationOverrideIdentity): TranslationImportFinding {
  return {
    ...finding,
    ...(identity.namespace === '' ? {} : { namespace: identity.namespace }),
    ...(identity.key === '' ? {} : { key: identity.key }),
    ...(identity.language === '' ? {} : { language: identity.language }),
    salesChannelId: identity.salesChannelId,
  };
}

const REPLACEMENT_CHARACTER = '\uFFFD';

/**
 * The separator of the file, read from its header row: a semicolon when that
 * row has semicolons and no comma — no column name holds either, so the
 * header settles it — else a comma.
 */
function delimiterOf(csv: string): ',' | ';' {
  const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  const header = text.split(/\r?\n|\r/, 1)[0] ?? '';
  return !header.includes(',') && header.includes(';') ? ';' : ',';
}

function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function fileRefused(status: 400 | 413, code: TranslationCsvFileRefusal, columns?: readonly string[]): HttpError {
  const messages: Record<TranslationCsvFileRefusal, string> = {
    csv_empty: 'The file has no header row.',
    csv_columns_missing:
      `The file lacks the columns ${columns?.join(', ') ?? ''}. ` +
      'The columns must be separated by commas, or by semicolons throughout.',
    csv_columns_duplicate: `The file names the columns ${columns?.join(', ') ?? ''} more than once.`,
    csv_too_large: `The file is larger than ${TRANSLATION_CSV_MAX_BYTES} bytes.`,
    csv_too_many_rows: `The file has more than ${TRANSLATION_CSV_MAX_ROWS} rows with an override; split it into smaller files.`,
    csv_encoding: 'The file is not UTF-8 text; save it as UTF-8 and import it again.',
  };
  return new HttpError(status, ERROR_CODES.VALIDATION_FAILED, messages[code], {
    code,
    ...(columns === undefined ? {} : { columns: [...columns] }),
    ...(code === 'csv_too_many_rows' ? { maxRows: TRANSLATION_CSV_MAX_ROWS } : {}),
  });
}
