# Contract: the filtered-listing robots policy (owner: `seo`, ruling OQ-2)

Owner ruling OQ-2 (`spec.md` § *Owner rulings*): `noindex, follow` on category listing states with
two or more active filter values, per-channel setting defaulting to "two or more"; **(a)** no
canonical beside that `noindex`; **(b)** owned by `seo`, independent of `filter_landing_pages`.
Decision and alternatives: `research.md` R-5. Delivered as its own pull request in `seo` (`plan.md`
PR-9). Contract-surface rules: `specs/conventions/contract-surface.md`; everything here is an
addition, and the behaviour change is **breaking** (upgrade note, FR-060).

## 1. Setting (owner `seo`, `packages/modules/seo/src/manifest.ts`)

```ts
{
  code: 'seo.noindex_filtered_listings',
  name: 'Do not index filtered listings',
  description:
    'With "Two or more filters", a category listing with two or more active filters asks search engines not to index it and follow its links, and carries no canonical link. Applies within minutes.',
  groupCode: 'seo',
  valueType: 'string',
  enumOptions: ['never', 'two_or_more_filters'],
  defaultValue: 'two_or_more_filters',
}
```

All-channels value and per-channel values, as `seo.default_robots`. Labels:
`settingLabels.seo.noindex_filtered_listings.{name,description}` and the two choice labels in
`packages/modules/seo/i18n/{en,pl}.json` (`specs/conventions/module-i18n.md`). Interpreted only in
`packages/modules/seo/src/backend/services/robots-policy.ts`:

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
export const storefrontFilteredListingsPolicySchema = z.object({
  /** Active filter values (price bound = 1) from which a category listing state is `noindex, follow`; `null` = never. */
  noindexFromFilterCount: z.number().int().min(1).nullable(),
});

export const storefrontRobotsPolicySchema = z.object({
  index: z.boolean(),
  follow: z.boolean(),
  /** Absent from an older backend, and when the stored value is unreadable (logged). Absent ⇒ no rule. */
  filteredListings: storefrontFilteredListingsPolicySchema.optional(),
});
```

- The channel is the request's resolved channel; the value is that channel's (else the all-channels
  value, else the default). No answer is computed across channels.
- An unreadable `seo.noindex_filtered_listings` omits the member and logs the channel and the stored
  value; it never turns the answer into a `500` (that rule stays `index`/`follow`'s).
- `seo` off ⇒ `503 MODULE_DISABLED` (registration seam), which the storefront already reads as "no
  policy, definitively".

## 3. Pure helpers (`packages/contracts/src/seo.ts`, no Zod use; usable by any storefront)

```ts
/** Attribute filter values, plus 1 when any price bound is present. Sort, limit, view, cursor never count. */
export function filteredListingFilterCount(input: {
  attributeFilters: Readonly<Record<string, readonly string[]>>;   // de-duplicated per key
  hasPriceBound: boolean;
}): number;

/** True when the listing state must be `noindex, follow` with no canonical and no alternates. */
export function filteredListingIsNoindex(
  count: number,
  policy: { noindexFromFilterCount: number | null } | undefined,
): boolean;
```

Shared vectors (`packages/contracts/src/seo-filtered-listings.vectors.ts`) are run by the contracts
and storefront tests: 0 – 3 values, repeated values, a price bound alone and with values, `sort` /
`limit` / `view` / `cursor` present, policy `2` / `null` / absent.

## 4. Reference storefront

| File | Change |
| --- | --- |
| `storefront/lib/seo/crawler-policy.ts` | `RobotsPolicy` carries the optional member through its cached read; `isRobotsPolicyResponse` accepts it when absent |
| `storefront/lib/seo/robots-directive.ts` | `FILTERED_LISTINGS_REQUEST_HEADER = 'x-robots-filtered-listings'`; `forwardFilteredListingsPolicy(headers, read)` **writes or deletes** the header on every request (the `forwardRobotsDefault` rule: a client never chooses it); `filteredListingsPolicyFromHeader(value)` accepts only a positive integer |
| `storefront/middleware.ts` | calls `forwardFilteredListingsPolicy` beside `forwardRobotsDefault`, from the same read |
| `storefront/app/(catalog)/c/[slug]/page.tsx` (`generateMetadata`) | counts the state with `filteredListingFilterCount`; when `filteredListingIsNoindex` ⇒ `robots: { index: false, follow: true }` and **no `alternates`** (no canonical, no languages) — ruling OQ-2 (a); otherwise today's metadata unchanged, byte for byte |

A landing route (`c/[slug]/[landing]`) never reads the header (FR-019).

## 5. Off-state and compatibility (FR-072, FR-074)

| Situation | Category listing state with ≥ 2 values |
| --- | --- |
| `seo` on, setting `two_or_more_filters` | `noindex, follow`; no canonical; no alternates |
| `seo` on, setting `never` | as today (canonical to the category) |
| `seo` off | as today |
| `filter_landing_pages` on, off or absent | no effect on any row above |
| Older backend (member absent) | as today |
| Older storefront (member dropped) | as today |

## 6. `seo` module description

`seo`'s manifest `description` and `module.description` in `packages/modules/seo/i18n/{en,pl}.json`
gain: switching it off also withdraws the "do not index filtered listings" directive (FR-073). Spec
217 T057a/T057b rewrite the same sentence; whichever lands second keeps both clauses.
