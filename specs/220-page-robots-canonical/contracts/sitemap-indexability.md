# Contract: the per-page indexability step of spec 217's sitemap pipeline

Spec 217 leaves the seam: FR-026 ("the listing MUST be able to exclude an individual page marked
noindex once per-page robots directives exist, without a change to the index, file or serving
design") and FR-028 (applied centrally, to every source, after the source's answer and before
rendering). Its `research.md` R-6 step 4 names the step `SitemapIndexability`, internal to `seo`, which
answers "listed" for everything until this feature. This contract fills it in. Contract-surface
rules: `specs/conventions/contract-surface.md`.

## 1. One additive member on `SitemapSource` (`packages/contracts/src/seo-sitemap.ts`, spec 217)

```ts
export interface SitemapSource {
  // …spec 217's members…
  /**
   * Feature 220 — the SEO entity type whose page directives apply to this source's entities, keyed by
   * `SitemapEntity.entityId`. Absent ⇒ no per-page directive applies (the entities are still filtered
   * by every other step). Built-in: `products` → 'product', `categories` → 'category', `cms` → 'cms_page'.
   */
  readonly seoEntityType?: SeoEntityType;
}
```

`SitemapSource` is additive-only, direction `write` (217 `contracts/sitemap-sources.md` § *Tiers*): an
optional member is the change its tier allows. **This deliberately amends** 217 `research.md` R-6
step 4, which expected "no contract change" for #2689: the step needs to know which entity type an
entry belongs to, and a list of types inside `seo` is what 217 FR-081 forbids. A contributor that sets nothing (spec 218's `landing`,
`blog`) is unaffected. `seo` holds no list of types: which type a directive concerns is read from the
registered sources (ruling OQ-7 recommendation; alternative in `research.md` R-8).

## 2. The step (`packages/modules/seo/src/backend/services/sitemap-indexability.ts`)

Input: one rendered part's entities after steps 2 – 3, the channel, the source's `seoEntityType`.

1. Source without `seoEntityType` ⇒ entities returned unchanged.
2. Otherwise one query for the override rows of the part's entity ids that hold a robots or canonical
   value (`entity_type = $1 AND entity_id = ANY($2) AND (robots IS NOT NULL OR canonical_kind IS NOT
   NULL)`, served by the existing `entity_id` index); ids with no row are returned unchanged without
   further work — the common case costs one indexed query per part.
3. For the remaining entities, the excluded versions per `page-head-resolution.md` §2 – §4, computed
   by `PageDirectiveResolver.excludedVersions(entityType, ids, channel)` — the same service the
   storefront read and the admin status use. Target checks are batched per part: one owner read per
   target type, one `redirectSources` call.
4. Each entity keeps only its entries whose `languageCode` is not excluded; `xDefaultPath` becomes
   `null` when the entry of `channel.defaultLanguage` is excluded (spec constraint C-1); an
   entity left with no entry is dropped.

Steps 5 (de-duplication) and 6 (rendering) then run as spec 217 states; step 6 writes alternates only
over surviving entries, so an excluded version is never an alternate (FR-020).

**Not here**: R, E and F of `page-head-resolution.md` — no listed address carries a query (217
FR-018), and landing pages are not SEO entities. The channel gate (D) is step 2's.

## 3. Freshness (FR-021)

- `seo` subscribes to its own `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` (`directives-api.md` §5) through
  `ctx.subscribe` (gated on its own presence) and, for each target, calls the `notify` of every
  registered source whose `seoEntityType` equals the target's type, with `{ salesChannelIds,
  entityIds }` — the same marks a contributor's own change makes (217 R-3, R-4). No new Redis key, no
  new worker.
- A change of a **target's** reachability or address (a product leaves the channel, a category key
  changes) is reported by its owner for the target only; the pages naming it are re-evaluated at their
  next part render or by the 6-hour reconcile (217 R-3). Stated in the module documentation.
- Switching `seo` off and on: spec 217's existing triggers already re-render every channel.

## 4. Tests

- `sitemap-indexability.test.ts`: a fixture source with and without `seoEntityType`; excluded in one
  language; default language excluded ⇒ `xDefaultPath: null`; all languages excluded ⇒ entity dropped;
  no row ⇒ unchanged and one query.
- 217's T019a central-pipeline test gains a case: a source that does nothing about directives has its
  excluded versions dropped (FR-028 — no per-source opt-out).
- SC-002, sitemap half: a fixture channel with no directive stored renders every part byte-identical
  with and without the step.
- Off-state: `seo` off ⇒ no sitemap at all (217 ruling OQ-3) — nothing to filter; on again ⇒ directives
  applied.
