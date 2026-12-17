# Contract: ports, events, the shared path function, and the spec 213 hand-off

Contract-surface rules: `specs/conventions/contract-surface.md`. Every change below is an addition.

## 1. `catalogCategoryReadPort` — one new method

```ts
interface CatalogCategoryReadPort {
  // …existing methods unchanged…
  /**
   * Feature 214 — the effective URL key per channel language of each live category: its
   * Channel × language key, else its Channel key, else its Global key (`slug`). Every live category
   * is answered for every sales channel (categories are served on every channel; spec 214 OQ-2).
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
  | { channelId: string | null; languageCode: string | null; key: string | null; written: true }
  | { channelId: string | null; languageCode: string | null; key: string; written: false;
      issue: { kind: 'current'; heldByCategoryId: string } | { kind: 'limit_reached' } };

interface CatalogCategoryCommandPort {
  // …existing methods unchanged; a `slug` in `create`/`update` input goes through the same writer
  // in interactive mode (a taken slug still throws 409 CATEGORY_SLUG_TAKEN)…
  /**
   * Feature 214 — `category.url_keys.set`: the category's keys at the scopes named, in
   * **integration mode**: a key another category holds is not written and is reported; the rest is
   * written. One audited Command per call (ambient actor, no permission checked — the caller's own
   * gate), emits `category.url_keys.updated.v1` (and `category.updated.v1` for a Global key change)
   * and spec 213's `storefront_address.moved.v1` for every changed effective address. An unknown
   * channel or a language it does not offer is refused `422 SCOPE_INVALID` for the whole call;
   * a missing category `404 NOT_FOUND`. At most 1 000 new keys per call (`limit_reached` beyond).
   */
  setUrlKeys(id: string, writes: readonly CategoryUrlKeyWrite[], options?: AggregateCommandOptions):
    Promise<{ outcomes: CategoryUrlKeyWriteOutcome[] }>;
}
```

## 3. `catalogBulkImportPort.importCategories` — row shape grows

```ts
interface CategoryImportRow {
  // …existing fields unchanged…
  /** Feature 214 — when set and naming a live category, the row is matched by id (OQ-3). */
  id?: string;
  /** Feature 214 — scoped keys of the row (channelId non-null); applied in integration mode. */
  urlKeys?: readonly CategoryUrlKeyWrite[];
}
```

`BulkImportReport` (`packages/contracts/src/import-export.ts`) gains nothing: a skipped key is a
`fieldErrors` entry `{ index, column: '<the header>', code: 'CATEGORY_URL_KEY_TAKEN' }` — the
existing feature-174 shape for "this cell was refused, the row's other fields apply" — so it does not
make `imported` 0. Its doc comment widens from "products imports only" to "products and categories
imports". A row error (unknown parent, a taken Global key on create, `NULL` in a key cell) still
stops the whole file, as today.

## 4. `categoryStorefrontPaths` — the seam shared with spec 213 (catalog-internal)

File: `packages/modules/catalog/src/backend/services/category-storefront-paths.ts`.

```ts
export async function categoryStorefrontPaths(
  em: EntityManager,
  categoryIds: readonly string[],
  channel: { id: string; languages: readonly string[]; defaultLanguage: string },
): Promise<Map<string, Map<string, string>>>; // categoryId → languageCode → logical path ("/c/<key>")
```

Answers only **reachable** categories (live, active, active ancestors). Built on the same key rows
as `effectiveUrlKeys`. Used by: the resolve answer's `paths`, the move computation, and spec 213's
catalog `UrlAddressSource` for `category` (`compileAddresses` = these paths as `public`;
`classifyPaths` = a path equal to one of these is `live`; `formerAddresses` = empty;
`resolveKeys` = Global key or 213's slug path).

Whichever of this feature's PR-1 and spec 213's PR-2 lands first creates the file with this
signature; the other imports it.

## 5. Events

```ts
// packages/contracts/src/catalog.ts, beside categoryCreatedEventSchema
export const categoryUrlKeysUpdatedEventSchema = z.object({ categoryId: z.string().uuid() });
```

| Event | When | Subscribers (all `ctx.subscribe`) |
| --- | --- | --- |
| `category.url_keys.updated.v1` | a key write changed any key of the category (create with keys, update, port, import per touched category) | `catalog`: `catalogCategoryRevalidator.revalidate(['catalog:categories'])`; `megamenu`: drop cached menus + post its tag; `seo`: `seoSitemapService.markAllStale()` |
| `category.updated.v1` | as today, plus a Global key change through any writer | unchanged; `megamenu` also subscribes (cache drop) |
| `category.created.v1`, `category.deleted.v1` | as today | `megamenu` also subscribes (cache drop) |
| `storefront_address.moved.v1` (spec 213) | the effective address changed at ≥ 1 (channel, language) of a reachable category | `url_redirects` only |

`category.url_keys.updated.v1` is internal: `catalog` does not push it into `webhookEventRegistry`
(it offers only `product.created.v1`, `product.updated.v1`, `product.archived.v1`).

### Move computation

Inside the Command, after the writer's plan and before flush:

```text
before = categoryStorefrontPaths(em, [id], C) for every sales channel C   (read before the write)
after  = the same over the planned rows and slug
moves  = [{ salesChannelId: C, languageCode: L, formerPath: before[L], currentPath: after[L] }
          for every C, L where both exist and differ]
emit storefront_address.moved.v1 { entityType: 'category', entityId: id, moves } in chunks of 500
```

A category that is unreachable (inactive) has no paths, so a key change while it is hidden announces
nothing — there was no live address to keep. A delete announces nothing (213 purges the rules).

## 6. What spec 213 has to change (hand-off; 214 does not edit 213's files)

1. **Trigger of the category move** — 213 FR-023, User Story 4, research R-8 and
   `contracts/events-and-ports.md` §1 say "when a category's slug changes". Replace with "when a
   category's **effective address** at a sales channel and language changes — its Global key (slug),
   a Channel key or a Channel × language key (spec 214)".
2. **Emitter location** — 213 T084/T090 put the emission in `category.commands.ts`' update Command.
   With 214, every category key write goes through `CategoryUrlKeyService`; the emission is the
   writer's `moves` output attached by each Command (create none, update, `category.url_keys.set`,
   `catalog.categories.import`). T090 keeps the event and **does not** take its "drop the emission"
   branch: 214 chose rules, not reserved former keys (214 research R-5).
3. **Which channels** — 213 `events-and-ports.md` §1 and §3 say "every channel that carries the
   category (membership accessor)" and "category membership and slug". Replace with "every sales
   channel where `categoryStorefrontPaths` answers the category" — categories are served on every
   channel regardless of `sales_channel_categories` (214 research R-3, OQ-2); a membership-filtered
   source would mark a working category page "target unavailable".
4. **`categoryStorefrontPaths` signature** — adopt §4 above (213 T041).
5. **Category business key in the CSV** (optional, no behaviour change) — 213 FR-030 and
   `contracts/csv-format.md` name the category "path of slugs"; after 214 a Global key alone is
   unique, so `resolveKeys` should accept a bare Global key as well.
6. **Wording** — 213 Story 4 scenario 1 ("when its slug becomes `power-drills`") stays true; add a
   scenario for a Channel × language key change if 213's acceptance tests are to cover it, or leave
   it to 214's T-tasks (214 tasks.md Phase 7 covers it).
