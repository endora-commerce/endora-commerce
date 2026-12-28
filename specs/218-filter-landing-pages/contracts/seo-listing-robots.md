# Contract: the listing robots policy — filtered listings (owner: `seo`) and catalogue search results (route-declared)

Owner rulings (`spec.md` § *Owner rulings*): **OQ-2** — `noindex, follow` on listing states with two
or more active filter values, per-channel setting defaulting to "two or more"; (a) no canonical beside
that `noindex`; (b) owned by `seo`, independent of `filter_landing_pages`. **A** — no hreflang
alternates beside it either. **B** — the threshold rule covers `/c/<key>` and `/catalog` through one
code path. **C** — search `noindex` is **structural**, not a setting: `/search` is `noindex, follow` in
every state, declared by the route itself (`specs/217-sitemap-index/` ruling OQ-13, task T050a), and
`/catalog?q=…`, which renders the same results, follows the same rule the same way. Decision and
alternatives: `research.md` R-5. Delivered in `seo`'s own pull request (`plan.md` PR-9).
Contract-surface rules: `specs/conventions/contract-surface.md`; everything here is an addition, and
the behaviour change is **breaking** (upgrade note, FR-060).

## 1. Setting (owner `seo`, `packages/modules/seo/src/manifest.ts`)

```ts
{
  code: 'seo.noindex_filtered_listings',
  name: 'Do not index filtered listings',
  description:
    'Listings with two or more filters ask search engines not to index them. Applies within minutes.',
  groupCode: 'seo',
  valueType: 'string',
  enumOptions: ['never', 'two_or_more_filters'],
  defaultValue: 'two_or_more_filters',
}
```

The description keeps to the 120 characters `check:text-budget` allows; what a `noindex` state drops
(the canonical link and the language alternates) is on the module's documentation page.

All-channels value and per-channel values, as `seo.default_robots`. Labels:
`settingLabels.seo.noindex_filtered_listings.{name,description}` and the two choice labels in
`packages/modules/seo/i18n/{en,pl}.json` (`specs/conventions/module-i18n.md`).

**No search-results setting** (ruling C): `/search`'s `noindex` is declared by its route and held by
`check:storefront-indexability` (217 OQ-13, T050a), so a switch could only be turned off by failing
that check. `/catalog?q=…` is the same results page and is declared the same way (§4).

Interpreted only in `packages/modules/seo/src/backend/services/robots-policy.ts`:

```ts
export const FILTERED_LISTINGS_SETTING_CODE = 'seo.noindex_filtered_listings';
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
});

export const storefrontRobotsPolicySchema = z.object({
  index: z.boolean(),
  follow: z.boolean(),
  /** Absent from an older backend. Absent ⇒ no filter-threshold rule. */
  listings: storefrontListingRobotsPolicySchema.optional(),
});
```

- The channel is the request's resolved channel; the value is that channel's (else the all-channels
  value, else the default). No answer is computed across channels.
- An unreadable stored value gives `noindexFromFilterCount: null` and is logged with the channel and
  the stored value; it never turns the answer into a `500` (that rule stays `index`/`follow`'s).
- `seo` off ⇒ `503 MODULE_DISABLED` (registration seam), which the storefront already reads as "no
  policy, definitively".

## 3. Pure helpers (`packages/contracts/src/seo.ts`, no Zod use; usable by any storefront)

```ts
export type ListingSurface = 'category' | 'catalog';

/** Attribute filter values (de-duplicated per key), plus 1 when any price bound is present. Sort, limit, view, cursor never count. */
export function listingFilterCount(input: {
  attributeFilters: Readonly<Record<string, readonly string[]>>;
  hasPriceBound: boolean;
}): number;

/** A query is present when `q` is a string that is not empty after trimming (the search page's own rule). */
export function listingHasQuery(q: string | readonly string[] | undefined): boolean;

/**
 * True when the state must be `noindex, follow` with no canonical and no alternates:
 *  - `catalog` with a query — always, whatever `policy` says or whether there is one (ruling C:
 *    route-declared, the search route's rule; FR-075);
 *  - `category` or `catalog` with `listingFilterCount ≥ policy.noindexFromFilterCount` (FR-070);
 *  - otherwise false; with `policy` absent only the query rule applies (FR-074).
 */
export function listingIsNoindex(
  input: {
    surface: ListingSurface;
    attributeFilters: Readonly<Record<string, readonly string[]>>;
    hasPriceBound: boolean;
    q: string | readonly string[] | undefined;
  },
  policy: { noindexFromFilterCount: number | null } | undefined,
): boolean;
```

Shared vectors (`packages/contracts/src/seo-listing-robots.vectors.ts`) are run by the contracts and
storefront tests: both surfaces; 0 – 3 values, repeated values, a price bound alone and with values;
`q` absent, empty, blank, present, repeated; `sort` / `limit` / `view` / `cursor` present; policy `2`,
`null` and absent.

## 4. Reference storefront

| File | Change |
| --- | --- |
| `storefront/lib/seo/crawler-policy.ts` | `RobotsPolicy` carries the optional `listings` member through its cached read; `isRobotsPolicyResponse` accepts it when absent |
| `storefront/lib/seo/robots-directive.ts` | `FILTERED_LISTINGS_REQUEST_HEADER = 'x-robots-filtered-listings'` (a positive integer); `forwardListingPolicy(headers, read)` **writes or deletes** it on every request (the `forwardRobotsDefault` rule: a client never chooses it); `listingPolicyFromHeaders(get)` accepts only that spelling |
| `storefront/middleware.ts` | calls `forwardListingPolicy` beside `forwardRobotsDefault`, from the same read |
| `storefront/lib/seo/listing-metadata.ts` (new) | `listingNoindex(surface, searchParams)` — the one decision both pages share: reads the header and calls `listingIsNoindex` |
| `storefront/app/(catalog)/c/[slug]/page.tsx` | where `listingNoindex('category', …)` says so, `generateMetadata` returns its title and sharing card with `robots: { index: false, follow: true }` and **no `alternates`**; otherwise its result is unchanged. The route writes both objects itself: `check:storefront-indexability` reads them there |
| `storefront/app/(catalog)/catalog/page.tsx` | `generateMetadata` takes `searchParams` and does the same with `listingNoindex('catalog', …)`: the threshold rule (ruling B), and with a non-blank `q` the route-declared search rule (ruling C); its doc block states both |

`storefront/app/(catalog)/search/page.tsx` is **not** edited here: its robots — `noindex, follow` with
no canonical and no alternates in every state — are spec 217's (OQ-13, T050a, T051). A landing route
(`c/[slug]/[landing]`) never reads the header (FR-019).

## 5. Off-state and compatibility (FR-072, FR-074)

| Situation | `/c/<key>`, `/catalog` with ≥ 2 values, no `q` | `/catalog?q=…` | `/search` (any state) |
| --- | --- | --- | --- |
| `seo` on, default | `noindex, follow`; no canonical; no alternates | `noindex, follow`; no canonical; no alternates | spec 217: `noindex, follow`, no canonical, no alternates |
| setting `never` | as today | `noindex, follow` (route-declared) | spec 217 |
| `seo` off | as today | `noindex, follow` (route-declared) | spec 217 |
| `filter_landing_pages` on, off or absent | no effect | no effect | no effect |
| Older backend (member absent) / older storefront (member dropped) | as today | `noindex, follow` with this storefront; as today with an older one | spec 217 |

"As today" = canonical to the listing's bare path with its alternates.

## 6. `seo` module description

`seo`'s manifest `description` and `module.description` in `packages/modules/seo/i18n/{en,pl}.json`
gain: switching it off also withdraws the "do not index" directive on filtered listings (FR-073). It
does **not** mention search: search pages are `noindex` whether `seo` is on or off. Spec 217
T057a/T057b rewrite the same sentence; whichever lands second keeps both clauses.

## 7. Sitemap

Not this contract's: spec 217 never lists `/search`, with or without a query, and no listed address
carries a query, so `/catalog?q=…` is never listed either (217 OQ-13, FR-018, research R-22).
