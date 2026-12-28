import {
  ERROR_CODES,
  delimiterOf,
  parseCsv,
  rowsToRecords,
  serializeCsv,
  type BulkImportReport,
  type BulkImportRowErrorDetail,
  type ImportExportEntity,
  type ImportExportReportWarning,
  type ImportProfile,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { effectiveState } from '@endora-commerce/platform/kernel';
import {
  ImportFileError,
  type AdapterImportReport,
  type AdapterImportWarning,
  type AdapterReportRow,
  type ImportExportAdapter,
  type ImportExportPorts,
} from './adapter.js';
import { productsAdapter } from './adapters/products.adapter.js';
import { categoriesAdapter } from './adapters/categories.adapter.js';
import { stockAdapter } from './adapters/stock.adapter.js';
import { customersAdapter } from './adapters/customers.adapter.js';
import { ordersAdapter } from './adapters/orders.adapter.js';
import { filterLandingPagesAdapter } from './adapters/filter-landing-pages.adapter.js';
import { productReviewsAdapter } from './adapters/product-reviews.adapter.js';
import { urlRedirectsAdapter } from './adapters/url-redirects.adapter.js';
import { seoMetaAdapter } from './adapters/seo-meta.adapter.js';

/**
 * ImportExportService — adapter dispatcher.
 *
 * Each entity has a single source of truth (the adapter), keeping the
 * route layer free of per-entity branches.
 *
 * **What this module owns after D-74**: the CSV codec, the header validation,
 * the row numbering, the 400/404/405 envelope and the entity registry. What it
 * no longer owns is the write — a catalogue import is `catalog`'s transaction
 * and a stock import is `inventory`'s, because every row of either lands in one
 * owner's tables. All-or-nothing did not move with it: the owner applies a run
 * whole or applies none of it, and a column this module rejects stops the run
 * before the owner is asked at all.
 *
 * **Presence is decided per entity** (Principle XVII rule 5). The entity list
 * used to be a literal in the admin SPA, so an operator who switched `inventory`
 * off was still offered a Stock import. It is derived from the effective state
 * here, which is also what makes the module's five `degrades-without`
 * declarations true instead of decorative.
 */

export interface ImportReport {
  imported: number;
  /**
   * `code` and `details` are the owner's, when it gave them: a field rule's refusal of a products
   * row (`specs/193-admin-form-extensions/` D-300.93), on the dry run as on the import (D-300.95).
   */
  errors: Array<{ rowNumber: number; reason: string; code?: string; details?: BulkImportRowErrorDetail[] }>;
  /** Feature 174 (`import-profiles-and-csv.md` §2.3) — products imports only. */
  dryRun?: boolean;
  cellCounts?: BulkImportReport['cellCounts'];
  /** Spec 216 — `importExportImportReportSchema`'s warnings: the owners' and the products file's own. */
  warnings?: ImportExportReportWarning[];
  fieldErrors?: Array<{ rowNumber: number; column: string; code: string }>;
  /** Present when the lists were cut at their cap: how many row and field errors there were in all. */
  truncated?: { errors: number; fieldErrors: number };
  /**
   * Spec 213 — URL redirects only: a refused row does not stop the run, so the report says what
   * happened to each row instead (`errors` stays empty). `rows` lists the refused, skipped, warned,
   * updated and deleted rows by their spreadsheet row number; `importId` names an applied run.
   */
  summary?: AdapterImportReport['summary'];
  rows?: Array<Omit<AdapterReportRow, 'index'> & { rowNumber: number }>;
  rowsTruncated?: number;
  /** Spec 216 — the SEO metadata sheet only, whose `importId` is `null` when nothing was written. */
  outcomes?: AdapterImportReport['outcomes'];
  importId?: string | null;
}

/** Feature 174 — how a products run is asked for (`POST …/import/products?profileId=&dryRun=`). */
export interface ImportRunOptions {
  readonly profileId?: string | undefined;
  readonly dryRun?: boolean | undefined;
  /** The run's profile, read once (snapshot); answers `404 IMPORT_PROFILE_NOT_FOUND` for an unknown id. */
  readonly loadProfile?: (id: string) => Promise<ImportProfile>;
  /** Spec 213 — URL redirects only. */
  readonly flattenChains?: boolean | undefined;
  readonly fileName?: string | undefined;
  /** Spec 213 (T081a) — the request's language, for the URL redirects report's sentences. */
  readonly language?: TranslationLanguage | undefined;
}

/**
 * Spec 216 — an adapter's warning as the centre answers it: unchanged in kind, a displayed-length
 * warning's 0-based positions as spreadsheet rows (`index + 2`, as every other position here). An
 * owner's warning is passed through as the owner answered it. The SEO sheet's `key_differs` names its row the same way.
 */
function reportWarning(warning: AdapterImportWarning): ImportExportReportWarning {
  if (warning.kind === 'seo_display_length') {
    const { firstIndexes, ...rest } = warning;
    return { ...rest, firstRows: firstIndexes.map((index) => index + 2) };
  }
  if (warning.kind === 'key_differs') return { kind: warning.kind, rowNumber: warning.index + 2 };
  return warning as ImportExportReportWarning;
}

/** An adapter that checks its own header is asked about a repeated column before the records are built. */
function recordsOf(parsed: string[][], adapter: ImportExportAdapter): Array<Record<string, string>> {
  const header = parsed[0]!.map((cell) => cell.trim());
  if (adapter.checksOwnHeader !== true || new Set(header).size === header.length) return rowsToRecords(parsed);
  // The adapter refuses the file by its header; it reads no record.
  return [];
}

export class ImportExportService {
  private readonly adapters: readonly ImportExportAdapter[];

  constructor(ports: ImportExportPorts) {
    this.adapters = [
      productsAdapter(ports),
      categoriesAdapter(ports),
      stockAdapter(ports),
      customersAdapter(ports),
      ordersAdapter(ports),
      urlRedirectsAdapter(ports),
      productReviewsAdapter(ports),
      filterLandingPagesAdapter(ports),
      seoMetaAdapter(ports),
    ];
  }

  /**
   * The entities this deployment can offer right now **to this caller**: the
   * ones whose every owner is effectively present, and of those the ones the
   * caller may export or import. Read per call rather than cached, because an
   * operator flips a module — or a role — while the process is running.
   *
   * `holds` answers whether the caller holds one permission code. The route
   * passes the same guard it gates the export and import routes with, so the
   * list and the routes cannot disagree about what the caller may use.
   */
  async listEntities(holds: (code: string) => Promise<boolean>): Promise<ImportExportEntity[]> {
    const entities: ImportExportEntity[] = [];
    for (const adapter of this.available()) {
      const canExport = await holds(adapter.exportPermission);
      const canImport =
        adapter.importPermission !== undefined && adapter.importRows !== undefined
          ? await holds(adapter.importPermission)
          : false;
      if (!canExport && !canImport) continue;
      entities.push({
        name: adapter.name,
        exportHeader: [...adapter.exportHeader],
        importHeader: adapter.importHeader ? [...adapter.importHeader] : null,
        canExport,
        canImport,
      });
    }
    return entities;
  }

  /**
   * The code a caller must hold to export `entity`, or `undefined` when this
   * deployment does not offer it (unknown slug, or an owner switched off) — the
   * route then gates on any import/export code and the handler answers 404.
   */
  exportPermissionFor(entity: string): string | undefined {
    return this.available().find((adapter) => adapter.name === entity)?.exportPermission;
  }

  /**
   * The code a caller must hold to import `entity`. An export-only entity
   * answers its export code, so a caller who may not read the rows is refused
   * with 403 rather than told by a 405 how the entity behaves.
   */
  /** Spec 202 (FR-085) — whether a narrowed product visibility refuses this entity. */
  refusedToNarrowedProductScopes(entity: string): boolean {
    return this.available().find((candidate) => candidate.name === entity)?.refusedToNarrowedProductScopes === true;
  }

  importPermissionFor(entity: string): string | undefined {
    const adapter = this.available().find((candidate) => candidate.name === entity);
    return adapter ? (adapter.importPermission ?? adapter.exportPermission) : undefined;
  }

  /**
   * Every code some entity is gated by, whatever is present — the any-of set a
   * caller must hold one of to use the centre at all.
   */
  permissionCodes(): string[] {
    const codes = new Set<string>();
    for (const adapter of this.adapters) {
      codes.add(adapter.exportPermission);
      if (adapter.importPermission !== undefined) codes.add(adapter.importPermission);
    }
    return [...codes].sort();
  }

  async exportToCsv(entity: string): Promise<string> {
    return (await this.exportFile(entity)).csv;
  }

  /**
   * The export file, and — for an entity that leaves out rows the caller may not see what they
   * point at (URL redirects, spec 213) — how many it left out; `null` for every other entity.
   * `query` is the request's query string, which only such an entity reads.
   */
  async exportFile(entity: string, query: Readonly<Record<string, unknown>> = {}): Promise<{ csv: string; omittedNotVisible: number | null }> {
    const adapter = this.adapterFor(entity);
    // Spec 216 — an adapter that declares it, or a table that asks for it, gets a UTF-8 byte order mark first.
    const bom = adapter.exportByteOrderMark === true ? '\uFEFF' : '';
    // An adapter whose columns depend on the data (feature 163 — one scoped-status
    // column per sales channel and language) answers the whole table.
    if (adapter.exportTable) {
      const table = await adapter.exportTable(query);
      return {
        csv: (table.byteOrderMark === true ? '\uFEFF' : bom) + serializeCsv([table.header, ...table.rows], { neutralise: adapter.guardsOwnCells !== true }),
        omittedNotVisible: table.omittedNotVisible ?? null,
      };
    }
    const rows = await adapter.exportRows();
    return {
      csv: bom + serializeCsv([Array.from(adapter.exportHeader), ...rows], { neutralise: adapter.guardsOwnCells !== true }),
      omittedNotVisible: null,
    };
  }

  /**
   * Apply a CSV file. Either every row lands or none — the owner runs the whole
   * batch in one transaction. Per-row validation errors are collected and
   * returned; the presence of any error means nothing was applied, so the
   * operator can fix the spreadsheet and re-upload deterministically.
   */
  async importFromCsv(entity: string, csv: string, options: ImportRunOptions = {}): Promise<ImportReport> {
    const adapter = this.adapterFor(entity);
    // Issue #644 — the entity exists and the caller may use it; the adapter's
    // capability refuses the request, which is not validation of the body.
    // The slug travels in `details` and the sentence does not name it.
    if (!adapter.importHeader || !adapter.importRows) {
      throw new HttpError(
        405,
        ERROR_CODES.IMPORT_NOT_SUPPORTED,
        `Import is not supported for "${entity}".`,
        { entity },
      );
    }

    let parsed: string[][];
    try {
      // Issue #3006 — Excel on a Polish Windows saves "CSV UTF-8" with `;`: the header row says
      // which separator the file uses, for every entity. Exports stay `,`-separated.
      parsed = parseCsv(csv, { delimiter: delimiterOf(csv) });
    } catch (err) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        err instanceof Error ? err.message : 'Failed to parse CSV.',
      );
    }
    if (parsed.length === 0) {
      const detail = { path: 'body', issue: 'the file is empty', code: 'empty_file' };
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'CSV is empty.', [detail]);
    }
    const rawHeader = parsed[0]!.map((h) => h.trim());
    // An adapter that checks its own header words a repeated column itself.
    const repeated =
      adapter.checksOwnHeader === true ? [] : [...new Set(rawHeader.filter((column, at) => rawHeader.indexOf(column) !== at))];
    if (repeated.length > 0) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        `Duplicate header column: ${repeated.join(', ')}`,
        repeated.map((column) => ({
          path: 'header',
          issue: `the column "${column}" is named more than once`,
          code: 'duplicate_column',
          column,
        })),
      );
    }
    const missing = (adapter.checksOwnHeader === true ? [] : adapter.importHeader).filter(
      (required) =>
        ![required, ...(adapter.importHeaderAliases?.[required] ?? [])].some((spelling) => rawHeader.includes(spelling)),
    );
    if (missing.length > 0) {
      // Every missing column at once, with the codes the import screen words them by (issue #3130).
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        `Missing required header column: ${missing.join(', ')}`,
        missing.map((column) => ({
          path: 'header',
          issue: `the column "${column}" is missing`,
          code: 'missing_column',
          column,
        })),
      );
    }

    for (const refused of adapter.refusedHeader ?? []) {
      if (rawHeader.includes(refused.column)) {
        throw new HttpError(400, refused.code, refused.message, [
          {
            path: refused.column,
            issue: 'this column is not accepted',
            ...(refused.issueCode !== undefined ? { code: refused.issueCode } : {}),
          },
        ]);
      }
    }

    // Feature 174 (FR-048) — the profile is required for products and snapshotted at run start:
    // an edit while the run goes has no effect on it.
    let profile: ImportProfile | undefined;
    if (adapter.requiresProfile === true) {
      if (options.profileId === undefined) {
        throw new HttpError(422, ERROR_CODES.IMPORT_PROFILE_REQUIRED, 'Choose an import profile for a products import.');
      }
      if (options.loadProfile === undefined) throw new Error('A products import needs the profile reader.');
      profile = structuredClone(await options.loadProfile(options.profileId));
      if (profile.entity !== entity) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `The profile is not a ${entity} profile.`, [
          { path: 'profileId', issue: `the profile's entity is ${profile.entity}` },
        ]);
      }
    }

    let report: AdapterImportReport;
    try {
      report = await adapter.importRows(recordsOf(parsed, adapter), {
        ...(profile ? { profile } : {}),
        dryRun: options.dryRun === true,
        header: rawHeader,
        ...(options.flattenChains === true ? { flattenChains: true } : {}),
        ...(options.fileName !== undefined ? { fileName: options.fileName } : {}),
        ...(options.language !== undefined ? { language: options.language } : {}),
      });
    } catch (err) {
      if (err instanceof ImportFileError) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          err.message,
          err.fileErrors.map((issue, index) => {
            const detail = err.issueDetails[index];
            return detail === undefined
              ? { path: 'header', issue }
              : { path: 'header', issue, ...detail };
          }),
        );
      }
      throw err;
    }
    return {
      imported: report.imported,
      ...(options.dryRun === true ? { dryRun: true } : {}),
      ...(report.cellCounts ? { cellCounts: report.cellCounts } : {}),
      ...(report.warnings ? { warnings: report.warnings.map(reportWarning) } : {}),
      ...(report.truncated ? { truncated: report.truncated } : {}),
      ...(report.summary ? { summary: report.summary } : {}),
      ...(report.outcomes ? { outcomes: report.outcomes } : {}),
      ...(report.rows
        ? { rows: report.rows.map(({ index, ...row }) => ({ rowNumber: index + 2, ...row })) }
        : {}),
      ...(report.rowsTruncated !== undefined ? { rowsTruncated: report.rowsTruncated } : {}),
      ...(report.importId !== undefined ? { importId: report.importId } : {}),
      ...(report.fieldErrors
        ? {
            fieldErrors: report.fieldErrors.map((error) => ({
              rowNumber: error.index + 2,
              column: error.column,
              code: error.code,
            })),
          }
        : {}),
      // Row numbers are 1-based and exclude the header line, matching what
      // spreadsheet apps display. The owner counts rows from 0 and knows
      // nothing about a header line, so the translation happens here.
      errors: report.errors.map((error) => ({
        rowNumber: error.index + 2,
        reason: error.reason,
        ...(error.code !== undefined ? { code: error.code } : {}),
        ...(error.details !== undefined ? { details: error.details } : {}),
      })),
    };
  }

  exportHeaderFor(entity: string): readonly string[] {
    return this.adapterFor(entity).exportHeader;
  }

  importHeaderFor(entity: string): readonly string[] | undefined {
    return this.adapterFor(entity).importHeader;
  }

  private available(): readonly ImportExportAdapter[] {
    return this.adapters.filter((adapter) =>
      adapter.owners.every((owner) => effectiveState.isPresent(owner)),
    );
  }

  private adapterFor(entity: string): ImportExportAdapter {
    const available = this.available();
    const adapter = available.find((candidate) => candidate.name === entity);
    if (!adapter) {
      // Same 404 an unknown slug has always produced, and deliberately so: an
      // entity whose owner an operator switched off is an entity this
      // deployment does not have, not one that is broken.
      throw new HttpError(
        404,
        ERROR_CODES.NOT_FOUND,
        `Unknown import/export entity "${entity}". Supported: ${available
          .map((candidate) => candidate.name)
          .join(', ')}.`,
      );
    }
    return adapter;
  }
}
