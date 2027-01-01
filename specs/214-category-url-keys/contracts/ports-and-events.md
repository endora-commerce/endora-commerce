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
      warnings?: Array<{ kind: 'shadows_redirect'; ruleId: string; applies: 'always' | 'if_not_found' }> }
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
exists on the report — the entry kind is new). Its doc comment widens from "products imports only" to "products and categories
imports".

**The warning type is flattened (owner ruling D-307, 2026-12-18).** Adding the kind to the per-kind
object union widened the return type of `CatalogBulkImportPort.importCategories`,
`CatalogBulkImportPort.importProducts` and `InventoryStockImportPort.importStockLevels`, which
`check:release-intent` reports as `contract-changed-without-deprecation`. The break is taken in this
release, ledgered in `backend/scripts/ledgers/contract-surface-breaks.ts` and announced under
`{#after-0-117-0-import-report-warnings}` in the 0.117.0 upgrade notes, in a shape that keeps later
kinds compatible:

```ts
/** @extensible unknown values: show the row and column it names, otherwise a generic warning, and ignore fields you do not know. */
export type BulkImportWarningKind = 'unmapped_locale' | 'url_key_shadows_redirect';

export interface BulkImportWarning {
  kind: BulkImportWarningKind;
  index?: number;
  column?: string;
  locale?: string;                // unmapped_locale
  sourceChannel?: string | null;  // unmapped_locale
  products?: number;              // unmapped_locale
  key?: string;                   // url_key_shadows_redirect
  ruleIds?: string[];             // url_key_shadows_redirect
}

interface BulkImportReport {
  // …
  warnings?: BulkImportWarning[];
}
```

Each kind fills the fields it names and leaves the others absent. The admin products import screen
shows `unmapped_locale` with its sentence and any other kind by the row and column it names, else as
a generic warning. A row error (unknown parent, a taken Global key on create, `NULL` in a key cell) still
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
| `category.updated.v1` | as today, plus a Global key change through any writer, plus an import that changes an existing category's name, parent, order or visibility (once per category that really changed, issue #3312) | unchanged; `megamenu` also subscribes (cache drop); `url_redirects` through `changeEvents` |
| `category.created.v1`, `category.deleted.v1` | as today; the import announces `category.created.v1` once per category it creates (issue #3319) | `megamenu` also subscribes (cache drop); `url_redirects` through `changeEvents` (recommended) |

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

Re-based on `origin/feat/213-url-redirects` `c128a4ab28`, the approved head that merges (review S6).
213 folded items 1–8 of this list (as it stood at `1eb71b0101`) into its tasks — its own index,
`specs/213-url-redirects/tasks.md` § *Spec 214 hand-off*, maps each to tasks. Only item 9 is open.

| # | Edit | State at `c128a4ab28` |
| --- | --- | --- |
| 1 | `category.url_keys.updated.v1` (and `category.created.v1`, `category.deleted.v1`) in the category source's `changeEvents` and the recompile | **adopted** — 213 T036, T041 |
| 2 | Every sales channel where `categoryStorefrontPaths` answers the category, no `sales_channel_categories` filter (214 research R-3, ruling OQ-2; issue #2680) | **adopted** — 213 T035, T084 |
| 3 | The address functions of §4 (`categoryStorefrontPaths`, `listCategoryStorefrontPaths`, `classifyCategoryPaths`); whichever PR lands first creates `category-storefront-paths.ts` | **adopted** — 213 T041 |
| 4 | Category visibility always `public`; an unreachable category absent | **adopted** — 213 T035 |
| 5 | `classifyPaths` answers `live` for every current key at (C, L); `formerAddresses` empty; `resolveKeys` by bare Global key | **adopted** — 213 T035, T075, T077 |
| 6 | `tracksMoves: true` kept (T090) | **adopted** — 213 T090 |
| 7 | CSV target accepts a bare category Global key | **adopted** — 213 T075, T077 |
| 8 | The two accepted two-hop cases of §6 documented | **adopted** — 213 T109 |
| 9 | **`urlRedirectRuleReadPort.rulesAtSources`** (§8; ruling OQ-4a) — additive on 213's published `UrlRedirectRuleReadPort` (213 `contracts/events-and-ports.md`), answering per item the enabled rules whose **exact** source is that logical path on the channel or on all channels, in that language or language-neutral, excluding rules targeting `exceptTarget`; `applies` in 213's values `always` \| `if_not_found` (213 data-model.md, `url_redirect_rules.applies`) | **open — issue #2682** (213's contracts + a task). PR #2676 is frozen at its approved head, so the amendment lands as its own change on `integration/213-url-redirects` or on `master` after it; either way before 214's integration MR (plan.md § *Release gate*, T061) |

Also expected, nothing for 213 to change (review N4): with 213 installed when 214's upgrade runs,
213's reconcile observes the upgrade's renames as moves and creates an automatic `if_not_found` rule
from each renamed category's old path — dormant for a duplicate (the kept category is live at that
address), and agreeing with catalog's legacy-spelling 308 for a normalised slug (research R-21).
214's T054 expects both.

Obsolete since `f7982b61` and **withdrawn**: the `storefront_address.moved.v1` trigger widening and
moving its emission into 214's writer — 213 no longer has the event.

## 8. The redirect-shadow check (ruling OQ-4a)

```ts
// Published by url_redirects (213), consumed by catalog as `degrades-without`. Issue #2682.
interface UrlRedirectRuleReadPort {
  // …213's methods…
  rulesAtSources(
    salesChannelId: string,
    items: ReadonlyArray<{ languageCode: string | null; logicalPath: string }>,
    exceptTarget?: { entityType: string; entityId: string },
  ): Promise<Array<Array<{ ruleId: string; applies: 'always' | 'if_not_found' }>>>;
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
