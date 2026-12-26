import {
  ERROR_CODES,
  PRODUCTS_EXPORT_COLUMNS_MAX,
  SEO_PRODUCT_FILE_COLUMNS,
  decodeCsvScopedCell,
  encodeCsvScopedCell,
  planLocaleWrites,
  productsExportQuerySchema,
  productScopeStatusSchema,
  productVisibilitySchema,
  sameSourceLocale,
  scopedColumn,
  toScopeChannel,
  validateScopedWrite,
  type BulkImportReport,
  type BulkImportRowError,
  type CatalogProductRecord,
  type FieldPath,
  type PimSourceValues,
  type ProductImportRow,
  type ProductImportCell,
  type ScopedExportValue,
  type ScopeLevel,
  type ScopeRef,
  type ScopedWriteOp,
  type SeoFileColumn,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type {
  AdapterImportReport,
  AdapterImportWarning,
  ImportExportAdapter,
  ImportExportPorts,
  ImportRowsOptions,
} from '../adapter.js';
import {
  PRODUCTS_CSV_CELL_MAX,
  PRODUCTS_IMPORT_BATCH_ROWS,
  PRODUCTS_CSV_ROWS_MAX,
  PRODUCTS_REPORT_ERRORS_MAX,
  ProductsFileError,
  isGuardedAttributeType,
  parseProductsHeader,
  type FieldInfo,
  type GrammarAttribute,
  type GrammarChannel,
  type ProductsColumn,
} from './products-csv-grammar.js';

/**
 * Products import/export (feature 174, `specs/174-product-editor-scope-switcher/contracts/`
 * `import-profiles-and-csv.md` §2–§3, `write-encoding.md`).
 *
 * The file speaks one grammar (`products-csv-grammar.ts`) and one write encoding: an empty cell
 * changes nothing, `NULL` is the deliberately empty value, `INHERIT` removes the own value, a
 * leading `\` escapes a token, and every **text** column carries the formula guard (FR-118) —
 * `encodeCsvScopedCell` on export and `decodeCsvScopedCell` on import, both here, so neither
 * ships without the other. Locale columns (`name[pl_PL]`) are mapped by the run's import
 * profile through `planLocaleWrites`; this module always hands the planner explicit ops, so a
 * source value shaped like an op is never read as one.
 *
 * `catalog` owns the write (feature 075 / D-74). Each product row is its own transaction in
 * `catalog` (`import-profiles-and-csv.md` §2); the rows reach the port in calls of at most
 * {@link PRODUCTS_IMPORT_BATCH_ROWS} (spec 216, research R-15), so `catalog` checks a batch's SEO
 * cells with one lookup per page type. A dry run makes the same calls with `dryRun`.
 *
 * Spec 216 (`specs/216-seo-metadata-import-export/contracts/products-csv-seo.md` §3, §4) — the SEO
 * columns are the families of the column table (`SEO_PRODUCT_FILE_COLUMNS`, injectable): validated by
 * the grammar whatever happens next, then dropped with one `seo_columns_ignored` warning when the
 * run's profile does not allow them, refused as a file while `seo` is off when it does, and otherwise
 * handed on with `writeSeo`. No field is named here: every decision reads the table.
 */
const EXPORT_HEADER = [
  'id',
  'sku',
  'slug',
  'type',
  'status',
  'visibility',
  'name',
  'description',
  // Coordinator ruling 2026-11-03 (`import-profiles-and-csv.md` §2.1): Global value columns.
  'minOrderQuantity',
  'returnable',
] as const;

const text = (raw: string) => encodeCsvScopedCell({ kind: 'text', text: raw });
const value = (raw: string) => encodeCsvScopedCell({ kind: 'text', text: raw }, { column: 'value' });

function exportRowOf(p: CatalogProductRecord): string[] {
  return [
    text(p.id),
    text(p.sku),
    text(p.slug),
    value(p.type),
    value(p.status),
    value(p.visibility),
    text(p.name),
    // A product without a description holds the deliberately empty Global value.
    p.description === null || p.description === undefined || p.description === ''
      ? encodeCsvScopedCell({ kind: 'empty' })
      : text(p.description),
    // No minimum is the deliberately empty value (FR-110); numbers and booleans take no guard.
    p.minOrderQuantity === null || p.minOrderQuantity === undefined
      ? encodeCsvScopedCell({ kind: 'empty' })
      : value(String(p.minOrderQuantity)),
    value(String(p.returnable)),
  ];
}

/** Whether a field's column takes the formula guard both ways — the grammar's rule (`fieldInfo.guarded`). */
export function isGuardedField(
  field: string,
  attributeDefs: ReadonlyMap<string, GrammarAttribute>,
  seoColumns: readonly SeoFileColumn[] = SEO_PRODUCT_FILE_COLUMNS,
): boolean {
  // Spec 216 — every SEO family of the table is text, guarded both ways.
  if (seoColumns.some((row) => row.column === field)) return true;
  if (field.startsWith('attribute:')) {
    const def = attributeDefs.get(field.slice('attribute:'.length));
    return def !== undefined && isGuardedAttributeType(def.valueType);
  }
  return field === 'name' || field === 'description' || field === 'urlKey';
}

/** One exported scoped cell: absent = `INHERIT`, empty = `NULL`, else the value in its column's form. */
function exportCell(own: ScopedExportValue | undefined, textColumn: boolean): string {
  if (own === undefined) return encodeCsvScopedCell({ kind: 'inherit' });
  if (own.kind === 'empty') return encodeCsvScopedCell({ kind: 'empty' });
  const raw =
    own.kind === 'text' ? own.text : Array.isArray(own.value) ? own.value.join('|') : String(own.value);
  return textColumn ? text(raw) : value(raw);
}

/**
 * Feature 172 (`specs/172-product-content-attributes/`, FR-041 import) — a Page Builder content
 * attribute is authored on the product content screen only, so a cell under its
 * `attribute:<key>` column is refused, whatever it holds, as a field error naming the column; the
 * row's other cells still apply. Its value type comes with the attribute read the header grammar
 * already makes, so the check costs no call of its own.
 */
const CONTENT_ATTRIBUTE_REFUSAL = 'content_attribute';
const isContentColumn = (info: FieldInfo): boolean => info.valueType === 'page_builder';

type CellRead = { kind: 'no_change' } | { kind: 'op'; op: ScopedWriteOp<unknown> } | { kind: 'error'; code: string };

/** The op a cell carries for its field, or why it carries none (`write-encoding.md` §3, §3a). */
export function readProductsCell(info: FieldInfo, raw: string): CellRead {
  if (raw.length > PRODUCTS_CSV_CELL_MAX) return { kind: 'error', code: 'too_long' };
  const cell = decodeCsvScopedCell(info.text ? raw : raw.trim(), { column: info.guarded ? 'text' : 'value' });
  if (cell.kind === 'no_change') return { kind: 'no_change' };
  if (cell.kind === 'empty') return { kind: 'op', op: { op: 'empty' } };
  if (cell.kind === 'inherit') return { kind: 'op', op: { op: 'inherit' } };
  // A lone `'` decodes to empty text, which has no CSV form (`write-encoding.md` §2): refused,
  // never guessed as "no change" or as the empty value.
  if (cell.text === '') return { kind: 'error', code: 'invalid' };
  switch (info.valueType) {
    case 'status': {
      const parsed = productScopeStatusSchema.safeParse(cell.text);
      return parsed.success ? { kind: 'op', op: { op: 'set', value: parsed.data } } : { kind: 'error', code: 'invalid' };
    }
    case 'number':
    case 'price': {
      const number = Number(cell.text);
      return Number.isFinite(number) ? { kind: 'op', op: { op: 'set', value: number } } : { kind: 'error', code: 'invalid' };
    }
    case 'boolean': {
      const lowered = cell.text.toLowerCase();
      if (lowered !== 'true' && lowered !== 'false') return { kind: 'error', code: 'invalid' };
      return { kind: 'op', op: { op: 'set', value: lowered === 'true' } };
    }
    case 'multiselect':
      return { kind: 'op', op: { op: 'set', value: cell.text.split('|').map((part) => part.trim()) } };
    default:
      return { kind: 'op', op: { op: 'set', value: cell.text } };
  }
}

const levelOf = (scope: ScopeRef): ScopeLevel =>
  scope.level === 'global' ? 'G' : scope.level === 'channel' ? 'C' : 'CL';

function cellKey(field: string, scope: ScopeRef): string {
  if (scope.level === 'global') return `${field}@G`;
  if (scope.level === 'channel') return `${field}@${scope.channelId}`;
  return `${field}@${scope.channelId}/${scope.languageCode.toLowerCase()}`;
}

const groupKey = (locale: string, sourceChannel: string | null) =>
  `${locale.toLowerCase().replace(/-/g, '_')}|${sourceChannel ?? ''}`;

type LocaleColumn = Extract<ProductsColumn, { kind: 'locale' }>;
type ValueColumn = Extract<ProductsColumn, { kind: 'scoped' | 'locale' }>;

/** The most rows a `seo_display_length` warning lists by position (`contracts/products-csv-seo.md` §4). */
const DISPLAY_LENGTH_FIRST_ROWS = 20;

/** The machine code of the SEO-off header issue, which the import screen words in the operator's language. */
const SEO_SWITCHED_OFF = 'seo_switched_off';

const seoOffIssue = (header: string): string =>
  `${header}: SEO is switched off; remove the column or use a profile that does not allow SEO columns`;

/** Spec 216 — what a test may inject; production passes nothing. */
export interface ProductsAdapterOptions {
  /** The SEO column table; `SEO_PRODUCT_FILE_COLUMNS` unless a test injects one. */
  readonly seoColumns?: readonly SeoFileColumn[];
  /** Module presence; `effectiveState.isPresent` unless a test injects one. */
  readonly isPresent?: (moduleId: string) => boolean;
}

export function productsAdapter(ports: ImportExportPorts, adapterOptions: ProductsAdapterOptions = {}): ImportExportAdapter {
  const seoColumns = adapterOptions.seoColumns ?? SEO_PRODUCT_FILE_COLUMNS;
  const isPresent = adapterOptions.isPresent ?? ((moduleId: string) => effectiveState.isPresent(moduleId));
  async function channels(): Promise<GrammarChannel[]> {
    // The languages a channel offers: its list, and its default language always (`toScopeChannel`).
    return (await ports.salesChannels.listAll()).map((c) => ({ id: c.id, code: c.code, languages: toScopeChannel(c).languages }));
  }

  async function attributes(): Promise<Map<string, GrammarAttribute>> {
    const all = await ports.catalogAttributes.listAll();
    return new Map(
      all.map((a) => [a.key, { key: a.key, valueType: a.valueType, scopable: a.scopable, isRequired: a.isRequired }]),
    );
  }

  return {
    name: 'products',
    owners: ['catalog'],
    exportPermission: 'catalog:read',
    importPermission: 'catalog:write',
    requiresProfile: true,
    refusedToNarrowedProductScopes: true,
    exportHeader: EXPORT_HEADER,
    // Text cells carry the grammar's own formula guard, both ways (FR-118); values take none.
    guardsOwnCells: true,

    // The fixed Global columns, then one `<field>@<channel code>[/<language>]` column per
    // (field, scope) at which any product holds an own value (`import-profiles-and-csv.md` §3):
    // the own value there, `NULL` for a deliberately empty one, `INHERIT` where the product
    // inherits (FR-043). Text columns carry the formula guard exactly where the import strips
    // it, so importing the file unchanged changes nothing (FR-114, FR-118).
    //
    // Spec 216 (`contracts/products-csv-seo.md` §6; coordinator ruling 2026-12-23) — the SEO columns
    // are asked for: `?columns=catalog` (the default) is today's file, byte for byte; `all` adds the
    // SEO columns, `seo` is `sku` and them only, and both start with a UTF-8 byte order mark. The
    // Global SEO columns come after the fixed columns (an empty cell where the product holds no
    // Global value: Global has nothing to inherit and the import refuses `INHERIT` there), the scoped
    // ones after `catalog`'s. A file the SEO columns take past 500 columns is refused with the
    // partial exports offered.
    async exportTable(query = {}) {
      const parsed = productsExportQuerySchema.safeParse(query);
      if (!parsed.success) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'columns must be all, catalog or seo.', [
          { path: 'columns', issue: 'must be all, catalog or seo' },
        ]);
      }
      const want = parsed.data.columns ?? 'catalog';
      if (want === 'seo' && !isPresent('seo')) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'SEO is switched off, so the products export has no SEO columns.', [
          { path: 'columns', issue: 'seo is not an option while SEO is switched off' },
        ]);
      }
      const [products, scoped, attributeDefs] = await Promise.all([
        ports.catalogProducts.listAll(),
        ports.catalogBulkImport.exportScopedValues({ columns: want }),
        want === 'seo' ? Promise.resolve(new Map<string, GrammarAttribute>()) : attributes(),
      ]);
      const globalSeo = (scoped.globalColumns ?? []).map((c) => c.field as string);
      const catalogColumns = scoped.columns.map((c) => ({
        key: scopedColumn(c.field, c.channelCode, c.languageCode),
        text: isGuardedField(c.field, attributeDefs, seoColumns),
      }));
      const scopedSeo = (scoped.seoScopedColumns ?? []).map((c) => scopedColumn(c.field, c.channelCode, c.languageCode));
      const seoCount = globalSeo.length + scopedSeo.length;
      const fixed: readonly string[] = want === 'seo' ? ['sku'] : EXPORT_HEADER;
      const width = fixed.length + catalogColumns.length + seoCount;
      // Only the SEO columns' own widening is refused: `catalog` is today's file whatever its width.
      if (seoCount > 0 && width > PRODUCTS_EXPORT_COLUMNS_MAX && fixed.length + catalogColumns.length <= PRODUCTS_EXPORT_COLUMNS_MAX) {
        throw new HttpError(
          422,
          ERROR_CODES.IMPORT_EXPORT_TOO_MANY_COLUMNS,
          `The products export would have ${width} columns, more than ${PRODUCTS_EXPORT_COLUMNS_MAX}. Export columns=catalog and columns=seo separately.`,
          { columns: width, limit: PRODUCTS_EXPORT_COLUMNS_MAX },
        );
      }
      return {
        ...(want === 'catalog' ? {} : { byteOrderMark: true as const }),
        header: [...fixed, ...globalSeo, ...catalogColumns.map((c) => c.key), ...scopedSeo],
        rows: products.map((p) => {
          const values = scoped.values[p.id] ?? {};
          return [
            ...(want === 'seo' ? [text(p.sku)] : exportRowOf(p)),
            // A Global SEO column without the product's value is an empty cell: no change on import.
            ...globalSeo.map((key) => (values[key] === undefined ? '' : exportCell(values[key], true))),
            ...catalogColumns.map((c) => exportCell(values[c.key], c.text)),
            ...scopedSeo.map((key) => exportCell(values[key], true)),
          ];
        }),
      };
    },

    async exportRows(): Promise<string[][]> {
      return (await ports.catalogProducts.listAll()).map(exportRowOf);
    },

    importHeader: ['sku'] as const,
    // Feature 160 (FR-043) — a product has no price of its own; prices are set
    // in price books. A file still carrying a price column is refused rather
    // than imported without it.
    refusedHeader: ['default_price', 'defaultPrice', 'price', 'price_override', 'priceOverride'].map((column) => ({
      column,
      code: ERROR_CODES.PRICE_SET_IN_PRICE_BOOKS,
      message: 'Prices are set in price books, not on the product: remove the price column.',
    })),

    async importRows(records, options?: ImportRowsOptions): Promise<AdapterImportReport> {
      const profile = options?.profile;
      if (profile === undefined) throw new Error('A products import runs with a profile.');
      if (records.length > PRODUCTS_CSV_ROWS_MAX) {
        throw new ProductsFileError(
          [`The file has ${records.length} rows; at most ${PRODUCTS_CSV_ROWS_MAX} are accepted.`],
          [{ code: 'too_many_rows', rows: records.length, max: PRODUCTS_CSV_ROWS_MAX }],
        );
      }
      const allChannels = await channels();
      const header = options?.header ?? Object.keys(records[0] ?? {});
      // Every header — SEO columns included, whether or not they are then ignored — passes the
      // grammar, so a file's validity never depends on the profile or on `seo` (FR-040).
      const parsed = parseProductsHeader(header, { channels: allChannels, attributes: await attributes(), seoColumns });
      if (!parsed.ok) throw new ProductsFileError(parsed.errors);

      // Spec 216 (`contracts/products-csv-seo.md` §3) — who writes the SEO columns.
      const seoHeaders = parsed.columns.filter((c): c is ValueColumn => (c.kind === 'scoped' || c.kind === 'locale') && c.info.seo !== undefined);
      const warnings: AdapterImportWarning[] = [];
      let writeSeo = false;
      if (seoHeaders.length > 0) {
        if (profile.allowSeoColumns !== true) {
          const cells = records.reduce((sum, record) => sum + seoHeaders.filter((c) => (record[c.header] ?? '') !== '').length, 0);
          warnings.push({ kind: 'seo_columns_ignored', columns: seoHeaders.map((c) => c.header), cells, profileSetting: 'allowSeoColumns' });
        } else if (!isPresent('seo')) {
          throw new ProductsFileError(
            seoHeaders.map((c) => seoOffIssue(c.header)),
            seoHeaders.map((c) => ({ code: SEO_SWITCHED_OFF, column: c.header })),
          );
        } else {
          writeSeo = true;
        }
      }
      const ignored = new Set<ProductsColumn>(writeSeo ? [] : seoHeaders);
      const columns = parsed.columns.filter((c) => !ignored.has(c));
      const localeColumns = columns.filter((c): c is LocaleColumn => c.kind === 'locale');
      // FR-004 — the cells of each column longer than its displayed length, among the cells handed on.
      const displayLength = new Map<string, { limit: number; rows: number; firstIndexes: number[] }>();
      const measure = (column: ValueColumn, op: ScopedWriteOp<unknown>, index: number) => {
        const limit = column.info.seo?.displayLength;
        if (limit === undefined || op.op !== 'set' || typeof op.value !== 'string' || op.value.length <= limit) return;
        const entry = displayLength.get(column.header) ?? { limit, rows: 0, firstIndexes: [] };
        entry.rows += 1;
        if (entry.firstIndexes.length < DISPLAY_LENGTH_FIRST_ROWS) entry.firstIndexes.push(index);
        displayLength.set(column.header, entry);
      };

      // Bounded lists (`PRODUCTS_REPORT_ERRORS_MAX`): every refusal is counted, the first ones listed.
      const errors: BulkImportRowError[] = [];
      const fieldErrors: NonNullable<BulkImportReport['fieldErrors']> = [];
      let errorTotal = 0;
      let fieldErrorTotal = 0;
      const rowError = (error: BulkImportRowError): void => {
        errorTotal += 1;
        if (errors.length < PRODUCTS_REPORT_ERRORS_MAX) errors.push(error);
      };
      const listFieldError = (error: NonNullable<BulkImportReport['fieldErrors']>[number]): void => {
        fieldErrorTotal += 1;
        if (fieldErrors.length < PRODUCTS_REPORT_ERRORS_MAX) fieldErrors.push(error);
      };
      const counts = new Map<string, { null: number; inherit: number }>();
      const unmapped = new Map<string, { locale: string; sourceChannel: string | null; products: number }>();
      const count = (column: string, op: ScopedWriteOp<unknown>) => {
        if (op.op === 'set') return;
        const entry = counts.get(column) ?? { null: 0, inherit: 0 };
        if (op.op === 'empty') entry.null += 1;
        else entry.inherit += 1;
        counts.set(column, entry);
      };
      const skuOf = (record: Readonly<Record<string, string>>): string => {
        const cell = decodeCsvScopedCell(record['sku'] ?? '');
        return cell.kind === 'text' ? cell.text.trim() : '';
      };

      // The products' channel memberships, for the targets the profile names (FR-042).
      const skus = [...new Set(records.map(skuOf).filter((sku) => sku !== ''))];
      const found = skus.length > 0 && localeColumns.length > 0 ? await ports.catalogProducts.findBySkus(skus) : [];
      const idBySku = new Map(found.map((p) => [p.sku, p.id]));
      const members = new Map<string, Set<string>>();
      for (const channelId of new Set(profile.localeMapping.flatMap((e) => e.targets.map((t) => t.channelId)))) {
        if (found.length === 0 || !allChannels.some((c) => c.id === channelId)) continue;
        const described = await ports.catalogAvailability.describeChannelAvailability(
          found.map((p) => p.id),
          channelId,
        );
        members.set(channelId, new Set(described.keys()));
      }

      const rows: Array<{ index: number; row: ProductImportRow }> = [];
      for (const [index, record] of records.entries()) {
        const sku = skuOf(record);
        if (!sku) {
          rowError({ index, reason: 'sku is required' });
          continue;
        }
        const row: ProductImportRow = { sku };
        const cells: ProductImportCell[] = [];
        const explicit = new Set<string>();
        const fieldError = (column: string, code: string) => listFieldError({ index, column, code });
        const take = (
          scope: ScopeRef,
          field: ProductImportCell['field'],
          op: ScopedWriteOp<unknown>,
          column?: string,
        ) => {
          // The Global status is the product row's (catalog's import of today's file).
          if (field === 'status' && scope.level === 'global' && op.op === 'set') {
            row.status = op.value as NonNullable<ProductImportRow['status']>;
            return;
          }
          // The file column rides along, so catalog's per-cell refusals name it (`fieldErrors`).
          cells.push(column === undefined ? { scope, field, op } : { scope, field, op, column });
        };

        for (const column of columns) {
          const raw = record[column.header] ?? '';
          if (column.kind === 'visibility') {
            const cell = decodeCsvScopedCell(raw.trim(), { column: 'value' });
            if (cell.kind === 'no_change') continue;
            if (cell.kind === 'empty') fieldError(column.header, 'not_emptyable');
            else if (cell.kind === 'inherit') fieldError(column.header, 'inherit_at_global');
            else {
              const visibility = productVisibilitySchema.safeParse(cell.text);
              if (visibility.success) row.visibility = visibility.data;
              else fieldError(column.header, 'invalid');
            }
            continue;
          }
          if (column.kind !== 'scoped') continue;
          if (isContentColumn(column.info)) {
            if (raw.trim() !== '') fieldError(column.header, CONTENT_ATTRIBUTE_REFUSAL);
            continue;
          }
          const read = readProductsCell(column.info, raw);
          if (read.kind === 'no_change') continue;
          if (read.kind === 'error') {
            fieldError(column.header, read.code);
            continue;
          }
          count(column.header, read.op);
          const refusal = validateScopedWrite(column.info.spec, read.op, levelOf(column.scope));
          if (refusal !== null) {
            fieldError(column.header, refusal);
            continue;
          }
          explicit.add(cellKey(column.info.field, column.scope));
          measure(column, read.op, index);
          take(column.scope, column.info.field, read.op, column.header);
        }

        // Locale columns, through the profile (`pim-locale-mapping.md` §2).
        const groups = new Map<string, PimSourceValues['perLocale'][number]>();
        for (const column of localeColumns) {
          if (isContentColumn(column.info)) {
            if ((record[column.header] ?? '').trim() !== '') fieldError(column.header, CONTENT_ATTRIBUTE_REFUSAL);
            continue;
          }
          const read = readProductsCell(column.info, record[column.header] ?? '');
          if (read.kind === 'no_change') continue;
          if (read.kind === 'error') {
            fieldError(column.header, read.code);
            continue;
          }
          count(column.header, read.op);
          const toGlobal =
            profile.sourceLanguageForGlobal !== null && sameSourceLocale(profile.sourceLanguageForGlobal, column.locale);
          const refusal = validateScopedWrite(column.info.spec, read.op, toGlobal ? 'G' : 'CL');
          if (refusal !== null) {
            fieldError(column.header, refusal);
            continue;
          }
          measure(column, read.op, index);
          const key = groupKey(column.locale, column.sourceChannel);
          const group = groups.get(key) ?? { locale: column.locale, sourceChannel: column.sourceChannel, values: {} };
          // Always an explicit op: a source value is never inspected for an op shape. An SEO family
          // is not a `FieldPath`; the planner keys by the string and falls back to every level.
          group.values[column.info.field as FieldPath] = read.op;
          groups.set(key, group);
        }

        if (groups.size > 0) {
          const productId = idBySku.get(sku);
          const plan = planLocaleWrites({
            source: { global: {}, perLocale: [...groups.values()] },
            mapping: { sourceLanguageForGlobal: profile.sourceLanguageForGlobal, entries: profile.localeMapping },
            validScopes: {
              channels: allChannels
                .filter((channel) => productId !== undefined && members.get(channel.id)?.has(productId) === true)
                .map((channel) => ({ channelId: channel.id, languages: channel.languages })),
            },
          });
          for (const group of plan.unmapped) {
            const key = groupKey(group.locale, group.sourceChannel);
            const entry = unmapped.get(key) ?? { locale: group.locale, sourceChannel: group.sourceChannel, products: 0 };
            entry.products += 1;
            unmapped.set(key, entry);
          }
          for (const skipped of plan.skipped) {
            const target = skipped.scope.level === 'channel_language' ? skipped.scope : null;
            const header = localeColumns.find((column) =>
              profile.localeMapping.some(
                (entry) =>
                  sameSourceLocale(entry.sourceLocale, column.locale) &&
                  entry.targets.some((t) => t.channelId === target?.channelId && t.languageCode === target?.languageCode),
              ),
            )?.header;
            fieldError(header ?? 'sku', skipped.reason);
          }
          const conflict = plan.writes.find((write) => explicit.has(cellKey(write.field, write.scope)));
          if (conflict !== undefined) {
            rowError({
              index,
              reason: `IMPORT_CELL_CONFLICT: "${conflict.field}" is written by a scope column and by a mapped locale column`,
            });
            continue;
          }
          for (const write of plan.writes) take(write.scope, write.field, write.op);
        }

        if (cells.length > 0) row.cells = cells;
        if (row.cells === undefined && row.status === undefined && row.visibility === undefined) continue;
        rows.push({ index, row });
      }

      for (const u of unmapped.values()) warnings.push({ kind: 'unmapped_locale', ...u });
      for (const [column, entry] of displayLength) warnings.push({ kind: 'seo_display_length', column, ...entry });
      const extras = {
        cellCounts: [...counts.entries()].map(([column, c]) => ({ column, null: c.null, inherit: c.inherit })),
        warnings,
        fieldErrors,
      };
      const dryRun = options?.dryRun === true;
      const callOptions = dryRun || writeSeo ? { ...(dryRun ? { dryRun: true } : {}), ...(writeSeo ? { writeSeo: true } : {}) } : undefined;

      // Calls of at most `PRODUCTS_IMPORT_BATCH_ROWS` rows (spec 216, research R-15). catalog still
      // runs each row in its own transaction (per-product atomicity): a refused row is reported on
      // its own and the other rows of its call are written. A dry run makes the same calls with
      // `dryRun`, so catalog's own refusals are in its report too and nothing is written. Each
      // answer's 0-based index is the row's position in its call; it is mapped back to the file.
      let imported = 0;
      for (let start = 0; start < rows.length; start += PRODUCTS_IMPORT_BATCH_ROWS) {
        const batch = rows.slice(start, start + PRODUCTS_IMPORT_BATCH_ROWS);
        const report = await ports.catalogBulkImport.importProducts(
          batch.map(({ row }) => row),
          callOptions,
        );
        imported += report.imported;
        const fileIndex = (position: number): number => {
          const entry = batch[position];
          if (entry === undefined) throw new Error(`catalog answered row ${position} of a call of ${batch.length} rows.`);
          return entry.index;
        };
        // D-300.93 — a field rule's refusal keeps the owner's code and `details[]` (with the file
        // column), on the dry run as on the import (D-300.95).
        for (const error of report.errors) {
          rowError({
            index: fileIndex(error.index),
            reason: error.reason,
            ...(error.code !== undefined ? { code: error.code } : {}),
            ...(error.details !== undefined ? { details: error.details } : {}),
          });
        }
        for (const error of report.fieldErrors ?? []) listFieldError({ ...error, index: fileIndex(error.index) });
      }
      errors.sort((a, b) => a.index - b.index);
      const truncated =
        errorTotal > errors.length || fieldErrorTotal > fieldErrors.length
          ? { truncated: { errors: errorTotal, fieldErrors: fieldErrorTotal } }
          : {};
      return { imported, errors, ...extras, ...truncated };
    },
  };
}
