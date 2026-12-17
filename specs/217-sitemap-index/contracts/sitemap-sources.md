# Contract: the sitemap source registry, change events and manifest edges

Contract-surface rules: `specs/conventions/contract-surface.md`. Everything here is an **addition**.
Types live in `packages/contracts/src/seo-sitemap.ts` (new, exported from the package index).

## 1. `seoSitemapSourceRegistry` (owner: `seo`, contribution registry)

```ts
/** Container name: `seoSitemapSourceRegistry`. Owner: `seo`. Contribution-only (push at boot). */
export interface SeoSitemapSourceRegistry {
  register(source: SitemapSource): void;
}

/** What `seo` tells a source about the channel it lists. */
export interface SitemapSourceChannel {
  readonly id: string;
  readonly code: string;
  /** Channel URL languages, in channel order (`channelUrlLanguages`). */
  readonly languages: readonly { languageCode: string; prefix: string | null }[];
  readonly defaultLanguage: string;
}

/** One listable language version of one page. Paths are logical-with-prefix, never absolute. */
export interface SitemapEntry {
  readonly languageCode: string;
  /** Storefront path including the language prefix, e.g. `/en/p/drill-x`. */
  readonly path: string;
  /** For spec 213's matcher: the path without the language prefix. */
  readonly logicalPath: string;
  /** The page content's modification time as the owner records it; `null` = unknown (omitted). */
  readonly lastModified: Date | null;
  /** Absolute public image URLs (products: at most one, ruling OQ-4). */
  readonly images?: readonly string[];
}

/** One entity and all its listable language versions on the channel. */
export interface SitemapEntity {
  /** The keyset key: the entity id as text. Strictly increasing within one `list` answer. */
  readonly key: string;
  readonly entityId: string;
  readonly entries: readonly SitemapEntry[];
  /** `x-default` path exactly where the page head declares one; `null` otherwise. */
  readonly xDefaultPath: string | null;
}

export interface SitemapDirtyMark {
  /** `null` = every channel. */
  readonly salesChannelIds: readonly string[] | null;
  /** `null` = the whole type. */
  readonly entityIds: readonly string[] | null;
}

export interface SitemapSource {
  /** The contributing module — a switched-off contributor's type is withheld at once. */
  readonly contributorModuleId: string;
  /** `^[a-z][a-z0-9]{1,23}$`, unique, never `pages`. Built-in: products, categories, cms, blog. */
  readonly type: string;
  /** Every name MUST be in `SITEMAP_SOURCE_CHANGE_EVENTS`; the registry refuses the source otherwise. */
  readonly changeEvents: readonly string[];
  /**
   * Entities an anonymous visitor may open on the channel **now**, ordered by `key`, with
   * `after < key < before` (`null` = unbounded), at most `limit` entities. Applies the owner's
   * reachability in full; applies no crawler policy (seo does).
   */
  list(
    channel: SitemapSourceChannel,
    range: { after: string | null; before: string | null },
    limit: number,
  ): Promise<{ entities: SitemapEntity[]; next: string | null }>;
  /** Which channels / entities an event makes dirty for this type; `null` = not this type's event. */
  dirtyFrom(eventName: string, payload: unknown): SitemapDirtyMark | null;
}

/** The events `seo` subscribes to (statically, in `backend.ts`). Additive: spec 218 appends. */
export const SITEMAP_SOURCE_CHANGE_EVENTS = [
  'product.created.v1', 'product.updated.v1', 'product.archived.v1', 'product.deleted.v1',
  'category.created.v1', 'category.updated.v1', 'category.deleted.v1',
  'category.url_keys.updated.v1',          // spec 214
  'cms.content_changed.v1',
  'blog.content_changed.v1',               // new, §3
  'sales_channels.membership_changed',
] as const;
```

Registry behaviour: enumerates only sources whose `contributorModuleId` is effectively present; a
second source of an already-registered type, a malformed type, or a `changeEvents` name outside the
constant is refused with a logged error (boot continues; a unit test in each contributor asserts its
source registers). Dropped silently when `seo` is not in the composition (`contribution-sinks.ts`,
module-composition item 4b).

`key` boundary note: the part lower bound stored in `sitemap_file.first_key` is inclusive; `list` takes
an exclusive `after`, so seo passes the previous part's last key.

## 2. Source answers (normative per type)

| Type | `list` predicate | `entries` | `lastModified` | `dirtyFrom` |
| --- | --- | --- | --- | --- |
| `products` (`catalog`) | live product, member (`entityIdsInChannelSubquery`), and per language: on, inside window, anonymous audience (`describeChannelAvailability`) | one per live language, path `productPath({ key: effectiveKey, languageCode, channel })` | `max(product.updatedAt, scope rows' updatedAt)` | `product.*` → ids from payload, all channels; `product.updated.v1` only when `changedFields ∩ SITEMAP_PRODUCT_FIELDS ≠ ∅` or the field set is one the source renders (`name`/keys/images); `sales_channels.membership_changed` with `entityType: 'product'` → that channel + id |
| `categories` (`catalog`) | `listCategoryStorefrontPaths` (reachable) ∩ member (ruling OQ-6) | one per channel language, the effective path | `category.updatedAt` | `category.*` → id (activation or parent change: whole type, since descendants move); membership with `entityType: 'category'` |
| `cms` (`cms`) | published, active, member; not the home page (setting `homepage_cms_page_slug`) | one per language the page has content in that the channel serves, at its full localized path | `publishedAt ?? updatedAt` of that language | `cms.content_changed.v1` with `kind: 'page'` → whole type, all channels; membership with `entityType: 'cms-page'` |
| `blog` (`blog`) | channel has blog routing; index + categories + published posts of the channel | per language under the channel's blog prefix (`blogPath`) | post `updatedAt ?? publishedAt`; category `updatedAt`; index = newest post | `blog.content_changed.v1` → `{ salesChannelIds, entityIds: null }` |

Keys for the blog type: `index`, `c:<categoryId>`, `p:<postId>` (text order is fine; the type is small
and re-rendered whole).

## 3. New event `blog.content_changed.v1` (owner: `blog`)

Payload `{ eventId, occurredAt, salesChannelIds: uuid[] | null }`, emitted after commit by every
write that already invalidates the blog storefront cache (`blog-cache.ts` call sites: post
create/update/publish/unpublish/delete, category writes, channel assignment, URL prefix change).
Internal (not offered to webhooks; add to the internal list in `webhook-offered-events.test.ts`).

## 4. Port consumed by `seo` from spec 213

`urlRedirectMapPort.redirectSources(salesChannelId, items)` exactly as
`specs/213-url-redirects/contracts/events-and-ports.md` §2. `seo` manifest:
`nonBindingDependencies: [{ moduleId: 'url_redirects', name: 'urlRedirectMapPort', kind:
'degrades-without', whenAbsent: 'Sitemaps list every address as before; nothing redirects while URL
redirects is off.' }]` — added by whichever of 213 PR-4 and this feature's PR-1 lands second.

## 5. Manifest edges

| Module | Edge | Kind |
| --- | --- | --- |
| `catalog`, `cms`, `blog` | `seoSitemapSourceRegistry` | `contributes-to` (`reason`: "lists this module's pages in each channel's sitemap") |
| `seo` | `catalog`, `cms`, `auth` | `dependencies` — unchanged |
| `seo` | `urlRedirectMapPort` | `degrades-without` (§4) |

`seo` no longer resolves `catalogProductReadPort`, `catalogCategoryReadPort`,
`catalogProductAvailabilityPort` or `catalogProductUrlKeyReadPort` **for the sitemap** (the meta-tag
resolver keeps its own resolutions); `cmsPageReadPort` likewise. `check:port-dependencies` re-derives.
