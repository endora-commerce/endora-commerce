import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  SEO_META_IMPORT_LIST_MAX,
  SEO_META_IMPORT_UNDO_DEPTH,
  SEO_META_SHEET_ROWS_MAX,
  SEO_META_SHEET_VALUE_COLUMNS,
  isUuidShape,
  normaliseCategoryUrlKey,
  type CatalogCategoryReadPort,
  type CmsPageReadPort,
  type SeoFileColumn,
  type SeoMetaImport as SeoMetaImportView,
  type SeoMetaImportReport,
  type SeoMetaImportRevertResult,
  type SeoMetaOverrideCommandPort,
  type SeoMetaSheetRow,
} from '@endora-commerce/contracts';
import { assertCallerSource, withCallerOptions, type CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { seoMetaOverrideAuditState, type SeoMetaOverrideState } from '../commands/seo-meta-override.commands.js';
import {
  makeImportSeoMetaOverridesCommand,
  makeRevertSeoMetaImportCommand,
  seoMetaPageKey,
  planSeoMetaWrite,
  seoMetaSheetAddressKey,
  type SeoMetaRowChangeAnnouncer,
  type SeoMetaSheetWrite,
} from '../commands/seo-meta-import.commands.js';
import { SeoMetaImport } from '../entities/seo-meta-import.entity.js';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import type { AdminNameReader } from './admin-names.js';
import {
  SEO_COLUMN_BINDINGS,
  checkSeoCells,
  type SeoCellCheckInput,
  type SeoColumnBinding,
  type SeoPageExistenceLookup,
} from './seo-file-columns.js';

/** Rows resolved, checked or read at a time: a file never makes one unbounded read. */
const BATCH = 1_000;
/** How many row positions a warning about many rows names. */
const FIRST_INDEXES = 20;
/** What the SEO editor accepts as a language (`seoMetaScopeQuerySchema.locale`). */
const LANGUAGE_LENGTH = { min: 2, max: 10 };

type SheetEntityType = 'category' | 'cms_page';
type OverrideReader = (entityType: SheetEntityType, entityIds: readonly string[]) => Promise<ReadonlyArray<StoredOverride>>;
type ImportedPagesReader = (importId: string) => Promise<ReadonlyArray<{ entityType: SheetEntityType; entityId: string }>>;

/** One stored override of a category or CMS page. */
export interface StoredOverride {
  readonly entityId: string;
  readonly locale: string;
  readonly state: SeoMetaOverrideState;
}

export interface SeoMetaImportServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly categories: Pick<CatalogCategoryReadPort, 'listAll' | 'findByIds'>;
  readonly pages: Pick<CmsPageReadPort, 'findByIds' | 'listBySlugs'>;
  readonly channels: Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly lookup: SeoPageExistenceLookup;
  readonly announcers: readonly SeoMetaRowChangeAnnouncer[];
  readonly adminNames: AdminNameReader;
  /** Asked before `pages` by the undo, which stays offered while CMS is off. */
  readonly cmsPresent: () => boolean;
  /** Tests pass a reduced table or a binding of their own; production passes neither. */
  readonly columns?: readonly SeoFileColumn[];
  readonly bindings?: ReadonlyMap<string, SeoColumnBinding>;
  readonly readOverrides?: OverrideReader;
  readonly readImportedPages?: ImportedPagesReader;
}

interface Page {
  readonly id: string;
  readonly key: string;
}

/** The pages the file's rows name, and how each row's page is found. */
interface PageIndex {
  byId(entityType: SheetEntityType, id: string): Page | undefined;
  byKey(entityType: SheetEntityType, key: string): readonly Page[];
}

/** A row whose page and language are settled. */
interface ResolvedRow extends SeoMetaSheetWriteAddress {
  readonly index: number;
  readonly row: SeoMetaSheetRow;
  readonly before: SeoMetaOverrideState | null;
  /** The row's id decided, and its key names something else. */
  readonly keyDiffers: boolean;
}
type SeoMetaSheetWriteAddress = Omit<SeoMetaSheetWrite, 'values'>;

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/contracts/seo-meta-sheet.md`) — the SEO metadata
 * sheet behind `seoMetaOverrideCommandPort`, and the list and undo of its imports.
 *
 * The dry run and the import settle every row the same way: its page (by id, else by key), its
 * language, its cells. The dry run then only counts; the import hands every accepted row to one
 * Command, which decides again over the rows it has locked: a page saved since the first read is
 * never reported as unchanged.
 */
export class SeoMetaImportService implements SeoMetaOverrideCommandPort {
  readonly #deps: SeoMetaImportServiceDeps;
  readonly #columns: ReadonlyMap<string, SeoFileColumn>;
  readonly #bindings: ReadonlyMap<string, SeoColumnBinding>;
  readonly #readOverrides: OverrideReader;
  readonly #importedPages: ImportedPagesReader;

  constructor(deps: SeoMetaImportServiceDeps) {
    this.#deps = deps;
    this.#columns = new Map((deps.columns ?? SEO_META_SHEET_VALUE_COLUMNS).map((column) => [column.field, column]));
    this.#bindings = deps.bindings ?? SEO_COLUMN_BINDINGS;
    this.#readOverrides = deps.readOverrides ?? ((entityType, ids) => this.#storedOverrides(entityType, ids));
    this.#importedPages =
      deps.readImportedPages ??
      ((importId) =>
        deps.emFactory().execute(`select distinct entity_type as "entityType", entity_id::text as "entityId" from seo_meta_import_items where import_id = ?`, [importId]));
  }

  async importOverrides(
    rows: readonly SeoMetaSheetRow[],
    options: Parameters<SeoMetaOverrideCommandPort['importOverrides']>[1],
  ): Promise<SeoMetaImportReport> {
    assertCallerSource(options);
    if (rows.length > SEO_META_SHEET_ROWS_MAX) {
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `The file has more than ${SEO_META_SHEET_ROWS_MAX} rows.`, [
        { path: 'rows', issue: `at most ${SEO_META_SHEET_ROWS_MAX}` },
      ]);
    }

    const report = new ReportBuilder();
    const resolved = await this.#resolveRows(rows, report);
    const writes = await this.#checkCells(resolved, report);

    const outcomes = { created: 0, updated: 0, removed: 0, unchanged: 0, refused: report.refusedRows };
    for (const { before, write } of writes) outcomes[planSeoMetaWrite(before, write).outcome] += 1;
    if (options.dryRun || writes.length === 0) return report.build({ dryRun: options.dryRun, outcomes, importId: null });

    const command = makeImportSeoMetaOverridesCommand({
      importId: randomUUID(),
      fileName: options.fileName ?? null,
      writes: writes.map(({ write }) => write),
      refused: outcomes.refused,
      announcers: this.#deps.announcers,
    });
    const applied = await this.#deps.commandBus.run(withCallerOptions(command, options));
    return report.build({ dryRun: false, ...applied });
  }

  /** The most recent imports, newest first. */
  async listImports(): Promise<SeoMetaImportView[]> {
    const imports = await this.#deps.emFactory().find(SeoMetaImport, {}, { orderBy: { createdAt: 'desc', id: 'desc' }, limit: SEO_META_IMPORT_UNDO_DEPTH });
    // The ORM reads an SQL null as `undefined` (`forceUndefined`).
    const names = await this.#deps.adminNames(imports.flatMap((row) => row.actorAdminUserId ?? []));
    return imports.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      fileName: row.fileName ?? null,
      importedByAdminUserId: row.actorAdminUserId ?? null,
      importedByName: names.get(row.actorAdminUserId ?? '') ?? null,
      counts: row.counts,
      revertible: row.revertible,
      undoStatus: row.undoStatus,
      revertedAt: row.revertedAt?.toISOString() ?? null,
    }));
  }

  async revertImport(importId: string): Promise<SeoMetaImportRevertResult> {
    const deletedPages = await this.#deletedPages(importId);
    const result = await this.#deps.commandBus.run(makeRevertSeoMetaImportCommand({ importId, announcers: this.#deps.announcers, deletedPages }));
    const keys = await this.#keysOf(result.conflicts);
    return { ...result, conflicts: result.conflicts.map((conflict) => ({ ...conflict, key: keys.get(conflict.entityId) ?? null })) };
  }

  /** Asked before the Command, which holds its transaction's connection. While CMS is off its pages count as existing. */
  async #deletedPages(importId: string): Promise<Set<string>> {
    const pages = await this.#importedPages(importId);
    const deleted = new Set<string>();
    for (const entityType of ['category', 'cms_page'] as const) {
      const ids = pages.flatMap((page) => (page.entityType === entityType ? [page.entityId] : []));
      if (ids.length === 0 || (entityType === 'cms_page' && !this.#deps.cmsPresent())) continue;
      const existing = await this.#deps.lookup(entityType, ids);
      for (const entityId of ids) if (!existing.has(entityId)) deleted.add(seoMetaPageKey({ entityType, entityId }));
    }
    return deleted;
  }

  /** The export's key of each page that still exists; a CMS page has none while CMS is off. */
  async #keysOf(pages: ReadonlyArray<{ entityType: string; entityId: string }>): Promise<Map<string, string>> {
    const idsOf = (entityType: SheetEntityType) => [...new Set(pages.flatMap((page) => (page.entityType === entityType ? [page.entityId] : [])))];
    const [categoryIds, pageIds] = [idsOf('category'), idsOf('cms_page')];
    const found = [
      ...(categoryIds.length > 0 ? await this.#deps.categories.findByIds(categoryIds, { liveOnly: true }) : []),
      ...(pageIds.length > 0 && this.#deps.cmsPresent() ? await this.#deps.pages.findByIds(pageIds) : []),
    ];
    return new Map(found.map(({ id, slug }) => [id, slug]));
  }

  /** Settles each row's page and language; a row that names none, or an address twice, is refused. */
  async #resolveRows(rows: readonly SeoMetaSheetRow[], report: ReportBuilder): Promise<ResolvedRow[]> {
    const named: Array<{ index: number; row: SeoMetaSheetRow; entityType: SheetEntityType }> = [];
    rows.forEach((row, index) => {
      const { entityType, language } = row;
      if (entityType === 'product') report.refuseRow(index, 'product_in_products_file');
      else if (entityType !== 'category' && entityType !== 'cms_page') report.refuseRow(index, 'invalid_entity_type');
      else if (language.length < LANGUAGE_LENGTH.min || language.length > LANGUAGE_LENGTH.max) report.refuseRow(index, 'invalid_language');
      else if (!row.id && !row.key) report.refuseRow(index, 'missing_identity');
      else named.push({ index, row, entityType });
    });

    const pages = await this.#indexPages(named);
    const found: Array<{ index: number; row: SeoMetaSheetRow; entityType: SheetEntityType; page: Page }> = [];
    for (const { index, row, entityType } of named) {
      if (row.id) {
        const page = pages.byId(entityType, row.id.toLowerCase());
        if (page === undefined) report.refuseRow(index, 'not_found');
        else found.push({ index, row, entityType, page });
        continue;
      }
      const matches = pages.byKey(entityType, row.key!);
      if (matches.length === 1) found.push({ index, row, entityType, page: matches[0]! });
      else report.refuseRow(index, matches.length === 0 ? 'not_found' : 'ambiguous_key');
    }

    const stored = await this.#overridesByPage(found);
    const spelling = await this.#offeredLanguages();
    const byAddress = new Map<string, ResolvedRow[]>();
    for (const { index, row, entityType, page } of found) {
      const candidates = (stored.get(`${entityType}\n${page.id}`) ?? []).filter((o) => sameLanguage(o.locale, row.language));
      const override = candidates.find((o) => o.locale === row.language) ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (override === undefined && candidates.length > 1) {
        report.refuseRow(index, 'ambiguous_language');
        continue;
      }
      const locale = override?.locale ?? spelling.get(row.language.toLowerCase()) ?? row.language;
      const keyDiffers = Boolean(row.key) && comparableKey(entityType, row.key!) !== comparableKey(entityType, page.key);
      const resolved: ResolvedRow = { index, row, entityType, entityId: page.id, locale, before: override?.state ?? null, keyDiffers };
      // Two spellings of a language nobody stored yet are one new override, not two.
      const key = seoMetaSheetAddressKey(override === undefined ? { ...resolved, locale: locale.toLowerCase() } : resolved);
      const same = byAddress.get(key);
      if (same === undefined) byAddress.set(key, [resolved]);
      else same.push(resolved);
    }

    const accepted: ResolvedRow[] = [];
    for (const same of byAddress.values()) {
      if (same.length > 1) for (const { index } of same) report.refuseRow(index, 'DUPLICATE_IN_FILE');
      else {
        accepted.push(same[0]!);
        if (same[0]!.keyDiffers) report.warnKeyDiffers(same[0]!.index);
        if (!spelling.has(same[0]!.locale.toLowerCase())) report.warnLanguage(same[0]!.locale);
      }
    }
    return accepted;
  }

  /** Checks every value cell on its own; a refused one is reported and the row's others stay. */
  async #checkCells(
    rows: readonly ResolvedRow[],
    report: ReportBuilder,
  ): Promise<Array<{ before: SeoMetaOverrideState | null; write: SeoMetaSheetWrite }>> {
    const out: Array<{ before: SeoMetaOverrideState | null; write: SeoMetaSheetWrite }> = [];
    for (let start = 0; start < rows.length; start += BATCH) {
      const batch = rows.slice(start, start + BATCH).map((row) => ({ row, values: {} as Record<string, string | null> }));
      const cells: Array<{ entry: (typeof batch)[number]; column: SeoFileColumn; input: SeoCellCheckInput }> = [];
      for (const entry of batch) {
        const { entityType, entityId, locale, index } = entry.row;
        for (const [field, op] of Object.entries(entry.row.row.cells)) {
          const column = this.#columns.get(field);
          if (column === undefined) {
            report.refuseCell(index, field, 'not_supported');
            continue;
          }
          cells.push({ entry, column, input: { field, op, page: { entityType, entityId }, scope: { kind: 'language', language: locale } } });
        }
      }
      const answers = await checkSeoCells(this.#bindings, cells.map((cell) => cell.input), this.#deps.lookup);
      cells.forEach(({ entry, column, input }, i) => {
        const answer = answers[i]!;
        if (!answer.ok || answer.op.op === 'empty') {
          report.refuseCell(entry.row.index, column.column, answer.ok ? 'not_emptyable' : answer.code);
          return;
        }
        const value = answer.op.op === 'set' ? answer.op.value : null;
        entry.values[input.field] = value;
        if (value !== null && column.displayLength !== undefined && value.length > column.displayLength) {
          report.warnLength(entry.row.index, column.column, column.displayLength);
        }
      });
      for (const { row, values } of batch) {
        out.push({ before: row.before, write: { entityType: row.entityType, entityId: row.entityId, locale: row.locale, values } });
      }
    }
    return out;
  }

  /** Every category at once when the file names one; the CMS pages by the ids and slugs it names. */
  async #indexPages(rows: ReadonlyArray<{ row: SeoMetaSheetRow; entityType: SheetEntityType }>): Promise<PageIndex> {
    const byId = new Map<string, Page>();
    const byKey = new Map<string, Page[]>();
    const add = (entityType: SheetEntityType, page: Page): void => {
      if (byId.has(`${entityType}\n${page.id}`)) return;
      byId.set(`${entityType}\n${page.id}`, page);
      const key = `${entityType}\n${comparableKey(entityType, page.key)}`;
      byKey.set(key, [...(byKey.get(key) ?? []), page]);
    };

    if (rows.some((entry) => entry.entityType === 'category')) {
      // Not deleted, active or not: a migration sets a category's SEO before it goes live.
      for (const category of await this.#deps.categories.listAll({ liveOnly: true })) add('category', { id: category.id, key: category.slug });
    }
    const pageRows = rows.filter((entry) => entry.entityType === 'cms_page').map((entry) => entry.row);
    const slugs = pageRows.flatMap((row) => (!row.id && row.key ? [comparableKey('cms_page', row.key)] : []));
    for (const chunk of uniqueBatches(slugs)) {
      for (const page of await this.#deps.pages.listBySlugs(chunk)) add('cms_page', { id: page.id, key: page.slug });
    }
    // An id that is not a uuid names nothing, and would fail the read.
    const ids = pageRows.flatMap((row) => (row.id && isUuidShape(row.id) ? [row.id.toLowerCase()] : []));
    for (const chunk of uniqueBatches(ids)) {
      for (const page of await this.#deps.pages.findByIds(chunk)) add('cms_page', { id: page.id, key: page.slug });
    }
    return {
      byId: (entityType, id) => byId.get(`${entityType}\n${id}`),
      byKey: (entityType, key) => byKey.get(`${entityType}\n${comparableKey(entityType, key)}`) ?? [],
    };
  }

  async #overridesByPage(rows: ReadonlyArray<{ entityType: SheetEntityType; page: Page }>): Promise<Map<string, StoredOverride[]>> {
    const out = new Map<string, StoredOverride[]>();
    for (const entityType of ['category', 'cms_page'] as const) {
      for (const chunk of uniqueBatches(rows.filter((row) => row.entityType === entityType).map((row) => row.page.id))) {
        for (const override of await this.#readOverrides(entityType, chunk)) {
          const key = `${entityType}\n${override.entityId}`;
          const same = out.get(key);
          if (same === undefined) out.set(key, [override]);
          else same.push(override);
        }
      }
    }
    return out;
  }

  async #storedOverrides(entityType: SheetEntityType, entityIds: readonly string[]): Promise<StoredOverride[]> {
    const rows = await this.#deps
      .emFactory()
      .find(SeoMetaOverride, { entityType, entityId: { $in: [...entityIds] }, salesChannelId: null, locale: { $ne: null } });
    return rows.map((row) => ({ entityId: row.entityId, locale: row.locale!, state: seoMetaOverrideAuditState(row) }));
  }

  /** Lower-cased language → as the first sales channel, by code, that offers it spells it. */
  async #offeredLanguages(): Promise<ReadonlyMap<string, string>> {
    const out = new Map<string, string>();
    const channels = [...(await this.#deps.channels.listAll())].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    for (const channel of channels) {
      for (const language of channel.languages) if (!out.has(language.toLowerCase())) out.set(language.toLowerCase(), language);
    }
    return out;
  }
}

/** A key as it is compared: a category's as spec 214 stores its Global URL key, a page's slug as it is. */
function comparableKey(entityType: SheetEntityType, key: string): string {
  return entityType === 'category' ? normaliseCategoryUrlKey(key) : key.normalize('NFC');
}

function sameLanguage(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function uniqueBatches(values: readonly string[]): string[][] {
  const unique = [...new Set(values)];
  const out: string[][] = [];
  for (let start = 0; start < unique.length; start += BATCH) out.push(unique.slice(start, start + BATCH));
  return out;
}

/** Collects the refusals and warnings; the counts are whole, the lists bounded. */
class ReportBuilder {
  readonly #errors: SeoMetaImportReport['errors'] = [];
  readonly #fieldErrors: SeoMetaImportReport['fieldErrors'] = [];
  readonly #keyDiffers: number[] = [];
  readonly #languages = new Map<string, number>();
  readonly #lengths = new Map<string, { limit: number; indexes: Set<number> }>();

  get refusedRows(): number {
    return this.#errors.length;
  }

  refuseRow(index: number, code: string): void {
    this.#errors.push({ index, code });
  }

  refuseCell(index: number, column: string, code: string): void {
    this.#fieldErrors.push({ index, column, code });
  }

  warnKeyDiffers(index: number): void {
    this.#keyDiffers.push(index);
  }

  warnLanguage(language: string): void {
    this.#languages.set(language, (this.#languages.get(language) ?? 0) + 1);
  }

  warnLength(index: number, column: string, limit: number): void {
    const entry = this.#lengths.get(column) ?? { limit, indexes: new Set() };
    entry.indexes.add(index);
    this.#lengths.set(column, entry);
  }

  build(head: Pick<SeoMetaImportReport, 'dryRun' | 'outcomes' | 'importId'>): SeoMetaImportReport {
    const errors = this.#errors.sort((a, b) => a.index - b.index);
    const fieldErrors = this.#fieldErrors.sort((a, b) => a.index - b.index);
    const cut = errors.length > SEO_META_IMPORT_LIST_MAX || fieldErrors.length > SEO_META_IMPORT_LIST_MAX;
    return {
      ...head,
      errors: errors.slice(0, SEO_META_IMPORT_LIST_MAX),
      fieldErrors: fieldErrors.slice(0, SEO_META_IMPORT_LIST_MAX),
      ...(cut ? { truncated: { errors: errors.length, fieldErrors: fieldErrors.length } } : {}),
      warnings: [
        ...[...this.#lengths].map(([column, { limit, indexes }]) => ({
          kind: 'seo_display_length' as const,
          column,
          limit,
          rows: indexes.size,
          firstIndexes: [...indexes].sort((a, b) => a - b).slice(0, FIRST_INDEXES),
        })),
        ...[...this.#languages].slice(0, SEO_META_IMPORT_LIST_MAX).map(([language, rows]) => ({ kind: 'language_not_offered' as const, language, rows })),
        ...this.#keyDiffers.slice(0, SEO_META_IMPORT_LIST_MAX).map((index) => ({ kind: 'key_differs' as const, index })),
      ],
    };
  }
}
