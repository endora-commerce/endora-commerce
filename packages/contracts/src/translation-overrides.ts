// Operator-editable module translations (spec 206) — every HTTP shape of
// `specs/206-module-translation-overrides/contracts/http-api.md`, and the
// `i18n.translations.changed` event payload.
//
// Landed in WP-1, before any route: the editor API (WP-3), the admin screen
// (WP-4), the storefront delivery (WP-7/WP-8) and the CSV round trip (WP-9)
// build against these. The message format itself — parser, validator, plural
// selection, renderers — is `translation-messages.ts`.

import { z } from 'zod';
import { isoDateTimeSchema } from './common.js';
import { dataEnvelope } from './envelopes.js';
import { TranslationLanguageSchema, type TranslationLanguage } from './platform-language.js';
import { SalesChannelCodeSchema, SalesChannelNameSchema } from './sales-channels.js';
import { PLURAL_CATEGORIES, TRANSLATION_FINDING_CODES, TRANSLATION_FORM_MAX_CHARACTERS } from './translation-messages.js';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** `platform` — module bundles (admin UI and API); `storefront` — the storefront catalogue. */
export const TRANSLATION_SURFACES = ['platform', 'storefront'] as const;
export const TranslationSurfaceSchema = z.enum(TRANSLATION_SURFACES);
export type TranslationSurface = z.infer<typeof TranslationSurfaceSchema>;

export const TranslationShapeSchema = z.enum(['message', 'plural']);

/** Who ships the key: a module, or a deployment's overlay module. */
export const TranslationSourceSchema = z.enum(['module', 'overlay']);
export type TranslationSource = z.infer<typeof TranslationSourceSchema>;

/** Derived by `_i18n`, never written by a client (`research.md` § R6). */
export const TRANSLATION_OVERRIDE_STATUSES = ['current', 'base_changed', 'incompatible', 'orphaned'] as const;
export const TranslationOverrideStatusSchema = z.enum(TRANSLATION_OVERRIDE_STATUSES);
export type TranslationOverrideStatus = z.infer<typeof TranslationOverrideStatusSchema>;

export const PluralCategorySchema = z.enum(PLURAL_CATEGORIES);

/**
 * A key's text in one language: `{ other }` for a message, one entry per CLDR
 * category for a plural group. Which categories a language requires is
 * `validateOverride`'s finding (`PLURAL_FORM_MISSING`, 422), not this schema's.
 */
export const TranslationFormsSchema = z.partialRecord(
  PluralCategorySchema,
  z.string().refine(
    // `TOO_LONG`'s limit, in characters (code points). The code-unit bound is
    // checked first, so an oversized body is refused without being walked.
    (text) => text.length <= 2 * TRANSLATION_FORM_MAX_CHARACTERS && [...text].length <= TRANSLATION_FORM_MAX_CHARACTERS,
    { message: `A form holds at most ${TRANSLATION_FORM_MAX_CHARACTERS} characters.` },
  ),
);
export type TranslationForms = z.infer<typeof TranslationFormsSchema>;

/**
 * Where an effective text comes from (`research.md` § R3): `default` — the
 * owning module's bundle (or the storefront catalogue), `overlay` — an overlay
 * override file, `instance` / `channel` — an operator's override.
 */
export const TranslationLayerSchema = z.enum(['default', 'overlay', 'instance', 'channel']);
export type TranslationLayer = z.infer<typeof TranslationLayerSchema>;

/** `instance`, or the id of one sales channel. */
export const TranslationScopeSchema = z.union([z.literal('instance'), z.string().uuid()]);
export type TranslationScope = z.infer<typeof TranslationScopeSchema>;

const namespaceSchema = z.string().min(1).max(64);
const keySchema = z.string().min(1).max(255);
/**
 * An overlay module id. Only meaningful when the layer is `overlay`: the
 * module that wrote the text. Absent when the writer was not recorded.
 */
const overlayModuleIdSchema = z.string().min(1).max(64);

// ---------------------------------------------------------------------------
// Validation findings — 422 TRANSLATION_OVERRIDE_INVALID `details`
// ---------------------------------------------------------------------------

export const TranslationFindingSchema = z.object({
  code: z.enum(TRANSLATION_FINDING_CODES),
  severity: z.enum(['error', 'warning']),
  form: z.string().optional(),
  placeholder: z.string().optional(),
  tag: z.string().optional(),
});

export const TranslationOverrideInvalidDetailsSchema = z.object({
  findings: z.array(TranslationFindingSchema),
});
export type TranslationOverrideInvalidDetails = z.infer<typeof TranslationOverrideInvalidDetailsSchema>;

// ---------------------------------------------------------------------------
// Editor list — GET /api/v1/admin/i18n/translations
// ---------------------------------------------------------------------------

/** A query-string field that may repeat: one occurrence arrives as a string. */
function repeatable<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.preprocess(
    (value) => (value === undefined || Array.isArray(value) ? value : [value]),
    z.array(item).max(max).optional(),
  );
}

/**
 * `overridden` · `missingIn:<language>` · `status:<status>` ·
 * `source:module|overlay`.
 */
export const TranslationListFilterSchema = z
  .string()
  .regex(
    new RegExp(
      `^(?:overridden|missingIn:[a-z]{2,3}|status:(?:${TRANSLATION_OVERRIDE_STATUSES.join('|')})|source:(?:module|overlay))$`,
    ),
  );

export const TRANSLATION_LIST_PAGE_SIZE_MAX = 100;

export const ListTranslationsQuerySchema = z.object({
  surface: TranslationSurfaceSchema.default('platform'),
  namespace: repeatable(namespaceSchema, 200),
  q: z.string().trim().max(200).optional(),
  /** The languages shown as columns. */
  languages: repeatable(TranslationLanguageSchema, 50),
  scope: TranslationScopeSchema.default('instance'),
  filter: TranslationListFilterSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(TRANSLATION_LIST_PAGE_SIZE_MAX).default(50),
});
export type ListTranslationsQuery = z.infer<typeof ListTranslationsQuerySchema>;

export const TranslationInheritedFromSchema = z.object({
  layer: TranslationLayerSchema,
  /** The language the text is in — English when the reader's language has none. */
  language: TranslationLanguageSchema,
  /** The overlay module that wrote the text, when `layer` is `overlay`. */
  moduleId: overlayModuleIdSchema.optional(),
});

/** The override held at the requested scope, if any. */
export const TranslationOverrideStateSchema = z.object({
  forms: TranslationFormsSchema,
  status: TranslationOverrideStatusSchema,
  revision: z.number().int().min(1),
  /**
   * The scope the override is held at, given only when it differs from the
   * requested one: an orphaned channel override listed at the instance scope
   * under `filter=status:orphaned`, whose channel no longer exists.
   */
  salesChannelId: z.string().uuid().nullable().optional(),
});

export const TranslationRowLanguageSchema = z.object({
  /** The text a reader at the requested scope gets; `null` when nothing resolves. */
  effective: TranslationFormsSchema.nullable(),
  inheritedFrom: TranslationInheritedFromSchema.nullable(),
  override: TranslationOverrideStateSchema.optional(),
});

export const TranslationRowSchema = z.object({
  surface: TranslationSurfaceSchema,
  namespace: namespaceSchema,
  /** The base key; a plural group without its category suffix. */
  key: keySchema,
  shape: TranslationShapeSchema,
  source: TranslationSourceSchema,
  /**
   * Overlay modules that write this key, when `source` is `overlay`. One id
   * when every language shares a writer; several when languages differ.
   * Absent when the key is a module's own, or the writer was not recorded.
   */
  overlayModuleIds: z.array(overlayModuleIdSchema).max(64).optional(),
  placeholders: z.array(z.string()),
  /** The default's tag multiset, one entry per occurrence. */
  tags: z.array(z.string()),
  perLanguage: z.record(TranslationLanguageSchema, TranslationRowLanguageSchema),
});
export type TranslationRow = z.infer<typeof TranslationRowSchema>;

export const ListTranslationsResponseSchema = dataEnvelope(
  z.object({
    items: z.array(TranslationRowSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(TRANSLATION_LIST_PAGE_SIZE_MAX),
    /**
     * `surface=storefront` only (WP-7): the stored copy of the storefront catalogue the rows
     * come from — when it was read (`null`: never), and whether the storefront answered the
     * last time it was asked. `reachable: false` is the editor's "last known texts" notice.
     */
    storefrontCatalogue: z
      .object({ fetchedAt: isoDateTimeSchema.nullable(), reachable: z.boolean() })
      .optional(),
  }),
);
export type ListTranslationsResponse = z.infer<typeof ListTranslationsResponseSchema>;

// ---------------------------------------------------------------------------
// Editor entry — GET /api/v1/admin/i18n/translations/entry
// ---------------------------------------------------------------------------

export const GetTranslationEntryQuerySchema = z.object({
  surface: TranslationSurfaceSchema,
  namespace: namespaceSchema,
  key: keySchema,
  scope: TranslationScopeSchema.default('instance'),
});
export type GetTranslationEntryQuery = z.infer<typeof GetTranslationEntryQuerySchema>;

export const TranslationChainStepSchema = z.object({
  layer: TranslationLayerSchema,
  language: TranslationLanguageSchema,
  forms: TranslationFormsSchema,
  /** The overlay module that wrote this step, when `layer` is `overlay`. */
  moduleId: overlayModuleIdSchema.optional(),
});

export const TranslationEntryLanguageSchema = TranslationRowLanguageSchema.extend({
  requiredCategories: z.array(PluralCategorySchema),
  /** Every layer holding text for the key, top down, ending in English. */
  chain: z.array(TranslationChainStepSchema),
  /** For a `base_changed` override: the text it was saved over, from the save's audit entry. */
  previousBase: TranslationFormsSchema.nullable().optional(),
});

export const TranslationEntrySchema = TranslationRowSchema.extend({
  /** The shipped defaults the validator compares with: English and, if shipped, each other language. */
  reference: z.array(z.object({ language: TranslationLanguageSchema, forms: TranslationFormsSchema })),
  perLanguage: z.record(TranslationLanguageSchema, TranslationEntryLanguageSchema),
});
export type TranslationEntry = z.infer<typeof TranslationEntrySchema>;

export const GetTranslationEntryResponseSchema = dataEnvelope(TranslationEntrySchema);

// ---------------------------------------------------------------------------
// Override writes
// ---------------------------------------------------------------------------

/** One override: a key, a language and a scope (`salesChannelId: null` = instance). */
export const TranslationOverrideIdentitySchema = z.object({
  surface: TranslationSurfaceSchema,
  namespace: namespaceSchema,
  key: keySchema,
  language: TranslationLanguageSchema,
  salesChannelId: z.string().uuid().nullable(),
});
export type TranslationOverrideIdentity = z.infer<typeof TranslationOverrideIdentitySchema>;

const revisionSchema = z.number().int().min(1);

/** `PUT …/translations/override` — Command `i18n.translation_override.set`. */
export const PutTranslationOverrideBodySchema = TranslationOverrideIdentitySchema.extend({
  forms: TranslationFormsSchema,
  /** The revision the operator opened; absent for a first save. */
  revision: revisionSchema.optional(),
});
export type PutTranslationOverrideBody = z.infer<typeof PutTranslationOverrideBodySchema>;

export const PutTranslationOverrideResponseSchema = dataEnvelope(
  z.object({
    row: TranslationRowSchema,
    warnings: z.array(TranslationFindingSchema),
  }),
);

/** `DELETE …/translations/override` — `.reverted` (instance) or `.reset` (channel). */
export const DeleteTranslationOverrideBodySchema = TranslationOverrideIdentitySchema.extend({
  revision: revisionSchema,
});

/** `POST …/translations/override/review` — `base_changed` → `current`. */
export const ReviewTranslationOverrideBodySchema = TranslationOverrideIdentitySchema.extend({
  revision: revisionSchema,
});

/** `DELETE …/translations/orphan` — only for an `orphaned` override. */
export const DeleteTranslationOrphanBodySchema = TranslationOverrideIdentitySchema;

// ---------------------------------------------------------------------------
// Summary and languages
// ---------------------------------------------------------------------------

/** A share of keys translated, `0`–`1`. */
const completenessSchema = z.number().min(0).max(1);

export const TranslationLanguageSummarySchema = z.object({
  language: TranslationLanguageSchema,
  completeness: z.object({
    overall: completenessSchema,
    bySurface: z.partialRecord(TranslationSurfaceSchema, completenessSchema),
    byModule: z.record(z.string(), completenessSchema),
  }),
  statusCounts: z.record(TranslationOverrideStatusSchema, z.number().int().nonnegative()),
});

/**
 * `GET …/translations/summary`.
 *
 * `moduleNames` names each module the summary lists, by id, in the reader's
 * language — the name `GET /api/v1/admin/modules` gives, served here under
 * `translations:read` because the module list needs a code no translation
 * role holds (issue #2480). A namespace that is not a module (the storefront
 * catalogue's) has no entry; a client shows its id.
 */
export const TranslationSummaryResponseSchema = dataEnvelope(
  z.object({
    languages: z.array(TranslationLanguageSummarySchema),
    moduleNames: z.record(z.string(), z.string()),
  }),
);

/** One entry of the admin language picker — `GET /api/v1/admin/i18n/languages`. */
export const TranslationLanguageEntrySchema = z.object({
  code: TranslationLanguageSchema,
  nativeLabel: z.string().min(1),
  /** Whether any module ships a bundle in this language. */
  shipped: z.boolean(),
  completeness: completenessSchema,
});
export type TranslationLanguageEntry = z.infer<typeof TranslationLanguageEntrySchema>;

export const ListTranslationLanguagesResponseSchema = dataEnvelope(z.array(TranslationLanguageEntrySchema));

/**
 * One channel of the editor's Scope picker — `GET /api/v1/admin/i18n/translations/channels`,
 * behind `translations:read` (FR-022). Every channel, inactive ones included: the picker
 * offers only the active ones as a scope, and names an inactive one for an override it
 * still holds. No other channel setting is served here.
 */
export const TranslationScopeChannelSchema = z.object({
  id: z.string().uuid(),
  code: SalesChannelCodeSchema,
  name: SalesChannelNameSchema,
  active: z.boolean(),
});
export type TranslationScopeChannel = z.infer<typeof TranslationScopeChannelSchema>;

export const ListTranslationScopeChannelsResponseSchema = dataEnvelope(z.array(TranslationScopeChannelSchema));
export type ListTranslationScopeChannelsResponse = z.infer<typeof ListTranslationScopeChannelsResponseSchema>;

// ---------------------------------------------------------------------------
// Storefront surface
// ---------------------------------------------------------------------------

/** `POST …/translations/storefront-catalogue/refresh`. */
export const RefreshStorefrontCatalogueResponseSchema = dataEnvelope(
  z.object({ hash: z.string().min(1), fetchedAt: isoDateTimeSchema }),
);

/**
 * The storefront's Next.js cache tags on its read of the overrides of `language` on a channel —
 * `i18n:storefront:<language>`, plus `i18n:storefront:<language>:<channelCode>` with a channel.
 * The one spelling both sides use: the storefront tags its fetch with it, and the backend posts
 * the language's tag on an instance change and the channel's on a channel change.
 */
export function storefrontTranslationCacheTags(
  language: TranslationLanguage,
  salesChannelCode: string | null | undefined,
): string[] {
  const tags = [`i18n:storefront:${language}`];
  if (salesChannelCode) tags.push(`i18n:storefront:${language}:${salesChannelCode}`);
  return tags;
}

/** `GET /api/v1/i18n/storefront-overrides` — public; the channel is the middleware's. */
export const StorefrontTranslationOverridesQuerySchema = z.object({
  language: TranslationLanguageSchema,
  salesChannel: z.string().min(1).max(64).optional(),
});

export const StorefrontTranslationOverridesResponseSchema = dataEnvelope(
  z.object({
    language: TranslationLanguageSchema,
    /** The resolved channel's code, or `null` for instance wording. */
    channel: z.string().nullable(),
    revision: z.number().int().nonnegative(),
    /** Layers 3–5 only, plural groups expanded to suffixed keys. */
    entries: z.record(z.string(), z.string()),
  }),
);
export type StorefrontTranslationOverridesResponse = z.infer<typeof StorefrontTranslationOverridesResponseSchema>;

/** The storefront app's `GET /api/i18n/catalogue` — not enveloped; `ETag: "<hash>"`. */
export const StorefrontCatalogueResponseSchema = z.object({
  hash: z.string().min(1),
  locales: z.record(z.string(), z.record(z.string(), z.string())),
});
export type StorefrontCatalogueResponse = z.infer<typeof StorefrontCatalogueResponseSchema>;

// ---------------------------------------------------------------------------
// CSV export / import
// ---------------------------------------------------------------------------

/**
 * The columns of the translations CSV (WP-9), in order. One row per key, form,
 * language and scope:
 *
 *   - `surface`, `namespace`, `key`, `form`, `language`, `channel` — which
 *     override the row is; `form` is the plural category (`other` for a
 *     message), `channel` the sales channel id, empty for the instance;
 *   - `placeholders`, `reference`, `current` — context for the translator: the
 *     key's placeholders as `{name}` tokens, the English source of the form,
 *     the text a reader at the scope gets today;
 *   - `override` — the operator's text at the scope; the one column a
 *     translator fills in;
 *   - `status`, `revision` — the stored override's status, and the revision
 *     an import must still find for its write to apply.
 *
 * A cell a spreadsheet would read as a formula (a leading `=`, `+`, `-`, `@`,
 * tab or carriage return) is exported as text with a leading apostrophe, which
 * the import drops again.
 */
export const TRANSLATION_CSV_COLUMNS = [
  'surface',
  'namespace',
  'key',
  'form',
  'language',
  'channel',
  'placeholders',
  'reference',
  'current',
  'override',
  'status',
  'revision',
] as const;
export type TranslationCsvColumn = (typeof TRANSLATION_CSV_COLUMNS)[number];

/** The columns an import reads; the context columns may be missing or edited. */
export const TRANSLATION_CSV_IMPORT_COLUMNS = [
  'surface',
  'namespace',
  'key',
  'form',
  'language',
  'channel',
  'override',
  'revision',
] as const satisfies readonly TranslationCsvColumn[];

/** The largest file `POST …/translations/import` reads, in bytes of UTF-8. */
export const TRANSLATION_CSV_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The most rows with an override text one import reads (the review of #2456):
 * an import is written in one transaction, so its size bounds how long that
 * transaction holds the rows it writes. Rows with an empty override do not
 * count, so a whole export with a few texts filled in still imports.
 */
export const TRANSLATION_CSV_MAX_ROWS = 5000;

/**
 * `details.code` of a file refused as a whole (`VALIDATION_FAILED`): 400 for no
 * header, a required column missing (`details.columns`), a column named twice
 * (`details.columns`), or bytes that are not UTF-8 (`csv_encoding`: the decoded
 * text holds U+FFFD); 413 for a file larger than
 * {@link TRANSLATION_CSV_MAX_BYTES} or with more than
 * {@link TRANSLATION_CSV_MAX_ROWS} rows with an override (`details.maxRows`).
 */
export const TRANSLATION_CSV_FILE_REFUSALS = [
  'csv_empty',
  'csv_columns_missing',
  'csv_columns_duplicate',
  'csv_too_large',
  'csv_too_many_rows',
  'csv_encoding',
] as const;
export type TranslationCsvFileRefusal = (typeof TRANSLATION_CSV_FILE_REFUSALS)[number];

/** `GET …/translations/export.csv` — the list query, without paging: the whole filtered list. */
export const ExportTranslationsQuerySchema = ListTranslationsQuerySchema.omit({ page: true, pageSize: true });
export type ExportTranslationsQuery = z.infer<typeof ExportTranslationsQuerySchema>;

/** `POST …/translations/import?dryRun=` — a dry run unless `false` is sent. */
export const ImportTranslationsQuerySchema = z.object({
  dryRun: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
});

/**
 * A row refused before its text is validated:
 *
 *   SURFACE_UNSUPPORTED  a surface the import does not write (`storefront` until WP-7)
 *   KEY_UNKNOWN          no such key, or its module is off
 *   LANGUAGE_DISABLED    not an enabled translation language
 *   CHANNEL_UNKNOWN      not the id of an active sales channel
 *   FORM_UNKNOWN         not a plural category, or not `other` for a message
 *   ROW_DUPLICATE        the same key, language, scope and form as an earlier row
 *   REVISION_INVALID     not a positive whole number, or unlike the other rows of its plural group
 *   VERSION_CONFLICT     the stored override is not at the revision the row names
 *                        (none named while one is stored, or one named that is gone)
 */
export const TRANSLATION_IMPORT_ROW_CODES = [
  'SURFACE_UNSUPPORTED',
  'KEY_UNKNOWN',
  'LANGUAGE_DISABLED',
  'CHANNEL_UNKNOWN',
  'FORM_UNKNOWN',
  'ROW_DUPLICATE',
  'REVISION_INVALID',
  'VERSION_CONFLICT',
] as const;
export type TranslationImportRowCode = (typeof TRANSLATION_IMPORT_ROW_CODES)[number];

export const TranslationImportFindingSchema = TranslationFindingSchema.extend({
  /** The row as a spreadsheet numbers it: the header is row 1, the first data row 2. */
  row: z.number().int().min(2),
  /** A validation code (`validateOverride`), or a row refusal. */
  code: z.enum([...TRANSLATION_FINDING_CODES, ...TRANSLATION_IMPORT_ROW_CODES]),
  namespace: z.string().optional(),
  key: z.string().optional(),
  language: z.string().optional(),
  /** The column to correct: the one refused, or `override` for a finding on the text. */
  column: z.enum(TRANSLATION_CSV_COLUMNS).optional(),
  /** The scope the row names: a sales channel id as written, `null` for the whole instance. */
  salesChannelId: z.string().nullable().optional(),
});
export type TranslationImportFinding = z.infer<typeof TranslationImportFindingSchema>;

export const TranslationImportReportSchema = z.object({
  dryRun: z.boolean(),
  /** Whether the file was written: a real run with no error. */
  applied: z.boolean(),
  /** Data rows read; blank lines are not counted. */
  rowsRead: z.number().int().nonnegative(),
  /** Overrides created or changed — or, in a dry run, that would be. One Command each. */
  overridesChanged: z.number().int().nonnegative(),
  /** Overrides whose stored text the file repeats; nothing is written for them. */
  overridesUnchanged: z.number().int().nonnegative(),
  /** Rows with at least one error finding. */
  rowsWithErrors: z.number().int().nonnegative(),
  /** Every finding, errors and warnings, in row order. */
  findings: z.array(TranslationImportFindingSchema),
});
export type TranslationImportReport = z.infer<typeof TranslationImportReportSchema>;

export const ImportTranslationsResponseSchema = dataEnvelope(TranslationImportReportSchema);

/** 422 `TRANSLATION_OVERRIDE_INVALID` `details` of a real import refused because a row has an error. */
export const ImportTranslationsRefusedDetailsSchema = z.object({
  findings: z.array(TranslationImportFindingSchema),
});

// ---------------------------------------------------------------------------
// Key renames — `<bundlesDir>/renames.json` (WP-9)
// ---------------------------------------------------------------------------

/**
 * A module's declared key renames, `{ "old.key": "new.key" }`. On reconcile,
 * an override at a renamed key moves to the new key (`.renamed`). A plural
 * group is renamed by its base key.
 */
export const TranslationKeyRenamesSchema = z
  .record(keySchema, keySchema)
  .refine((renames) => Object.entries(renames).every(([from, to]) => from !== to), {
    message: 'A key cannot be renamed to itself.',
  });
export type TranslationKeyRenames = z.infer<typeof TranslationKeyRenamesSchema>;

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * EventBus name `_i18n` announces on, in each process, after an override
 * Command commits elsewhere or a reconcile changes wording. Published as a
 * constant: consumers holding a derived cache subscribe; `_i18n` does not
 * know them.
 */
export const TRANSLATIONS_CHANGED_EVENT = 'i18n.translations.changed';

export const TranslationsChangedEventPayloadSchema = z.union([
  z.object({
    surface: TranslationSurfaceSchema,
    language: TranslationLanguageSchema,
    /** A consumer caching instance wording ignores `channel`. */
    scope: z.enum(['instance', 'channel']),
  }),
  /**
   * A full drop (spec 206, WP-6): a reconnect that may have missed messages, a
   * message `_i18n` could not read, a reset after a reconcile. It names no
   * language and no surface; every derived cache drops everything.
   */
  z.object({ scope: z.literal('all') }).strict(),
]);
export type TranslationsChangedEventPayload = z.infer<typeof TranslationsChangedEventPayloadSchema>;

/** The cross-process message `_i18n` publishes after an override Command commits. */
export const TranslationsChangedSignalSchema = z.object({
  surface: TranslationSurfaceSchema,
  namespace: namespaceSchema,
  language: TranslationLanguageSchema,
  salesChannelId: z.string().uuid().nullable(),
  revision: z.number().int().nonnegative(),
});
export type TranslationsChangedSignal = z.infer<typeof TranslationsChangedSignalSchema>;
