import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { SalesChannelCodeSchema } from './sales-channels.js';
import type { ScopeRef, ScopedSource, SeoProductDirectiveField, SeoProductMetaField } from './product-scope-model.js';
import type { ScopedFieldView } from './product-scoped-values.js';
import type { ScopedWriteOp } from './scoped-write-encoding.js';
import type { AggregateCommandOptions } from './aggregate-ports.js';
import type { SeoDirectiveStatus } from './seo-page-directives.js';
import { scopeRequestSchema } from './product-scopes.js';
import {
  SITEMAP_FILE_NAME_RE,
  sitemapAdminStateSchema,
  sitemapAdvertisedSchema,
  sitemapFailureCodeSchema,
  sitemapHostCheckStateSchema,
} from './seo-sitemap.js';

/**
 * SEO meta + sitemap contracts (T235 / FR-101, FR-102).
 *
 * The `entityType` enum is closed — only entities the storefront actually
 * renders public pages for can carry meta overrides.
 */

export const seoEntityTypeSchema = z.enum(['product', 'category', 'cms_page']);
export type SeoEntityType = z.infer<typeof seoEntityTypeSchema>;

export const resolvedMetaSchema = z.object({
  title: z.string(),
  description: z.string(),
  openGraph: z.object({
    title: z.string(),
    description: z.string(),
    image: z.string().nullable(),
  }),
  /** Whether the resolved values came from a stored override or the rule. */
  source: z.enum(['override', 'rule']),
  locale: z.string(),
});
export type ResolvedMeta = z.infer<typeof resolvedMetaSchema>;

export const seoMetaOverrideSchema = z.object({
  id: uuidSchema,
  entityType: seoEntityTypeSchema,
  entityId: uuidSchema,
  /** `null` = a sales channel row (feature 163). */
  locale: z.string().min(2).max(10).nullable(),
  /** Feature 163 — `null` = a language row, for every channel. */
  channelId: uuidSchema.nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  ogTitle: z.string().nullable(),
  ogDescription: z.string().nullable(),
  /** As written: an http(s) URL or a site-relative path ({@link ogImageUrlSchema}). */
  ogImageUrl: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});

/**
 * Where an override sits (feature 163, `contracts/seo-media-attachments.md` §1):
 * `locale` only = the language row, `channelId` only = the sales channel row,
 * both = the channel × language row. Naming **neither** keeps the meaning every
 * caller before feature 163 relied on — the `en-US` language row. Only a
 * `product` takes a `channelId`.
 */
export const seoMetaScopeQuerySchema = z.object({
  locale: z.string().min(2).max(10).optional(),
  channelId: uuidSchema.optional(),
});
export type SeoMetaScopeQuery = z.infer<typeof seoMetaScopeQuerySchema>;

/** SEO field lengths, a product's and a page's (`contracts/seo-ports.md` §2). Also exported from `product-scoped-values.ts`. */
export const SEO_PRODUCT_META_MAX = {
  title: 160,
  description: 400,
  ogTitle: 160,
  ogDescription: 400,
  ogImageUrl: 2048,
} as const;

/**
 * Feature 163 (checkpoint E security review, I5) — an Open Graph image URL: an
 * absolute `http(s)` URL or a site-relative path (`/…`, never `//…` or `/\…`). It is
 * written into every page's `og:image`, so no other scheme is accepted.
 */
export const ogImageUrlSchema = z
  .string()
  .max(SEO_PRODUCT_META_MAX.ogImageUrl)
  .refine(
    (value) => /^https?:\/\/[^\s/?#\\@]+(?:[/?#][^\s\\]*)?$/i.test(value) || /^\/(?![/\\])[^\s\\]*$/.test(value),
    { message: 'an http(s) URL or a path starting with a single /' },
  );

/**
 * `specs/220-page-robots-canonical/` — a page's robots directive, in the four *Default robots*
 * spellings; stored as written and interpreted only in
 * `packages/modules/seo/src/backend/services/robots-policy.ts`. Also exported from
 * `seo-page-directives.ts`.
 */
export const SEO_PAGE_ROBOTS_TOKENS = ['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW'] as const;
export const seoPageRobotsTokenSchema = z.enum(SEO_PAGE_ROBOTS_TOKENS);
/** A page's robots directive; `null` where it is stored means inherit. */
export type SeoPageRobotsToken = z.infer<typeof seoPageRobotsTokenSchema>;

export const upsertSeoMetaOverrideRequestSchema = z.object({
  /** Optional since feature 163 — see {@link seoMetaScopeQuerySchema} for the addressing rule. */
  locale: z.string().min(2).max(10).optional(),
  /** Feature 163 — the sales channel scope of a product override. */
  channelId: uuidSchema.optional(),
  title: z.string().min(1).max(SEO_PRODUCT_META_MAX.title).nullable().optional(),
  description: z.string().min(1).max(SEO_PRODUCT_META_MAX.description).nullable().optional(),
  ogTitle: z.string().min(1).max(SEO_PRODUCT_META_MAX.ogTitle).nullable().optional(),
  ogDescription: z.string().min(1).max(SEO_PRODUCT_META_MAX.ogDescription).nullable().optional(),
  ogImageUrl: ogImageUrlSchema.nullable().optional(),
  /** Feature 220 — the page's robots directive; `null` = inherit. */
  robots: seoPageRobotsTokenSchema.nullable().optional(),
  /**
   * Feature 220 — the canonical override cell (`self`, `<entityType>:<uuid>` or a storefront path;
   * `parseSeoCanonicalOverride`); `null` = inherit. Parsed by the route, which refuses a bad cell
   * with `422 SEO_CANONICAL_INVALID` and its reason.
   */
  canonical: z.string().nullable().optional(),
});
export type UpsertSeoMetaOverrideRequest = z.infer<typeof upsertSeoMetaOverrideRequestSchema>;

/**
 * Issue #2688 — the entities whose page head the storefront takes from `seo`'s overrides through
 * `GET /api/v1/storefront/seo/meta/:entityType/:entityId`. A product is not one of them: its
 * metadata reaches the product page inside `catalog`'s product read (`seoProductMetaPort`).
 */
export const storefrontSeoMetaEntityTypeSchema = z.enum(['category', 'cms_page']);
export type StorefrontSeoMetaEntityType = z.infer<typeof storefrontSeoMetaEntityTypeSchema>;

/**
 * The query of the storefront read. `language` is the language the page is served in — a CMS page
 * names the one the backend served it in; without it the request's `Accept-Language` is matched
 * against the sales channel's languages, as every other storefront read does.
 */
export const storefrontSeoMetaQuerySchema = z.object({
  language: z.string().min(2).max(10).optional(),
});
export type StorefrontSeoMetaQuery = z.infer<typeof storefrontSeoMetaQuerySchema>;

/**
 * The overrides in force for one category or CMS page at one language, field by field — the
 * values the admin meta editor shows as *resolved* where a field's source is not `derived`. A
 * `null` field has no override there (none was set, or it was set empty): the page keeps the value
 * it derives itself, exactly as with `seo` switched off.
 */
export const storefrontSeoMetaSchema = z.object({
  entityType: storefrontSeoMetaEntityTypeSchema,
  entityId: uuidSchema,
  /** The language the overrides were resolved at, as the request named or matched it. */
  language: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  ogTitle: z.string().nullable(),
  ogDescription: z.string().nullable(),
  /** An http(s) URL or a site-relative path ({@link ogImageUrlSchema}). */
  ogImageUrl: z.string().nullable(),
});
export type StorefrontSeoMeta = z.infer<typeof storefrontSeoMetaSchema>;

export const storefrontSeoMetaResponseSchema = z.object({ data: storefrontSeoMetaSchema });
export type StorefrontSeoMetaResponse = z.infer<typeof storefrontSeoMetaResponseSchema>;

/**
 * Issue #2688 — the signal that a category's or CMS page's SEO overrides changed. `seo` emits it
 * after a committed `seo_meta_override.upsert` / `.delete` of such a row, and answers it itself by
 * dropping the storefront's cached reads of each target
 * (`SEO_META_STOREFRONT_CACHE_TAGS.entity`). Any other write of those rows — a bulk import, its
 * undo — announces through the same event, at most {@link SEO_META_CHANGED_MAX_TARGETS} targets
 * per event. Internal to the process (the in-process EventBus), not a webhook.
 */
export const SEO_META_CHANGED_EVENT = 'seo.meta_override.changed';

/** The most targets one {@link SEO_META_CHANGED_EVENT} carries. */
export const SEO_META_CHANGED_MAX_TARGETS = 1000;

export const seoMetaChangedTargetSchema = z.object({
  entityType: storefrontSeoMetaEntityTypeSchema,
  entityId: uuidSchema,
});
export type SeoMetaChangedTarget = z.infer<typeof seoMetaChangedTargetSchema>;

export const seoMetaChangedEventSchema = z
  .object({
    eventId: z.string().min(1),
    occurredAt: isoDateTimeSchema,
    targets: z.array(seoMetaChangedTargetSchema).min(1).max(SEO_META_CHANGED_MAX_TARGETS),
  })
  .strict();
export type SeoMetaChangedEvent = z.infer<typeof seoMetaChangedEventSchema>;

/**
 * `targets` as the payloads of {@link SEO_META_CHANGED_EVENT}: repeats dropped, order kept, at most
 * {@link SEO_META_CHANGED_MAX_TARGETS} per event. A writer of many rows (a bulk import, its undo)
 * emits one event per chunk; none for no targets.
 */
export function chunkSeoMetaChangedTargets(targets: readonly SeoMetaChangedTarget[]): SeoMetaChangedTarget[][] {
  const seen = new Set<string>();
  const unique: SeoMetaChangedTarget[] = [];
  for (const target of targets) {
    const key = `${target.entityType}:${target.entityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ entityType: target.entityType, entityId: target.entityId });
  }
  const chunks: SeoMetaChangedTarget[][] = [];
  for (let start = 0; start < unique.length; start += SEO_META_CHANGED_MAX_TARGETS) {
    chunks.push(unique.slice(start, start + SEO_META_CHANGED_MAX_TARGETS));
  }
  return chunks;
}

export const sitemapStatusSchema = z.object({
  generatedAt: isoDateTimeSchema.nullable(),
  byteSize: z.number().int().nonnegative().nullable(),
  urlCount: z.number().int().nonnegative().nullable(),
});
export type SitemapStatus = z.infer<typeof sitemapStatusSchema>;

/**
 * Per-channel sitemap row returned by the admin list endpoint
 * (`GET /api/v1/admin/seo/sitemap`). One row per active sales channel —
 * each carries its own sitemap (regenerate, preview and download act on a
 * single channel) and its own resolved storefront URL. `generatedAt` is when the
 * served sitemap was built; `urlCount` and `byteSize` are totals over its files.
 */
export const sitemapChannelStatusSchema = sitemapStatusSchema.extend({
  salesChannelCode: z.string(),
  salesChannelName: z.string(),
  storefrontUrl: z.string(),
  storefrontUrlSource: z.enum(['setting', 'env', 'fallback']),
  state: sitemapAdminStateSchema,
  advertised: sitemapAdvertisedSchema,
  lastFailedAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  /** `null` when the last build or refresh succeeded. */
  failureCode: sitemapFailureCodeSchema.nullable(),
  /** With `source_missing`: the content type that has no source, and the module that should contribute it. */
  missingSource: z.object({ type: z.string(), contributorModuleId: z.string() }).nullable(),
  servedGeneratedAt: isoDateTimeSchema.nullable(),
  /** Age of the served sitemap in seconds, at the time of the answer. */
  servedAgeSeconds: z.number().int().nonnegative().nullable(),
  /** The host storefront sitemap requests reported, against the configured one. */
  hostCheck: z.object({
    state: sitemapHostCheckStateSchema,
    configuredHost: z.string().nullable(),
    seenHost: z.string().nullable(),
    lastMismatchAt: isoDateTimeSchema.nullable(),
    lastMatchAt: isoDateTimeSchema.nullable(),
  }),
  fileCount: z.number().int().nonnegative(),
  indexUrl: z.string().url(),
  /** Other active channels whose storefront address has the same host. */
  sharedHostWith: z.array(z.string()),
});
export type SitemapChannelStatus = z.infer<typeof sitemapChannelStatusSchema>;

/** One file of a channel's served sitemap (`GET /api/v1/admin/seo/sitemap/:channelCode/files`). */
export const sitemapChannelFileSchema = z.object({
  name: z.string().regex(SITEMAP_FILE_NAME_RE),
  type: z.string(),
  part: z.number().int().min(1),
  contributorModuleId: z.string(),
  urlCount: z.number().int().nonnegative(),
  byteSize: z.number().int().nonnegative(),
  lastModified: isoDateTimeSchema,
  renderedAt: isoDateTimeSchema,
  /** The contributor is installed but switched off: kept by every build, not served. */
  withheld: z.boolean(),
});
export type SitemapChannelFile = z.infer<typeof sitemapChannelFileSchema>;

export const sitemapChannelFilesResponseSchema = z.object({ data: z.array(sitemapChannelFileSchema) });
export type SitemapChannelFilesResponse = z.infer<typeof sitemapChannelFilesResponseSchema>;

export const sitemapChannelListResponseSchema = z.object({
  data: z.array(sitemapChannelStatusSchema),
});
export type SitemapChannelListResponse = z.infer<typeof sitemapChannelListResponseSchema>;

/** The channel's rule for category and catalogue listings narrowed by filters. */
export const storefrontListingRobotsPolicySchema = z.object({
  /**
   * The number of filters ({@link listingFilterCount}) from which a listing state is
   * `noindex, follow`; `null` = never.
   */
  noindexFromFilterCount: z.number().int().min(1).nullable(),
});
export type StorefrontListingRobotsPolicy = z.infer<typeof storefrontListingRobotsPolicySchema>;

/**
 * A sales channel's default robots policy, as the storefront reads it from
 * `GET /api/v1/storefront/seo/robots-policy`.
 *
 * Two booleans and nothing else. The operator's choice is stored by `seo` as a
 * token (`NOINDEX, FOLLOW` …); that spelling is the module's own and never
 * crosses the wire, so a consumer branches on `index` and `follow` and the
 * stored vocabulary can change without a storefront noticing.
 *
 * **Strict about what it reads, tolerant of what it does not know.** `index`
 * and `follow` must both be present and must both be booleans: a storefront
 * validates the answer against this schema and treats a body that fails it as
 * unreadable, and a policy with half of it missing is not one to guess at.
 *
 * A member this schema does not name is **dropped, not refused**. A storefront
 * is deployed separately from its backend and is usually the older of the two;
 * were an unknown member a failure, the first backend release to add a field
 * here would make every storefront already in the field read the answer as
 * unreadable — and a freshly started one would then serve a `noindex` channel
 * with no directive at all, with nothing to say why. Additive changes to this
 * response are therefore safe by construction, and a consumer never sees a
 * member it was not written for.
 */
export const storefrontRobotsPolicySchema = z.object({
  /** `false` asks search engines not to index the channel's storefront. */
  index: z.boolean(),
  /** `false` asks search engines not to follow the links on its pages. */
  follow: z.boolean(),
  /** The rule for filtered listings. Absent from an older backend: no filter-threshold rule. */
  listings: storefrontListingRobotsPolicySchema.optional(),
});
export type StorefrontRobotsPolicy = z.infer<typeof storefrontRobotsPolicySchema>;

export const storefrontRobotsPolicyResponseSchema = z.object({
  data: storefrontRobotsPolicySchema,
});
export type StorefrontRobotsPolicyResponse = z.infer<typeof storefrontRobotsPolicyResponseSchema>;

/** A listing whose states the rule for filtered listings covers. */
export type ListingSurface = 'category' | 'catalog';

/**
 * How many filters a listing state has: its attribute filter values, each counted once per
 * attribute, plus one when it has a price bound. The order, the page size, the view, the page and
 * the cursor are not filters.
 */
export function listingFilterCount(input: {
  readonly attributeFilters: Readonly<Record<string, readonly string[]>>;
  readonly hasPriceBound: boolean;
}): number {
  const values = Object.values(input.attributeFilters).reduce((count, list) => count + new Set(list).size, 0);
  return values + (input.hasPriceBound ? 1 : 0);
}

/** Whether a request's `q` is a text query: present and not only blanks, in any of its repetitions. */
export function listingHasQuery(q: string | readonly string[] | undefined): boolean {
  if (q === undefined) return false;
  return (typeof q === 'string' ? [q] : q).some((one) => one.trim() !== '');
}

/**
 * Whether a listing state is `noindex, follow`, with no canonical link and no language alternates
 * (`specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §3):
 *
 *  - `/catalog` with a text query always is, whatever the policy and without one: it shows the
 *    search page's results and follows the search page's rule (FR-075);
 *  - a category or `/catalog` with at least `noindexFromFilterCount` filters is (FR-070);
 *  - nothing else is; without a policy only the query rule applies (FR-074).
 *
 * A filter landing page is not a listing state: it is indexed whatever its number of filter values,
 * so a storefront never asks this about one (FR-019).
 */
export function listingIsNoindex(
  input: {
    readonly surface: ListingSurface;
    readonly attributeFilters: Readonly<Record<string, readonly string[]>>;
    readonly hasPriceBound: boolean;
    readonly q: string | readonly string[] | undefined;
  },
  policy: { readonly noindexFromFilterCount: number | null } | undefined,
): boolean {
  if (input.surface === 'catalog' && listingHasQuery(input.q)) return true;
  const threshold = policy?.noindexFromFilterCount ?? null;
  return threshold !== null && listingFilterCount(input) >= threshold;
}

/**
 * The most an operator may save as custom `robots.txt` instructions or as
 * additional `llms.txt` content, per sales channel: 64 KiB of UTF-8.
 *
 * **Bytes, not characters** — it bounds the file a crawler downloads, and one
 * character is up to four bytes. The `seo` module refuses a larger text when
 * it is saved. Search engines read the first 500 KiB of a `robots.txt`; the
 * system-generated rules are under 1 KiB, so the whole file stays well inside
 * that.
 */
export const CRAWLER_TEXT_MAX_BYTES = 65_536;

/** In `unreadable`: the channel's default robots — `index` and `follow` — is not known. */
export const CRAWLER_FILES_UNREADABLE_POLICY = 'policy';
/** In `unreadable`: the channel's additional `llms.txt` content is not known. */
export const CRAWLER_FILES_UNREADABLE_LLMS_TXT = 'llmsTxtAdditional';

/**
 * What a sales channel's crawler files are built from, as the storefront reads
 * it from `GET /api/v1/storefront/seo/crawler-files`.
 *
 * The two texts are the values resolved for the channel — its own, else the
 * all-channels value, else empty — **exactly as stored**: the backend changes
 * no character of them, line breaks included. What a served file does with
 * them is {@link composeCrawlerFile}'s to say.
 *
 * `index` and `follow` repeat the robots policy so that a file whose existence
 * depends on it needs one read rather than two.
 *
 * ## `unreadable` — the parts of the answer fail apart
 *
 * `robots.txt` reads the texts and never the policy; `llms.txt` reads all of
 * it. Were one unreadable stored value to fail the whole answer, a channel
 * whose *Default robots* row holds a value nobody can interpret would lose its
 * `robots.txt` — a file that row has no say in. So the backend answers `200`
 * and **names** what it could not read:
 *
 *  * {@link CRAWLER_FILES_UNREADABLE_POLICY} — `index` and `follow` are then
 *    both `false`, the restrictive reading, and mean "not known";
 *  * {@link CRAWLER_FILES_UNREADABLE_LLMS_TXT} — `llmsTxtAdditional` is then
 *    `''` and means "not known".
 *
 * A file that needs a named member treats it as unknown and is not served; a
 * file that does not is unaffected. The member is optional and additive: a
 * backend older than it never sends it (it failed the whole answer instead),
 * and a storefront older than it ignores it — and reads neither of the two
 * members it can name, which is why those two, and only those, may be answered
 * this way. `robotsTxtCustom` is read by every storefront that has this
 * endpoint, so an unreadable one still fails the whole answer: a `200` with an
 * empty text would be a `robots.txt` that silently omits an operator's rules.
 *
 * It is a list of names, not a closed enum, so that a later backend can name
 * something else without an earlier storefront finding the answer unreadable.
 *
 * Strict about the members it names and tolerant of any it does not, for the
 * reason given at {@link storefrontRobotsPolicySchema}. The `max` on the texts
 * is in characters and is deliberately the looser test: a text within the byte
 * limit never has more characters than that, so a longer one did not come
 * through the door that enforces the limit, and a storefront treats the answer
 * as unreadable rather than serve it.
 */
export const storefrontCrawlerFilesSchema = storefrontRobotsPolicySchema.omit({ listings: true }).extend({
  /** The operator's `robots.txt` instructions, or `''`. */
  robotsTxtCustom: z.string().max(CRAWLER_TEXT_MAX_BYTES),
  /** The operator's additional `llms.txt` content, or `''`. */
  llmsTxtAdditional: z.string().max(CRAWLER_TEXT_MAX_BYTES),
  shop: z.object({
    /** The channel's configured shop name, or `''` when none is set. */
    name: z.string(),
  }),
  /** The members above that could not be read. Absent means none. */
  unreadable: z.array(z.string()).optional(),
  /**
   * Whether the channel is open to anonymous visitors
   * (`specs/154-sales-channel-access/`). `false` is a store with nothing
   * public: its `robots.txt` disallows everything and names no sitemap, and
   * its `llms.txt` names the store and lists nothing — whatever the texts and
   * the policy above say. The texts are still answered as stored.
   *
   * Optional and additive: a backend older than it never sends it, and its
   * channels are all open; a consumer reads its absence as `true`.
   */
  anonymousAccess: z.boolean().optional(),
  /**
   * The channel's sitemap index, or `null` when the channel advertises none: it
   * is closed, its default robots forbids indexing or cannot be read, or nobody
   * configured its storefront address. Absent from an older backend.
   */
  sitemapUrl: z.string().url().nullable().optional(),
});
export type StorefrontCrawlerFiles = z.infer<typeof storefrontCrawlerFilesSchema>;

export const storefrontCrawlerFilesResponseSchema = z.object({
  data: storefrontCrawlerFilesSchema,
});
export type StorefrontCrawlerFilesResponse = z.infer<typeof storefrontCrawlerFilesResponseSchema>;

/**
 * A crawler file: the part the storefront generates, then the part an operator
 * wrote.
 *
 * One function, shared by the storefront that serves the file and by the Admin
 * UI that previews it, so the two cannot come to disagree about the join.
 *
 *  * `extra` empty or made only of whitespace → `base`, **byte for byte**. An
 *    instance nobody configured serves exactly what it generated.
 *  * otherwise → `base` ending in one line break, one blank line, `extra`, one
 *    line break.
 *
 * ## What happens to `extra` — the definition of "verbatim"
 *
 * Every character of it is kept, unchanged and in order — indentation,
 * trailing spaces, blank lines, comments, anything that is not a line break at
 * all. Two things are normalised, and both are about line breaks:
 *
 *  * **every line break is served as a line feed**, whether it was stored as
 *    `LF`, `CRLF` or a lone `CR`. A browser's text field sends `LF`; the
 *    settings API stores what it is sent, so a client that sends `CRLF` stores
 *    `CRLF`. Without this, one file would carry two conventions — the
 *    generated part's and the operator's — and the same text would be served
 *    as different bytes depending on which client saved it;
 *  * **line breaks at the end of the text become exactly one**, so the file
 *    always ends with a single line break.
 *
 * And one thing is removed that is not a line break: **a single byte order
 * mark (`U+FEFF`) at the very start of the text.** Editors put one there
 * unseen. Served, it is glued to the first line, and a crawler does not
 * recognise `\uFEFFUser-agent: …` as the start of a group — so the rules
 * under it attach to the group above, which is the generated one for every
 * crawler, and a `Disallow: /` written for one crawler would close the site
 * to all of them. Exactly one, and only there: a second one, or one anywhere
 * else in the text, is the operator's character like any other.
 *
 * `base` is never altered apart from the line breaks it ends with.
 *
 * ## Its cost is proportional to the text
 *
 * It runs for every request of a public file, on text an operator saved, so
 * it must not be possible to write a text that makes it slow. The trailing
 * line breaks are therefore counted from the end rather than matched with
 * `/\n+$/`: that pattern re-scans a run of line breaks from each of its
 * positions when the run is not at the end, and took four and a half seconds
 * on 64 KiB of them — during which a single-threaded server answers nobody.
 * `seo.test.ts` holds the function to a time bound on such texts.
 */
export function composeCrawlerFile(base: string, extra: string): string {
  const written = extra.charCodeAt(0) === BYTE_ORDER_MARK ? extra.slice(1) : extra;
  if (written.trim().length === 0) return base;
  // One pass, no backtracking: a `\r` is consumed with the `\n` after it, if any.
  const text = withoutTrailingLineFeeds(written.replace(/\r\n?/g, '\n'));
  return `${withoutTrailingLineFeeds(base)}\n\n${text}\n`;
}

const BYTE_ORDER_MARK = 0xfeff;
const LINE_FEED = 0x0a;

/** `text` without the line feeds it ends with. Linear in their number. */
function withoutTrailingLineFeeds(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === LINE_FEED) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/**
 * The response header by which a storefront says it serves crawler files the
 * way `specs/144-seo-search-engine-robots/` describes — it joins the
 * operator's text to its own rules and answers `?part=system` with its own
 * rules alone.
 *
 * A storefront is deployed separately from its backend and is often the older
 * of the two. One that predates the feature ignores `?part=system` and answers
 * its whole file, which looks exactly like an answer; the header is how the
 * preview tells the two apart instead of showing a file that storefront will
 * never serve.
 */
export const CRAWLER_FILES_CAPABILITY_HEADER = 'X-Endora-Crawler-Files';

/** The crawler file a preview is asked for. */
export const adminCrawlerFileSchema = z.enum(['robots', 'llms']);
export type AdminCrawlerFile = z.infer<typeof adminCrawlerFileSchema>;

/**
 * What `GET /api/v1/admin/seo/crawler-files/preview` is asked
 * (`specs/144-seo-search-engine-robots/contracts/admin-surfaces.md` §3).
 *
 * **Two members, both closed, and neither is an address.** The backend makes a
 * request to a storefront on the caller's behalf, so what the caller may say
 * is which of two files and which sales channel — a code, in the shape every
 * channel code has. Where the request goes is the channel's configured
 * storefront address and nothing a caller sends; the object is strict so that
 * a member nobody declared is refused rather than ignored, and adding one is a
 * visible change to this schema.
 */
export const adminCrawlerFilePreviewQuerySchema = z.strictObject({
  file: adminCrawlerFileSchema,
  /**
   * The sales channel to preview. Absent means the **system default channel**,
   * which always exists — it is what an administrator who may read settings
   * but may not list sales channels asks for (FR-045). There is still no
   * cross-channel file: the answer names the one channel it is about.
   */
  salesChannelCode: SalesChannelCodeSchema.optional(),
});
export type AdminCrawlerFilePreviewQuery = z.infer<typeof adminCrawlerFilePreviewQuerySchema>;

/**
 * What became of asking the channel's storefront for the part it generates.
 *
 *  * `ok` — it answered, and said it serves crawler files the current way;
 *  * `storefront-outdated` — it answered without
 *    {@link CRAWLER_FILES_CAPABILITY_HEADER}: it predates the feature, serves
 *    its own rules alone and applies none of the `seo` crawler settings;
 *  * `not-served` — `llms` only: the storefront serves no such file for the
 *    channel;
 *  * `storefront-unreachable` — no usable answer. Deliberately one state for a
 *    refusal, a timeout, a redirect, an error status, an answer that is not
 *    plain text and one that is too large: the endpoint tells an administrator
 *    whether the preview can be shown, not what is listening at an address;
 *  * `address-unknown` — no storefront address is configured for the channel,
 *    and no request was made.
 */
export const adminCrawlerFilePreviewStateSchema = z.enum([
  'ok',
  'storefront-outdated',
  'not-served',
  'storefront-unreachable',
  'address-unknown',
]);
export type AdminCrawlerFilePreviewState = z.infer<typeof adminCrawlerFilePreviewStateSchema>;

/** States whose answer carries no storefront-generated part at all. */
const STATES_WITHOUT_BASE: readonly AdminCrawlerFilePreviewState[] = [
  'not-served',
  'storefront-unreachable',
  'address-unknown',
];

/**
 * The preview of one sales channel's crawler file.
 *
 * `base` is the part the storefront generates, as that storefront answered it
 * a moment ago — never a copy the backend keeps (FR-041). It is `null`
 * whenever it was not obtained, so a consumer cannot show remembered or
 * invented rules as current (FR-042); the schema holds the two to each other.
 *
 * `savedExtra` is the operator's stored text as it resolves for the channel,
 * character for character. The Admin UI joins the two with
 * {@link composeCrawlerFile}, the function the storefront serves with.
 *
 * `base` is text a remote server sent. A consumer renders it as text.
 */
export const adminCrawlerFilePreviewSchema = z
  .object({
    file: adminCrawlerFileSchema,
    salesChannelCode: SalesChannelCodeSchema,
    state: adminCrawlerFilePreviewStateSchema,
    base: z.string().nullable(),
    /** The stored text that resolves for the channel, or `''`. */
    savedExtra: z.string(),
    /** Where that text comes from: the channel's own value, the all-channels value, or neither. */
    savedExtraSource: z.enum(['channel', 'global', 'default']),
    /** The codes of the channels holding a value of their own for the setting. */
    channelsWithOwnValue: z.array(SalesChannelCodeSchema),
    /** The channel's saved *Default robots*, as the storefront reads it. */
    policy: storefrontRobotsPolicySchema,
    storefront: z.object({
      /** The address the channel's storefront is taken to be at. */
      url: z.string(),
      /**
       * `setting` — the channel's own configured address; `env` — the
       * deployment-wide one, shared by every channel; `fallback` — neither is
       * configured.
       */
      source: z.enum(['setting', 'env', 'fallback']),
    }),
  })
  .superRefine((preview, ctx) => {
    if (preview.state === 'ok' && preview.base === null) {
      ctx.addIssue({ code: 'custom', path: ['base'], message: 'state "ok" carries the base' });
    }
    if (STATES_WITHOUT_BASE.includes(preview.state) && preview.base !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['base'],
        message: `state "${preview.state}" obtained no base and must not carry one`,
      });
    }
  });
export type AdminCrawlerFilePreview = z.infer<typeof adminCrawlerFilePreviewSchema>;

export const adminCrawlerFilePreviewResponseSchema = z.object({
  data: adminCrawlerFilePreviewSchema,
});
export type AdminCrawlerFilePreviewResponse = z.infer<typeof adminCrawlerFilePreviewResponseSchema>;

/**
 * Feature 174 (`specs/174-product-editor-scope-switcher/contracts/seo-ports.md`; research R9,
 * R21) — product metadata at the three product scopes: Global (no channel, no locale),
 * Channel (channel, no locale) and Channel × language. There is no locale-only product row any
 * more (FR-010). `SeoProductMetaField` is declared once, in `product-scope-model.ts`.
 */

/** Where an effective metadata value came from; `derived` = the product page's own fallback. */
export type SeoProductMetaSource = ScopedSource | 'derived';

export interface SeoProductMetaValues {
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImageUrl: string | null;
}

/**
 * `GET /api/v1/admin/seo/meta/product/:entityId` query — `catalog:read` (FR-093). The scope
 * request every scoped read takes (`scopeRequestSchema`, resolved with `scopeFromRequest`): no
 * locale-only scope.
 */
export const seoProductMetaQuerySchema = scopeRequestSchema;
export type SeoProductMetaQuery = z.infer<typeof seoProductMetaQuerySchema>;

/**
 * Container name: `seoProductMetaPort`. Owner: `seo` (feature 163 R13, rewritten by 174).
 *
 * `catalog` declares the edge as degrades-without and probes `seo`'s presence before resolving
 * it; with `seo` off the product editor shows no SEO section (FR-092).
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503).
 */
export interface SeoProductMetaPort {
  /**
   * Storefront: effective values at (C, L) along C×L → C → G, then the caller's derived
   * fallback. A field whose effective source is an empty override (`set_empty`) also takes the
   * derived value (owner round 6).
   */
  resolveForProduct(input: {
    productId: string;
    channelId: string;
    languageCode: string;
    fallback: SeoProductMetaValues;
  }): Promise<SeoProductMetaValues & { sources: Record<SeoProductMetaField, SeoProductMetaSource> }>;
  /** Admin: each field's view at one scope; an invalid scope → `422 SCOPE_INVALID`, never an empty view. */
  readScoped(productId: string, scope: ScopeRef): Promise<Record<SeoProductMetaField, ScopedFieldView<string>>>;
  /**
   * Spec 220 (`contracts/directives-api.md` §3) — the page directives at one scope: each field's view
   * (the canonical as its §1 cell) and the canonical override's state on the scope's channel(s) —
   * every active channel serving the product at Global, the channel's languages at Channel, the one
   * language at Channel × language. An invalid scope → `422 SCOPE_INVALID`, as {@link readScoped}.
   */
  readDirectivesScoped(productId: string, scope: ScopeRef): Promise<SeoProductDirectivesScoped>;
  /**
   * Overview: every scope holding a product row, with the metadata fields it holds and (spec 220) the
   * page directives it holds — a list of its own, so `fields` keeps its element type.
   */
  listScopesForProduct(productId: string): Promise<
    Array<{ channelId: string | null; languageCode: string | null; fields: SeoProductMetaField[]; directives: SeoProductDirectiveField[] }>
  >;
}

/**
 * Every product field `seoProductMetaWritePort` writes: the five metadata fields and, since spec 220,
 * the page directives.
 */
export type SeoProductWritableField = SeoProductMetaField | SeoProductDirectiveField;

/** Spec 220 — {@link SeoProductMetaPort.readDirectivesScoped}'s answer, as the product SEO read carries it. */
export interface SeoProductDirectivesScoped {
  scoped: Record<SeoProductDirectiveField, ScopedFieldView<string>>;
  status: SeoDirectiveStatus[];
}

/**
 * Spec 216 — the displayed length above which a title (60) or a description (160) is likely cut in a
 * search result. A file import warns above it (`seo_display_length`) and never refuses.
 */
export const SEO_TITLE_DISPLAY_LENGTH = 60;
export const SEO_DESCRIPTION_DISPLAY_LENGTH = 160;

/**
 * Spec 216 (FR-060; `specs/216-seo-metadata-import-export/contracts/ports.md` §11.1) — one SEO value
 * column of an import/export file. Data only: how the column's stored value is read and how an
 * import cell is checked belong to `seo`, in its binding of the same `field`.
 */
export interface SeoFileColumn {
  /** The value's key in `seo`'s audit projection of an override and in the read port's `values` maps. */
  readonly field: string;
  /** As the file spells it: the products file's family (`seo:title`), or the sheet's header (`title`). */
  readonly column: string;
  /** 1-based order among the file's SEO value columns; exports write them in this order. */
  readonly position: number;
  /** `NULL` in the file: the deliberately empty value, or refused `not_emptyable`. */
  readonly nullCell: 'empty_value' | 'not_emptyable';
  /** Above this many characters the import report warns (`seo_display_length`); never a refusal. */
  readonly displayLength?: number;
}

/**
 * Spec 216 (FR-060; `contracts/products-csv-seo.md` §1a) — the products file's SEO columns. Each
 * exists at Global, Channel and Channel × language and as source-locale columns (the scope suffixes
 * are the products grammar's). Every rule about "the SEO columns" of the products file — the header
 * grammar, the text and formula guard, the counts, the warnings, the profile opt-in, the off state,
 * `catalog`'s import branch and the export order — reads this table, so a column added here needs
 * no other change. Typed as rows, never `as const`: a row added later changes a value, not a type.
 */
export const SEO_PRODUCT_FILE_COLUMNS: readonly SeoFileColumn[] = Object.freeze([
  Object.freeze({ field: 'title', column: 'seo:title', position: 1, nullCell: 'empty_value', displayLength: SEO_TITLE_DISPLAY_LENGTH }),
  Object.freeze({ field: 'description', column: 'seo:description', position: 2, nullCell: 'empty_value', displayLength: SEO_DESCRIPTION_DISPLAY_LENGTH }),
  Object.freeze({ field: 'ogTitle', column: 'seo:ogTitle', position: 3, nullCell: 'empty_value' }),
  Object.freeze({ field: 'ogDescription', column: 'seo:ogDescription', position: 4, nullCell: 'empty_value' }),
  Object.freeze({ field: 'ogImageUrl', column: 'seo:ogImageUrl', position: 5, nullCell: 'empty_value' }),
  Object.freeze({ field: 'robots', column: 'seo:robots', position: 6, nullCell: 'not_emptyable' }),
  Object.freeze({ field: 'canonical', column: 'seo:canonical', position: 7, nullCell: 'not_emptyable' }),
] satisfies SeoFileColumn[]);

/**
 * Spec 216 — a products-file SEO column family: `seo:<field>` for any row of
 * {@link SEO_PRODUCT_FILE_COLUMNS}. Open, not a closed set: a later row is a family with no type change.
 */
export type SeoColumnFamily = `seo:${string}`;

/** Spec 216 (`contracts/ports.md` §11.3) — one product SEO cell for {@link SeoProductMetaWritePort.checkCells}. */
export interface SeoProductCellCheck {
  readonly productId: string;
  readonly scope: ScopeRef;
  /** A `field` of {@link SEO_PRODUCT_FILE_COLUMNS} (`title`, …). */
  readonly field: string;
  readonly op: ScopedWriteOp<string>;
}

/**
 * The answer for one checked cell: accepted with the op to write and compare (normalised), or refused
 * with its reason — a code reported as text (`too_long`, `unsafe_url`, `inherit_at_global`,
 * `not_supported`, and whatever code a later column's check answers).
 */
export type SeoCellCheckAnswer =
  | { readonly ok: true; readonly op: ScopedWriteOp<string> }
  | { readonly ok: false; readonly code: string };

/** A field's own value at a scope for an audit before-state: a text, an empty override, or none. */
export type SeoProductMetaOwnValue = { own: string | { empty: true } } | { inherited: true };

/**
 * Spec 216 (`contracts/ports.md` §1) — one stored product override row: its address and every value it
 * holds, keyed by the projection key of `seo`'s audit state of an override (`title`, …, and a later
 * column's key), as stored; an inherited key is absent. A row holding nothing is still listed, with
 * `values: {}`. A key the caller has no column for is the caller's to skip.
 */
export interface SeoProductOverrideRow {
  productId: string;
  channelId: string | null;
  languageCode: string | null;
  values: Readonly<Record<string, SeoProductMetaOwnValue>>;
}

/**
 * Container name: `seoMetaOverrideReadPort`. Owner: `seo` (spec 216, research R-5).
 *
 * The read port of the SEO metadata override aggregate. Reads only; no permission checked — the
 * caller is the gate.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503).
 */
export interface SeoMetaOverrideReadPort {
  /**
   * Every product override row, own values only, ordered by (productId, channelId, languageCode) —
   * a missing channel or language first — and paged by an opaque cursor (`null` for the first page;
   * `next: null` after the last). At most `limit` rows a page (1 – 1 000). For `catalog`'s products
   * export: orphan filtering (a channel the product left, a language the channel dropped) is the
   * caller's, which owns the membership rule.
   */
  listProductOverrides(cursor: string | null, limit: number): Promise<{ rows: SeoProductOverrideRow[]; next: string | null }>;
  /**
   * The SEO metadata sheet's rows: every stored override of a category that is not deleted, active or
   * not, and of an existing CMS page, one holding nothing included. Ordered by page type, key and
   * language and paged by an opaque cursor, `null` for the first page; `next: null` after the last.
   * Each call reads the keys of every page with an override, so ask for few large pages.
   */
  exportSheetRows(cursor: string | null, limit: number): Promise<{ rows: SeoMetaExportRow[]; next: string | null }>;
}

/**
 * Container name: `seoProductMetaWritePort`. Owner: `seo` (feature 174, FR-091), registered by T121.
 *
 * Writes product metadata **on the caller's EntityManager**: no fork, no flush, no audit entry,
 * no event — `catalog`'s save Command commits or rolls the rows back with its own. `catalog`
 * resolves it with `lazyPort` inside the Command only when the save changes SEO, and declares the
 * edge `refuses-without`.
 *
 * Row mapping: G = (no channel, no locale); C = (channel, no locale); C×L = (channel, locale).
 * `set` → the column holds the value; `empty` → `''`; `inherit` → `NULL`, and a row whose every
 * column — the page directives included — is `NULL` is deleted. Refuses (`422 SCOPED_VALUE_INVALID`)
 * `inherit` at Global, an over-long value (title 160, description 400, OG title 160, OG description
 * 400, image URL 2048) and an image URL that is not `http:` / `https:` or carries credentials
 * (`unsafe_url`).
 *
 * Spec 220 (`specs/220-page-robots-canonical/contracts/directives-api.md` §3) — it also takes the
 * page directives, `robots` (one of `SEO_PAGE_ROBOTS_TOKENS`) and `canonical` (a §1 cell, read back
 * as the same cell). Neither takes an empty override (`not_emptyable`); at Global the neutral
 * *Index, follow* and `self` stand for no directive. A canonical cell with a §1 problem, one naming
 * the product being written, or one naming a page that does not exist is refused with
 * `fields[].field = 'seo:canonical'`, reason `invalid`, the message naming the specific reason.
 *
 * **No scope check:** it writes any scope it is given — membership and the channel's languages are
 * the caller's to check (`catalog`'s save resolves the scope first; a duplicate writes the copy's
 * scopes in the same transaction).
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503).
 */
export interface SeoProductMetaWritePort<EM = unknown> {
  /**
   * The current own values of the named fields at `scope`, for the caller's audit before-state:
   * one entry per named field — `{ own: text }`, `{ own: { empty: true } }` for an empty override,
   * `{ inherited: true }` for no own value there; `own` is never `null`
   * (`contracts/seo-ports.md` §2). A field this port does not store throws a plain `Error` (a
   * programming error, never a refusal), rather than answering `{ inherited: true }` (spec 216).
   */
  readWithin(
    em: EM,
    input: { productId: string; scope: ScopeRef; fields: SeoProductWritableField[] },
  ): Promise<Partial<Record<SeoProductWritableField, SeoProductMetaOwnValue>>>;
  /**
   * Applies `changes` at `scope` inside the caller's transaction and answers the own values before
   * and after. A value it refuses throws `SCOPED_VALUE_INVALID` (422) naming `seo.<field>` and the
   * reason; an op other than `set`, `empty` or `inherit` is `invalid`. A change to a field this port
   * does not store throws a plain `Error` (a programming error) rather than being dropped (spec 216).
   */
  applyWithin(
    em: EM,
    input: {
      productId: string;
      scope: ScopeRef;
      changes: Partial<Record<SeoProductWritableField, ScopedWriteOp<string>>>;
    },
  ): Promise<{ before: Record<string, unknown>; after: Record<string, unknown> }>;
  /**
   * Spec 216 (FR-061, FR-062; `specs/216-seo-metadata-import-export/contracts/ports.md` §11.3) —
   * checks product SEO cells before any write, each on its own: one refusal never refuses another
   * cell. Reads only and writes nothing, on no transaction of the caller's. Stored data a check needs
   * is looked up once per page type per call, at most 1 000 ids per read; a page whose owner module
   * is off does not exist for a check. Answers in input order; a field it does not know is
   * `not_supported`. {@link applyWithin} keeps its own checks as the defence.
   *
   * **If it throws** (a read failing, a binding's bug), the caller's whole call fails before
   * anything is written: `catalog`'s `importProducts` calls it once, before any row's plan or
   * Command, so no row of that call is imported, on the dry run as on the import. A refusal of one
   * cell is an answer, never a throw.
   */
  checkCells(input: { cells: readonly SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]>;
}

// ────────────────────────────────────────────────────────────────────
// The SEO metadata sheet — categories and CMS pages (spec 216, PR-3)
// ────────────────────────────────────────────────────────────────────

/** The most data rows one SEO sheet import takes; above it the whole file is refused (`400`). */
export const SEO_META_SHEET_ROWS_MAX = 50_000;
/** How many of the most recent SEO sheet imports are listed and can still be undone. */
export const SEO_META_IMPORT_UNDO_DEPTH = 20;
/** The most entries an SEO sheet report or undo answer lists of one kind; its counts are whole. */
export const SEO_META_IMPORT_LIST_MAX = 1_000;

/**
 * Spec 216 (FR-060; `contracts/seo-meta-sheet.md` §2a) — the sheet's value columns, after its four
 * identity columns. Every rule about "the sheet's SEO columns" reads this table, so a column added
 * here needs no other change. `NULL` is refused in each: a category or CMS page has no deliberately
 * empty value. Typed as rows, never `as const`: a row added later changes a value, not a type.
 */
export const SEO_META_SHEET_VALUE_COLUMNS: readonly SeoFileColumn[] = Object.freeze([
  Object.freeze({ field: 'title', column: 'title', position: 5, nullCell: 'not_emptyable', displayLength: SEO_TITLE_DISPLAY_LENGTH }),
  Object.freeze({ field: 'description', column: 'description', position: 6, nullCell: 'not_emptyable', displayLength: SEO_DESCRIPTION_DISPLAY_LENGTH }),
  Object.freeze({ field: 'ogTitle', column: 'ogTitle', position: 7, nullCell: 'not_emptyable' }),
  Object.freeze({ field: 'ogDescription', column: 'ogDescription', position: 8, nullCell: 'not_emptyable' }),
  Object.freeze({ field: 'ogImageUrl', column: 'ogImageUrl', position: 9, nullCell: 'not_emptyable' }),
  Object.freeze({ field: 'robots', column: 'robots', position: 10, nullCell: 'not_emptyable' }),
  Object.freeze({ field: 'canonical', column: 'canonical', position: 11, nullCell: 'not_emptyable' }),
] satisfies SeoFileColumn[]);

/** The sheet's header: the identity columns, then {@link SEO_META_SHEET_VALUE_COLUMNS} by position. */
export const SEO_META_SHEET_COLUMNS: readonly string[] = Object.freeze([
  'entity_type',
  'id',
  'key',
  'language',
  ...[...SEO_META_SHEET_VALUE_COLUMNS].sort((a, b) => a.position - b.position).map((column) => column.column),
]);

/**
 * What one value cell of the sheet asks for. An empty cell is not sent, and `NULL` is refused before
 * the port: a category or a CMS page has no deliberately empty value.
 */
export type SeoSheetCellOp = { readonly op: 'set'; readonly value: string } | { readonly op: 'inherit' };

/**
 * One data row of the sheet, its position the array index. The identity is the file's own text,
 * unchecked: a page type, id, key or language that names nothing is a refusal in the report
 * ({@link SeoMetaOverrideCommandPort.importOverrides}), never a thrown error.
 */
export interface SeoMetaSheetRow {
  /** `category` or `cms_page`; anything else refuses the row. */
  readonly entityType: string;
  /** The page's id. It wins over `key`. */
  readonly id?: string;
  /** The category's Global URL key, or the CMS page's own slug. */
  readonly key?: string;
  readonly language: string;
  /** The non-empty value cells, keyed by the `field` of {@link SEO_META_SHEET_VALUE_COLUMNS}. */
  readonly cells: Readonly<Record<string, SeoSheetCellOp>>;
}

/** One stored override as the sheet's export writes it. */
export interface SeoMetaExportRow {
  readonly entityType: 'category' | 'cms_page';
  readonly id: string;
  /** The category's Global URL key, or the CMS page's own slug. */
  readonly key: string;
  readonly language: string;
  /** Every value of the row, keyed by its field, as stored; `null` = inherits. A reader skips a field it has no column for. */
  readonly values: Readonly<Record<string, string | null>>;
}

export const seoMetaImportOutcomesSchema = z.object({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  refused: z.number().int().nonnegative(),
});
export type SeoMetaImportOutcomes = z.infer<typeof seoMetaImportOutcomesSchema>;

/**
 * What {@link SeoMetaOverrideCommandPort.importOverrides} answers. Positions are 0-based row
 * indexes. The three lists hold at most {@link SEO_META_IMPORT_LIST_MAX} entries each; `truncated`,
 * present when a refusal list was cut, says how many refusals there were. The outcomes are whole.
 */
export const seoMetaImportReportSchema = z.object({
  dryRun: z.boolean(),
  outcomes: seoMetaImportOutcomesSchema,
  /** The applied import's id; `null` on a dry run or when nothing changed. */
  importId: uuidSchema.nullable(),
  errors: z.array(z.object({ index: z.number().int().nonnegative(), code: z.string() })),
  fieldErrors: z.array(z.object({ index: z.number().int().nonnegative(), column: z.string(), code: z.string() })),
  truncated: z.object({ errors: z.number().int().nonnegative(), fieldErrors: z.number().int().nonnegative() }).optional(),
  warnings: z.array(
    z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('seo_display_length'),
        column: z.string(),
        limit: z.number().int().positive(),
        rows: z.number().int().positive(),
        firstIndexes: z.array(z.number().int().nonnegative()),
      }),
      z.object({ kind: z.literal('language_not_offered'), language: z.string(), rows: z.number().int().positive() }),
      z.object({ kind: z.literal('key_differs'), index: z.number().int().nonnegative() }),
    ]),
  ),
});
export type SeoMetaImportReport = z.infer<typeof seoMetaImportReportSchema>;

/** Whether an import was undone: not at all, whole, or all but its conflicts. */
export const seoMetaImportUndoStatusSchema = z.enum(['none', 'reverted', 'partially_reverted']);
export type SeoMetaImportUndoStatus = z.infer<typeof seoMetaImportUndoStatusSchema>;

export const seoMetaImportSchema = z.object({
  id: uuidSchema,
  createdAt: isoDateTimeSchema,
  fileName: z.string().nullable(),
  /** The administrator who imported; `null` when nobody signed in did. */
  importedByAdminUserId: uuidSchema.nullable(),
  /** That administrator's name; `null` while `admin_users` is off. */
  importedByName: z.string().nullable(),
  counts: seoMetaImportOutcomesSchema,
  /** `false` once an undo restored anything or met only deleted pages, or beyond the {@link SEO_META_IMPORT_UNDO_DEPTH} most recent. */
  revertible: z.boolean(),
  undoStatus: seoMetaImportUndoStatusSchema,
  revertedAt: isoDateTimeSchema.nullable(),
});
export type SeoMetaImport = z.infer<typeof seoMetaImportSchema>;

/** `GET /api/v1/admin/seo/meta-imports` — the most recent imports, newest first. */
export const seoMetaImportListResponseSchema = z.object({ data: z.array(seoMetaImportSchema) });
export type SeoMetaImportListResponse = z.infer<typeof seoMetaImportListResponseSchema>;

export const seoMetaImportRevertResultSchema = z.object({
  /** Overrides back in the state before the import. */
  reverted: z.number().int().nonnegative(),
  /** Overrides left as they are; whole, while `conflicts` lists at most {@link SEO_META_IMPORT_LIST_MAX}. */
  conflictCount: z.number().int().nonnegative(),
  conflicts: z.array(
    z.object({
      entityType: storefrontSeoMetaEntityTypeSchema,
      entityId: uuidSchema,
      /** What the export writes into the sheet's `key` column; `null` when the page is gone. */
      key: z.string().nullable(),
      language: z.string(),
      reason: z.enum(['changed_since_operation', 'missing']),
    }),
  ),
  undoStatus: seoMetaImportUndoStatusSchema,
});
export type SeoMetaImportRevertResult = z.infer<typeof seoMetaImportRevertResultSchema>;

/** `POST /api/v1/admin/seo/meta-imports/:id/revert`. */
export const seoMetaImportRevertResponseSchema = z.object({ data: seoMetaImportRevertResultSchema });
export type SeoMetaImportRevertResponse = z.infer<typeof seoMetaImportRevertResponseSchema>;

/**
 * Container name: `seoMetaOverrideCommandPort`. Owner: `seo` (spec 216, research R-9).
 *
 * The aggregate write port of the category and CMS-page SEO overrides
 * (`specs/conventions/module-composition.md` item 2a): one audited Command per method with the
 * ambient actor; no permission is checked, the caller is the gate; called after the caller's own
 * commit.
 *
 * **Owner off:** resolving this port throws `ModuleDisabledError` (503).
 */
export interface SeoMetaOverrideCommandPort {
  /**
   * Checks the rows against stored data (page, language, values) and, unless `dryRun`, writes the
   * accepted ones in one `seo_meta_override.import` Command. A refused row or cell is in the report
   * and never thrown; the row's other cells apply. A dry run reads only, and a run that changes
   * nothing records nothing (`importId: null`). More than {@link SEO_META_SHEET_ROWS_MAX} rows is
   * `400 VALIDATION_FAILED`.
   *
   * `expectedVersion` is ignored: the aggregate has no version. An override changed while the
   * import runs keeps every value the file does not name.
   */
  importOverrides(
    rows: readonly SeoMetaSheetRow[],
    options: AggregateCommandOptions & { readonly dryRun: boolean; readonly fileName?: string },
  ): Promise<SeoMetaImportReport>;
}
