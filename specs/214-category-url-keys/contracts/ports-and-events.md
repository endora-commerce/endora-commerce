# Contract: ports, events, the shared path function, and the spec 213 hand-off

Contract-surface rules: `specs/conventions/contract-surface.md`. Every change below is an addition.

## 1. `catalogCategoryReadPort` — one new method

```ts
interface CatalogCategoryReadPort {
  // …existing methods unchanged…
  /**
   * Feature 214 — the effective URL key per channel language of each live category: its
   * Channel × language key, else its Channel key, else its Global key (`slug`). Every live category
   * is answered for every sales channel (categories are served on every channel; ruling OQ-2 — the visibility vs
   `sales_channel_categories` alignment is issue #2680, not 214).
   * **Applies no reachability**: an inactive category, or one under an inactive ancestor, still has
   * keys here; a caller that links filters `isActive` and the ancestors itself (megamenu does).
   * An unknown channel answers an empty map. One statement per id chunk.
   */
  effectiveUrlKeys(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>>;
}
```

Consumers: `seo` (sitemap), `megamenu` (menu links). Both already hold the port (`catalog` is
non-deactivatable), so no manifest edge changes.

## 2. `catalogCategoryCommandPort` — one new method

```ts
interface CategoryUrlKeyWrite { channelId: string | null; languageCode: string | null; key: string | null }
// channelId null = the Global key (key must be non-null); key null = inherit (remove the own key)

type CategoryUrlKeyWriteOutcome =
  | { channelId: string | null; languageCode: string | null; key: string | null; written: true;
      /** Ruling OQ-4a — present only while url_redirects is present and the address is a rule's source. */
      warnings?: Array<{ kind: 'shadows_redirect'; ruleId: string; applies: 'always' | 'only_when_not_found' }> }
  | { channelId: string | null; languageCode: string | null; key: string; written: false;
      issue: { kind: 'current'; heldByCategoryId: string } | { kind: 'limit_reached' } };

interface CatalogCategoryCommandPort {
  // …existing methods unchanged; a `slug` in `create`/`update` input goes through the same writer
  // in interactive mode (a taken slug still throws 409 CATEGORY_SLUG_TAKEN)…
  /**
   * Feature 214 — `category.url_keys.set`: the category's keys at the scopes named, in
   * **integration mode**: a key another category holds is not written and is reported; the rest is
   * written. One audited Command per call (ambient actor, no permission checked — the caller's own
   * gate), emits `category.url_keys.updated.v1` (and `category.updated.v1` for a Global key change).
   * Spec 213 observes the resulting address change through those events (§6). An unknown
   * channel or a language it does not offer is refused `422 SCOPE_INVALID` for the whole call;
   * a missing category `404 NOT_FOUND`. At most 1 000 new keys per call (`limit_reached` beyond).
   * Integration mode never asks for confirmation: a key that shadows a url_redirects rule is
   * written and carries `warnings` (ruling OQ-4a, §8).
   */
  setUrlKeys(id: string, writes: readonly CategoryUrlKeyWrite[], options?: AggregateCommandOptions):
    Promise<{ outcomes: CategoryUrlKeyWriteOutcome[] }>;
}
```

## 3. `catalogBulkImportPort.importCategories` — row shape grows

```ts
interface CategoryImportRow {
  // …existing fields unchanged…
  /** Feature 214 — when set and naming a live category, the row is matched by id (ruling OQ-3). */
  id?: string;
  /** Feature 214 — scoped keys of the row (channelId non-null); applied in integration mode. */
  urlKeys?: readonly CategoryUrlKeyWrite[];
}
```

`BulkImportReport` (`packages/contracts/src/import-export.ts`) gains nothing: a skipped key is a
`fieldErrors` entry `{ index, column: '<the header>', code: 'CATEGORY_URL_KEY_TAKEN' }` — the
existing feature-174 shape for "this cell was refused, the row's other fields apply" — so it does not
make `imported` 0. A key written over a url_redirects rule's source is a `warnings` entry
`{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }` (ruling OQ-4a; `warnings` already
exists on the report — the entry kind is new and is added to its union). Its doc comment widens from "products imports only" to "products and categories
imports". A row error (unknown parent, a taken Global key on create, `NULL` in a key cell) still
stops the whole file, as today.

## 4. The category address functions — the seam shared with spec 213 (catalog-internal)

File: `packages/modules/catalog/src/backend/services/category-storefront-paths.ts`.

```ts
/** Effective logical path per channel language of every **reachable** category among the ids. */
export async function categoryStorefrontPaths(
  em: EntityManager,
  categoryIds: readonly string[],
  channel: { id: string; languages: readonly string[]; defaultLanguage: string },
): Promise<Map<string, Map<string, string>>>; // categoryId → languageCode → logical path ("/c/<key>")

/** Every reachable category's effective paths on the channel, paged by category id (for listAddresses). */
export async function listCategoryStorefrontPaths(
  em: EntityManager,
  channel: { id: string; languages: readonly string[]; defaultLanguage: string },
  cursor: string | null,
  limit: number,
): Promise<{ items: Array<{ categoryId: string; paths: Map<string, string> }>; next: string | null }>;

/**
 * Which (language, logical path) pairs are a **live** category address on the channel: the key is,
 * for a reachable category, its effective key at L or another of its current keys at L (its Channel
 * key, its Global key) — exactly resolve steps 1–2 (storefront-api.md §2). A key that is only
 * another language's effective key (resolve step 3, a 307) is **not** live.
 */
export async function classifyCategoryPaths(
  em: EntityManager,
  channel: { id: string; languages: readonly string[] },
  items: readonly { languageCode: string; logicalPath: string }[],
): Promise<Set<number>>; // indexes of the live items
```

"Reachable" = live, active, every ancestor active. Every sales channel is considered (no
membership, ruling OQ-2). The resolve endpoint's `paths` and `effectiveUrlKeys` are built on the same key
reads, so the four answers cannot disagree.

Spec 213's catalog `UrlAddressSource` for `category` is a thin adapter over these:

| 213 member | Category answer |
| --- | --- |
| `changeEvents` | `['category.updated.v1', 'category.url_keys.updated.v1', 'category.created.v1', 'category.deleted.v1']` — the first two are **required** (a Global key change emits both; a Channel or Channel × language key change emits **only** `category.url_keys.updated.v1`; activation and parent changes, which change reachability, emit `category.updated.v1`) |
| `tracksMoves` | `true` |
| `compileAddresses` | `categoryStorefrontPaths`; `visibility: 'public'` always (categories have no audience); unreachable ⇒ absent |
| `visibleAddress` | the effective path at L when reachable, else `null` |
| `classifyPaths` | `classifyCategoryPaths` ⇒ `live`; never `former` (categories keep no former keys) |
| `addressesOf(ids)` / `listAddresses` | `categoryStorefrontPaths` / `listCategoryStorefrontPaths`, one `TrackedAddress` per (category, channel, language) |
| `formerAddresses` | empty |
| `resolveKeys` | 213's slug path, and a bare Global key (unique after 214) |
| `missing` | ids with no live row |

Whichever of this feature's PR-1 and spec 213's PR-2 lands first creates the file with these
signatures; the other imports it. Until 214 lands, the functions answer `/c/<slug>` for every
language — the same contract with only Global keys.

## 5. Events

```ts
// packages/contracts/src/catalog.ts, beside categoryCreatedEventSchema
export const categoryUrlKeysUpdatedEventSchema = z.object({ categoryId: z.string().uuid() });
```

| Event | When | Subscribers (all `ctx.subscribe`) |
| --- | --- | --- |
| `category.url_keys.updated.v1` | a key write changed any key of the category (create with keys, update, port, import per touched category) | `catalog`: `catalogCategoryRevalidator.revalidate(['catalog:categories'])`; `megamenu`: drop cached menus + post its tag; `seo`: `seoSitemapService.markAllStale()`; **`url_redirects`** (spec 213): recompile + reconcile the category, through the category source's `changeEvents` |
| `category.updated.v1` | as today, plus a Global key change through any writer | unchanged; `megamenu` also subscribes (cache drop); `url_redirects` through `changeEvents` |
| `category.created.v1`, `category.deleted.v1` | as today | `megamenu` also subscribes (cache drop); `url_redirects` through `changeEvents` (recommended) |

`category.url_keys.updated.v1` is internal: `catalog` does not push it into `webhookEventRegistry`
(it offers only `product.created.v1`, `product.updated.v1`, `product.archived.v1`).

**214 emits no address-move event.** Spec 213 (since `f7982b61`, review item B3) observes moves by
comparing its known-addresses table with the category source's answer, triggered by the events
above and by its 15-minute sweep. A lost event therefore delays a category's automatic redirect by
at most one sweep; it is never lost.

## 6. Composition with spec 213 on the storefront — order of checks, one hop

For a request `/[prefix]/c/<k>` on channel C in language L:

1. **213 middleware, public map** (before rendering). A manual "always" rule wins — the operator's
   explicit choice. An automatic rule (exact, language-scoped, "only when not found") is **compiled
   out** while `/c/<k>` is live at (C, L) per `classifyCategoryPaths` — i.e. whenever 214 steps 1–2
   would answer — so it can only fire on an address 214 does not serve or redirect at L. Its target
   is the category's current effective path at L ⇒ final page, one hop.
2. **214 resolve** in `app/(catalog)/c/[slug]/page.tsx`: step 1 serves; step 2 answers one 308 to the
   effective path; step 3 one 307 to the effective path at L. Every 214 target is an effective path,
   which step 1 serves ⇒ never a second hop.
3. **213 lazy branch** — only where the resolve answered 404: the page calls `notFoundOrRedirect`
   instead of `notFound()`. Never earlier: a lazy rule must not pre-empt a current key.

A former key that is also another language's effective key (step 3, not "live") is answered by the
middleware's automatic 308 when one exists, else by 214's 307 — both one hop to the same final
address.

Known two-hop cases, accepted and documented:
- **Recompile window**: between a key write and 213's recompile (seconds, triggered by
  `category.url_keys.updated.v1`), a public rule's precomputed target may be the previous effective
  path, which 214 step 2 then redirects once more. Bounded by the recompile, not by the 15-minute
  sweep, which is why 213 must subscribe to that event.
- **Trailing slash** (213 R-21): `/c/<current-but-not-effective key>/` gets the middleware's
  slash-removing 308, then 214's 308 — the same as a product's non-effective key today.

## 7. What spec 213 has to change (hand-off; 214 does not edit 213's files)

Against `origin/feat/213-url-redirects` `f7982b61`:

1. **Category source `changeEvents`** (research R-8/R-19, `contracts/events-and-ports.md` §3, T036,
   T041, T090) must include **`category.url_keys.updated.v1`** beside `category.updated.v1` (and,
   recommended, `category.created.v1` and `category.deleted.v1`). Without it a Channel or Channel ×
   language key change is picked up only by the 15-minute sweep, and the public map keeps a stale
   target until then (§6, recompile window).
2. **Which channels** — `events-and-ports.md` §3 ("category membership and slug"), T035 (category
   bullet: "membership through the accessor") and T084 ("per carrying channel"): replace with
   "every sales channel where `categoryStorefrontPaths` answers the category". The storefront serves
   categories on every channel regardless of `sales_channel_categories` (214 research R-3, ruling OQ-2); a
   membership-filtered source would mark working category pages "target unavailable" and miss moves.
3. **Address functions** — T041/T084/T090 adopt the signatures of §4 (`categoryStorefrontPaths`,
   `listCategoryStorefrontPaths`, `classifyCategoryPaths`) and the adapter table of §4.
4. **`classifyPaths` for categories** answers `live` for every **current** key at (C, L) — effective,
   Channel or Global — not only the effective path (§6 step 1); otherwise an automatic rule could
   fire on an address 214 serves.
5. **`compileAddresses` visibility** for categories is always `public` (no audience), so category
   rules never go to the lazy set for visibility reasons; an unreachable category is absent
   (`missing` target ⇒ lazy set, as 213 R-20 says).
6. **T090's hand-off note** — take the `tracksMoves: true` branch; drop "if #2670 gives categories
   reserved … keys … switches to `tracksMoves: false`": 214 chose rules (214 research R-5).
7. **Optional** — FR-030 / `contracts/csv-format.md`: accept a bare Global key as the category
   business key (unique after 214), beside the slug path.
8. **Optional, documentation** — note the two accepted two-hop cases of §6 in 213's docs beside R-21.
9. **New port method `urlRedirectRuleReadPort.rulesAtSources`** (ruling OQ-4a, §8) — additive on
   213's published read port (or, if 213 publishes no read port, a new `urlRedirectRuleReadPort`
   registered by `url_redirects` and listed in its manifest's `provides`). Answers, per item, the
   enabled rules whose **exact** source is that logical path on the channel or on all channels, in
   that language or language-neutral, excluding rules whose target is `exceptTarget`. The same
   matching as 213's `LAZY_RULE_OVER_LIVE_PAGE` check, read the other way round. Without it 214
   ships the admin and import with the warning inert (the catalog test of the absent port still
   passes) — so it is a **release-gate** item too (plan § Release gate).

Ruling OQ-4b: 214 does not ship in a release before 213's automatic redirects (213 PR-7) — items 1–6
and 9 are therefore all on master before 214's integration branch merges (plan § Release gate).

Obsolete since `f7982b61` and **withdrawn** from the previous list: the `storefront_address.moved.v1`
trigger widening and moving its emission into 214's writer — 213 no longer has the event.

## 8. The redirect-shadow check (ruling OQ-4a)

```ts
// Published by url_redirects (213), consumed by catalog as `degrades-without`.
interface UrlRedirectRuleReadPort {
  // …213's methods…
  rulesAtSources(
    salesChannelId: string,
    items: ReadonlyArray<{ languageCode: string | null; logicalPath: string }>,
    exceptTarget?: { entityType: string; entityId: string },
  ): Promise<Array<Array<{ ruleId: string; applies: 'always' | 'only_when_not_found' }>>>;
}
```

Catalog manifest (`packages/modules/catalog/src/manifest.ts`) gains a `nonBindingDependencies` entry
`{ moduleId: 'url_redirects', name: 'urlRedirectRuleReadPort', kind: 'degrades-without', whenAbsent:
'Category URL key saves no longer warn about redirect rules at the same address; nothing else
changes.' }`. Catalog resolves it per use after `effectiveState.isPresent('url_redirects')`, before
the Command; `url_redirects` gains no dependency on `catalog` (Constitution I). The three callers —
admin save (409 + confirmation), `setUrlKeys` (outcome `warnings`), import (report `warnings`) —
share one catalog-internal helper `findRedirectShadows(em, channelId, items, categoryId)`.
It lands in PR-5, after `integration/214-category-url-keys` is rebased onto a `master` holding 213's
port type; the 409 and warning shapes are 214's own and land in PR-1.
