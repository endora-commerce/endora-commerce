# Contract: storefront endpoints, the signature function, cache tags and the reference storefront

Zod schemas and pure helpers in `packages/contracts/src/filter-landing-pages.ts` (new, exported from
the package index; the signature helpers also from a Zod-free subpath so the storefront bundle stays
small — the `url-redirect-matcher` precedent of spec 213). Contract-surface rules:
`specs/conventions/contract-surface.md`; everything here is an addition. The filtered-listing robots
rule is not part of this module's contract (ruling OQ-2 (b)): `seo-listing-robots.md`.

## 1. The filter signature (pure, shared)

```ts
export interface LandingFilter { readonly attributeKey: string; readonly values: readonly string[] }

/** Canonical form: keys and values sorted by code point, values de-duplicated, empty values dropped. */
export function canonicalLandingFilters(filters: readonly LandingFilter[]): LandingFilter[];

/** `key=v1|v2;key2=v3`, with `%`, `;`, `|`, `=` percent-encoded inside keys and values. */
export function landingFilterSignature(filters: readonly LandingFilter[]): string;

/** Inverse of the signature; throws `LandingFilterSyntaxError` on malformed input (the CSV cell). */
export function parseLandingFilters(text: string): LandingFilter[];

/**
 * The signature of a category request's filter state, or `null` when the state cannot equal a
 * landing page: a price bound present, no attribute filter, or more than 8 values.
 * Input: the request's `filter[attr.<key>]` values as the page already collects them.
 */
export function requestLandingSignature(input: {
  attributeFilters: Readonly<Record<string, readonly string[]>>;
  hasPriceBound: boolean;
}): string | null;
```

Values are compared exactly, case-sensitively, after one decoding of the query value — the
catalogue listing's own matching (`attributeFilterMatches`); no case folding, no Unicode
normalisation (research R-3). `filter[attr.brand]=BOSCH` therefore does not match a page stored with
`bosch`.

Shared vectors: `packages/contracts/src/filter-landing-pages.vectors.ts` (including upper and mixed
case, `%`- and `+`-encoded values, and the 214 composition table of §3), run by the contracts,
backend and storefront tests.

## 2. `GET /api/v1/storefront/filter-landing-pages/categories/:categoryId?channel=<code>&language=<tag>`

Storefront scope; module routes registered through `defineModuleRoutes('filter_landing_pages', …)`.
Context: the request's resolved channel (unresolved ⇒ `404`); `channel` must equal its code
(case-insensitive) else `400 VALIDATION_FAILED`; `language` is a cache discriminator resolved with
`resolveScopeLanguage` (a tag the channel does not offer ⇒ the default; never 400). An unknown or
unreachable category, or a malformed id, answers `200` with an empty list. No personal data ⇒ shared-cacheable.

```ts
export const storefrontCategoryLandingIndexSchema = z.object({
  categoryId: uuidSchema,
  languageCode: z.string(),
  landingPages: z.array(z.object({
    id: uuidSchema,
    signature: z.string(),
    /** Path under the language prefix, on the category's effective key. */
    path: z.string(),
    heading: z.string(),
    position: z.number().int(),
    /** What the emptiness record says (research R-20). `false` ⇒ left out of a list of links (FR-016);
     *  absent ⇒ not known, link it. The request's filters are matched either way. */
    hasProducts: z.boolean().optional(),
  })),          // active, valid, served in languageCode; ordered by position, then heading
});
// response: { data: StorefrontCategoryLandingIndex }
```

## 3. `GET /api/v1/storefront/filter-landing-pages/resolve?categoryId=<uuid>&slug=<segment>&channel=<code>&language=<tag>`

`slug` is the raw path segment, decoded once (a malformed escape ⇒ 404); over 160 code points ⇒ 404
without a read. L as in §2.

```ts
export const storefrontLandingPathsSchema = z.object({
  canonical: z.string(),                                               // the version's path at L, never a query part (FR-018)
  alternates: z.array(z.object({ languageCode: z.string(), path: z.string() })), // every servable language
  xDefault: z.string().nullable(),                                     // the default language's logical path, if servable
});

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
    introContent: z.unknown().nullable(),     // Page Builder document
    footerContent: z.unknown().nullable(),
    paths: storefrontLandingPathsSchema,
  }),
  z.object({ kind: z.literal('redirect'), path: z.string(), permanent: z.boolean() }),
]);
```

Order, for a servable page at (C, category):
1. normalised segment (NFC, lower case) equals the slug at L and the segment was already normal ⇒
   `landing`;
2. normalised segment equals the slug at L but the spelling differs (case) ⇒ `redirect`,
   `permanent: true`, to `paths.canonical`;
3. normalised segment equals the slug of **another** servable language of the same page ⇒
   `redirect`, `permanent: false`, to the page's path at L when L is servable, else 404 (when several
   pages use that slug in other languages, the first with a servable version at L);
4. otherwise `404 FILTER_LANDING_PAGE_NOT_FOUND`.

Every `path` is built on the category's **effective** key at its language, so a redirect is never
followed by another. `paths.alternates` and `xDefault` leave out versions the emptiness record marks
empty (research R-20, spec FR-023).

**Composition with spec 214's redirect** (research R-2 step 4): the storefront answers one redirect to
`paths.canonical`, temporary if either part is temporary, else permanent. Vectors (in
`filter-landing-pages.vectors.ts`):

| 214 `categoryForKey` | resolve | One answer |
| --- | --- | --- |
| category (effective key) | `landing` | render |
| category | redirect, permanent (case) | 308 |
| category | redirect, temporary (other-language slug) | 307 |
| redirect, permanent (non-effective key) | `landing` | 308 |
| redirect, permanent | redirect, permanent | 308 |
| redirect, permanent | redirect, temporary | 307 |

## 4. Cache tags (`packages/contracts/src/storefront-cache-tags.ts`, additive)

```ts
export const FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS = {
  /** Every landing read. */
  all: 'filter-landing-pages',
  /** One category's landing index and its pages' resolves. */
  category: (categoryId: string): string => `filter-landing-pages:category:${categoryId}`,
} as const;
```

The reference storefront tags both reads with `all`, `category(id)` and `catalog:categories`. The
module revalidates `all` + `category(id)` after every landing Command and on every category event it
handles (research R-7).

## 5. Reference storefront changes

| File | Change |
| --- | --- |
| `storefront/lib/api/filter-landing-pages.ts` (new) | `getCategoryLandingPages(categoryId, ctx, modules)`, `resolveLandingPage(categoryId, slug, ctx, modules)`; `revalidate: 300`, tags §4; both ask nothing and answer empty when `filter_landing_pages` is not in the request's module presence, and answer empty on `503 MODULE_DISABLED`. The first answers empty on every other failure too: the category page must never fail because of this module. The second answers "no page" on `404` and `414` and **throws** on any other failure, so a landing address answers a server error, which a crawler retries, and not "not found", which removes the page from its index |
| `storefront/app/(catalog)/c/[slug]/page.tsx` | before render: `requestLandingSignature` vs the index ⇒ one redirect to `path` + carried query (FR-014), `308`, or `307` when the category key's own redirect or the `page` redirect of spec 221, taken in the same hop, is temporary (`storefront/lib/catalog/landing-pages.ts`); pass `landingHref` to `FilterPanel`; render `LandingPageLinks`. Its robots and canonical are `seo-listing-robots.md`'s, not this module's |
| `storefront/app/(catalog)/c/[slug]/[landing]/page.tsx` + `seo.ts` (new) | resolution order research R-2; metadata from §3 (title, description, canonical = `paths.canonical` exactly, never with the request's query (FR-018), alternates, `x-default`, OG, robots "index, follow" whatever the filter count (FR-019) — except when the listing it renders has no product: robots `{ index: false, follow: true }` with no canonical and no alternates (FR-023)); a filter or a price bound in the address's own query that the page does not hold answers one `307` to the category with both sets, or to the landing page of the combined state (spec.md § Edge Cases); body: the shared listing with the landing filters, heading, intro above, footer below; `seo.route: '/c/[slug]/[landing]'`, JSON-LD `BreadcrumbList` (Home › Catalogue › category › heading) and `ItemList` |
| `storefront/components/CategoryListing.tsx` (new, extracted) | the listing body both routes render; props: heading, intro, footer, `basePath` for chrome links (the landing path on a landing page), `formAction` (always the category path), selected filters |
| `storefront/components/FilterPanel.tsx` | optional `landingHref?: (state) => string \| null`, consulted where the links that remove one filter are built, never beside a price bound; optional `formAction` |
| `storefront/components/LandingPageLinks.tsx` (new) | "popular selections" list, at most 24 links in position order, without the pages whose `hasProducts` is `false` (FR-016; the index response stays complete, since matching needs every page); renders nothing for an empty list; on a landing page it leaves that page out |
| `storefront/lib/seo/sitemap-routes.ts` (after spec 217 T051; `storefront/app/sitemap.ts` before) | `SITEMAP_DYNAMIC_ROUTES` += `'/c/[slug]/[landing]'` — the storefront route table `check:storefront-indexability` reconciles; required by the new route, not by the sitemap source |
| `storefront/lib/i18n/messages/commerce.ts` | `commerce.listing.popularSelections` (English and Polish) |

Carried query on the redirect: every parameter except `filter[attr.*]`, in the request's order. The
page it lands on still declares the bare address as canonical (ruling OQ-5, FR-018); shared vectors
cover `sort`, `limit`, `view`, `cursor`, `utm_*` and `gclid`. The storefront answers every one of these
redirects `Cache-Control: private, no-cache, no-store`, so a page switched off later is not kept by a
browser's or a proxy's stored redirect.

## 6. Error codes (module `errorCodes`, sentences in `i18n/{en,pl}.json`)

`FILTER_LANDING_PAGE_NOT_FOUND`, `FILTER_LANDING_PAGE_DUPLICATE_FILTERS`,
`FILTER_LANDING_PAGE_SLUG_TAKEN`, `FILTER_LANDING_PAGE_CODE_TAKEN`, `FILTER_LANDING_PAGE_SLUG_INVALID`,
`FILTER_LANDING_PAGE_FILTER_INVALID`, `FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED`,
`FILTER_LANDING_PAGE_CATEGORY_UNKNOWN`, `FILTER_LANDING_PAGE_LIMIT_REACHED`,
`FILTER_LANDING_PAGE_VERSION_CONFLICT`.
