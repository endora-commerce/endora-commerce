# Contract: the sitemap source registry, change events and manifest edges

Contract-surface rules: `specs/conventions/contract-surface.md`. Everything here is an **addition**.
Owner rulings OQ-1 – OQ-8 recorded 2026-12-17 (`spec.md` § *Owner rulings*).
Types live in `packages/contracts/src/seo-sitemap.ts` (new, exported from the package index).

## 1. `seoSitemapSourceRegistry` (owner: `seo`, declared contribution registry)

**The registry is the only place sitemap types come from** (FR-080, FR-081). No list of types and no
list of change events exists anywhere — not in `seo`, not in `@endora-commerce/contracts`, not in the
storefront, not in the admin. A module that owns indexable pages contributes a source, and from that
moment its type is enumerated, built, kept fresh, withheld while its module is off and filtered by
the central pipeline (§2a), with no edit outside the contributing module. Spec 218 (`landing`) is the
first consumer of that promise; it is held by T007, T007a and T019a.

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
  /**
   * The entity's real modification time as its owner records it (ruling OQ-5, FR-030, FR-033).
   * Never "now", never the build time; `null` = unknown, and the entry is rendered without `lastmod`.
   */
  readonly lastModified: Date | null;
  /**
   * Absolute (`https:`), publicly reachable image URLs (ruling OQ-4: products give at most one — the
   * main image — and only when an anonymous visitor can fetch it). The renderer drops a value that is
   * not an absolute `http(s)` URL and logs it; it never makes one absolute.
   */
  readonly images?: readonly string[];
}

/** One entity and all its listable language versions on the channel. */
export interface SitemapEntity {
  /** The keyset key: the entity id as text. Strictly increasing within one `list` answer. */
  readonly key: string;
  readonly entityId: string;
  /** Every listable language version — all of them land in the same file (ruling OQ-1). */
  readonly entries: readonly SitemapEntry[];
  /** `x-default` path exactly where the page head declares one; `null` otherwise. */
  readonly xDefaultPath: string | null;
}

/** What changed, as the contributor reports it. */
export interface SitemapChange {
  /** `null` = every channel. */
  readonly salesChannelIds: readonly string[] | null;
  /** `null` = the whole type. */
  readonly entityIds: readonly string[] | null;
}

export type SitemapChangeNotify = (change: SitemapChange) => void;

export interface SitemapSource {
  /** The contributing module — a switched-off contributor's type is withheld at once. */
  readonly contributorModuleId: string;
  /** `^[a-z][a-z0-9]{1,23}$`, unique, never `pages`. Built-in: products, categories, cms, blog. */
  readonly type: string;
  /**
   * Entities an anonymous visitor may open on the channel **now**, ordered by `key`, with
   * `after < key < before` (`null` = unbounded), at most `limit` entities. Applies the owner's
   * reachability in full; applies **no** crawler policy — no redirect filter, no channel gate, no
   * indexability, no de-duplication: the pipeline applies those to every source (§2a).
   */
  list(
    channel: SitemapSourceChannel,
    range: { after: string | null; before: string | null },
    limit: number,
  ): Promise<{ entities: SitemapEntity[]; next: string | null }>;
  /**
   * Called once by the registry when it accepts the source. The contributor reports its changes by
   * calling `notify` from its **own** `ctx.subscribe` handlers, registered in its own composition on
   * the events it already observes (its own events, `sales_channels.membership_changed` filtered to
   * its entity type, …). Before `connect` — or when `seo` is not in the composition, so the push was
   * dropped (`contribution-sinks.ts`) — the contributor reports to nobody.
   */
  connect(notify: SitemapChangeNotify): void;
}

/**
 * The relay a contributor builds its source around: `connect` is the source's member, `notify` is
 * what its subscribers call. A `notify` before `connect` is a no-op (the 6-hour reconcile and the
 * boot build are the bound for anything said before the registry listened).
 */
export function createSitemapChangeRelay(): {
  connect(notify: SitemapChangeNotify): void;
  notify(change: SitemapChange): void;
};
```

**Why the contributor reports its own changes** (research R-4): `seo` cannot subscribe to events it
does not know without a list, and a list is what FR-081 forbids. Subscribing dynamically from `seo`'s
boot hook to the names the sources declare depends on boot-hook order and sits outside the seam
`check:subscribe-seam` holds. The contributor already knows which of its writes change its pages,
already subscribes through its own `ctx.subscribe` (gated on its own presence, which is the right
gate: a switched-off contributor's type is withheld anyway), and needs no new edge — `notify` travels
inside the contribution it pushes.

**What `seo`'s `notify` does** (bound per source, so the type is never passed): returns at once if
`seo` is not effectively present (switching `seo` on queues a full build, so nothing is lost);
otherwise `SADD`s the marks of data-model § *Redis keys* and enqueues `render-dirty`. It never throws
into the contributor's subscriber: a Redis or queue failure is logged by `seo` and left to the
reconcile. It does not resolve any port, so `check:port-catches` has nothing to read.

**Registry behaviour**: enumerates only sources whose `contributorModuleId` is effectively present; a
second source of an already-registered type, a malformed type or `pages` is refused with a logged
error (boot continues; a unit test in each contributor asserts its source registers). The set of
contributor module ids that `seo`'s `module.activation.changed` trigger reacts to is **derived** from
the registered sources, not written down. Dropped silently when `seo` is not in the composition
(`contribution-sinks.ts`, module-composition item 4b).

**The index orders files by type code, then part** — alphabetical, so no list of types decides the
order; the storefront puts its own `sitemap-pages.xml` first.

`key` boundary note: the part lower bound stored in `sitemap_file.first_key` is inclusive; `list` takes
an exclusive `after`, so seo passes the previous part's last key.

## 2. Source answers (normative per type)

| Type | `list` predicate | `entries` | `lastModified` (data source, ruling OQ-5) | reports changes on (its own `ctx.subscribe`) |
| --- | --- | --- | --- | --- |
| `products` (`catalog`) | live product, member (`entityIdsInChannelSubquery`), and per language: on, inside window, anonymous audience (`describeChannelAvailability`) | one per live language, path `productPath({ key: effectiveKey, languageCode, channel })`; `images`: the main image's absolute public URL when publicly reachable, else none (OQ-4) | per language: max of `products.updated_at`, the channel's `product_channel_scopes.updated_at`, the (channel, language) `product_channel_language_scopes.updated_at`, and the effective `product_url_keys.updated_at` for that language | `product.{created,updated,archived,deleted}.v1` → those ids, all channels; `product.updated.v1` only when `changedFields` meets the fields the source renders (the former `SITEMAP_PRODUCT_FIELDS`, now private to the source); `sales_channels.membership_changed` with `entityType: 'product'` → that channel + id |
| `categories` (`catalog`) | `listCategoryStorefrontPaths` (reachable) ∩ member (ruling OQ-6) | one per channel language, the effective path | `categories.updated_at`; once spec 214 lands, max with the category's URL-key rows' `updated_at` unless 214 makes every key write a category write | `category.{created,updated,deleted}.v1` → id (activation or parent change: whole type, since descendants move); `category.url_keys.updated.v1` (spec 214) → id; membership with `entityType: 'category'` |
| `cms` (`cms`) | published, active, member; not the home page (setting `homepage_cms_page_slug`) | one per language the page has content in that the channel serves, at its full localized path | max of `cms_pages.updated_at` and `published_at` when ≤ now (the page row has no per-language time; every language entry carries the page's time) | `cms.content_changed.v1` with `kind: 'page'` → whole type, all channels; membership with `entityType: 'cms-page'` |
| `blog` (`blog`) | channel has blog routing; the blog index, the blog categories and the published posts of the channel — no tag pages, no `?page=N` (ruling OQ-8) | per language under the channel's blog prefix (`blogPath`) | post: max of `blog_posts.updated_at` and `published_at` when ≤ now; category: `blog_categories.updated_at`; index: the newest `lastModified` among the posts it lists, `null` when it lists none | `blog.content_changed.v1` (§3) → `{ salesChannelIds, entityIds: null }` |

A write that changes what a page shows without moving any of the columns named above is a gap in the
owner's timestamps, recorded in the implementing PR and closed in the owner — **never** compensated by
stamping "now" (FR-030). The storefront-pages file carries no `lastmod`.

Keys for the blog type: `index`, `c:<categoryId>`, `p:<postId>` (text order is fine; the type is small
and re-rendered whole).

## 2a. The central pipeline (owner: `seo`) — applied to every source

Every entry of every registered source passes the same steps, in this order, inside
`sitemap-build.service.ts`, per rendered part (research R-6; FR-028). No source implements any of
them, and none can opt out: the build has no per-type branch.

1. **Channel gate** — closed channel or effective `seo.default_robots` starting `NOINDEX` ⇒ no file
   for any type (FR-025, ruling OQ-7).
2. **Redirect filter** — the URL-source filters of `specs/213-url-redirects/`, centrally: one
   `urlRedirectMapPort.redirectSources(channelId, items)` call per part over `(path, languageCode,
   logicalPath)` of every entry; `true` ⇒ omitted. Only **public** rules are considered, so a live page
   that is a lazy rule's source stays listed (213 ruling R2). Resolved only after
   `effectiveState.isPresent('url_redirects')` (§4).
3. **Indexability** — the internal `SitemapIndexability` step (FR-026, #2689).
4. **De-duplication** by absolute `loc` within the channel build.
5. **Rendering** — alternates written only over the entries that survived 2 – 4, so an alternate
   never points at an omitted address.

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
| `catalog`, `cms`, `blog` (and any later contributor, e.g. spec 218) | `seoSitemapSourceRegistry` | `contributes-to` (`reason`: "lists this module's pages in each channel's sitemap") |
| `seo` | `catalog`, `cms`, `auth` | `dependencies` — unchanged |
| `seo` | `urlRedirectMapPort` | `degrades-without` (§4) |

`seo` no longer resolves `catalogProductReadPort`, `catalogCategoryReadPort`,
`catalogProductAvailabilityPort` or `catalogProductUrlKeyReadPort` **for the sitemap** (the meta-tag
resolver keeps its own resolutions); `cmsPageReadPort` likewise. `check:port-dependencies` re-derives.
