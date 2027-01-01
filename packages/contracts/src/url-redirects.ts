import { z } from 'zod';
import { uuidSchema } from './common.js';
import type { AggregateCommandOptions } from './aggregate-ports.js';
import type { TranslationLanguage } from './platform-language.js';
import type { CompiledRedirectMap, QueryPair } from './url-redirect-matcher.js';

/**
 * URL redirects — `specs/213-url-redirects/`: the admin API (`contracts/admin-api.md`), the CSV
 * row (`contracts/csv-format.md`), the compiled map and the lazy resolve endpoint
 * (`contracts/storefront-map.md`), the events, the ports and the address-source contribution
 * (`contracts/events-and-ports.md`).
 *
 * The matcher itself is `url-redirect-matcher.ts`, which imports nothing — the storefront
 * middleware imports it — so the shapes that need Zod live here.
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const URL_REDIRECT_MATCH_TYPES = ['exact', 'prefix', 'pattern'] as const;
export const urlRedirectMatchTypeSchema = z.enum(URL_REDIRECT_MATCH_TYPES);

export const URL_REDIRECT_QUERY_HANDLINGS = ['ignore', 'pass', 'match'] as const;
export const urlRedirectQueryHandlingSchema = z.enum(URL_REDIRECT_QUERY_HANDLINGS);

export const URL_REDIRECT_APPLIES = ['always', 'if_not_found'] as const;
export const urlRedirectAppliesSchema = z.enum(URL_REDIRECT_APPLIES);

export const URL_REDIRECT_STATUS_CODES = [301, 302, 307, 308, 410] as const;
export const urlRedirectStatusCodeSchema = z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308), z.literal(410)]);

/** The origins a stored rule has (`url_redirect_rules.origin`). */
export const URL_REDIRECT_ORIGINS = ['manual', 'import', 'automatic', 'not_found_log'] as const;
export const urlRedirectOriginSchema = z.enum(URL_REDIRECT_ORIGINS);

/**
 * The origins a row of the rule list carries: a stored rule's, or `product` / `blog` for a former
 * key its owner keeps, listed read-only (`contracts/admin-api.md` §1, research R-3).
 */
export const urlRedirectListedOriginSchema = z.enum(['manual', 'import', 'automatic', 'not_found_log', 'product', 'blog']);
/** The values of {@link UrlRedirectListedOrigin}. */
export const URL_REDIRECT_LISTED_ORIGINS = urlRedirectListedOriginSchema.options;
/**
 * Where a listed row comes from. A value other than the stored origins is a row this module does
 * not own.
 *
 * @extensible unknown values: show the row read-only.
 */
export type UrlRedirectListedOrigin = z.infer<typeof urlRedirectListedOriginSchema>;

/**
 * An address-source entity type: an **open**, validated string — `product`, `category`,
 * `cms_page`, `blog_post`, `blog_category` today; `landing_page` (#2668) and whatever a later
 * module registers, without a change here.
 */
export const urlRedirectEntityTypeSchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/);

/** The longest source, target or note a rule may carry. */
export const URL_REDIRECT_SOURCE_MAX = 2048;
export const URL_REDIRECT_TARGET_MAX = 2048;
export const URL_REDIRECT_NOTE_MAX = 500;
/** Per-channel limits (FR-009, research R-4); an all-channels rule counts against every channel. */
export const URL_REDIRECT_RULES_PER_CHANNEL = 100_000;
export const URL_REDIRECT_PATTERNS_PER_CHANNEL = 1_000;

/** The error codes of `contracts/admin-api.md` §5 (each declared by the module's manifest). */
export const URL_REDIRECT_ERROR_CODES = [
  'URL_REDIRECT_RULE_NOT_FOUND',
  'URL_REDIRECT_SOURCE_INVALID',
  'URL_REDIRECT_SOURCE_PROTECTED',
  'URL_REDIRECT_SOURCE_TAKEN',
  'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED',
  'URL_REDIRECT_PATTERN_INVALID',
  'URL_REDIRECT_TARGET_INVALID',
  'URL_REDIRECT_TARGET_OFFSITE',
  'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND',
  'URL_REDIRECT_LOOP',
  'URL_REDIRECT_CHAIN',
  'URL_REDIRECT_SHADOWS_LIVE_PAGE',
  'URL_REDIRECT_LIMIT_REACHED',
  'URL_REDIRECT_LANGUAGE_NOT_SERVED',
  'URL_REDIRECT_VERSION_CONFLICT',
  'URL_REDIRECT_SOURCE_CASE_VARIANT',
  'URL_REDIRECT_CASE_VARIANTS_EXIST',
  'URL_REDIRECT_IMPORT_NOT_REVERTIBLE',
  'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS',
  'URL_REDIRECT_TEST_HOST_NOT_ALLOWED',
  'URL_REDIRECT_TEST_LIMIT_REACHED',
  'URL_REDIRECT_OPERATION_NOT_FOUND',
  'URL_REDIRECT_OPERATION_ALREADY_UNDONE',
] as const;
export type UrlRedirectErrorCode = (typeof URL_REDIRECT_ERROR_CODES)[number];

/** Warnings — reported by `validate` and dry runs, never refusals (`admin-api.md` §5). */
export const URL_REDIRECT_WARNING_CODES = [
  'OVERRIDES_ENTITY_REDIRECT',
  'SHADOWED_BY_LIVE_PAGE',
  'TARGET_UNAVAILABLE',
  'PATTERN_TARGET_MAY_CHAIN',
  'KEEP_REMAINDER_CHAIN_LEFT',
  'LAZY_RULE_OVER_LIVE_PAGE',
  'TARGET_MOVED',
  /**
   * A rule with no language and an unprefixed source that can only answer in the lazy tier, on a
   * channel whose default language is prefixed: the language redirect answers the address first.
   * `details`: `salesChannelId`, `prefixedSource` and `languageCode` (the language-rule alternative).
   */
  'LAZY_RULE_BEHIND_LANGUAGE_REDIRECT',
  /**
   * An "only if not found" rule at an address the storefront's language redirect sends to a live
   * page (`/c/x` where the page is at `/pl/c/x`): inactive while the page lives. `details`:
   * `salesChannelId`.
   */
  'BEHIND_REDIRECT_TO_LIVE_PAGE',
  /**
   * A path target of a language rule that starts with a language prefix, on a channel where the
   * storefront puts the rule's language in front of it: the visitor would be sent to `/en/en/x`.
   * `details`: `salesChannelId`, `targetPath` (the target without the prefix) and `languageCode`.
   */
  'TARGET_REPEATS_LANGUAGE_PREFIX',
  /**
   * A path target at which no page is found on any channel the rule covers; the form's check alone
   * answers it, never an import. Never for a target in an
   * area the storefront serves itself, one with `$1`, or a prefix rule that keeps the rest.
   */
  'TARGET_NOT_A_PAGE',
] as const;
export type UrlRedirectWarningCode = (typeof URL_REDIRECT_WARNING_CODES)[number];

/**
 * The first path segments the reference storefront serves itself, beside
 * `PROTECTED_STOREFRONT_SEGMENTS` and the addresses of products, categories and the blog: a rule may
 * send visitors there although no module owns a page at the address. `cms.reserved_slug_segments`
 * adds the deployment's own. A storefront test holds the list to the storefront's route tree.
 */
export const STOREFRONT_PAGE_SEGMENTS: readonly string[] = [
  'addresses',
  'catalog',
  'compare',
  'forms',
  'gone',
  'kontakt',
  'llms.txt',
  'manifest.webmanifest',
  'offline',
  'orders',
  'payers',
  'preferences',
  'pwa',
  'quick-order',
  'returns',
  'robots.txt',
  'search',
  'seo-sitemaps',
  'service-unavailable',
  'shopping-lists',
  'sitemap.xml',
];

/** The derived health of a rule, read from the last compile (`data-model.md` §1). */
export const urlRedirectHealthSchema = z.enum([
  'in_force',
  'in_force_lazy',
  'shadowed_by_live_page',
  'behind_redirect_to_live_page',
  'shadows_live_page',
  'lazy_only_when_not_found',
  'target_moved',
  'target_unavailable',
  'target_missing',
  'language_not_served',
  'channel_inactive',
  'dropped_loop',
  'unsafe_target',
  /** The source lies in an area no rule may answer in, protected after the rule was saved. */
  'source_protected',
  'disabled',
  'not_compiled',
  /** A former key its owner keeps, listed read-only (`origin` `product` or `blog`); no compile of this module holds it. */
  'kept_by_owner',
  /** A former key its owner keeps and does not redirect at present: `seo` is off. */
  'kept_by_owner_inactive',
]);
/** The values of {@link UrlRedirectHealth}. */
export const URL_REDIRECT_HEALTH = urlRedirectHealthSchema.options;
/**
 * A listed row's health (`contracts/admin-api.md` §1 *Tier and health*).
 *
 * @extensible unknown values: show it as neither in force nor a problem.
 */
export type UrlRedirectHealth = z.infer<typeof urlRedirectHealthSchema>;

/** Which tier the last compile put a rule in (research R-20). */
export const urlRedirectTierSchema = z.enum(['public', 'lazy', 'none']);

// ---------------------------------------------------------------------------
// The admin API (`contracts/admin-api.md` §1)
// ---------------------------------------------------------------------------

export const urlRedirectTargetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('path'),
      path: z.string().min(1).max(URL_REDIRECT_TARGET_MAX),
      keepRemainder: z.boolean().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('url'), url: z.string().min(1).max(URL_REDIRECT_TARGET_MAX) }).strict(),
  z.object({ kind: z.literal('entity'), entityType: urlRedirectEntityTypeSchema, entityId: uuidSchema }).strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);
export type UrlRedirectTarget = z.infer<typeof urlRedirectTargetSchema>;

const ruleInputShape = z
  .object({
    salesChannelId: uuidSchema.nullable(),
    languageCode: z.string().min(1).max(16).nullable(),
    matchType: urlRedirectMatchTypeSchema,
    /** As typed; may include `?query` for `queryHandling: 'match'`. */
    source: z.string().trim().min(1).max(URL_REDIRECT_SOURCE_MAX),
    queryHandling: urlRedirectQueryHandlingSchema.default('ignore'),
    applies: urlRedirectAppliesSchema.default('always'),
    /** Omitted ⇒ 301 (FR-004). */
    statusCode: urlRedirectStatusCodeSchema.default(301),
    target: urlRedirectTargetSchema,
    enabled: z.boolean().default(true),
    note: z.string().max(URL_REDIRECT_NOTE_MAX).nullable().optional(),
  })
  .strict();

/** The shape-only refusals of `admin-api.md` §5; everything that needs data is the validator's. */
function refineRuleInput(value: z.infer<typeof ruleInputShape>, ctx: z.RefinementCtx): void {
  if ((value.statusCode === 410) !== (value.target.kind === 'none')) {
    ctx.addIssue({
      code: 'custom',
      path: ['target'],
      message: 'A 410 rule has no target, and every other status needs one.',
      params: { code: 'URL_REDIRECT_TARGET_INVALID' },
    });
  }
  if (value.target.kind === 'path' && value.target.keepRemainder === true && value.matchType !== 'prefix') {
    ctx.addIssue({
      code: 'custom',
      path: ['target', 'keepRemainder'],
      message: 'Only a prefix rule keeps the rest of the address.',
      params: { code: 'URL_REDIRECT_TARGET_INVALID' },
    });
  }
  if (value.queryHandling === 'match' && value.matchType !== 'exact') {
    ctx.addIssue({
      code: 'custom',
      path: ['queryHandling'],
      message: 'Only an exact rule can require query parameters.',
      params: { code: 'URL_REDIRECT_SOURCE_INVALID' },
    });
  }
}

export const urlRedirectRuleInputSchema = ruleInputShape.superRefine(refineRuleInput);
export type UrlRedirectRuleInput = z.infer<typeof urlRedirectRuleInputSchema>;

/** The options a save accepts beside the rule (`admin-api.md` §1). */
const saveOptionsShape = {
  /** Confirms an "always" rule over a live address (FR-016). */
  confirmShadowing: z.boolean().optional(),
  /** Re-points the upstream rule of a chain at the final target in the same save (FR-015). */
  flattenChains: z.boolean().optional(),
  /** Promotes a not-found log entry (research R-10). */
  notFoundEntryId: uuidSchema.optional(),
};

export const urlRedirectCreateBodySchema = ruleInputShape.extend(saveOptionsShape).strict().superRefine(refineRuleInput);
export type UrlRedirectCreateBody = z.infer<typeof urlRedirectCreateBodySchema>;

export const urlRedirectUpdateBodySchema = ruleInputShape
  .extend({ ...saveOptionsShape, expectedVersion: z.number().int().min(1) })
  .strict()
  .superRefine(refineRuleInput);
export type UrlRedirectUpdateBody = z.infer<typeof urlRedirectUpdateBodySchema>;

export const urlRedirectValidateBodySchema = ruleInputShape
  .extend({ ...saveOptionsShape, id: uuidSchema.optional() })
  .strict()
  .superRefine(refineRuleInput);
export type UrlRedirectValidateBody = z.infer<typeof urlRedirectValidateBodySchema>;

export const urlRedirectBulkBodySchema = z
  .object({
    ids: z.array(uuidSchema).min(1).max(1000),
    action: z.enum(['enable', 'disable', 'delete']),
  })
  .strict();
export type UrlRedirectBulkBody = z.infer<typeof urlRedirectBulkBodySchema>;

/**
 * What `POST /rules/bulk` answers (`contracts/admin-api.md` §2a): how many rules changed, and the
 * operation a bulk delete recorded for its undo — `null` for enable and disable, and for a delete
 * that removed nothing.
 */
export const urlRedirectBulkResponseSchema = z
  .object({
    affected: z.number().int().min(0),
    operationId: uuidSchema.nullable(),
  })
  .strict();
export type UrlRedirectBulkResponse = z.infer<typeof urlRedirectBulkResponseSchema>;

/** One refusal or warning: its code and the details its sentence names. */
export const urlRedirectIssueSchema = z.object({
  code: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type UrlRedirectIssue = z.infer<typeof urlRedirectIssueSchema>;

/** `POST /rules/bulk/validate` (213 T140): the rules a disable or a delete would take out. */
export const urlRedirectBulkValidateBodySchema = z
  .object({
    ids: z.array(uuidSchema).min(1).max(1000),
    action: z.enum(['disable', 'delete']),
  })
  .strict();
export type UrlRedirectBulkValidateBody = z.infer<typeof urlRedirectBulkValidateBodySchema>;

/** What that change would leave behind. Warnings only: the change itself refuses what it must. */
export const urlRedirectBulkValidateResponseSchema = z.object({ warnings: z.array(urlRedirectIssueSchema) });
export type UrlRedirectBulkValidateResponse = z.infer<typeof urlRedirectBulkValidateResponseSchema>;

/** The target a rule resolves to, per language, from the last compile (or the validator). */
export const urlRedirectResolvedTargetSchema = z.object({
  languageCode: z.string().nullable(),
  location: z.string().nullable(),
});

export const urlRedirectValidateResponseSchema = z.object({
  refusals: z.array(urlRedirectIssueSchema),
  warnings: z.array(urlRedirectIssueSchema),
  normalizedSource: z.string().nullable(),
  resolvedTarget: z.array(urlRedirectResolvedTargetSchema),
});
export type UrlRedirectValidateResponse = z.infer<typeof urlRedirectValidateResponseSchema>;

/**
 * On `dropped_loop`: the other rules of the loop, by id, source as written and language, as the rules
 * are stored now (#3280). Empty for a rule that leads back to itself; absent when unknown.
 */
const loopWithSchema = z.array(z.object({ id: uuidSchema, source: z.string(), languageCode: z.string().nullable() }));

/** A rule as the admin API answers it (`urlRedirectRuleSchema`). */
export const urlRedirectRuleSchema = z.object({
  id: uuidSchema,
  salesChannelId: uuidSchema.nullable(),
  languageCode: z.string().nullable(),
  matchType: urlRedirectMatchTypeSchema,
  source: z.string(),
  sourceDisplay: z.string(),
  queryHandling: urlRedirectQueryHandlingSchema,
  applies: urlRedirectAppliesSchema,
  statusCode: urlRedirectStatusCodeSchema,
  target: urlRedirectTargetSchema,
  enabled: z.boolean(),
  note: z.string().nullable(),
  /** `product` and `blog`: a former key its owner keeps, read-only (T155). */
  origin: urlRedirectListedOriginSchema,
  tier: urlRedirectTierSchema,
  importId: uuidSchema.nullable(),
  hitCount: z.number().int().min(0),
  lastHitAt: z.string().nullable(),
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  health: urlRedirectHealthSchema,
  loopWith: loopWithSchema.optional(),
  /**
   * The entity's name, never its address, from its owner's `UrlAddressSource.labels`; present only
   * when the caller may see the entity under the owner's admin read rule (`admin-api.md` §1, T159).
   */
  targetLabel: z.string().optional(),
  /** `GET /rules/:id`, and a list row with an entity target: the target's address per language (`admin-api.md` §1, T156). */
  resolvedTarget: z.array(urlRedirectResolvedTargetSchema).optional(),
});
export type UrlRedirectRule = z.infer<typeof urlRedirectRuleSchema>;

const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

export const urlRedirectListQuerySchema = z
  .object({
    channelId: z.union([uuidSchema, z.literal('all')]).optional(),
    languageCode: z.string().min(1).max(16).optional(),
    matchType: urlRedirectMatchTypeSchema.optional(),
    origin: urlRedirectListedOriginSchema.optional(),
    statusCode: z.coerce.number().pipe(urlRedirectStatusCodeSchema).optional(),
    enabled: booleanQuery.optional(),
    health: urlRedirectHealthSchema.optional(),
    q: z.string().min(1).max(200).optional(),
    targetEntityType: urlRedirectEntityTypeSchema.optional(),
    targetEntityId: uuidSchema.optional(),
    sort: z.enum(['source', 'hits', 'lastHitAt', 'createdAt']).default('createdAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().max(512).optional(),
  })
  .strict();
export type UrlRedirectListQuery = z.infer<typeof urlRedirectListQuerySchema>;

export const urlRedirectListResponseSchema = z.object({
  data: z.array(urlRedirectRuleSchema),
  nextCursor: z.string().nullable(),
});

/** An entity type a rule's entity target may name: one registered in the address-source registry (T157). */
export const urlRedirectTargetEntityTypeSchema = z.object({ entityType: urlRedirectEntityTypeSchema }).strict();
export type UrlRedirectTargetEntityType = z.infer<typeof urlRedirectTargetEntityTypeSchema>;

/**
 * `GET /api/v1/admin/url-redirects/target-entity-types` (`admin-api.md` §1): every type whose
 * contributing module is present, ordered by `entityType`.
 */
export const urlRedirectTargetEntityTypeListResponseSchema = z.object({ data: z.array(urlRedirectTargetEntityTypeSchema) }).strict();
export type UrlRedirectTargetEntityTypeListResponse = z.infer<typeof urlRedirectTargetEntityTypeListResponseSchema>;

export const urlRedirectCheckUrlBodySchema = z
  .object({
    channelId: uuidSchema,
    url: z.string().min(1).max(4096),
  })
  .strict();
export type UrlRedirectCheckUrlBody = z.infer<typeof urlRedirectCheckUrlBodySchema>;

export const urlRedirectCheckUrlResponseSchema = z.object({
  /** The rule that answers the address on the channel, or `null`. */
  rule: urlRedirectRuleSchema.nullable(),
  decision: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('redirect'), status: z.number().int(), location: z.string() }),
      z.object({ kind: z.literal('gone') }),
      z.object({ kind: z.literal('entity'), status: z.number().int(), entityType: z.string(), entityId: z.string() }),
    ])
    .nullable(),
  /** A product or blog former key the address matches (read-only, kept by its owner). */
  formerKey: z.object({ entityType: z.string(), entityId: z.string() }).nullable(),
  /** Whether the address is a live page on the channel. */
  live: z.boolean(),
});
export type UrlRedirectCheckUrlResponse = z.infer<typeof urlRedirectCheckUrlResponseSchema>;

// ---------------------------------------------------------------------------
// The CSV row (`contracts/csv-format.md`)
// ---------------------------------------------------------------------------

const csvBoolean = z.enum(['true', 'false']);

export const urlRedirectCsvRowSchema = z
  .object({
    action: z.enum(['upsert', 'delete']).default('upsert'),
    channel: z.string().max(64).default(''),
    language: z.string().max(16).default(''),
    match: urlRedirectMatchTypeSchema.default('exact'),
    source: z.string().min(1).max(URL_REDIRECT_SOURCE_MAX),
    query: urlRedirectQueryHandlingSchema.default('ignore'),
    applies: urlRedirectAppliesSchema.default('always'),
    status: z.enum(['301', '302', '307', '308', '410']).default('301'),
    /** Absent ⇒ the import reads `path` or `url` from the target, and refuses any other target (issue #3129). */
    target_type: z.string().max(32).optional(),
    target: z.string().max(URL_REDIRECT_TARGET_MAX).optional(),
    keep_remainder: csvBoolean.default('false'),
    enabled: csvBoolean.default('true'),
    note: z.string().max(URL_REDIRECT_NOTE_MAX).default(''),
    /** Export only; ignored on import. */
    origin: urlRedirectListedOriginSchema.optional(),
    /** Export only; ignored on import. */
    id: z.string().optional(),
  })
  .strict()
  .superRefine((row, ctx) => {
    if (row.status === '410' || row.action === 'delete') return;
    if (!row.target) {
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'A target is required unless the status is 410.' });
    }
  });
export type UrlRedirectCsvRow = z.infer<typeof urlRedirectCsvRowSchema>;

export interface UrlRedirectExportFilter {
  readonly channelId?: string | 'all';
  readonly languageCode?: string;
  readonly origin?: UrlRedirectListedOrigin;
  readonly enabled?: boolean;
}

/** The columns of the URL redirects file, in the order an export writes them (`contracts/csv-format.md`). */
export const URL_REDIRECT_CSV_COLUMNS = [
  'action',
  'channel',
  'language',
  'match',
  'source',
  'query',
  'applies',
  'status',
  'target_type',
  'target',
  'keep_remainder',
  'enabled',
  'note',
  'origin',
  'id',
] as const;

/** The most data rows one URL redirects file may hold. */
export const URL_REDIRECT_IMPORT_ROWS_MAX = 100_000;

/** The rows a report lists before it counts the rest (`truncated`), as the products report does. */
export const URL_REDIRECT_IMPORT_REPORT_ROWS_MAX = 5_000;

export interface UrlRedirectImportReportRow {
  /** The row's position among the rows handed to the import, from 1. */
  readonly line: number;
  readonly outcome: 'created' | 'updated' | 'unchanged' | 'deleted' | 'refused' | 'skipped_read_only';
  readonly code?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  /** The warnings' stable codes: an integrator branches on these, never on the text. */
  readonly warnings?: readonly string[];
  /**
   * The refusal in the request's language ({@link UrlRedirectImportRulesOptions.language}): the
   * owner's own sentence for `code`, which stays beside it — an integrator branches on `code`.
   */
  readonly message?: string;
  /** Each warning of {@link warnings}, in the same order: its code and its sentence in the request's language. */
  readonly warningMessages?: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

export interface UrlRedirectImportReport {
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly deleted: number;
  readonly skipped: number;
  readonly refused: number;
  readonly rows: readonly UrlRedirectImportReportRow[];
  /** Listed rows left out after {@link URL_REDIRECT_IMPORT_REPORT_ROWS_MAX}. */
  readonly truncated?: number;
  /** The applied import, for its undo; absent on a dry run and on an apply that changed nothing. */
  readonly importId?: string;
}

/** One applied import, as `GET /api/v1/admin/url-redirects/imports` lists it (`contracts/admin-api.md` §2). */
export const urlRedirectImportSummarySchema = z.object({
  id: uuidSchema,
  fileName: z.string(),
  createdCount: z.number().int(),
  updatedCount: z.number().int(),
  deletedCount: z.number().int(),
  unchangedCount: z.number().int(),
  createdAt: z.string(),
  revertedAt: z.string().nullable(),
  /** Neither reverted nor past the 180 days its pre-state is kept. */
  revertible: z.boolean(),
});
export type UrlRedirectImportSummary = z.infer<typeof urlRedirectImportSummarySchema>;

export const urlRedirectImportListResponseSchema = z.object({ data: z.array(urlRedirectImportSummarySchema) });
export type UrlRedirectImportListResponse = z.infer<typeof urlRedirectImportListResponseSchema>;

/** What `POST /api/v1/admin/url-redirects/imports/:id/revert` answers: the rules restored, and those changed since. */
export const urlRedirectImportRevertResultSchema = z.object({
  reverted: z.number().int(),
  conflicts: z.array(z.object({ ruleId: uuidSchema, /** The rule's old address, as typed. */ sourceDisplay: z.string(), reason: z.string() })),
});
export type UrlRedirectImportRevertResult = z.infer<typeof urlRedirectImportRevertResultSchema>;

// ---------------------------------------------------------------------------
// Bulk deletions and their undo (`contracts/admin-api.md` §2a; owner ruling OD-1, research R-22)
// ---------------------------------------------------------------------------

/** Why a deleted rule was not restored by an undo (research R-22 §3). */
export const URL_REDIRECT_UNDO_CONFLICT_REASONS = ['source_taken', 'changed_since_operation', 'loop', 'chain', 'no_longer_valid'] as const;
export type UrlRedirectUndoConflictReason = (typeof URL_REDIRECT_UNDO_CONFLICT_REASONS)[number];

const undoConflictBase = {
  /** The deleted rule's id. */
  ruleId: uuidSchema,
  /** Its source as typed — never a target label, so a restricted administrator learns nothing of a hidden entity. */
  sourceDisplay: z.string(),
};

/**
 * A deleted rule an undo left as it is, with its reason and what the reason names: `source_taken`
 * the rule holding its old address, `loop` the cycle, `chain` the chain, `no_longer_valid` the code
 * a save would answer today. `changed_since_operation` names nothing.
 */
export const urlRedirectUndoConflictSchema = z.discriminatedUnion('reason', [
  z.object({ ...undoConflictBase, reason: z.literal('source_taken'), details: z.object({ ruleId: uuidSchema }).strict() }).strict(),
  z.object({ ...undoConflictBase, reason: z.literal('changed_since_operation') }).strict(),
  z.object({ ...undoConflictBase, reason: z.literal('loop'), details: z.object({ ruleIds: z.array(uuidSchema).min(1) }).strict() }).strict(),
  z.object({ ...undoConflictBase, reason: z.literal('chain'), details: z.object({ chain: z.array(uuidSchema).min(1) }).strict() }).strict(),
  z.object({ ...undoConflictBase, reason: z.literal('no_longer_valid'), details: z.object({ code: z.string().min(1) }).strict() }).strict(),
]);
export type UrlRedirectUndoConflict = z.infer<typeof urlRedirectUndoConflictSchema>;

/** An operation's undo state, over the whole operation: `reverted` once every deleted rule was restored by some call. */
export const urlRedirectUndoStatusSchema = z.enum(['none', 'reverted', 'partially_reverted']);
export type UrlRedirectUndoStatus = z.infer<typeof urlRedirectUndoStatusSchema>;

/** A bulk deletion as `GET /operations` lists it; its revert state is never answered. */
export const urlRedirectOperationSchema = z
  .object({
    id: uuidSchema,
    kind: z.literal('bulk_delete'),
    ruleCount: z.number().int().min(1),
    requestedByAdminUserId: uuidSchema.nullable(),
    /**
     * The administrator's name ("First Last", else the e-mail), deleted administrators included
     * (213 T160). `null` when the id is null, when `admin_users` is absent or when the id is unknown.
     */
    requestedByName: z.string().nullable(),
    undoStatus: urlRedirectUndoStatusSchema,
    undoneAt: z.string().nullable(),
    lastConflicts: z.array(urlRedirectUndoConflictSchema).nullable(),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .strict();
export type UrlRedirectOperation = z.infer<typeof urlRedirectOperationSchema>;

/** `GET /operations`: newest first, 50 a page by default and at most 200. */
export const urlRedirectOperationListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().max(512).optional(),
  })
  .strict();
export type UrlRedirectOperationListQuery = z.infer<typeof urlRedirectOperationListQuerySchema>;

export const urlRedirectOperationListResponseSchema = z
  .object({
    data: z.array(urlRedirectOperationSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type UrlRedirectOperationListResponse = z.infer<typeof urlRedirectOperationListResponseSchema>;

/** `POST /operations/:id/undo`: the status over the whole operation, the rules this call restored, and the rest. */
export const urlRedirectOperationUndoResponseSchema = z
  .object({
    operationId: uuidSchema,
    undoStatus: urlRedirectUndoStatusSchema,
    restored: z.number().int().min(0),
    conflicts: z.array(urlRedirectUndoConflictSchema),
  })
  .strict();
export type UrlRedirectOperationUndoResponse = z.infer<typeof urlRedirectOperationUndoResponseSchema>;

/** The options of `urlRedirectRuleCommandPort.importRules`. */
export interface UrlRedirectImportRulesOptions extends AggregateCommandOptions {
  /** Validate and report; write nothing. */
  readonly dryRun: boolean;
  /** Point each chain's head at its final target instead of refusing it (research R-12 step 4). */
  readonly flattenChains: boolean;
  /** Kept on the import row, for the list of imports. */
  readonly fileName: string;
  /**
   * The language the report's sentences are written in — the request's, as the error envelope
   * resolves it; English when absent. The codes are the same in every language.
   */
  readonly language?: TranslationLanguage;
}

/**
 * The query string of `POST /api/v1/admin/import/url-redirects` (the import/export centre;
 * `contracts/csv-format.md`): a dry run, chain flattening, and the uploaded file's name.
 */
export const urlRedirectImportQuerySchema = z
  .object({
    dryRun: z.enum(['true', 'false']).optional(),
    flattenChains: z.enum(['true', 'false']).optional(),
    fileName: z.string().trim().min(1).max(255).optional(),
  })
  .strict();
export type UrlRedirectImportQuery = z.infer<typeof urlRedirectImportQuerySchema>;

// ---------------------------------------------------------------------------
// The compiled map and the lazy resolve endpoint (`contracts/storefront-map.md` §2, §7)
// ---------------------------------------------------------------------------

const indexArray = z.array(z.number().int().min(0));

const mapShape = {
  formatVersion: z.literal(1),
  channelId: z.string(),
  revision: z.number().int().min(0),
  caseSensitive: z.boolean(),
  notFoundLog: z.boolean(),
  allowedHosts: z.array(z.string()),
  languages: z.array(z.string()),
  targets: z.array(z.string()),
  rules: z
    .object({
      id: z.array(z.string()),
      status: z.array(z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308), z.literal(410)])),
      target: z.array(z.number().int().min(-1)),
      language: z.array(z.string().nullable()),
      query: z.array(z.union([z.literal(0), z.literal(1), z.literal(2)])),
      keepRemainder: z.array(z.boolean()),
    })
    .strict(),
  exact: z.record(z.string(), indexArray),
  queryConditions: z.record(z.string(), z.array(z.tuple([z.string(), z.string()]))),
  prefixes: z.record(z.string(), indexArray),
  patterns: z.record(z.string(), indexArray),
  patternSources: z.record(z.string(), z.string()),
  automatic: indexArray.optional(),
};

/**
 * The public map — what `GET /api/v1/storefront/url-redirects/map` answers. **Refuses
 * `entityTargets`**: the lazy set never reaches the public payload (ruling OQ-6 as amended).
 */
export const compiledRedirectMapSchema = z.object(mapShape).strict();

/** The backend-only lazy set: the same shape, with the entities it asks owners about. */
export const lazyRedirectSetSchema = z
  .object({
    ...mapShape,
    entityTargets: z
      .record(z.string(), z.object({ entityType: urlRedirectEntityTypeSchema, entityId: z.string() }).strict())
      .optional(),
  })
  .strict();

export const urlRedirectResolveRequestSchema = z
  .object({
    path: z.string().min(1).max(2048),
    search: z.string().max(1024),
    language: z
      .object({
        code: z.string().min(1).max(16),
        logicalPath: z.string().min(1).max(2048),
        prefix: z.string().max(64),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type UrlRedirectResolveRequest = z.infer<typeof urlRedirectResolveRequestSchema>;
/** The resolve endpoint's body bound, in bytes. */
export const URL_REDIRECT_RESOLVE_BODY_LIMIT = 4096;

/** One answer for every negative case — `none` (FR-022b). */
export const urlRedirectResolveAnswerSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('redirect'),
      status: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)]),
      location: z.string(),
    })
    .strict(),
  z.object({ kind: z.literal('gone') }).strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);
export type UrlRedirectResolveAnswer = z.infer<typeof urlRedirectResolveAnswerSchema>;

// ---------------------------------------------------------------------------
// Telemetry and the not-found log (`contracts/storefront-map.md` §5, §8; `contracts/admin-api.md` §3)
// ---------------------------------------------------------------------------

/** The telemetry route's body bound, in bytes (§5). */
export const URL_REDIRECT_TELEMETRY_BODY_LIMIT = 65_536;
/** Rule hit entries per flush (§5). */
export const URL_REDIRECT_TELEMETRY_HITS_MAX = 2_000;
/** Not-found paths per flush (§5, §8). */
export const URL_REDIRECT_TELEMETRY_NOT_FOUND_MAX = 1_000;
/**
 * One entry's count in a flush, and a flush's dropped count, at most — what one storefront process
 * reaches in a flush interval. The backend caps each rule's and each path's total per flush there
 * too, after summing repeated entries.
 */
export const URL_REDIRECT_TELEMETRY_COUNT_MAX = 1_000_000;
/** What a stored hit count saturates at, in Redis and in Postgres: 2⁵³ − 1, the largest safe integer. */
export const URL_REDIRECT_TELEMETRY_STORED_MAX = 9_007_199_254_740_991;
/** The window the new-path quotas count in, and how often the counts are persisted (research R-10). */
export const URL_REDIRECT_TELEMETRY_WINDOW_MS = 300_000;
/** New paths a channel accepts per window, every caller together (ruling OQ-4). */
export const URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW = 2_000;
/** New paths one direct caller's address adds per channel per window (review 5). */
export const URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP = 200;
/** New paths every direct caller together adds per channel per window: a quarter of the budget (FR-033). */
export const URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW = 500;
/** The paths a channel's log keeps (ruling OQ-4). */
export const URL_REDIRECT_NOT_FOUND_PER_CHANNEL = 20_000;
/** A stored path's length; a longer one is cut there and marked `truncated` (data-model.md §4). */
export const URL_REDIRECT_NOT_FOUND_PATH_MAX = 512;

const telemetryCount = z.number().int().min(1).max(URL_REDIRECT_TELEMETRY_COUNT_MAX);

/**
 * `POST /api/v1/storefront/url-redirects/telemetry` (§5): one runtime's counts for the request's
 * channel since its last flush. Paths only — no query, and nothing about the visitor.
 */
export const urlRedirectTelemetryBodySchema = z
  .object({
    hits: z
      .array(z.object({ ruleId: z.string().min(1).max(64), count: telemetryCount, lastAt: z.iso.datetime() }).strict())
      .max(URL_REDIRECT_TELEMETRY_HITS_MAX)
      .default([]),
    notFound: z
      .array(
        z
          .object({
            path: z.string().min(1).max(URL_REDIRECT_SOURCE_MAX),
            count: telemetryCount,
            firstAt: z.iso.datetime(),
            lastAt: z.iso.datetime(),
          })
          .strict(),
      )
      .max(URL_REDIRECT_TELEMETRY_NOT_FOUND_MAX)
      .default([]),
    /** Not-found paths the sender's own bound dropped since its last flush. */
    dropped: z.number().int().min(0).max(URL_REDIRECT_TELEMETRY_COUNT_MAX).optional(),
  })
  .strict();
export type UrlRedirectTelemetryBody = z.infer<typeof urlRedirectTelemetryBodySchema>;

/** `GET /api/v1/admin/url-redirects/not-found` (admin-api.md §3). */
export const urlRedirectNotFoundQuerySchema = z
  .object({
    channelId: uuidSchema,
    q: z.string().min(1).max(200).optional(),
    /** Also list the entries dismissed, or resolved by a rule. */
    includeDismissed: booleanQuery.default(false),
    sort: z.enum(['hits', 'lastSeenAt']).default('hits'),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().max(512).optional(),
  })
  .strict();
export type UrlRedirectNotFoundQuery = z.infer<typeof urlRedirectNotFoundQuerySchema>;

/** One logged path (data-model.md §4): no column holds anything about a visitor. */
export const urlRedirectNotFoundEntrySchema = z
  .object({
    id: uuidSchema,
    salesChannelId: uuidSchema,
    path: z.string(),
    truncated: z.boolean(),
    hits: z.number().int().min(0),
    firstSeenAt: z.string(),
    lastSeenAt: z.string(),
    dismissedAt: z.string().nullable(),
    resolvedRuleId: uuidSchema.nullable(),
  })
  .strict();
export type UrlRedirectNotFoundEntry = z.infer<typeof urlRedirectNotFoundEntrySchema>;

export const urlRedirectNotFoundListResponseSchema = z
  .object({
    data: z.array(urlRedirectNotFoundEntrySchema),
    nextCursor: z.string().nullable(),
    /** New paths the channel's quotas dropped in the last 24 hours (FR-033). */
    droppedLastDay: z.number().int().min(0),
  })
  .strict();
export type UrlRedirectNotFoundListResponse = z.infer<typeof urlRedirectNotFoundListResponseSchema>;

/** One channel's last compile, for `GET /api/v1/admin/url-redirects/channels` (admin-api.md §4). */
export const urlRedirectChannelStatusSchema = z
  .object({
    salesChannelId: uuidSchema,
    code: z.string(),
    /** The channel's name by language; a screen names the channel by it, not by the code. */
    name: z.record(z.string(), z.string()),
    active: z.boolean(),
    anonymousAccess: z.boolean(),
    /** `null` until the channel first compiles. */
    revision: z.number().int().min(0).nullable(),
    compiledAt: z.string().nullable(),
    /** Since when the channel's compile fails; `null` once one succeeds (T150). The rules of `compiledAt` stay in force, and the compile is tried again every 15 minutes. */
    failedSince: z.string().nullable(),
    ruleCount: z.number().int().min(0),
    exactCount: z.number().int().min(0),
    patternCount: z.number().int().min(0),
    prefixCount: z.number().int().min(0),
    byteSize: z.number().int().min(0),
    /**
     * The compile's warnings; a channel-level warning has no rule id. Each names its rule by the
     * source as written and its language, read from the rule as stored now — both `null` on a
     * channel-level warning and for a rule deleted since the compile (designer review S12).
     */
    warnings: z.array(
      z
        .object({
          ruleId: z.string().nullable(),
          code: z.string(),
          sourceDisplay: z.string().nullable(),
          languageCode: z.string().nullable(),
          loopWith: loopWithSchema.optional(),
        })
        .strict(),
    ),
    truncatedWarnings: z.number().int().min(0),
    limits: z
      .object({
        rules: z.object({ used: z.number().int().min(0), max: z.number().int() }).strict(),
        patterns: z.object({ used: z.number().int().min(0), max: z.number().int() }).strict(),
      })
      .strict(),
  })
  .strict();
export type UrlRedirectChannelStatus = z.infer<typeof urlRedirectChannelStatusSchema>;

export const urlRedirectChannelStatusListResponseSchema = z.object({ data: z.array(urlRedirectChannelStatusSchema) }).strict();

// ---------------------------------------------------------------------------
// Events (`contracts/events-and-ports.md` §1) — internal, not offered to webhooks
// ---------------------------------------------------------------------------

export const URL_REDIRECTS_RULES_CHANGED_EVENT = 'url_redirects.rules.changed.v1';
export const URL_REDIRECTS_MAP_COMPILED_EVENT = 'url_redirects.map.compiled.v1';

const eventEnvelope = { eventId: z.string().min(1), occurredAt: z.string().min(1) };

/** Every committed rule Command; `null` ⇒ an all-channels rule changed. */
export const urlRedirectRulesChangedEventSchema = z
  .object({ ...eventEnvelope, salesChannelIds: z.array(uuidSchema).nullable() })
  .strict();
export type UrlRedirectRulesChangedEvent = z.infer<typeof urlRedirectRulesChangedEventSchema>;

/** A compile changed either tier. No revision: the event must not say which tier moved. */
export const urlRedirectMapCompiledEventSchema = z.object({ ...eventEnvelope, salesChannelId: uuidSchema }).strict();
export type UrlRedirectMapCompiledEvent = z.infer<typeof urlRedirectMapCompiledEventSchema>;

// ---------------------------------------------------------------------------
// The address-source registry (research R-19)
// ---------------------------------------------------------------------------

/** What a (language, logical path) pair is on a channel: a live address, or a former key its owner keeps. */
export type AddressClass = 'live' | 'former';

/** One current address of a tracked entity (research R-8). */
export interface TrackedAddress {
  readonly entityType: string;
  readonly entityId: string;
  readonly salesChannelId: string;
  readonly languageCode: string;
  /** Without the language prefix. */
  readonly logicalPath: string;
}

/** A former key an owner keeps (products, blog), for the read-only list and the export. */
export interface FormerAddress {
  readonly entityType: string;
  readonly entityId: string;
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly logicalPath: string;
  /** When the owner recorded the former key (ISO 8601): the read-only row's `createdAt` (T155). */
  readonly createdAt: string;
}

export interface FormerAddressPage {
  readonly items: readonly FormerAddress[];
  readonly next: string | null;
}

/** The storefront visitor a lazy resolve runs for; the owner applies its own audience rules. */
export interface StorefrontVisitorContext {
  readonly salesChannelId: string;
  readonly customerAccountId: string | null;
  readonly organizationId: string | null;
}

/** The administrator a key resolution or a label is asked for; the owner applies its visibility rules. */
export interface AdminViewerContext {
  readonly adminUserId: string | null;
}

/** An entity's addresses on a channel, per language, and whether anonymous visitors may see it. */
export interface CompiledEntityAddresses {
  readonly visibility: 'public' | 'restricted';
  /** language code → logical path. */
  readonly paths: ReadonlyMap<string, string>;
}

/** What {@link UrlAddressSource.changedIds} answers: entities, one channel's entities, or all of them. */
export type ChangedAddresses = readonly string[] | { readonly channelId: string } | '*';

/**
 * One entity type's addresses, contributed to `urlAddressSourceRegistry` by the module that owns
 * the entity (research R-19). A contribution descriptor, not a port: the two tracking methods and
 * `labels` are optional, and a source that declares `tracksMoves` must implement both tracking
 * methods ({@link parseUrlAddressSource}).
 */
export interface UrlAddressSource {
  readonly entityType: string;
  /** Events after which the map must recompile and the named entities be reconciled. */
  readonly changeEvents: readonly string[];
  /**
   * Optional (T089a): which entities of this type one of {@link UrlAddressSource.changeEvents}
   * may have moved, read from the event's payload by the owner, who alone knows its shape. `[]`:
   * the event cannot move an address, and nothing is reconciled for it. Ids: those entities, and
   * with them their dependents (`addressesOf` with `includeDependents`). A channel: every entity of
   * the type on that channel, and on no other (issue #2966). `'*'`: every entity of the type on every
   * channel. Without it, every change event reconciles the whole type.
   */
  changedIds?(event: string, payload: unknown): ChangedAddresses;
  /**
   * Optional (T144): whether one of {@link UrlAddressSource.changeEvents} may have changed what
   * {@link UrlAddressSource.compileAddresses} answers, an address or who may see it. `false` only for
   * a change the owner knows to be harmless; a change it does not know answers `true`. The rules are
   * not compiled for an event every source naming it answers `false` for. Without it, every change
   * event compiles.
   */
  mayChangeCompiled?(event: string, payload: unknown): boolean;
  /** `true` ⇒ `url_redirects` records automatic redirects for this type (research R-8). */
  readonly tracksMoves: boolean;
  /** Per id, its addresses and visibility on the channel; an id not on the channel is absent. */
  compileAddresses(channelId: string, ids: readonly string[]): Promise<ReadonlyMap<string, CompiledEntityAddresses>>;
  /** For the lazy resolve: the address if **this request's visitor** may see the entity, else `null`. */
  visibleAddress(request: StorefrontVisitorContext, id: string, languageCode: string): Promise<string | null>;
  /** Which of these pairs are a live address on the channel, or a former key kept by the owner. Key: `languageCode + '\n' + logicalPath`. */
  classifyPaths(
    channelId: string,
    items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
  ): Promise<ReadonlyMap<string, AddressClass>>;
  /** Entity ids from business keys, within the calling administrator's visibility. */
  resolveKeys(keys: readonly string[], viewer: AdminViewerContext): Promise<ReadonlyMap<string, string>>;
  /** Which of these ids the calling administrator may see, under the owner's own admin read rule. */
  visibleToAdmin(ids: readonly string[], viewer: AdminViewerContext): Promise<ReadonlySet<string>>;
  /**
   * Optional (T159): the entities' names in `languageCode` — or a name the owner has where it has
   * none in that language — for the ids of `ids` the calling administrator may see under the same
   * rule as {@link UrlAddressSource.visibleToAdmin}. A hidden or missing id is absent. A name, never
   * an address. Without it, a rule's `targetLabel` is absent for this type.
   */
  labels?(ids: readonly string[], viewer: AdminViewerContext, languageCode: string): Promise<ReadonlyMap<string, string>>;
  /** Which of these ids no longer exist. */
  missing(ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** Former keys the owner keeps (products, blog); empty for others. */
  formerAddresses(channelId: string | null, cursor: string | null, limit: number): Promise<FormerAddressPage>;
  /**
   * Optional: whether the owner answers its former keys with a redirect **now**. Products and blog
   * do only while `seo` is present; the keys are kept either way. Without it they always redirect.
   */
  redirectsFormerKeys?(): boolean;
  /**
   * Optional: the entity whose former key each of these pairs is on the channel, for the pairs
   * {@link UrlAddressSource.classifyPaths} answers `former`. Same key. Without it the redirect
   * tester names a former key and does not follow it.
   */
  formerKeyTargets?(
    channelId: string,
    items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
  ): Promise<ReadonlyMap<string, string>>;
  /** `tracksMoves` only: current addresses of these ids, plus — with `includeDependents` — their dependents'. */
  addressesOf?(ids: readonly string[], options: { readonly includeDependents: boolean }): Promise<readonly TrackedAddress[]>;
  /**
   * `tracksMoves` only: every current address on the channel, paged. A source may page whole
   * entities, so that one entity's languages never split across two pages: then a page holds more
   * than `limit` addresses when `limit` is smaller than an entity's number of languages (catalog's
   * `category` source pages whole categories, one category per page at the least).
   */
  listAddresses?(channelId: string, cursor: string | null, limit: number): Promise<{ readonly items: readonly TrackedAddress[]; readonly next: string | null }>;
}

/** The key `classifyPaths` answers under. */
export function addressClassKey(languageCode: string, logicalPath: string): string {
  return `${languageCode}\n${logicalPath}`;
}

const isFunction = (value: unknown): boolean => typeof value === 'function';

/**
 * Checks a contributed source's shape and returns it; throws with what is missing. The registry
 * refuses a `tracksMoves` source without `addressesOf` and `listAddresses`.
 */
export function parseUrlAddressSource<T extends UrlAddressSource>(source: T): T {
  const problems: string[] = [];
  if (!urlRedirectEntityTypeSchema.safeParse(source.entityType).success) problems.push(`entityType "${String(source.entityType)}"`);
  if (!Array.isArray(source.changeEvents)) problems.push('changeEvents');
  for (const method of ['compileAddresses', 'visibleAddress', 'classifyPaths', 'resolveKeys', 'visibleToAdmin', 'missing', 'formerAddresses'] as const) {
    if (!isFunction(source[method])) problems.push(method);
  }
  if (source.labels !== undefined && !isFunction(source.labels)) problems.push('labels (a method when present)');
  if (source.changedIds !== undefined && !isFunction(source.changedIds)) problems.push('changedIds (a method when present)');
  if (source.mayChangeCompiled !== undefined && !isFunction(source.mayChangeCompiled)) problems.push('mayChangeCompiled (a method when present)');
  if (source.redirectsFormerKeys !== undefined && !isFunction(source.redirectsFormerKeys)) problems.push('redirectsFormerKeys (a method when present)');
  if (source.formerKeyTargets !== undefined && !isFunction(source.formerKeyTargets)) problems.push('formerKeyTargets (a method when present)');
  if (source.tracksMoves) {
    if (!isFunction(source.addressesOf)) problems.push('addressesOf (required with tracksMoves)');
    if (!isFunction(source.listAddresses)) problems.push('listAddresses (required with tracksMoves)');
  }
  if (problems.length > 0) {
    throw new Error(`URL address source "${String(source.entityType)}" is incomplete: ${problems.join(', ')}.`);
  }
  return source;
}

/**
 * Container name: `urlAddressSourceRegistry`. Owner: `url_redirects`.
 *
 * A contribution registry: `catalog`, `cms`, `blog` and later modules push a source from a
 * contribution-only boot hook and declare `contributes-to`. It enumerates only sources whose
 * contributing module is effectively present; an absent owner's type is **unknown**, never
 * **missing** (research R-8).
 */
export interface UrlAddressSourceRegistryPort {
  register(source: UrlAddressSource, contributorModuleId: string): void;
}

// ---------------------------------------------------------------------------
// Ports published by `url_redirects` (`contracts/events-and-ports.md` §2)
// ---------------------------------------------------------------------------

/** A sitemap address the backend sitemap asks about (research R-11). */
export interface SitemapCandidate {
  readonly languageCode: string | null;
  readonly logicalPath: string;
  readonly rawPath: string;
}

/**
 * Container name: `urlRedirectMapPort`. Owner: `url_redirects`.
 *
 * The compiled **public** map of a channel, read by `seo` for its sitemaps (research R-11). The
 * lazy set is never answered (ruling R2, 2026-12-17): a sitemap lists live public pages only, and
 * a lazy rule never fires on one. Module off ⇒ `MODULE_DISABLED`; a caller resolves it only after
 * `effectiveState.isPresent('url_redirects')`, never in a `catch`.
 */
export interface UrlRedirectMapPort {
  /** The channel's public map, as the storefront receives it, or an empty map. */
  compiledFor(salesChannelId: string): Promise<CompiledRedirectMap>;
  /** Per candidate, whether a public rule in force on the channel would redirect it. Never a rule, a target or a tier. */
  redirectSources(salesChannelId: string, items: readonly SitemapCandidate[]): Promise<boolean[]>;
}

/**
 * Container name: `urlRedirectRuleReadPort`. Owner: `url_redirects`.
 *
 * The rules as rows of the URL redirects file (`contracts/csv-format.md`), for the import/export
 * centre's export (research R-16). Rows are what the **calling administrator** may see: a rule
 * whose entity target is hidden from them is left out and counted in `omittedNotVisible`, so no
 * hidden entity's id leaves through the file. After the rules come the former keys the products
 * and the blog keep on their own, as read-only rows (`origin` `product` or `blog`). Entity targets
 * are written as `target_type` and the entity's id.
 *
 * `rulesAtSources` (issue #2682) answers, for addresses an owner is about to make live, which rules
 * already sit at them — the read behind spec 214's redirect-shadow warning on category URL keys.
 * It is not filtered by the caller's visibility: it answers rule ids and `applies` only, never a
 * source, a target or a tier.
 *
 * Module off ⇒ `MODULE_DISABLED`; a consumer offers the export only while `url_redirects` is
 * effectively present and resolves the port per use.
 */
export interface UrlRedirectRuleReadPort {
  /** One page of rows, ordered by channel, language, match type and source; `next` is `null` after the last. */
  exportRows(
    filter: UrlRedirectExportFilter,
    cursor: string | null,
    limit: number,
  ): Promise<{ readonly rows: UrlRedirectCsvRow[]; readonly omittedNotVisible: number; readonly next: string | null }>;
  /**
   * Per item, in the order given, the enabled **exact** rules at that item's address on the
   * channel or on all channels, in the item's language or language-neutral (an item with no
   * language: language-neutral rules only). Each rule is compared with the path the storefront
   * matches it against: a **language rule** with the item's logical path (`/c/akku`); a
   * **language-neutral rule** with the item's page path in the browser, `storefrontPagePath` of the
   * logical path in the item's language (`/en/c/akku` where English sits under `/en`, `/c/akku`
   * for an unprefixed default language) — or with the logical path as given when the item has no
   * language. An item in a language the channel does not serve is answered by language rules
   * only. Paths compare as the channel's map compares them — normalised, case-folded unless the
   * channel is case-sensitive. A rule bound to a query
   * (`queryHandling` `match`) is not answered: it never fires on the bare address. Rules targeting
   * `exceptTarget` are left out. Each list is ordered by rule id; an address no rule sits at is `[]`.
   * Scoped to `salesChannelId`: another channel's rule is never answered. Rules are platform-global
   * (213 research R-14), so the channel is the boundary; there is no organisation to scope by.
   */
  rulesAtSources(
    salesChannelId: string,
    items: readonly RuleAtSourceItem[],
    exceptTarget?: { readonly entityType: string; readonly entityId: string },
  ): Promise<RuleAtSource[][]>;
}

/** One address asked of {@link UrlRedirectRuleReadPort.rulesAtSources}. */
export interface RuleAtSourceItem {
  readonly languageCode: string | null;
  readonly logicalPath: string;
}

/** One rule at an asked address: its id and when it fires, in 213's own values. */
export interface RuleAtSource {
  readonly ruleId: string;
  readonly applies: 'always' | 'if_not_found';
}

/**
 * Container name: `urlRedirectRuleCommandPort`. Owner: `url_redirects`.
 *
 * The rule aggregate's write port (`specs/conventions/module-composition.md` item 2a). Each call
 * runs **one** audited Command, `url_redirect.import`, with the ambient actor; **no permission is
 * checked** — the caller is the gate (the import/export centre's route gate is
 * `url_redirects:write`); call it after your own commit, as a transaction of its own.
 *
 * Every row is validated as a save is (the same validator and graph check, research R-12): a
 * refused row is reported, not thrown, and the other rows are applied. Business keys (a SKU, a
 * category slug path or bare Global key, a CMS page or blog slug) resolve only among the entities
 * the calling administrator may see; a hidden one is refused as an unknown one. A dry run writes
 * nothing and records nothing; an apply that changes nothing records nothing either.
 *
 * Module off ⇒ `MODULE_DISABLED`; the import/export centre withdraws the entity first, so the call
 * is not reached.
 */
export interface UrlRedirectRuleCommandPort {
  /** Upserts and deletes the rows by natural key; answers the report, with the import's id when it applied something. */
  importRules(rows: readonly UrlRedirectCsvRow[], options: UrlRedirectImportRulesOptions): Promise<UrlRedirectImportReport>;
}

/** Re-exported for the map's consumers. */
export type { CompiledRedirectMap, QueryPair };
