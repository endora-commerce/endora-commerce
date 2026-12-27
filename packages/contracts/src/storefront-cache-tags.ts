/**
 * The cache-tag vocabulary the backend and the storefront share for content an
 * operator edits in the Admin UI.
 *
 * The storefront keeps CMS and megamenu reads in Next's Data Cache
 * (`fetch(…, { next: { revalidate, tags } })`); the backend asks the
 * storefront's `/api/revalidate` endpoint to drop entries **by tag** when the
 * content behind them changes. That only works while both sides spell a tag
 * identically, and a tag that drifts fails silently — the revalidation request
 * still answers 200 and the stale entry simply stays. So the strings live
 * here, once, and each side imports them: the storefront to tag a fetch, the
 * owning module to say what a write made stale.
 *
 * A tag is deliberately **not** sales-channel-scoped. The Data Cache keys an
 * entry on the request (URL plus the `X-Sales-Channel` / `Accept-Language`
 * headers), so channels never share an entry; a tag only selects which entries
 * to drop. Dropping one slug's entries on every channel over-invalidates by a
 * handful of entries and can never serve one channel's content on another.
 */
export const CMS_STOREFRONT_CACHE_TAGS = {
  /** Every page-by-slug read — dropped when something a page may embed changes. */
  pages: 'cms:page',
  /** One page's reads, on every channel and language it is served under. */
  page: (slug: string): string => `cms:page:${slug}`,
  /** The published-page index (`GET /api/v1/cms/pages/by-channel`), as a storefront's own sitemap reads it. */
  pageIndex: 'cms:page-index',
  /** Every block-by-code read. */
  blocks: 'cms:block',
  /** One block's reads. */
  block: (code: string): string => `cms:block:${code}`,
  /** Every hook-by-code read — a hook answer inlines the blocks attached to it. */
  hooks: 'cms:hook',
  /** One hook's reads. */
  hook: (code: string): string => `cms:hook:${code}`,
  /**
   * The brand-token read every storefront page is styled from (feature 163,
   * research R-3). One tag for every channel's set: a write to any scope can
   * change what an inheriting channel resolves.
   */
  brand: 'cms:brand',
} as const;

/**
 * Feature 163 (T155 finding CACHE-1) — the storefront's product-page reads: the key
 * resolve, the product detail and its links. Each carries the shared tag and the
 * per-key tag of the key it was asked by — a URL key, the slug or the product id.
 * `catalog` drops a product's per-key tags after every committed write that can change
 * whether or where it is available. That matters more than for other content:
 * Next keeps only a `200` in its Data Cache, so once a product becomes unavailable the
 * time-based revalidation's `404` / `410` never replaces the cached `200`, and the
 * page would go on showing it until something drops the entry by tag.
 */
export const CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS = {
  /** Every product-page read. */
  product: 'catalog:product',
  /** The reads asked by one key — a URL key, a slug or a product id. */
  productKey: (key: string): string => `catalog:product:${key}`,
  /**
   * Every product listing and search read (catalogue, category, search, home). Left to its 60 s
   * window, except after a membership change on a sales channel a website rule governs (spec 202,
   * FR-059, FR-061), when `catalog` drops it once per batch, and after a change of a product's URL
   * keys (issue #3212), when `catalog` drops it at most once in 30 s.
   */
  listings: 'catalog:products',
  /** Next drops a tag longer than this. */
  maxLength: 256,
} as const;

/**
 * Feature 170 (research R-21, FR-063) — the storefront's read of one public form definition.
 * `forms` drops it after a committed publish, close, reopen or delete. Every state of that read is
 * a `200` (`unavailable` included), so the 60 s revalidation bounds staleness even when the drop
 * by tag is lost.
 */
export const FORMS_STOREFRONT_CACHE_TAGS = {
  /** One form's reads, on every channel and language. */
  form: (formId: string): string => `forms:form:${formId}`,
  /** Next drops a tag longer than this. */
  maxLength: 256,
} as const;

/**
 * Issue #2688 — the storefront's read of the SEO overrides of one category or CMS page
 * (`GET /api/v1/storefront/seo/meta/:entityType/:entityId`), on every channel and language. `seo`
 * drops it when the overrides change (`SEO_META_CHANGED_EVENT`); the read's own revalidation
 * window bounds staleness when the drop is lost.
 */
export const SEO_META_STOREFRONT_CACHE_TAGS = {
  /** One category's or CMS page's override reads. */
  entity: (entityType: 'category' | 'cms_page', entityId: string): string => `seo:meta:${entityType}:${entityId}`,
} as const;

/**
 * Feature 220 (`specs/220-page-robots-canonical/contracts/directives-api.md` §4) — the storefront's
 * read of one page's robots directive and canonical override
 * (`GET /api/v1/storefront/seo/directives/:entityType/:entityId`), kept 300 s. `seo` drops it when a
 * directive of that page, or of a page whose canonical names it, changes
 * (`SEO_PAGE_DIRECTIVES_CHANGED_EVENT`).
 */
export const SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS = {
  /** One page's directive reads. */
  entity: (entityType: 'product' | 'category' | 'cms_page', entityId: string): string => `seo:directives:${entityType}:${entityId}`,
} as const;

/**
 * Feature 196 — the storefront's public read of the newsletter consent definitions. `newsletter`
 * drops it after every committed definition write; the storefront's 60 s revalidation bounds
 * staleness when the drop is lost.
 */
export const NEWSLETTER_STOREFRONT_CACHE_TAGS = { consents: 'newsletter:consents' } as const;

/**
 * Feature 218 — the storefront's filter landing page reads (`specs/218-filter-landing-pages/`
 * `contracts/storefront-api.md` §4). The reference storefront tags both reads with `all`,
 * `category(id)` and `catalog:categories`; `filter_landing_pages` drops `all` and `category(id)`
 * after every landing Command and on every category event it handles.
 */
export const FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS = {
  /** Every landing read. */
  all: 'filter-landing-pages',
  /** One category's landing index and its pages' resolves. */
  category: (categoryId: string): string => `filter-landing-pages:category:${categoryId}`,
} as const;

/**
 * Feature 215 — the storefront's public reads of product reviews. `product_reviews` drops them after
 * every committed write that changes a public answer, best-effort; each read's own revalidation
 * window bounds staleness when a drop is lost.
 */
export const PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS = {
  /** The product page's public reviews read, on every channel and language. */
  product: (productId: string): string => `product_reviews:product:${productId}`,
  /** Every listing batch summary read. */
  summaries: 'product_reviews:summaries',
  /** Every public read of the module — dropped when one of its channel settings changes. */
  all: 'product_reviews:all',
  /** Next drops a tag longer than this. */
  maxLength: 256,
} as const;

/** The resolved megamenu of a channel and language — it inlines CMS blocks. */
export const MEGAMENU_STOREFRONT_CACHE_TAG = 'megamenu';

/**
 * The event `cms` publishes on the in-process EventBus after a content write
 * has committed and its own read-through cache has been dropped.
 *
 * It exists for whoever **embeds** CMS content in an answer of their own and
 * caches that answer — `megamenu` inlines a block's tree into a menu payload —
 * because such a cache cannot otherwise learn that the embedded content moved.
 */
export const CMS_CONTENT_CHANGED_EVENT = 'cms.content_changed.v1';

/**
 * What changed, in the terms a storefront read is addressed by: a page by its
 * slugs (its own and every channel's), a block or a hook by its code. A
 * template carries no key because nothing reads one by code — it only ever
 * reaches the storefront inlined into a page.
 */
export type CmsContentChange =
  | {
      readonly kind: 'page';
      readonly slugs: readonly string[];
      /**
       * A nested page's public path moved (feature 163, R19D). The path is
       * written into the links of *other* pages, so every page read is stale.
       */
      readonly addressesMoved?: true;
      /**
       * The ids of the pages the write wrote, and of the descendants whose address it can move
       * (213 T089a). Read by `cms`' own URL address source, which tells `url_redirects` which
       * pages to reconcile; a change without it asks for every page.
       */
      readonly pageIds?: readonly string[];
    }
  | { readonly kind: 'block'; readonly codes: readonly string[] }
  | { readonly kind: 'template' }
  | { readonly kind: 'hook'; readonly codes: readonly string[] }
  /**
   * Issue #363 — an asset a page, a block or a hook may embed was written
   * (`assets_library`'s `ASSET_CHANGED_EVENT`). Every CMS answer carries the
   * URLs of the assets it embeds, and nothing records which answer embeds
   * which asset, so every page, block and hook read is stale.
   */
  | { readonly kind: 'assets'; readonly assetIds: readonly string[] };
