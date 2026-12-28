import { z } from 'zod';
import { uuidSchema } from './common.js';
import { paginationSchema } from './pagination.js';
import type { AggregateCommandOptions } from './aggregate-ports.js';
import { LANDING_FILTER_ATTRIBUTES_MAX, LANDING_FILTER_VALUES_MAX, LANDING_SLUG_MAX_LENGTH } from './filter-landing-page-signature.js';
import type { TranslationLanguage } from './platform-language.js';

/**
 * Filter landing pages — `specs/218-filter-landing-pages/` (issue #2668): the admin API
 * (`contracts/admin-api.md` §1 – §2), the storefront reads (`contracts/storefront-api.md` §2 – §3),
 * the change event (`contracts/sources-and-events.md` §1) and the module's error codes.
 *
 * The pure signature helpers live in `filter-landing-page-signature.ts`, a file that imports
 * nothing, so the storefront can name them by the Zod-free subpath
 * `@endora-commerce/contracts/filter-landing-page-signature`; they are re-exported here so every
 * other consumer names one file.
 */

export * from './filter-landing-page-signature.js';

/** At most this many landing pages per sales channel (FR-005). */
export const FILTER_LANDING_PAGES_PER_CHANNEL_MAX = 20_000;

/**
 * At most this many versions in one save. A sales channel sets no limit of its own on its languages;
 * this holds every language the platform's catalogue ships (ISO 639-1, fewer than 190).
 */
export const FILTER_LANDING_PAGE_LANGUAGES_MAX = 200;

/** A landing page's code: its business key per channel and the import file's (`data-model.md` §1). */
export const FILTER_LANDING_PAGE_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The module's error codes (`contracts/storefront-api.md` §6); each has a sentence in its bundles. */
export const FILTER_LANDING_PAGE_ERROR_CODES = [
  'FILTER_LANDING_PAGE_NOT_FOUND',
  'FILTER_LANDING_PAGE_DUPLICATE_FILTERS',
  'FILTER_LANDING_PAGE_SLUG_TAKEN',
  'FILTER_LANDING_PAGE_CODE_TAKEN',
  'FILTER_LANDING_PAGE_SLUG_INVALID',
  'FILTER_LANDING_PAGE_FILTER_INVALID',
  'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED',
  'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN',
  'FILTER_LANDING_PAGE_LIMIT_REACHED',
  'FILTER_LANDING_PAGE_VERSION_CONFLICT',
  'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED',
] as const;
export type FilterLandingPageErrorCode = (typeof FILTER_LANDING_PAGE_ERROR_CODES)[number];

// ---------------------------------------------------------------------------
// Filters (research R-3, ruling OQ-4)
// ---------------------------------------------------------------------------

export const landingFilterSchema = z.object({
  attributeKey: z.string().min(1).max(128),
  values: z.array(z.string().min(1).max(255)).min(1).max(LANDING_FILTER_VALUES_MAX),
});
export type LandingFilterInput = z.infer<typeof landingFilterSchema>;

/** 1 – 8 values over 1 – 4 attributes (FR-002). */
export const landingFiltersSchema = z
  .array(landingFilterSchema)
  .min(1)
  .max(LANDING_FILTER_ATTRIBUTES_MAX)
  .refine((filters) => filters.reduce((count, filter) => count + filter.values.length, 0) <= LANDING_FILTER_VALUES_MAX, {
    message: `At most ${LANDING_FILTER_VALUES_MAX} values.`,
  });

// ---------------------------------------------------------------------------
// Admin API (`contracts/admin-api.md` §1 – §2)
// ---------------------------------------------------------------------------

/** A Page Builder document: opaque beyond being a JSON object, as category content is. */
const landingDocumentSchema = z.record(z.string(), z.unknown());

/** One version of a landing page — one language of it (FR-004, ruling OQ-6). */
export const filterLandingPageLanguageInputSchema = z.object({
  languageCode: z.string().min(2).max(16),
  /** Normalised (NFC, lower case) and checked against the grammar server-side. */
  slug: z.string().min(1).max(LANDING_SLUG_MAX_LENGTH),
  title: z.string().min(1).max(160),
  metaDescription: z.string().max(400).nullable().default(null),
  heading: z.string().min(1).max(255),
  /** Page Builder document, size-checked like category content. */
  introContent: landingDocumentSchema.nullable().default(null),
  footerContent: landingDocumentSchema.nullable().default(null),
});
export type FilterLandingPageLanguageInput = z.infer<typeof filterLandingPageLanguageInputSchema>;

/** One version per language: two versions of one language, in any case, are refused. */
const languagesSchema = z
  .array(filterLandingPageLanguageInputSchema)
  .min(1)
  .max(FILTER_LANDING_PAGE_LANGUAGES_MAX)
  .refine((languages) => new Set(languages.map((language) => language.languageCode.toLowerCase())).size === languages.length, {
    message: 'One version per language.',
  });

export const createFilterLandingPageRequestSchema = z.object({
  salesChannelId: uuidSchema,
  categoryId: uuidSchema,
  code: z.string().regex(FILTER_LANDING_PAGE_CODE_PATTERN),
  filters: landingFiltersSchema,
  isActive: z.boolean().default(true),
  position: z.number().int().min(0).max(100_000).default(0),
  languages: languagesSchema,
  /** The redirect-rule ids the operator saw and accepted (the confirmation of FR-031). */
  acceptedRedirectWarnings: z.array(uuidSchema).default([]),
});
export type CreateFilterLandingPageRequest = z.infer<typeof createFilterLandingPageRequestSchema>;

/**
 * The channel and the category are fixed once created (FR-001). `languages` is the complete set:
 * a language absent from it is deleted with this save.
 */
export const updateFilterLandingPageRequestSchema = createFilterLandingPageRequestSchema
  .omit({ salesChannelId: true, categoryId: true })
  .extend({ expectedVersion: z.number().int().min(1) });
export type UpdateFilterLandingPageRequest = z.infer<typeof updateFilterLandingPageRequestSchema>;

/** A page's derived admin state (`data-model.md` §3). */
export const filterLandingPageStateSchema = z.enum([
  'ok',
  'inactive',
  'needs_attention',
  'category_unavailable',
  'channel_unavailable',
]);
export type FilterLandingPageState = z.infer<typeof filterLandingPageStateSchema>;

/** A version as the admin reads it: its address when servable, and its last content change. */
export const adminFilterLandingPageLanguageSchema = filterLandingPageLanguageInputSchema.extend({
  /** The storefront path at that language, `null` when not servable there. */
  path: z.string().nullable(),
  servable: z.boolean(),
  contentChangedAt: z.iso.datetime(),
});
export type AdminFilterLandingPageLanguage = z.infer<typeof adminFilterLandingPageLanguageSchema>;

export const adminFilterLandingPageSchema = z.object({
  id: uuidSchema,
  salesChannelId: uuidSchema,
  categoryId: uuidSchema,
  code: z.string(),
  filters: z.array(landingFilterSchema),
  signature: z.string(),
  isActive: z.boolean(),
  position: z.number().int(),
  version: z.number().int(),
  state: filterLandingPageStateSchema,
  /** Why the page is not `ok`: `attribute_not_filterable`, `attribute_missing`, `value_missing`, `deleted`, `inactive`, `unreachable` (a parent category is off or deleted), `not_assigned` (the channel's category assignments hide it), … */
  stateReasons: z.array(z.string()),
  languages: z.array(adminFilterLandingPageLanguageSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AdminFilterLandingPage = z.infer<typeof adminFilterLandingPageSchema>;

/** A list row: the page without its Page Builder documents. */
export const adminFilterLandingPageListItemSchema = adminFilterLandingPageSchema.extend({
  languages: z.array(adminFilterLandingPageLanguageSchema.omit({ introContent: true, footerContent: true })),
});
export type AdminFilterLandingPageListItem = z.infer<typeof adminFilterLandingPageListItemSchema>;

const queryBooleanSchema = z.preprocess((value) => (value === 'true' ? true : value === 'false' ? false : value), z.boolean());

/** `GET /api/v1/admin/filter-landing-pages`. */
export const adminFilterLandingPageListQuerySchema = z.object({
  salesChannelId: uuidSchema.optional(),
  categoryId: uuidSchema.optional(),
  state: filterLandingPageStateSchema.optional(),
  isActive: queryBooleanSchema.optional(),
  /** A language of the channel the page has no version in. */
  languageMissing: z.string().min(2).max(16).optional(),
  /** Matched against the code, a heading and a slug. */
  q: z.string().min(1).max(160).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminFilterLandingPageListQuery = z.infer<typeof adminFilterLandingPageListQuerySchema>;

export const adminFilterLandingPageListResponseSchema = z.object({
  data: z.array(adminFilterLandingPageListItemSchema),
  pagination: paginationSchema,
});
export type AdminFilterLandingPageListResponse = z.infer<typeof adminFilterLandingPageListResponseSchema>;

export const adminFilterLandingPageResponseSchema = z.object({ data: adminFilterLandingPageSchema });
export type AdminFilterLandingPageResponse = z.infer<typeof adminFilterLandingPageResponseSchema>;

/** `POST …/validate`: the create shape, plus the id of the page being edited. Writes nothing. */
export const filterLandingPageValidateRequestSchema = createFilterLandingPageRequestSchema.extend({
  id: uuidSchema.optional(),
});
export type FilterLandingPageValidateRequest = z.infer<typeof filterLandingPageValidateRequestSchema>;

/** A refusal the save would answer, with the field it concerns and the holder it names. */
export const filterLandingPageRefusalSchema = z.object({
  code: z.string(),
  field: z.string(),
  details: z.record(z.string(), z.unknown()),
});
export type FilterLandingPageRefusal = z.infer<typeof filterLandingPageRefusalSchema>;

/** Warnings never refuse a save (FR-031, FR-041). */
export const filterLandingPageWarningSchema = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('LANDING_ADDRESS_SHADOWS_REDIRECT'),
    languageCode: z.string(),
    ruleId: uuidSchema,
    applies: z.string(),
  }),
  z.object({ code: z.literal('LANDING_NO_MATCHING_PRODUCTS'), languageCode: z.string() }),
  z.object({ code: z.literal('LANDING_DUPLICATES_CATEGORY'), languageCode: z.string() }),
]);
export type FilterLandingPageWarning = z.infer<typeof filterLandingPageWarningSchema>;

/**
 * `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` details (FR-031, research R-10): each
 * address the save would give the page where a URL redirects rule starts — `path` as the storefront
 * shows it, under the language's prefix — with the rule and when it applies. The save goes through
 * once every `ruleId` is in `acceptedRedirectWarnings`.
 */
export const filterLandingPageRedirectConfirmationDetailsSchema = z.object({
  shadows: z.array(
    z.object({
      languageCode: z.string(),
      path: z.string(),
      ruleId: uuidSchema,
      applies: z.enum(['always', 'if_not_found']),
    }),
  ),
});
export type FilterLandingPageRedirectConfirmationDetails = z.infer<typeof filterLandingPageRedirectConfirmationDetailsSchema>;

/** The matching-product count of one language, beside the bare category's — always approximate (research R-11). */
export const filterLandingPageMatchingProductsSchema = z.object({
  languageCode: z.string(),
  count: z.number().int().min(0),
  categoryCount: z.number().int().min(0),
  approximate: z.literal(true),
});
export type FilterLandingPageMatchingProducts = z.infer<typeof filterLandingPageMatchingProductsSchema>;

export const filterLandingPageValidateResponseSchema = z.object({
  data: z.object({
    paths: z.array(z.object({ languageCode: z.string(), path: z.string() })),
    refusals: z.array(filterLandingPageRefusalSchema),
    warnings: z.array(filterLandingPageWarningSchema),
    /** `null` when the category is unavailable. */
    matchingProducts: z.array(filterLandingPageMatchingProductsSchema).nullable(),
  }),
});
export type FilterLandingPageValidateResponse = z.infer<typeof filterLandingPageValidateResponseSchema>;

/** The value-based attribute types a landing page may filter on (research R-3). */
export const landingAttributeValueTypeSchema = z.enum(['select', 'multiselect', 'enum', 'boolean']);
export type LandingAttributeValueType = z.infer<typeof landingAttributeValueTypeSchema>;

export const filterableLandingAttributesQuerySchema = z.object({ language: z.string().min(2).max(16).optional() });

/** `GET …/filterable-attributes`: labels in the requested language. */
export const filterableLandingAttributesResponseSchema = z.object({
  data: z.array(
    z.object({
      attributeKey: z.string(),
      label: z.string(),
      valueType: landingAttributeValueTypeSchema,
      options: z.array(z.object({ value: z.string(), label: z.string() })),
    }),
  ),
});
export type FilterableLandingAttributesResponse = z.infer<typeof filterableLandingAttributesResponseSchema>;

/**
 * `GET …/sales-channels`: every channel, ordered by code, with what the landing page screens need and
 * nothing of its configuration. `storefrontOrigin` is the origin of its configured storefront address,
 * `null` where none is configured.
 */
export const filterLandingPageChannelsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: uuidSchema,
      code: z.string(),
      name: z.record(z.string(), z.string()),
      languages: z.array(z.string()),
      defaultLanguage: z.string(),
      storefrontOrigin: z.string().nullable(),
    }),
  ),
});
export type FilterLandingPageChannelsResponse = z.infer<typeof filterLandingPageChannelsResponseSchema>;

/** `GET …/categories`: the whole tree, flat, in the catalogue's order; deleted categories are left out. */
export const filterLandingPageCategoriesResponseSchema = z.object({
  data: z.array(
    z.object({
      id: uuidSchema,
      parentCategoryId: uuidSchema.nullable(),
      name: z.record(z.string(), z.string()),
      slug: z.string(),
    }),
  ),
});
export type FilterLandingPageCategoriesResponse = z.infer<typeof filterLandingPageCategoriesResponseSchema>;

// ---------------------------------------------------------------------------
// Storefront reads (`contracts/storefront-api.md` §2 – §3)
// ---------------------------------------------------------------------------

/** One category's servable landing pages in a language, ordered by position, then heading. */
export const storefrontCategoryLandingIndexSchema = z.object({
  categoryId: uuidSchema,
  languageCode: z.string(),
  landingPages: z.array(
    z.object({
      id: uuidSchema,
      signature: z.string(),
      /** Path under the language prefix, on the category's effective key. */
      path: z.string(),
      heading: z.string(),
      position: z.number().int(),
      /**
       * Whether the module's record says the page lists a product: a list of links leaves out `false`
       * (FR-016). Absent ⇒ not known, treated as `true`. A request's filters match the page either way.
       */
      hasProducts: z.boolean().optional(),
    }),
  ),
});
export type StorefrontCategoryLandingIndex = z.infer<typeof storefrontCategoryLandingIndexSchema>;

export const storefrontLandingPathsSchema = z.object({
  /** The version's path at L, never a query part (FR-018). */
  canonical: z.string(),
  /** Every servable language. */
  alternates: z.array(z.object({ languageCode: z.string(), path: z.string() })),
  /** The default language's logical path, if servable. */
  xDefault: z.string().nullable(),
});
export type StorefrontLandingPaths = z.infer<typeof storefrontLandingPathsSchema>;

export const storefrontLandingResolutionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('landing'),
    id: uuidSchema,
    categoryId: uuidSchema,
    languageCode: z.string(),
    filters: z.array(z.object({ attributeKey: z.string(), values: z.array(z.string()) })),
    title: z.string(),
    metaDescription: z.string().nullable(),
    heading: z.string(),
    /** Page Builder document. */
    introContent: landingDocumentSchema.nullable(),
    footerContent: landingDocumentSchema.nullable(),
    paths: storefrontLandingPathsSchema,
  }),
  z.object({ kind: z.literal('redirect'), path: z.string(), permanent: z.boolean() }),
]);
export type StorefrontLandingResolution = z.infer<typeof storefrontLandingResolutionSchema>;

// ---------------------------------------------------------------------------
// The change event (`contracts/sources-and-events.md` §1)
// ---------------------------------------------------------------------------

/**
 * Emitted after commit by every landing Command (`cause: 'write'`) and by the module's own
 * category subscribers (`cause: 'category'`), with at most 1 000 ids per event. Internal: not
 * offered to webhooks.
 */
export const FILTER_LANDING_PAGES_CHANGED_EVENT = 'filter_landing_pages.changed.v1';

export const filterLandingPagesChangedEventSchema = z.object({
  eventId: uuidSchema,
  occurredAt: z.iso.datetime(),
  landingPageIds: z.array(uuidSchema),
  salesChannelIds: z.array(uuidSchema),
  categoryIds: z.array(uuidSchema),
  cause: z.enum(['write', 'category']),
});
export type FilterLandingPagesChangedEvent = z.infer<typeof filterLandingPagesChangedEventSchema>;

// ---------------------------------------------------------------------------
// The import file and its ports (`contracts/csv-format.md`, `contracts/sources-and-events.md` §2)
// ---------------------------------------------------------------------------

/** The columns of the filter landing pages file, in the order an export writes them. */
export const FILTER_LANDING_PAGE_CSV_COLUMNS = [
  'channel',
  'code',
  'language',
  'category',
  'filters',
  'active',
  'position',
  'slug',
  'title',
  'metaDescription',
  'heading',
] as const;

/** The most data rows one file may hold (FR-043). */
export const FILTER_LANDING_PAGE_IMPORT_ROWS_MAX = 50_000;

/** The rows a report lists before it counts the rest in `truncated`. */
export const FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX = 1_000;

/** What a spreadsheet makes of `true` and `false`: capitals, and its own words when it is set to Polish. */
const SPREADSHEET_BOOLEANS: Readonly<Record<string, string>> = { true: 'true', false: 'false', prawda: 'true', fałsz: 'false' };

/**
 * One row of the file: one landing page in one language. The file's grammar checks the cells here;
 * what they mean — the channel, the language, the category, the filters, the slug — is the owner's
 * to answer, with a reason per row. An optional key that is absent says nothing: the stored value
 * stays, and a new page takes the default. `metaDescription: null` is an empty cell: no description.
 */
export const filterLandingPageCsvRowSchema = z
  .object({
    channel: z.string().max(255),
    code: z.string().max(255),
    language: z.string().max(255),
    /** A category id, its Global key, or its slug path (`tools/drills`). */
    category: z.string().max(2_000).optional(),
    /** `key=value|value;key2=value` — `parseLandingFilters`. */
    filters: z.string().max(10_000).optional(),
    active: z.preprocess((cell) => (typeof cell === 'string' ? (SPREADSHEET_BOOLEANS[cell.toLowerCase()] ?? cell) : cell), z.enum(['true', 'false']).optional()),
    position: z
      .string()
      .regex(/^\d{1,6}$/)
      .transform(Number)
      .pipe(z.number().int().min(0).max(100_000))
      .optional(),
    slug: z.string().max(2_000),
    title: z.string().min(1).max(160),
    metaDescription: z.string().max(400).nullable().optional(),
    heading: z.string().min(1).max(255),
  })
  .strict();
export type FilterLandingPageCsvRow = z.infer<typeof filterLandingPageCsvRowSchema>;

/** `POST /api/v1/admin/import/filter-landing-pages` (the import/export centre). */
export const filterLandingPageImportQuerySchema = z
  .object({
    dryRun: z.enum(['true', 'false']).optional(),
    fileName: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

/** What an export may be narrowed to; `GET /api/v1/admin/export/filter-landing-pages.csv` takes the same names. */
export const filterLandingPageExportFilterSchema = z
  .object({
    salesChannelId: uuidSchema.optional(),
    categoryId: uuidSchema.optional(),
    isActive: queryBooleanSchema.optional(),
  })
  .strip();
export type FilterLandingPageExportFilter = z.infer<typeof filterLandingPageExportFilterSchema>;

/** Why a row was refused (`contracts/csv-format.md` §3). */
export const FILTER_LANDING_PAGE_IMPORT_REFUSALS = [
  'unknown_channel',
  'code_invalid',
  'language_not_offered',
  'duplicate_row',
  'conflicting_page_columns',
  'catalog_not_readable',
  'unknown_category',
  'category_mismatch',
  'filters_syntax',
  'attribute_not_filterable',
  'unknown_value',
  'too_many_values',
  'duplicate_filters',
  'slug_invalid',
  'slug_taken',
  'limit_reached',
] as const;
export type FilterLandingPageImportRefusal = (typeof FILTER_LANDING_PAGE_IMPORT_REFUSALS)[number];

/** What a written or unchanged row is warned of; a warning never refuses it. */
export const FILTER_LANDING_PAGE_IMPORT_WARNINGS = ['language_not_offered_any_more', 'no_matching_products', 'shadows_redirect'] as const;
export type FilterLandingPageImportWarning = (typeof FILTER_LANDING_PAGE_IMPORT_WARNINGS)[number];

export interface FilterLandingPageImportReportRow {
  /** The row's position among the rows handed to the import, from 1. */
  readonly line: number;
  readonly outcome: 'created' | 'updated' | 'unchanged' | 'refused';
  /** The refusal's stable code: an integrator branches on it, never on the text. */
  readonly code?: FilterLandingPageImportRefusal;
  readonly details?: Readonly<Record<string, unknown>>;
  /** The refusal in the language of {@link FilterLandingPageImportOptions.language}. */
  readonly message?: string;
  /**
   * `shadows_redirect` carries `details` `{ path, rules: [{ ruleId, applies }] }`: the address the row
   * gives the page (its logical path) and the URL redirects rules that start there.
   */
  readonly warnings?: ReadonlyArray<{ readonly code: FilterLandingPageImportWarning; readonly message: string; readonly details?: Readonly<Record<string, unknown>> }>;
}

export interface FilterLandingPageImportReport {
  /** Rows, each one landing page in one language. */
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly refused: number;
  /** Rows with at least one warning. `no_matching_products` and `shadows_redirect` are asked on a dry run only, so an applied file is not warned of them. */
  readonly warned: number;
  /** In file order; when not all fit, refused rows are kept first, then warned, then changed ones. */
  readonly rows: readonly FilterLandingPageImportReportRow[];
  /** Rows left out after {@link FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX}. */
  readonly truncated?: number;
  /** The audit entry's object id; absent on a dry run and when nothing was written. */
  readonly importId?: string;
}

/**
 * Container name: `filterLandingPageReadPort`. Owner: `filter_landing_pages`; the import/export
 * centre's export. Not narrowed by the caller's permissions: the centre's route gate is
 * `filter_landing_pages:read`. Owner off ⇒ `MODULE_DISABLED`.
 */
export interface FilterLandingPageReadPort {
  /** Rows of the file, one per page × language, by channel code, code and language; `next` is `null` after the last. */
  exportRows(
    filter: FilterLandingPageExportFilter,
    cursor: string | null,
    limit: number,
  ): Promise<{ readonly rows: FilterLandingPageCsvRow[]; readonly next: string | null }>;
}

export interface FilterLandingPageImportOptions extends Pick<AggregateCommandOptions, 'extensions' | 'source'> {
  /** Validate and report; write nothing. */
  readonly dryRun: boolean;
  /** Recorded in the audit entry. */
  readonly fileName: string;
  /** The language the report's sentences are written in; English when absent. */
  readonly language?: TranslationLanguage;
}

/**
 * Container name: `filterLandingPageCommandPort`. Owner: `filter_landing_pages`.
 *
 * One audited `filter_landing_page.import` Command per call, with the ambient actor — none on a dry
 * run or when no row changes anything. No permission is checked: the caller is the gate (the
 * centre's is `filter_landing_pages:write`); call it after your own commit. A refused row is
 * reported, never thrown, and the other rows are written. A category or filter the file names is
 * looked up only when the calling administrator may read the catalogue. Owner off ⇒
 * `MODULE_DISABLED`; the centre withdraws the entity first.
 */
export interface FilterLandingPageCommandPort {
  importRows(rows: readonly FilterLandingPageCsvRow[], options: FilterLandingPageImportOptions): Promise<FilterLandingPageImportReport>;
}
