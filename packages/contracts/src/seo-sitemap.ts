import { z } from 'zod';
import { isoDateTimeSchema } from './common.js';
import type { SeoEntityType } from './seo.js';
import type { ChannelUrlFacts } from './storefront-language-path.js';
import type { AddressClass } from './url-redirects.js';

/**
 * A sales channel's sitemap: the source registry its owners contribute to, the public answers the
 * storefront serves it from, and the index document (`specs/217-sitemap-index/contracts/`).
 *
 * This file names **no** sitemap type and **no** change event (FR-081): a type exists because a
 * module registered a source for it, and a `type` is a validated string, never a union.
 */

/** The protocol's limits per file (sitemaps.org). */
export const SITEMAP_MAX_URLS = 50_000;
export const SITEMAP_MAX_BYTES = 52_428_800;

export const SITEMAP_TYPE_RE = /^[a-z][a-z0-9]{1,23}$/;
/** `sitemap-<type>-<part>.xml`, or `sitemap-<type>.xml` for the storefront's own pages file. */
export const SITEMAP_FILE_NAME_RE = /^sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\.xml$/;

/** Request header in which a storefront reports the host a sitemap was asked for on. Compared, never trusted. */
export const SITEMAP_REQUEST_HOST_HEADER = 'x-sitemap-request-host';

// ---------------------------------------------------------------------------
// The source registry (container name `seoSitemapSourceRegistry`, owner `seo`)
// ---------------------------------------------------------------------------

/** What `seo` tells a source about the channel it lists. Tier: additive-only. */
export interface SitemapSourceChannel {
  readonly id: string;
  readonly code: string;
  /** Channel URL languages, in channel order (`channelUrlLanguages`). */
  readonly languages: readonly { languageCode: string; prefix: string | null }[];
  readonly defaultLanguage: string;
}

/** The channel's URL-language facts, for the page-address builders (`productPath`, `storefrontPagePath`, …). */
export function sitemapChannelUrlFacts(channel: SitemapSourceChannel): ChannelUrlFacts {
  return {
    languages: channel.languages.map((language) => language.languageCode),
    defaultLanguage: channel.defaultLanguage,
    prefixDefaultLanguage: channel.languages.find((language) => language.languageCode === channel.defaultLanguage)?.prefix != null,
  };
}

/** The latest of the times given, `null` when none is known. */
export function latestModified(...times: readonly (Date | string | null | undefined)[]): Date | null {
  const known = times.flatMap((time) => (time == null ? [] : [new Date(time).getTime()]));
  return known.length === 0 ? null : new Date(Math.max(...known));
}

/**
 * One listable language version of one page. Paths are logical-with-prefix, never absolute.
 * Tier: additive-only, supplied by contributors — new members are optional.
 */
export interface SitemapEntry {
  readonly languageCode: string;
  /** Storefront path including the language prefix, e.g. `/en/p/drill-x`. Bare: no `?`, no `#`. */
  readonly path: string;
  /** The path without the language prefix, for the URL redirect matcher. */
  readonly logicalPath: string;
  /**
   * The entity's real modification time as its owner records it. Never "now", never the build
   * time; `null` = unknown, and the entry is rendered without `lastmod`.
   */
  readonly lastModified: Date | null;
  /**
   * Absolute, publicly reachable image URLs. A value that is not an absolute `http(s)` URL is
   * dropped and logged, never completed.
   */
  readonly images?: readonly string[];
}

/** One entity and all its listable language versions on the channel. Tier: as {@link SitemapEntry}. */
export interface SitemapEntity {
  /** The keyset key: the entity id as text. Strictly increasing within one `list` answer. */
  readonly key: string;
  readonly entityId: string;
  /** Every listable language version — all of them land in the same file. */
  readonly entries: readonly SitemapEntry[];
  /** `x-default` path exactly where the page head declares one; `null` otherwise. */
  readonly xDefaultPath: string | null;
}

/** What changed, as the contributor reports it. Tier: additive-only. */
export interface SitemapChange {
  /** `null` = every channel. */
  readonly salesChannelIds: readonly string[] | null;
  /** `null` = the whole type. */
  readonly entityIds: readonly string[] | null;
}

export type SitemapChangeNotify = (change: SitemapChange) => void;

/** The keys a `list` answers between: `after < key < before`, `null` = unbounded. */
export interface SitemapSourceRange {
  readonly after: string | null;
  readonly before: string | null;
}

export interface SitemapSourcePage {
  readonly entities: readonly SitemapEntity[];
  /** The `after` of the next page, or `null` when the range is exhausted. */
  readonly next: string | null;
}

/** One type of page in a sitemap. Tier: additive-only, implemented by contributors — new members are optional. */
export interface SitemapSource {
  /**
   * The contributing module. Stored on every file the source produces: a switched-off
   * contributor's type is withheld at once and kept by every build.
   */
  readonly contributorModuleId: string;
  /** {@link SITEMAP_TYPE_RE}, unique, never `pages`. */
  readonly type: string;
  /**
   * The SEO entity type whose page directives apply to this source's entities, keyed by
   * {@link SitemapEntity.entityId}. Absent: no per-page directive applies, and every other step does.
   */
  readonly seoEntityType?: SeoEntityType;
  /**
   * Entities an anonymous visitor may open on the channel **now**, ordered by `key`, at most
   * `limit` of them. Applies the owner's reachability in full and **no** crawler policy: redirects,
   * the channel gate, indexability and de-duplication are `seo`'s, for every source alike.
   */
  list(channel: SitemapSourceChannel, range: SitemapSourceRange, limit: number): Promise<SitemapSourcePage>;
  /**
   * Called once by the registry when it accepts the source. The contributor reports its changes by
   * calling `notify` from its own subscribers. Build the source around {@link createSitemapChangeRelay}.
   */
  connect(notify: SitemapChangeNotify): void;
  /**
   * Feature 220 (ruling OQ-1) — which of this source's entities holds each (language, logical path)
   * on the channel: as its current address (`live`) or as a former key its owner still redirects
   * (`former`). Keyed by `addressClassKey(languageCode, logicalPath)`; a pair no entity holds is
   * absent. Applies no availability and no audience: the caller checks the entity as an identity
   * target. A fixed number of statements per call, whatever the number of items. Absent: a path into
   * this source's addresses stays unverified.
   */
  entitiesAtPaths?(
    channel: SitemapSourceChannel,
    items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
  ): Promise<ReadonlyMap<string, { readonly entityId: string; readonly class: AddressClass }>>;
}

/** Container name: `seoSitemapSourceRegistry`. Owner: `seo`. Contribution-only: push at boot. */
export interface SeoSitemapSourceRegistry {
  /** Refuses, with a logged error and without throwing, a duplicate or malformed type. */
  register(source: SitemapSource): void;
}

/**
 * The relay a contributor builds its source around: `connect` is the source's member, `notify` is
 * what its subscribers call. A `notify` before `connect` reaches nobody. Tier: stable.
 */
export function createSitemapChangeRelay(): {
  connect(notify: SitemapChangeNotify): void;
  notify(change: SitemapChange): void;
} {
  let connected: SitemapChangeNotify | null = null;
  return {
    connect(notify) {
      if (connected !== null) throw new Error('This sitemap change relay is already connected.');
      connected = notify;
    },
    notify(change) {
      connected?.(change);
    },
  };
}

// ---------------------------------------------------------------------------
// Public: `GET /api/v1/storefront/seo/sitemap`
// ---------------------------------------------------------------------------

export const sitemapManifestStateSchema = z.enum(['ready', 'pending', 'none']);
/**
 * `ready`: the files are served. `pending`: never built, a build is requested. `none`: the channel
 * advertises no sitemap.
 * @extensible unknown values: treat as no sitemap advertised (answer 404, name no Sitemap line).
 */
export type SitemapManifestState = z.infer<typeof sitemapManifestStateSchema>;

export const sitemapManifestReasonSchema = z.enum(['closed', 'noindex', 'origin_unconfigured']);
/**
 * Why `none`: `closed` (inactive, or closed to anonymous visitors), `noindex` (default robots
 * NOINDEX, or unreadable), `origin_unconfigured` (nobody configured the storefront address).
 * @extensible unknown values: treat as no sitemap advertised and show the value as text.
 */
export type SitemapManifestReason = z.infer<typeof sitemapManifestReasonSchema>;

export const sitemapHostCheckSchema = z.enum(['ok', 'mismatch', 'unchecked']);
/**
 * The host reported in {@link SITEMAP_REQUEST_HOST_HEADER} against the origin's; `unchecked` when
 * none was reported.
 * @extensible unknown values: treat as mismatch.
 */
export type SitemapHostCheck = z.infer<typeof sitemapHostCheckSchema>;

export const sitemapManifestSchema = z.object({
  state: sitemapManifestStateSchema,
  /** Only with `none`. */
  reason: sitemapManifestReasonSchema.optional(),
  hostCheck: sitemapHostCheckSchema,
  /**
   * Rendered URL count of `sitemap-pages.xml` for the `path`s sent; `0` = the index omits the file.
   * The number of `path`s while the redirect rules cannot be read, when it is not known.
   */
  pagesUrlCount: z.number().int().min(0),
  /** Absolute origin the URLs are stamped with, no trailing slash. */
  origin: z.string().url(),
  /** `<origin>/sitemap.xml`. */
  indexUrl: z.string().url(),
  /** Ordered by type code, then part. Empty unless `ready`. */
  files: z.array(
    z.object({
      name: z.string().regex(SITEMAP_FILE_NAME_RE),
      type: z.string().regex(SITEMAP_TYPE_RE),
      part: z.number().int().min(1),
      url: z.string().url(),
      /** When the file's bytes last changed. */
      lastModified: isoDateTimeSchema,
      urlCount: z.number().int().min(1).max(SITEMAP_MAX_URLS),
    }),
  ),
});
export type SitemapManifest = z.infer<typeof sitemapManifestSchema>;

export const sitemapManifestResponseSchema = z.object({ data: sitemapManifestSchema });
export type SitemapManifestResponse = z.infer<typeof sitemapManifestResponseSchema>;

/** The most fixed pages a storefront may pass. */
export const SITEMAP_PAGES_MAX_PATHS = 32;
/** The storefront's fixed pages, as repeated `path` parameters: logical paths, without a language prefix. */
export const sitemapPagesQuerySchema = z.object({
  path: z.preprocess(
    (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]),
    z.array(z.string().regex(/^\/(?:[a-z0-9][a-z0-9/-]{0,254})?$/)).max(SITEMAP_PAGES_MAX_PATHS),
  ),
});
export type SitemapPagesQuery = z.infer<typeof sitemapPagesQuerySchema>;

// ---------------------------------------------------------------------------
// Admin: the open enums of the status row (`seo.ts` › `sitemapChannelStatusSchema`)
// ---------------------------------------------------------------------------

export const sitemapAdminStateSchema = z.enum(['not_built', 'queued', 'building', 'built', 'failed']);
/** @extensible unknown values: show the value as text, with no state badge colour. */
export type SitemapAdminState = z.infer<typeof sitemapAdminStateSchema>;

export const sitemapAdvertisedSchema = z.enum(['yes', 'closed', 'noindex', 'origin_unconfigured']);
/**
 * Whether the channel advertises its sitemap, and why not.
 * @extensible unknown values: treat as not advertised and show the value as text.
 */
export type SitemapAdvertised = z.infer<typeof sitemapAdvertisedSchema>;

export const sitemapFailureCodeSchema = z.enum(['source_missing', 'interrupted', 'redirects_unreadable', 'render_error', 'error']);
/**
 * Why the last build or refresh failed.
 * @extensible unknown values: show as a failure with the code as text.
 */
export type SitemapFailureCode = z.infer<typeof sitemapFailureCodeSchema>;

export const sitemapHostCheckStateSchema = z.enum(['ok', 'mismatch', 'unchecked']);
/**
 * Hosts reported on sitemap requests in the last 24 hours, against the configured one.
 * @extensible unknown values: show as a warning with the code as text.
 */
export type SitemapHostCheckState = z.infer<typeof sitemapHostCheckStateSchema>;

// ---------------------------------------------------------------------------
// The index document
// ---------------------------------------------------------------------------

export function escapeSitemapXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** W3C datetime, seconds precision, UTC. */
export function sitemapDateTime(value: Date | string): string {
  return `${new Date(value).toISOString().slice(0, 19)}Z`;
}

/** The `<sitemapindex>` naming `files`, in order. Throws on an empty list: such an index is invalid. */
export function renderSitemapIndex(
  files: readonly { readonly url: string; readonly lastModified?: Date | string | null }[],
): string {
  if (files.length === 0) throw new Error('A sitemap index must name at least one sitemap.');
  const rows = files.map(({ url, lastModified }) => {
    const lastmod = lastModified ? `<lastmod>${sitemapDateTime(lastModified)}</lastmod>` : '';
    return `  <sitemap><loc>${escapeSitemapXml(url)}</loc>${lastmod}</sitemap>\n`;
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `${rows.join('')}</sitemapindex>\n`
  );
}
