import type { BulkImportWarning, ImportExportReportWarning } from '@endora-commerce/contracts';
import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import { warningRowNumber } from './warning-row-number.js';

/**
 * How the import screen reads an import report, for every entity (`specs/214-category-url-keys/`).
 *
 * Row numbers: the server hands `errors` and `fieldErrors` over with a `rowNumber` counted the way
 * a spreadsheet shows it — 1-based, the header being row 1, so the first data row is 2 — and hands
 * `warnings` over as the owner wrote them, with a **0-based** `index` over the data rows
 * (`BulkImportWarning.index`). `warningRowNumber` (`warning-row-number.ts`) is the one place that converts it, so one
 * row carries one number in every list the screen shows.
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;

export { warningRowNumber };

/**
 * A warning of either report: the owner port's ({@link BulkImportWarning}, which the one-step import
 * and the products import answer) or the centre's own (`importExportReportWarningSchema`, which the
 * SEO metadata sheet answers).
 */
export type ReportWarning = BulkImportWarning | ImportExportReportWarning;

/** The fields a warning's sentence reads, every one optional: any {@link ReportWarning} is one. */
type WarningFields = Omit<BulkImportWarning, 'kind'> & { readonly kind: string };

/**
 * One run warning's sentence. `BulkImportWarningKind` is `@extensible` (D-302): a kind without a
 * sentence here names the row and column it carries, otherwise it is a generic warning, and a
 * field the screen does not know is ignored. Every field is optional, so a known kind missing one
 * of the fields its sentence needs falls back the same way.
 */
export function warningLabel(
  input: ReportWarning,
  t: Translate,
  /**
   * Spec 216 (FR-040) — whether `seo` is present. Absent counts as present. While it is off the
   * profile dialog hides *Allow SEO metadata columns*, so `seo_columns_ignored` says why the columns
   * were ignored instead of sending the operator to a setting they cannot see.
   */
  options: {
    seoPresent?: boolean;
    /** Spec 216 — a count's sentence in the language's plural forms (`tPlural` of this namespace). */
    plural?: (key: string, count: number, params?: Record<string, string | number>) => string;
  } = {},
): string {
  const warning: WarningFields = input;
  const row = warningRowNumber(warning);
  const column = typeof warning.column === 'string' ? warning.column : undefined;
  if (warning.kind === 'unmapped_locale' && typeof warning.locale === 'string') {
    return t('products.warning.unmappedLocale', {
      locale: warning.locale,
      sourceChannel: warning.sourceChannel ?? t('importProfiles.mapping.anySourceChannel'),
      products: warning.products ?? 0,
    });
  }
  if (
    warning.kind === 'url_key_shadows_redirect' &&
    row !== undefined &&
    column !== undefined &&
    typeof warning.key === 'string' &&
    Array.isArray(warning.ruleIds)
  ) {
    return t('report.warning.urlKeyShadowsRedirect', { row, column, key: warning.key, rules: warning.ruleIds.length });
  }
  if (warning.kind === 'stock_counted_per_variant' && typeof warning.sku === 'string') {
    return t('report.warning.stockCountedPerVariant', { sku: warning.sku });
  }
  // Spec 216 — the products file's own SEO warnings, which no owner port answers (their fields are
  // the centre report's, `importExportImportReportSchema`).
  const fields = warning as unknown as Record<string, unknown>;
  const numbers = (value: unknown): number[] | undefined =>
    Array.isArray(value) && value.every((entry) => typeof entry === 'number') ? (value as number[]) : undefined;
  if (String(warning.kind) === 'seo_columns_ignored' && Array.isArray(fields['columns']) && typeof fields['cells'] === 'number') {
    const key = options.seoPresent === false ? 'report.warning.seoColumnsIgnoredSeoOff' : 'report.warning.seoColumnsIgnored';
    return t(key, { columns: (fields['columns'] as unknown[]).map(String).join(', '), cells: fields['cells'] });
  }
  const firstRows = numbers(fields['firstRows']);
  if (
    String(warning.kind) === 'seo_display_length' &&
    column !== undefined &&
    typeof fields['limit'] === 'number' &&
    typeof fields['rows'] === 'number' &&
    firstRows !== undefined
  ) {
    return t('report.warning.seoDisplayLength', { column, limit: fields['limit'], rows: fields['rows'], firstRows: firstRows.join(', ') });
  }
  // Spec 216 — the SEO metadata sheet's warnings (`contracts/seo-meta-sheet.md` §6). `key_differs`
  // names its row as `rowNumber`, the CSV record with the header as row 1 (coordinator, round 2).
  if (String(warning.kind) === 'language_not_offered' && typeof fields['language'] === 'string' && typeof fields['rows'] === 'number') {
    const params = { language: fields['language'], rows: fields['rows'] };
    return options.plural
      ? options.plural('report.warning.languageNotOffered', fields['rows'], params)
      : t('report.warning.languageNotOffered.other', { ...params, count: fields['rows'] });
  }
  if (String(warning.kind) === 'key_differs' && typeof fields['rowNumber'] === 'number') {
    return t('report.warning.keyDiffers', { row: fields['rowNumber'] });
  }
  const kind = String(warning.kind);
  if (row !== undefined && column !== undefined) return t('report.warning.genericAt', { row, column, kind });
  if (row !== undefined) return t('report.warning.genericRow', { row, kind });
  if (column !== undefined) return t('report.warning.genericColumn', { column, kind });
  return t('report.warning.generic', { kind });
}

/**
 * Every field-error code an import can return, each with an operator-facing label: the products
 * file's grammar refusals, the locale mapping's skips and catalog's write refusals (feature 174),
 * and the categories file's URL key refusals (feature 214). A code outside the list is shown as
 * it came.
 */
export const fieldErrorLabels = defineEnumLabels({
  invalid: 'fieldError.invalid',
  inherit_at_global: 'fieldError.inherit_at_global',
  not_a_member: 'fieldError.not_a_member',
  not_emptyable: 'fieldError.not_emptyable',
  required_empty: 'fieldError.required_empty',
  too_long: 'fieldError.too_long',
  // Spec 216 — an Open Graph image URL that is neither an http(s) address nor a site path.
  unsafe_url: 'fieldError.unsafe_url',
  language_not_offered: 'fieldError.language_not_offered',
  not_supported: 'fieldError.not_supported',
  subject_not_found: 'fieldError.subject_not_found',
  FIELD_NOT_AT_SCOPE: 'fieldError.FIELD_NOT_AT_SCOPE',
  SCOPE_INVALID: 'fieldError.SCOPE_INVALID',
  URL_KEY_TAKEN: 'fieldError.URL_KEY_TAKEN',
  // Feature 172 (FR-041) — a cell under a Page Builder content attribute's column.
  content_attribute: 'fieldError.content_attribute',
  // Feature 214 — a category URL key that was not written; the rest of its row applied.
  CATEGORY_URL_KEY_TAKEN: 'fieldError.CATEGORY_URL_KEY_TAKEN',
  CATEGORY_SLUG_TAKEN: 'fieldError.CATEGORY_SLUG_TAKEN',
  limit_reached: 'fieldError.limit_reached',
  // Feature 220 (`contracts/import-export-columns.md`) — the robots and canonical cells.
  invalid_robots: 'fieldError.invalid_robots',
  canonical_malformed: 'fieldError.canonical_malformed',
  canonical_unsafe_path: 'fieldError.canonical_unsafe_path',
  canonical_has_query: 'fieldError.canonical_has_query',
  canonical_protected_path: 'fieldError.canonical_protected_path',
  canonical_too_long: 'fieldError.canonical_too_long',
  canonical_target_self: 'fieldError.canonical_target_self',
  canonical_target_missing: 'fieldError.canonical_target_missing',
});

/**
 * Spec 216 — the codes of a refused row that carry their own sentence: the SEO metadata sheet's
 * (`contracts/seo-meta-sheet.md` §2, §4, §5) and the stock file's (issue #3792). A row whose code is
 * not here is shown by its reason, as it came.
 */
export const rowErrorCodeLabels = defineEnumLabels({
  not_found: 'rowError.code.not_found',
  ambiguous_key: 'rowError.code.ambiguous_key',
  invalid_entity_type: 'rowError.code.invalid_entity_type',
  product_in_products_file: 'rowError.code.product_in_products_file',
  invalid_language: 'rowError.code.invalid_language',
  missing_identity: 'rowError.code.missing_identity',
  ambiguous_language: 'rowError.code.ambiguous_language',
  DUPLICATE_IN_FILE: 'rowError.code.DUPLICATE_IN_FILE',
  // Issue #3792 — the stock file: its warehouse column, a repeated row, the product's own quantity.
  unknown_warehouse: 'rowError.code.unknown_warehouse',
  inactive_warehouse: 'rowError.code.inactive_warehouse',
  repeated_stock_row: 'rowError.code.repeated_stock_row',
  repeated_stock_row_no_warehouse: 'rowError.code.repeated_stock_row_no_warehouse',
  stock_kept_per_variant: 'rowError.code.stock_kept_per_variant',
});

/** A refused row's sentence: its code's label when it has one, else the reason as it came. */
export function rowErrorReason(error: { reason: string; code?: string | undefined }, t: Translate): string {
  return rowErrorCodeLabels.has(error.code) ? rowErrorCodeLabels.label(t, error.code) : error.reason;
}

/** What a one-step import's report comes to, for the sentence beside its trigger. */
export type ImportOutcome = 'imported' | 'partial' | 'rowsRefused' | 'empty' | 'rolledBack';

export interface ImportReportCounts {
  imported: number;
  errors: readonly unknown[];
  fieldErrors?: readonly unknown[];
  warnings?: readonly unknown[];
}

/**
 * A refused row rolls the whole file back (`BulkImportReport`: `imported` is 0 whenever `errors`
 * is not empty), except in the stock file, which stores its other rows; a refused cell does not — the rest of its row applied, so the import went through
 * in part. A file that refused nothing and imported nothing held no data row. Warnings refuse
 * nothing, so they do not change the outcome.
 */
export function importOutcome(report: ImportReportCounts): ImportOutcome {
  if (report.errors.length > 0) return report.imported > 0 ? 'rowsRefused' : 'rolledBack';
  if ((report.fieldErrors?.length ?? 0) > 0) return 'partial';
  if (report.imported === 0) return 'empty';
  return 'imported';
}
