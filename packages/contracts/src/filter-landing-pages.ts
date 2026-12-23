import { z } from 'zod';
import { uuidSchema } from './common.js';
import { paginationSchema } from './pagination.js';
import { LANDING_FILTER_ATTRIBUTES_MAX, LANDING_FILTER_VALUES_MAX, LANDING_SLUG_MAX_LENGTH } from './filter-landing-page-signature.js';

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
  /** Why the page is not `ok`: `attribute_not_filterable`, `attribute_missing`, `value_missing`, `deleted`, `inactive`, `unreachable`, … */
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
