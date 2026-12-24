import type {
  BulkImportReport,
  BulkImportWarning,
  CatalogAttributeReadPort,
  CatalogBulkImportPort,
  CatalogCategoryReadPort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  ErrorCode,
  FilterLandingPageCommandPort,
  FilterLandingPageReadPort,
  ImportProfile,
  InventoryStockImportPort,
  InventoryStockReadPort,
  OrderReadPort,
  OrganizationDetailsPort,
  OrganizationRoleReadPort,
  ProductReviewImportPort,
  SeoMetaImportOutcomes,
  SeoMetaOverrideCommandPort,
  SeoMetaOverrideReadPort,
  TranslationLanguage,
  UrlRedirectRuleCommandPort,
  UrlRedirectRuleReadPort,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';

/**
 * What an adapter is allowed to reach (feature 075, D-74).
 *
 * Before the cut every adapter took an `EntityManager` and queried four other
 * modules' entity classes with it — and, in the three importing cases, wrote
 * them inside a transaction this module opened. It reaches the same rows
 * through the owners' published ports now, and the three imports hand their rows
 * to the owner and render what comes back.
 *
 * Each entry is a lazily resolved port, so a call arrives at the owner's
 * presence gate rather than at a handle captured while it was still switched on.
 */
export interface ImportExportPorts {
  readonly catalogProducts: CatalogProductReadPort;
  readonly catalogCategories: CatalogCategoryReadPort;
  readonly catalogBulkImport: CatalogBulkImportPort;
  readonly inventoryStock: InventoryStockReadPort;
  readonly inventoryStockImport: InventoryStockImportPort;
  readonly orders: OrderReadPort;
  readonly customerAccounts: CustomerAccountReadPort;
  readonly organizations: OrganizationDetailsPort;
  /** Feature 174 — the attribute definitions a products header names (their value type and scope set). */
  readonly catalogAttributes: CatalogAttributeReadPort;
  /** Feature 174 (FR-042) — which channels each imported product belongs to, for the profile's targets. */
  readonly catalogAvailability: CatalogProductAvailabilityPort;
  /** Feature 174 — the channel codes and languages a products header names (a kernel registration). */
  readonly salesChannels: SalesChannelResolutionPort;
  /** The role each account holds, named on the customers sheet (`specs/170-organization-roles/`). */
  readonly organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  /** Spec 213 — the URL redirects export, paged in the owner's order. */
  readonly urlRedirectRules: UrlRedirectRuleReadPort;
  /** Spec 213 — the URL redirects import: one `url_redirect.import` Command per apply. */
  readonly urlRedirectRuleCommands: UrlRedirectRuleCommandPort;
  /** Spec 215 — the product reviews file, exported and imported by its owner. */
  readonly productReviews: ProductReviewImportPort;
  /** Spec 218 — the filter landing pages file, exported and imported by its owner. */
  readonly filterLandingPages: FilterLandingPageReadPort;
  readonly filterLandingPageCommands: FilterLandingPageCommandPort;
  /** Spec 216 — the SEO metadata sheet's export. */
  readonly seoMetaOverrides: Pick<SeoMetaOverrideReadPort, 'exportSheetRows'>;
  /** Spec 216 — the SEO metadata sheet's import: one `seo_meta_override.import` Command per apply. */
  readonly seoMetaOverrideCommands: SeoMetaOverrideCommandPort;
}

/**
 * A file refused as a whole before any row reaches its owner — a header outside the file's grammar,
 * an unknown channel or language, a column named twice. The service answers it `400
 * VALIDATION_FAILED` with one `header` issue per entry; no row is imported.
 */
/**
 * Spec 216 (coordinator ruling on T032) — what a screen needs to word a file issue itself: a machine
 * `code` and the `column` it is about. The centre's `400 VALIDATION_FAILED` carries them beside
 * `path` and `issue`; the message and `issue` stay English, as for every header issue.
 */
export interface ImportFileIssueDetail {
  readonly code: string;
  readonly column?: string;
  /** `too_many_rows` — how many rows the file has, and how many it may have. */
  readonly rows?: number;
  readonly max?: number;
}

/** The issue of a file with more rows than its format takes (issue #3130). */
export function tooManyRows(rows: number, max: number): { path: string; issue: string } & ImportFileIssueDetail {
  return { path: 'rows', issue: `the file has ${rows} rows`, code: 'too_many_rows', rows, max };
}

export class ImportFileError extends Error {
  constructor(
    entity: string,
    readonly fileErrors: readonly string[],
    /** Parallel to {@link fileErrors}: an entry's code and column, `undefined` where it has none. */
    readonly issueDetails: ReadonlyArray<ImportFileIssueDetail | undefined> = [],
  ) {
    super(`The ${entity} file is not valid: ${fileErrors.slice(0, 5).join('; ')}`);
    this.name = 'ImportFileError';
  }
}

/**
 * Spec 216 (`contracts/ports.md` §5) — a warning an adapter answers: the owner's
 * ({@link BulkImportWarning}), one of the products file's own two, which no owner port answers, or the
 * SEO metadata sheet's.
 * Positions are 0-based over the records (`firstIndexes`); the service turns them into spreadsheet
 * rows, in one place.
 */
export type AdapterImportWarning =
  | BulkImportWarning
  | { kind: 'seo_columns_ignored'; columns: string[]; cells: number; profileSetting: 'allowSeoColumns' }
  | { kind: 'seo_display_length'; column: string; limit: number; rows: number; firstIndexes: number[] }
  | { kind: 'language_not_offered'; language: string; rows: number }
  | { kind: 'key_differs'; index: number };

/**
 * What an adapter's import answers: the owner's report, plus — when the report would list more
 * refusals than it may — how many there were (`truncated`; products only, C2/C3 security review).
 * Its warnings may be the adapter's own (spec 216), which is why they are not the owner's type.
 */
export interface AdapterImportReport extends Omit<BulkImportReport, 'warnings'> {
  warnings?: AdapterImportWarning[];
  truncated?: { errors: number; fieldErrors: number };
  /**
   * Spec 213 — an entity whose refused rows do not stop the run (URL redirects) answers what
   * happened to each row instead of `errors`: the counts, the rows worth listing, and the applied
   * run's id, for its undo.
   */
  summary?: { created: number; updated: number; unchanged: number; deleted: number; skipped: number; refused: number };
  rows?: AdapterReportRow[];
  /** Listed rows the owner left out after its cap. */
  rowsTruncated?: number;
  /** `null` — the SEO sheet: a dry run, or a file that changed nothing. */
  importId?: string | null;
  /** Spec 216 — what became of every row of the SEO metadata sheet; a refused row does not stop the run. */
  outcomes?: SeoMetaImportOutcomes;
}

/** One listed row of {@link AdapterImportReport.rows}; `index` is 0-based over the records, as `errors`' is. */
export interface AdapterReportRow {
  index: number;
  outcome: 'created' | 'updated' | 'unchanged' | 'deleted' | 'refused' | 'skipped_read_only';
  code?: string;
  details?: Readonly<Record<string, unknown>>;
  /** The owner's sentence for `code`, in the request's language; `code` stays beside it. */
  message?: string;
  warnings?: string[];
  /** Spec 213 (T081a) — each warning's code and the owner's sentence for it, in the request's language. */
  warningMessages?: Array<{ code: string; message: string }>;
}

export interface ImportRowsOptions {
  /** The run's import profile, snapshotted at run start (products only). */
  readonly profile?: ImportProfile;
  /** Parse, plan and validate; write nothing (`import-profiles-and-csv.md` §2). */
  readonly dryRun?: boolean;
  /** The header row as the file spells it, duplicates included. */
  readonly header?: readonly string[];
  /** Spec 213 — point a chain's head at its final target instead of refusing it (URL redirects). */
  readonly flattenChains?: boolean;
  /** Spec 213 — the uploaded file's name, recorded with an applied import (URL redirects). */
  readonly fileName?: string;
  /**
   * Spec 213 (T081a) — the language the request is answered in, as the error envelope resolves it;
   * the URL redirects owner words its report's sentences in it.
   */
  readonly language?: TranslationLanguage;
}

export interface ImportExportAdapter {
  /** Stable URL slug, e.g. `products`, `categories`. */
  name: string;
  /**
   * The modules whose rows this entity is. An entity is offered only while
   * **every** one of them is effectively present (Principle XVII rule 5): an
   * operator who switches `inventory` off must not be shown a Stock import, and
   * a POST naming it gets the same 404 an unknown slug gets.
   *
   * Two owners is not a special case — the customers export names an account's
   * organisation, so it needs both modules to answer.
   */
  owners: readonly string[];
  /**
   * The code a caller must hold to export this entity: the one the owning
   * module's own list route enforces over the same rows. The centre is not a
   * second door to them, so a role that cannot open the customers list cannot
   * download the customers sheet either.
   */
  exportPermission: string;
  /**
   * The code a caller must hold to import this entity — the owner's write
   * code. Present exactly when {@link importRows} is.
   */
  importPermission?: string;
  /** Header columns emitted on export. */
  exportHeader: readonly string[];
  /** The entity table as CSV-ready rows, read through the owners' ports. */
  exportRows(): Promise<string[][]>;
  /**
   * The whole table, header included, for an entity whose columns depend on the
   * data — the products file's `status@<channel>` columns (feature 163, FR-092).
   * When present the export uses it instead of {@link exportHeader} and
   * {@link exportRows}; `exportHeader` stays the fixed part the screen lists.
   *
   * `query` is the export request's query string, for an entity that takes filters (URL
   * redirects: the rule list's); `omittedNotVisible` counts rows left out because the caller may
   * not see what they point at (spec 213, review 11).
   */
  exportTable?(
    query?: Readonly<Record<string, unknown>>,
  ): Promise<{
    header: string[];
    rows: string[][];
    omittedNotVisible?: number;
    /**
     * Spec 216 (coordinator ruling 2026-12-23) — this file starts with a UTF-8 byte order mark: the
     * products export asks for one only when SEO columns were asked for, so a caller that asks for
     * nothing new gets today's bytes.
     */
    byteOrderMark?: true;
  }>;
  /**
   * The adapter writes its cells with a spreadsheet guard of its own grammar, which its import
   * undoes — the products file's text columns (FR-118). The export then only quotes them;
   * every other adapter's cells take the shared `csvCell` guard.
   */
  guardsOwnCells?: true;
  /**
   * Spec 216 (research R-10) — every export file of this adapter starts with a UTF-8 byte order
   * mark, so a spreadsheet opens it as UTF-8 (`parseCsv` strips one on import). For an entity with
   * no existing callers (the SEO sheet); the products export asks per file (`exportTable`'s
   * `byteOrderMark`).
   */
  exportByteOrderMark?: true;
  /**
   * Feature 174 (FR-048) — an import of this entity needs an import profile
   * (`422 IMPORT_PROFILE_REQUIRED` without one).
   */
  requiresProfile?: boolean;
  /**
   * Spec 202 (FR-085) — the entity is a whole-catalogue product read or write (products; stock,
   * keyed by product SKU): refused `403` to an administrator whose product visibility is narrowed
   * (a restricted or no-category role).
   */
  refusedToNarrowedProductScopes?: boolean;
  /** Header columns the import expects. Undefined when import is unsupported. */
  importHeader?: readonly string[];
  /**
   * Spec 216 — the adapter checks the whole header itself, {@link importHeader}'s columns included, and
   * refuses it with one issue per column (`ImportFileError`); `importHeader` stays what the screen lists.
   */
  checksOwnHeader?: true;
  /**
   * Feature 214 — other spellings a required column of {@link importHeader} may take: a header
   * carrying one of them satisfies the requirement (the categories file's `urlKey` for `slug`). The
   * adapter refuses a file carrying a column and its alias together.
   */
  importHeaderAliases?: Readonly<Record<string, readonly string[]>>;
  /**
   * Header columns the import **refuses**, with the refusal: a column that
   * once carried data the owner no longer accepts from a file (feature 160 —
   * a product's price, which is set in price books). Ignoring it would apply
   * the rest of the row and drop the value without a word.
   */
  refusedHeader?: ReadonlyArray<{ readonly column: string; readonly code: ErrorCode; readonly message: string; /** The issue's own code, for a screen to word it by. */ readonly issueCode?: string }>;
  /**
   * Map the parsed CSV records onto the owner's import port and return its
   * report.
   *
   * The index in the report is 0-based over `records`; turning it into the row
   * number a spreadsheet displays is the service's job, in one place, because
   * the owner has no idea a row came from a file at all.
   *
   * Column-level validation ("invalid is_active: xyz") is raised here, where the
   * CSV vocabulary lives; row-level validation against the stored data
   * ("unknown parent_slug: x") is raised by the owner, where the answer lives.
   * A local failure short-circuits the run before any port is called, which is what
   * keeps all-or-nothing true across the two halves.
   */
  importRows?(records: ReadonlyArray<Record<string, string>>, options?: ImportRowsOptions): Promise<AdapterImportReport>;
}
