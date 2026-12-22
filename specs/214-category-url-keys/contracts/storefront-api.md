# Contract: storefront resolution, read fields and the URL seam

## 1. The URL seam (`packages/contracts/src/category-url-keys.ts`)

```ts
/** The unprefixed category path — what a consumer builds from a read's `urlKey`; the storefront localises it. */
export function categoryLogicalPath(key: string): string;        // `/c/${encodeURIComponent(key)}`

/** The category path under the language's prefix — canonical, alternates, redirects, sitemaps. */
export function categoryPath(input: { key: string; languageCode: string; channel: ChannelUrlFacts }): string;
// = storefrontPagePath({ path: categoryLogicalPath(key), languageCode, channel })
```

The only two places a category URL is composed. A storefront unit test refuses a template literal
building `/c/${…}` from a `slug` in `storefront/app`, `storefront/components` and
`packages/cms-components/src/components` and `packages/page-builder-admin/src`, except
`link-href.ts`, `button-link.ts` and `packages/page-builder-admin/src/email/EmailEditorPane.tsx`
(stored or e-mailed Global-key links, research R-6); `storefront/components/Footer.tsx`'s literal demo
links are named in the guard as Global keys (review N5).

## 2. `GET /api/v1/catalog/categories/resolve/:key?channel=<code>&language=<code>` (storefront scope)

Context: the request's resolved sales channel and language (as `…/products/resolve/:key`); a
request whose sales channel does not resolve is answered `400 UNKNOWN_SALES_CHANNEL` by the
platform before the route runs. The route is the named parameter `:key`: issue #2741 raised the
router's `maxParamLength` to 320 UTF-16 code units, so a 160-character key in any script reaches it
(it was the wildcard `…/resolve/*` until then — plan.md § *Release gate*, part 4); a decoded segment
longer than 320 code units is refused `414 FST_ERR_MAX_PARAM_LENGTH` by the router before the route.
`channel` and `language` are cache discriminators (review S5): the
storefront's Data Cache keys a `fetch` by its URL, so the reference storefront always sends both.
`channel` must equal the resolved channel's code (case-insensitive), else `400 VALIDATION_FAILED`.
`language` is the requested tag: L = `resolveScopeLanguage(channel, language ?? Accept-Language)` —
`en` on an `en-US` channel is `en-US`, a tag the channel does not offer is the channel default; never
a 400 (re-review N-A). `:key` is decoded once (a
malformed escape is refused `400 FST_ERR_BAD_URL` by the router, before the route); over 160 code
points ⇒ 404 without a read.

```ts
categoryPagePathsSchema = z.object({
  canonical: z.string(),                                         // categoryPath at (C, L)
  alternates: z.array(z.object({ languageCode: z.string(), path: z.string() })), // every channel language
  xDefault: z.string(),                                          // categoryLogicalPath(effective key at the default language)
});
categoryKeyResolutionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('category'), categoryId: uuidSchema, key: z.string(), globalKey: z.string(), paths: categoryPagePathsSchema }),
  z.object({ kind: z.literal('redirect'), key: z.string(), languageCode: z.string(), path: z.string(), permanent: z.boolean() }),
]);
```

Order (research R-4), for a key inside the grammar: effective key ⇒ `category`; another current key
at (C, L) ⇒ `redirect` `permanent: true`; effective key at another language **the channel offers** ⇒
`redirect` `permanent: false`, `path` the category's address at L (a row of a language no longer
offered never answers — review N2); otherwise `404 CATEGORY_NOT_FOUND`. Unreachable category ⇒ the
same 404.

For a key **outside** the grammar: the exact legacy spelling recorded by the upgrade
(`category_upgrade_slug_renames.old_slug`, `legacy_redirect`) ⇒ `redirect` `permanent: true` to the
category's effective address at (C, L) (research R-21); else the NFC + lower-case form, when inside
the grammar and answered by the steps above ⇒ `redirect` to that answer's address (`permanent: true`,
or the 307's `false`) — `/c/Drills` is redirected to `/c/drills`, never served (review N1); else 404.
Independent of `seo` and `url_redirects`. Response is shared-cacheable per channel and language
(no personal data); the storefront caches it under `catalog:categories`, one Data Cache entry per
(key, channel, language) by construction of the URL.

## 3. Read fields added (never changed)

| Shape | Field | Value |
| --- | --- | --- |
| `CategoryNode` (`GET /api/v1/catalog/categories`) | `slug` | **unchanged**: the Global key |
| | `urlKey` (new, required in the schema, produced by every producer in the same PR) | effective key at the request's (C, L) |
| `productDetail.categories[]` | `slug` | unchanged: Global key |
| | `urlKey` (new, required) | as above |
| `ProductSummary.categorySlugs` | — | unchanged: Global keys (identifiers) |

No path travels on the wire (owner ruling, 2026-12-18): a consumer builds a category's link with
`categoryLogicalPath(urlKey)` (§1). A consumer built before 214 keeps working: `slug` is still a
valid address (it resolves, with one 308 where a narrower key overrides it).

## 4. The reference storefront

- `storefront/app/(catalog)/c/[slug]/resolution.ts` (new, the product twin): `categoryForKey(key, ctx)`
  calls §2; on `redirect` re-checks `^(\/[a-z]{2,3}(-[a-z0-9]{1,8})*)?\/c\/[^/\\?#]+(\?[^\\#]*)?$`, then
  `permanentRedirect` (308) or `redirect` (307), carrying the request's query string (filters, sort,
  cursor) over; a 404 ⇒ `notFound()` — or, once spec 213 has landed, its `notFoundOrRedirect`, called
  **only** after the resolve answered 404 (order of checks: `ports-and-events.md` §6).
- `page.tsx`: metadata canonical = `paths.canonical`, alternates = `paths.alternates` + `x-default`;
  the node for name and product count is found **by id** in the tree; `listProducts({ categorySlug:
  globalKey })`; `basePath` and pagination use `paths.canonical`'s logical form.
- Links: home tiles (`app/page.tsx`), not-found tiles (`app/not-found.tsx`), product breadcrumbs
  (`app/(catalog)/p/[slug]/page.tsx`), sitemap (`app/sitemap.ts`, the request language's path),
  `CategoryList`/`CategoryGrid` (`packages/cms-components`) use `categoryLogicalPath(urlKey)`.
- `resolveCategoryKey(key, ctx)` in `storefront/lib/api/catalog.ts` builds
  `/api/v1/catalog/categories/resolve/<encoded key>?channel=<ctx.salesChannelCode>&language=<ctx.locale>`
  (`revalidate: 300`, tag `catalog:categories`) and passes the segment as received — it does not
  lower-case it, so the backend's legacy step sees the old spelling.
- Page-builder links/buttons keep the Global key (`/c/<slug>`): one 308 where overridden.

## 5. Backend emitters

- `seo` sitemap: one URL per channel language, `categoryPath` over
  `catalogCategoryReadPort.effectiveUrlKeys(memberIds, channelId)`; membership filtering as today.
- `megamenu`: `localizedCategoryLink` takes the effective key map for the menu's channel and
  language, from the same port, and builds `categoryLogicalPath(key)` (the storefront localises menu
  URLs as today).
- 213's catalog address source: `categoryStorefrontPaths`, `listCategoryStorefrontPaths`,
  `classifyCategoryPaths` (ports-and-events.md §4); 213 observes changes through
  `category.url_keys.updated.v1` and `category.updated.v1` (§5).
