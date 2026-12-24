# Contract: the per-page indexability step of spec 217's sitemap pipeline

Spec 217 leaves the seam: FR-026 ("the listing MUST be able to exclude an individual page marked
noindex once per-page robots directives exist, without a change to the index, file or serving
design") and FR-028 (applied centrally, to every source, after the source's answer and before
rendering). Its `research.md` R-6 step 4 names the step `SitemapIndexability`, internal to `seo`, which
answers "listed" for everything until this feature. This contract fills it in. Contract-surface
rules: `specs/conventions/contract-surface.md`.

## 1. Two optional members on `SitemapSource` (`packages/contracts/src/seo-sitemap.ts`, spec 217)

```ts
export interface SitemapSource {
  // …spec 217's members…
  /**
   * The SEO entity type whose page directives apply to this source's entities, keyed by
   * `SitemapEntity.entityId`. Absent ⇒ no per-page directive applies (the entities are still filtered
   * by every other step). Built-in: `products` → 'product', `categories` → 'category', `cms` → 'cms_page'.
   * Added by spec 217's PR-1 (ruling OQ-7 of this feature); consumed here.
   */
  readonly seoEntityType?: SeoEntityType;
  /**
   * Feature 220 (ruling OQ-1) — which of this source's entities holds each (language, logical path) on
   * the channel: as its current address (`live`) or as a former key its owner still redirects
   * (`former`). Keyed by `addressClassKey(languageCode, logicalPath)` (spec 213); a pair no entity holds
   * is absent. Applies no availability and no audience — the caller checks the entity as an identity
   * target. Absent ⇒ a path into this source's addresses stays unverified.
   */
  entitiesAtPaths?(
    channel: SitemapSourceChannel,
    items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
  ): Promise<ReadonlyMap<string, { readonly entityId: string; readonly class: AddressClass }>>;
}
```

`SitemapSource` is additive-only, direction `write` (217 `contracts/sitemap-sources.md` § *Tiers*): an
optional member is the change its tier allows, and a contributor that sets neither (spec 218's
`landing`, `blog`) is unaffected. `seo` holds no list of types: which type a directive concerns, and
which owner can answer for a path, are read from the registered sources (FR-081 of spec 217).

- **`seoEntityType`** deliberately amends 217 `research.md` R-6 step 4, which expected "no contract
  change" for #2689; the amendment is recorded there, and the member — with the `xDefaultPath` rule of
  constraint C-1 — lands in 217's PR-1, so this feature adds neither. Alternative in `research.md` R-8.
- **`entitiesAtPaths`** is added by this feature (its PR-1p). The built-in implementations answer from
  the same lookups the owners already run for spec 213's `UrlAddressSource.classifyPaths`
  (`packages/contracts/src/url-redirects.ts`) — products: effective keys and kept former keys;
  categories: spec 214's key resolution, only the categories the channel shows (issue #2680); CMS pages: the localized page path — extended to return the
  entity id. `classifyPaths` itself is not reused by `seo`: it answers only `live` / `former` with no
  entity, and it is registered with `url_redirects`, a module `seo` only degrades without. Alternatives
  in `research.md` R-3a.

## 2. The step (`packages/modules/seo/src/backend/services/sitemap-indexability.ts`)

Input: one rendered part's entities after steps 2 – 3, the channel, the source's `seoEntityType`.
Spec 217 left the step as `(salesChannelId, entries) => boolean[]`, which carries neither; it is
widened inside `seo` (it is internal, not a published contract) to
`({ channel, seoEntityType, entities }) => Set<SitemapEntry>` — the part's entities with the entries
the redirect step kept, answered with the entries not to list.

1. Source without `seoEntityType` ⇒ entities returned unchanged.
2. Otherwise one query for the override rows of the part's entity ids that hold a robots or canonical
   value (`entity_type = $1 AND entity_id = ANY($2) AND (robots IS NOT NULL OR canonical_kind IS NOT
   NULL)`, served by the existing `entity_id` index); ids with no row are returned unchanged without
   further work — the common case costs one indexed query per part.
3. For the remaining entities, the excluded versions per `page-head-resolution.md` §2 – §4, computed
   by `PageDirectiveResolver.excludedVersions(entityType, ids, channel)` — the same service the
   storefront read and the admin status use. Target checks are batched per part: one owner read per
   target type, one `entitiesAtPaths` call per answering source for the part's path overrides, one
   `redirectSources` call.
4. Each entity keeps only its entries whose `languageCode` is not excluded; an entity left with no
   entry is dropped. `xDefaultPath` becoming `null` when the entry of `channel.defaultLanguage` is
   dropped is spec 217's own rule (its PR-1; constraint C-1) — this step drops entries and does not
   set it.

Steps 5 (de-duplication) and 6 (rendering) then run as spec 217 states; step 6 writes alternates only
over surviving entries, so an excluded version is never an alternate (FR-020).

**Not here**: R, E and F of `page-head-resolution.md` — no listed address carries a query (217
FR-018), and landing pages are not SEO entities. The channel gate (D) is step 2's.

## 3. Freshness (FR-021)

- `seo` subscribes to its own `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` (`directives-api.md` §5) through
  `ctx.subscribe` (gated on its own presence) and, for every **present** source whose `seoEntityType`
  is a type the event names, reports `{ salesChannelIds, entityIds }` — the event's channels and that
  type's target ids — to `seoSitemapNotify(source.type, change)`, the one sink every source's `notify`
  is bound to by the registry (`source.connect`); a source's relay is the contributor's to call, so
  `seo` calls the sink it binds rather than the relay. The marks are the ones a contributor's own
  change makes (217 R-3, R-4): the notifier collects the ids of one event per type into one write, so
  a thousand pages are one mark write and some part renders, never one build each. No new Redis key,
  no new worker (`services/sitemap-indexability.ts`).
- A change of a **target's** reachability or address (a product leaves the channel, a category key
  changes) is reported by its owner for the target only; the pages naming it — by identity, or by a
  path that becomes or stops being its address — are re-evaluated at their next part render or by the
  6-hour reconcile (217 R-3). Stated in the module documentation.
- Switching `seo` off and on: spec 217's existing triggers already re-render every channel.

## 4. Tests

- `sitemap-indexability.test.ts`: a fixture source with and without `seoEntityType`; excluded in one
  language; default language excluded ⇒ the entry dropped and 217's rule leaves `xDefaultPath: null`;
  all languages excluded ⇒ entity dropped; no row ⇒ unchanged and one query; a path override that a
  fixture source's `entitiesAtPaths` answers as a `noindex` entity ⇒ not active, entry kept.
- Each built-in source's test (`catalog` products and categories, `cms`): `entitiesAtPaths` answers
  `live` for a current address, `former` for a kept former key, nothing for another language's
  spelling or an unknown path, and ignores availability.
- 217's T019a central-pipeline test gains a case: a source that does nothing about directives has its
  excluded versions dropped (FR-028 — no per-source opt-out).
- SC-002, sitemap half: a fixture channel with no directive stored renders every part byte-identical
  with and without the step.
- Off-state: `seo` off ⇒ no sitemap at all (217 ruling OQ-3) — nothing to filter; on again ⇒ directives
  applied.
