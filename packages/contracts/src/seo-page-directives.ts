import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { seoEntityTypeSchema, type SeoEntityType, seoPageRobotsTokenSchema, type SeoPageRobotsToken } from './seo.js';
import { httpsTargetHost, isProtectedPath, normalizeRequestPath } from './url-redirect-matcher.js';

/**
 * Per-page robots directives and canonical overrides — `specs/220-page-robots-canonical/`
 * `contracts/directives-api.md` §1, §2, §4 and §5.
 *
 * A product, category or CMS page may carry, beside its SEO title and description, a robots
 * directive and a canonical override. `seo` stores both and answers, per channel and language,
 * which of them is in force; `resolvePageHead` (`seo-page-head.ts`) turns that answer into the
 * page's head.
 */

// ---------------------------------------------------------------------------
// §1 Values
// ---------------------------------------------------------------------------

// The robots tokens live in `seo.ts`, beside the upsert request that carries them, so that file
// does not import this one (which imports `seoEntityTypeSchema` from it); they are re-exported here.
export { SEO_PAGE_ROBOTS_TOKENS, seoPageRobotsTokenSchema, type SeoPageRobotsToken } from './seo.js';

/**
 * The robots directive a file's cell names, in any letter case; `null` for anything else. Nothing is
 * trimmed, as in {@link parseSeoCanonicalOverride}. A file is written with the token itself.
 */
export function readSeoPageRobotsCell(cell: string): SeoPageRobotsToken | null {
  const parsed = seoPageRobotsTokenSchema.safeParse(cell.toUpperCase());
  return parsed.success ? parsed.data : null;
}

/** The longest canonical override path, as written. */
export const SEO_CANONICAL_OVERRIDE_MAX_LENGTH = 2048;

/**
 * A canonical override as written and exported: one string, the same in the API, the editors and a
 * file.  'self' | '<entityType>:<uuid>' (product, category, cms_page) | '/<storefront path>'
 * A path is kept as written, language prefix included (`/en/c/drills`); no absolute address.
 */
export type SeoCanonicalOverride =
  | { readonly kind: 'self' }
  | { readonly kind: 'entity'; readonly entityType: SeoEntityType; readonly entityId: string }
  | { readonly kind: 'path'; readonly path: string };

/**
 * Why a canonical override cell is refused.
 *
 * @extensible unknown values: show the cell as refused, without a reason.
 */
export type SeoCanonicalProblem = 'malformed' | 'unsafe_path' | 'has_query' | 'protected_path' | 'too_long';

const SELF = 'self';

/**
 * Pure. The path checks are the path half of spec 213's guard in `url-redirect-matcher.ts`:
 * `httpsTargetHost(path, []) === null` (a single leading `/`, no `//`, `/\`, backslash, control
 * character or dot segment, plain or percent-encoded), `isProtectedPath` over the normalised
 * segments; plus no `?`, no `#`, at most {@link SEO_CANONICAL_OVERRIDE_MAX_LENGTH} characters. An
 * absolute address is `malformed`: accepting one would need the allowed-host list and a
 * host-stripping step for no capability a path lacks.
 *
 * Nothing is trimmed: a cell with surrounding blanks is `malformed`. An identity id is read in
 * either case and answered in lower case, as PostgreSQL stores a `uuid`.
 */
export function parseSeoCanonicalOverride(
  cell: string,
): { readonly ok: true; readonly value: SeoCanonicalOverride } | { readonly ok: false; readonly problem: SeoCanonicalProblem } {
  if (cell.length > SEO_CANONICAL_OVERRIDE_MAX_LENGTH) return { ok: false, problem: 'too_long' };
  if (cell === SELF) return { ok: true, value: { kind: 'self' } };
  if (cell.startsWith('/')) {
    const problem = pathProblem(cell);
    return problem === null ? { ok: true, value: { kind: 'path', path: cell } } : { ok: false, problem };
  }
  const colon = cell.indexOf(':');
  if (colon < 0) return { ok: false, problem: 'malformed' };
  const entityType = seoEntityTypeSchema.safeParse(cell.slice(0, colon));
  const entityId = cell.slice(colon + 1);
  if (!entityType.success || !uuidSchema.safeParse(entityId).success) return { ok: false, problem: 'malformed' };
  return { ok: true, value: { kind: 'entity', entityType: entityType.data, entityId: entityId.toLowerCase() } };
}

function pathProblem(path: string): SeoCanonicalProblem | null {
  if (httpsTargetHost(path, []) !== null) return 'unsafe_path';
  if (path.includes('?') || path.includes('#')) return 'has_query';
  const normalized = normalizeRequestPath(path, { caseSensitive: false });
  if (normalized === null) return 'unsafe_path';
  if (isProtectedPath(normalized.preserved)) return 'protected_path';
  return null;
}

/** The cell {@link parseSeoCanonicalOverride} reads back as `value`. */
export function formatSeoCanonicalOverride(value: SeoCanonicalOverride): string {
  switch (value.kind) {
    case 'self':
      return SELF;
    case 'entity':
      return `${value.entityType}:${value.entityId}`;
    case 'path':
      return value.path;
  }
}

/**
 * `details` of `422 SEO_CANONICAL_INVALID` (`contracts/directives-api.md` §2): the cell's problem, or
 * an identity target that is the page itself (`target_self`) or that does not exist
 * (`target_missing`). Reachability is reported by the status, never refused.
 */
export const seoCanonicalInvalidDetailsSchema = z.object({
  /**
   * @extensible unknown values: show the cell as refused, without a reason.
   */
  reason: z.enum(['malformed', 'unsafe_path', 'has_query', 'protected_path', 'too_long', 'target_self', 'target_missing']),
});
export type SeoCanonicalInvalidDetails = z.infer<typeof seoCanonicalInvalidDetailsSchema>;

// ---------------------------------------------------------------------------
// §2 Status of an override, per channel and language
// ---------------------------------------------------------------------------

export const seoCanonicalInactiveReasonSchema = z.enum([
  'target_missing',
  'target_unavailable',
  'target_self',
  'target_noindex',
  'target_canonicalised',
  'target_redirected',
  'target_language',
]);
/**
 * Why a canonical override is not active (`contracts/page-head-resolution.md` §4).
 *
 * @extensible unknown values: show the override as not active, without a reason.
 */
export type SeoCanonicalInactiveReason = z.infer<typeof seoCanonicalInactiveReasonSchema>;

/** The page an override names. */
const seoDirectiveTargetSchema = z.object({ entityType: seoEntityTypeSchema, entityId: uuidSchema });

/**
 * An override's state on one channel in one language, as the admin `GET` reports it. For a
 * category or CMS page language row: one element per channel that serves the page in that language.
 */
export const seoDirectiveStatusSchema = z.object({
  channelId: uuidSchema,
  /** The channel's code, for an editor whose administrator cannot list the channels; absent from a backend that does not report it. */
  channelCode: z.string().optional(),
  languageCode: z.string(),
  canonical: z.discriminatedUnion('state', [
    z.object({ state: z.literal('none') }),
    z.object({
      state: z.literal('active'),
      path: z.string(),
      /** `false` only for a path that is no product, category or CMS page address there (ruling OQ-1). */
      verified: z.boolean(),
      /** The page the override names there: its identity target, or the page a path is the address of; `null` for an unverified path. */
      target: seoDirectiveTargetSchema.nullable(),
    }),
    z.object({
      state: z.literal('inactive'),
      reason: seoCanonicalInactiveReasonSchema,
      target: seoDirectiveTargetSchema.nullable(),
    }),
  ]),
  /** The version is excluded (not listed, not an alternate) — P `noindex` or C active. */
  excluded: z.boolean(),
  /**
   * The page's own robots directive in force there is `noindex`, so an *active* canonical has no
   * effect: search engines drop the page and ignore where it points (spec FR-004). Absent from a
   * backend that does not report it.
   */
  pageNoindex: z.boolean().optional(),
  /** The page is the CMS page chosen as home: its directives have no effect (spec FR-018). */
  isHome: z.boolean(),
});
export type SeoDirectiveStatus = z.infer<typeof seoDirectiveStatusSchema>;

// ---------------------------------------------------------------------------
// §4 Storefront read: GET /api/v1/storefront/seo/directives/:entityType/:entityId
// ---------------------------------------------------------------------------

/** One page's directives at the request's channel and language; maps one to one onto `PageHeadDirectives`. */
export const storefrontPageDirectivesSchema = z.object({
  entityType: seoEntityTypeSchema,
  entityId: uuidSchema,
  language: z.string(),
  defaultLanguage: z.string(),
  robots: z.object({ index: z.boolean(), follow: z.boolean() }).nullable(),
  /** The active override target's address in `language`, prefixed; `null` = none or inactive. */
  canonicalPath: z.string().nullable(),
  excludedLanguages: z.array(z.string()),
});
export type StorefrontPageDirectives = z.infer<typeof storefrontPageDirectivesSchema>;

export const storefrontPageDirectivesResponseSchema = z.object({ data: storefrontPageDirectivesSchema });
export type StorefrontPageDirectivesResponse = z.infer<typeof storefrontPageDirectivesResponseSchema>;

// ---------------------------------------------------------------------------
// §5 Change event (internal)
// ---------------------------------------------------------------------------

/**
 * The signal that a page's robots directive or canonical override changed, for the written page and
 * every page whose stored canonical names it by identity. `seo` emits it after commit and answers it
 * itself: it drops the storefront's cached directives of each target and marks the sitemap.
 * Internal to the process (the in-process EventBus), not a webhook.
 */
export const SEO_PAGE_DIRECTIVES_CHANGED_EVENT = 'seo.page_directives.changed';

/** The most targets one {@link SEO_PAGE_DIRECTIVES_CHANGED_EVENT} carries. */
export const SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS = 1000;

export const seoPageDirectivesChangedEventSchema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    targets: z.array(seoDirectiveTargetSchema).min(1).max(SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS),
    /** `null` = every channel. */
    salesChannelIds: z.array(uuidSchema).nullable(),
  })
  .strict();
export type SeoPageDirectivesChangedEvent = z.infer<typeof seoPageDirectivesChangedEventSchema>;
