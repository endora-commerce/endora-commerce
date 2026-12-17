# Contract: the listing robots policy — filtered listings and search results (owner: `seo`)

Owner rulings (`spec.md` § *Owner rulings*): **OQ-2** — `noindex, follow` on listing states with two
or more active filter values, per-channel setting defaulting to "two or more"; (a) no canonical beside
that `noindex`; (b) owned by `seo`, independent of `filter_landing_pages`. **A** — no hreflang
alternates beside it either. **B** — three surfaces: `/c/<key>` and `/catalog` (the threshold rule, one
code path), and search results (`/search?q=…`, `/catalog?q=…`: `noindex, follow` whenever a query is
present). Decision and alternatives: `research.md` R-5. Delivered as `seo`'s own pull request
(`plan.md` PR-9). Contract-surface rules: `specs/conventions/contract-surface.md`; everything here is
an addition, and the behaviour change is **breaking** (upgrade note, FR-060).

## 1. Settings (owner `seo`, `packages/modules/seo/src/manifest.ts`)

```ts
{
  code: 'seo.noindex_filtered_listings',
  name: 'Do not index filtered listings',
  description:
    'With "Two or more filters", a category or catalogue listing with two or more active filters asks search engines not to index it and follow its links, and carries no canonical link or language alternates. Applies within minutes.',
  groupCode: 'seo',
  valueType: 'string',
  enumOptions: ['never', 'two_or_more_filters'],
  defaultValue: 'two_or_more_filters',
},
{
  code: 'seo.noindex_search_results',
  name: 'Do not index search results',
  description:
    'Search results pages ask search engines not to index them and follow their links, and carry no canonical link or language alternates. The search page without a query is not affected. Applies within minutes.',
  groupCode: 'seo',
  valueType: 'boolean',
  defaultValue: true,
}
```

Both take an all-channels value and per-channel values, as `seo.default_robots`. Labels:
`settingLabels.seo.<code>.{name,description}` and the filter setting's two choice labels in
`packages/modules/seo/i18n/{en,pl}.json` (`specs/conventions/module-i18n.md`).

**Two settings, not one** (ruling B, research R-5): the threshold and the query switch answer
different questions and combine freely; one choice list would need four values (`never`,
`two_or_more_filters`, `search_only`, `two_or_more_filters_and_search`) to say what two switches say,
and a later threshold value would double them again.

Interpreted only in `packages/modules/seo/src/backend/services/robots-policy.ts`:

```ts
export const FILTERED_LISTINGS_SETTING_CODE = 'seo.noindex_filtered_listings';
export const SEARCH_RESULTS_SETTING_CODE = 'seo.noindex_search_results';
/** `two_or_more_filters` ⇒ 2; `never` ⇒ null; anything else ⇒ UnknownFilteredListingsTokenError. */
export function filteredListingPolicyForToken(token: unknown): { noindexFromFilterCount: number | null };
```

The manifest's `enumOptions` and this map are held to each other by `robots-policy.test.ts`, as the
default-robots tokens already are.

## 2. Wire: `GET /api/v1/storefront/seo/robots-policy` gains an optional member

```ts
// packages/contracts/src/seo.ts — additive
export const storefrontListingRobotsPolicySchema = z.object({
  /** Active filter values (price bound = 1) from which a category or catalogue state is `noindex, follow`; `null` = never. */
  noindexFromFilterCount: z.number().int().min(1).nullable(),
  /** `true` ⇒ `/search` and `/catalog` with a non-blank `q` are `noindex, follow`. */
  noindexSearchResults: z.boolean(),
});

export const storefrontRobotsPolicySchema = z.object({
  index: z.boolean(),
  follow: z.boolean(),
  /** Absent from an older backend. Absent ⇒ no listing rule at all. */
  listings: storefrontListingRobotsPolicySchema.optional(),
});
```

- The channel is the request's resolved channel; each value is that channel's (else the all-channels
  value, else the default). No answer is computed across channels.
- An unreadable stored value of either setting gives that field its "no rule" value (`null` /
  `false`) and is logged with the channel and the stored value; it never turns the answer into a `500`
  (that rule stays `index`/`follow`'s).
- `seo` off ⇒ `503 MODULE_DISABLED` (registration seam), which the storefront already reads as "no
  policy, definitively".

## 3. Pure helpers (`packages/contracts/src/seo.ts`, no Zod use; usable by any storefront)

```ts
export type ListingSurface = 'category' | 'catalog' | 'search';

/** Attribute filter values (de-duplicated per key), plus 1 when any price bound is present. Sort, limit, view, cursor never count. */
export function listingFilterCount(input: {
  attributeFilters: Readonly<Record<string, readonly string[]>>;
  hasPriceBound: boolean;
}): number;

/** A query is present when `q` is a string that is not empty after trimming (the search page's own rule). */
export function listingHasQuery(q: string | readonly string[] | undefined): boolean;

/**
 * True when the state must be `noindex, follow` with no canonical and no alternates:
 *  - `search` or `catalog` with a query and `policy.noindexSearchResults` (FR-075), whatever the count;
 *  - `category` or `catalog` with `listingFilterCount ≥ policy.noindexFromFilterCount` (FR-070);
 *  - never for `search` without a query (FR-076), never when `policy` is absent (FR-074).
 */
export function listingIsNoindex(
  input: {
    surface: ListingSurface;
    attributeFilters: Readonly<Record<string, readonly string[]>>;
    hasPriceBound: boolean;
    q: string | readonly string[] | undefined;
  },
  policy: { noindexFromFilterCount: number | null; noindexSearchResults: boolean } | undefined,
): boolean;
```

Shared vectors (`packages/contracts/src/seo-listing-robots.vectors.ts`) are run by the contracts and
storefront tests: every surface; 0 – 3 values, repeated values, a price bound alone and with values;
`q` absent, empty, blank, present, repeated; `sort` / `limit` / `view` / `cursor` present; policy with
each threshold and search value, and absent.

## 4. Reference storefront

| File | Change |
| --- | --- |
| `storefront/lib/seo/crawler-policy.ts` | `RobotsPolicy` carries the optional `listings` member through its cached read; `isRobotsPolicyResponse` accepts it when absent |
| `storefront/lib/seo/robots-directive.ts` | `FILTERED_LISTINGS_REQUEST_HEADER = 'x-robots-filtered-listings'` (a positive integer) and `SEARCH_RESULTS_REQUEST_HEADER = 'x-robots-search-results'` (`1`); `forwardListingPolicy(headers, read)` **writes or deletes each** on every request (the `forwardRobotsDefault` rule: a client never chooses them); `listingPolicyFromHeaders(get)` accepts only those spellings |
| `storefront/middleware.ts` | calls `forwardListingPolicy` beside `forwardRobotsDefault`, from the same read |
| `storefront/lib/seo/listing-metadata.ts` (new) | `listingMetadata(surface, searchParams, pageMetadata)` — the one code path: reads the headers, calls `listingIsNoindex`, and returns either the page's metadata with `robots: { index: false, follow: true }` and **no `alternates`**, or the page's metadata unchanged |
| `storefront/app/(catalog)/c/[slug]/page.tsx` | `generateMetadata` passes its result through `listingMetadata('category', …)` |
| `storefront/app/(catalog)/catalog/page.tsx` | `generateMetadata` takes `searchParams` and passes through `listingMetadata('catalog', …)` (ruling B: same rule, same code) |
| `storefront/app/(catalog)/search/page.tsx` | `generateMetadata` takes `searchParams` and passes through `listingMetadata('search', …)`; without a query its head is today's, byte for byte (FR-076) |

A landing route (`c/[slug]/[landing]`) never reads the headers (FR-019). The middleware's existing
`x-search` hand-off is not used: the pages already receive `searchParams`.

## 5. Off-state and compatibility (FR-072, FR-074)

| Situation | `/c/<key>`, `/catalog` with ≥ 2 values, no `q` | `/search?q=…`, `/catalog?q=…` | `/search` |
| --- | --- | --- | --- |
| `seo` on, defaults | `noindex, follow`; no canonical; no alternates | `noindex, follow`; no canonical; no alternates | as today |
| filter setting `never` | as today | per the search switch | as today |
| search switch off | per the threshold | `/search?q=`: as today; `/catalog?q=` with ≥ 2 values: per the threshold | as today |
| `seo` off | as today | as today | as today |
| `filter_landing_pages` on, off or absent | no effect | no effect | no effect |
| Older backend (member absent) / older storefront (member dropped) | as today | as today | as today |

"As today" = canonical to the listing's bare path (`/search` for search results) with its alternates.

## 6. `seo` module description

`seo`'s manifest `description` and `module.description` in `packages/modules/seo/i18n/{en,pl}.json`
gain: switching it off also withdraws the "do not index" directives on filtered listings and search
results (FR-073). Spec 217 T057a/T057b rewrite the same sentence; whichever lands second keeps both
clauses.

## 7. Sitemap

Not this contract's: spec 217 is changed in parallel never to list `/search` in the sitemap, with or
without a query (`specs/217-sitemap-index/`). `/catalog` stays listed (bare path).
