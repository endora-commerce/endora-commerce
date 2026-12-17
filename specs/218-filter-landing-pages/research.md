# Research: Filter landing pages

**Feature**: `specs/218-filter-landing-pages/` | **Date**: 2026-12-17
**Measured against**: `origin/master` `84b4071b9e`; spec 214 at `origin/feat/214-category-url-keys`
(PR #2679, approved, not merged); spec 217 at `origin/feat/217-sitemap-index` `399ce1d7d8`
(PR #2696, rulings being recorded). Every file cited was read at those commits.

Each decision: **Decision → Rationale → Alternatives rejected**. Owner questions are spec.md
§ *Questions for the owner*; the design follows each recommendation, and the tasks that depend on
one are tagged `[OQ-n]`.

## Grounding — what exists today

| Fact | Where |
| --- | --- |
| The category page canonicalises every state to `/c/<slug>`; `noindex` only on a missing category | `storefront/app/(catalog)/c/[slug]/page.tsx` (`generateMetadata`), `seo.ts` beside it |
| Filters are `filter[attr.<key>]=<value>` (repeatable), price is `minPrice` / `maxPrice`, chrome is `sort`, `limit`, `view`, `cursor` | `page.tsx` `collectAttributeFilters`, `parseChromeQuery`; `storefront/lib/catalog-price-query.ts` |
| Pagination is an opaque keyset cursor, not page numbers | `page.tsx` (`cursor`), `storefront/components/Pagination.tsx` |
| The filter panel is a plain GET form; chips and "clear" are links built from `basePath` + `baseQuery` | `storefront/components/FilterPanel.tsx` |
| The active-filter count the UI shows counts **values** | `page.tsx` `activeFilterCount` |
| Filter definitions: `attributeKey`, `valueType`, `options[]` or `range` | `packages/contracts/src/catalog.ts` `filterDefinitionSchema` |
| Attribute definitions and option labels for any module | `catalogAttributeReadPort` (`listByFlag('isFilterable')`, `optionLabelIndex`) |
| No brand entity — brand is an attribute | `packages/contracts/src/catalog.ts` (no `brand` symbol) |
| Category content is a Page Builder document per language; the canvas is a zone `cms` fills | `packages/modules/catalog/src/admin/pages/CategoryContentPage.tsx`, `packages/modules/cms/src/admin/index.ts` (`category.content.editor`), `storefront/components/CategoryContent.tsx` |
| `seo` meta overrides have a **closed** entity enum (`product`, `category`, `cms_page`) | `packages/contracts/src/seo.ts` `seoEntityTypeSchema`, `packages/modules/seo/src/backend/entities/seo-meta-override.entity.ts` |
| Storefront Data Cache tags are shared constants; the backend drops them through `StorefrontRevalidator` | `packages/contracts/src/storefront-cache-tags.ts`, `packages/platform/src/http/storefront-revalidator.ts`, `catalogCategoryRevalidator` in `packages/modules/catalog/src/backend/index.ts` |
| Cross-process cache invalidation over Redis pub/sub | `CUSTOM_FIELDS_CHANGED_CHANNEL` (`packages/modules/custom_fields/src/backend/services/custom-field-definitions-cache.ts`) |
| Language prefixes and channel URL facts | `packages/contracts/src/storefront-language-path.ts` (`storefrontPagePath`, `channelUrlLanguages`) |
| Every indexable storefront route is classified and its pattern is in the sitemap route table | `backend/scripts/check-storefront-indexability.ts`; `SITEMAP_DYNAMIC_ROUTES` (`storefront/app/sitemap.ts`, moved by spec 217 to `storefront/lib/seo/sitemap-routes.ts`) |
| Spec 214 leaves `/c/<key>/…` unclaimed for this feature | `specs/214-category-url-keys/research.md` R-2, R-17; spec.md Edge Cases |
| Spec 213's address-source registry is open to landing pages | `specs/213-url-redirects/research.md` R-8, R-19; spec FR-026 |
| Spec 217 reserves the sitemap type `landing` and expects 218 to append its events | `specs/217-sitemap-index/plan.md` (cross-spec section), `contracts/sitemap-sources.md` §1 |

## R-1 — A new module, `filter_landing_pages` (OQ-7)

**Decision**: a new module `filter_landing_pages` (package `@endora-commerce/mod-filter-landing-pages`,
`packages/modules/filter_landing_pages/`). `dependencies: ['auth', 'catalog', 'settings']`; every
other relation is non-binding (R-8, R-9, R-10, R-13).

**Rationale**: the domain is "operator-chosen listing pages with content": it owns records,
addresses, content, a storefront contract, a sitemap type, an address source, an import entity and a
listing robots policy. That is ownership, not code size (agent rules). Its one hard need — categories
and attributes — is `catalog`, which is `nonDeactivatable`, so the binding edge costs no operator a
switch. `settings` is likewise non-deactivatable. It is switchable on its own (XVII).

**Alternatives rejected**:
- *Inside `seo`*: `seo` describes pages (meta, robots, sitemaps, crawler files); this feature
  *serves* pages. Switching `seo` off would withdraw shop pages along with robots policy, and `seo`'s
  binding on `cms` would make landing pages depend on CMS being on.
- *Inside `catalog`*: non-deactivatable, so landing pages could never be switched off (XVII); it
  would own marketing content and an import entity unrelated to the catalogue model.
- *Inside `cms`*: CMS pages are free-form documents at their own paths; a landing page is a listing
  bound to a category's address and a filter state — another model, another resolution.

## R-2 — Address shape and resolution (OQ-1)

**Decision**: a version lives at `storefrontPagePath({ path: '/c/<category effective key at L>/<slug>',
languageCode: L, channel })`. The slug is unique per (channel, category, language). The storefront
route is `storefront/app/(catalog)/c/[slug]/[landing]/page.tsx`. Resolution, in order, all before a
response is committed:

1. Presence: `getServerContext().modules` lacks `filter_landing_pages` ⇒ `notFound()`.
2. Spec 214's `categoryForKey(slug, ctx)` (`c/[slug]/resolution.ts`): `category` ⇒ its id; `redirect`
   ⇒ remember that the category key was not the effective one; 404 ⇒ `notFound()` (or spec 213's
   `notFoundOrRedirect` once it exists, same rule as the category route).
3. `GET /api/v1/storefront/filter-landing-pages/resolve` with the category id and the raw segment
   (`contracts/storefront-api.md` §3): `landing` with `paths` built from the **effective** category key,
   `redirect` (case variant ⇒ permanent; a slug of another language of the page ⇒ temporary), or 404.
4. One response: a 214 redirect or a resolve redirect ⇒ one redirect to the landing page's canonical
   path at L (always built on the effective key, so never a second hop); otherwise render.

Trailing-slash variants get the storefront's own slash-removing permanent redirect (spec 213 R-21
reproduces it after the rule step), whose target is then served — one hop.

**Rationale**: the category in the address carries relevance and context; `/c/<key>/…` is unused and
was left free for this (214 R-2); a two-segment address can never be confused with a one-segment
category address; the backend answers paths on effective keys, so composition is one hop by
construction; and category key changes move landing addresses in a way spec 213 already handles.

**Alternatives rejected**:
- *Root-level operator slug (`/<slug>`)*: shares the namespace of the CMS catch-all `[...slug]` and
  the deployment's reserved segments, so it would need a cross-module uniqueness check against CMS
  pages (a port into `cms` and a race between two modules' writers), and it loses the category.
- *Both shapes per page*: two resolvers, two uniqueness rules, two test matrices; YAGNI.
- *Encoding filters in the path (`/c/wiertarki/brand-bosch`)*: an address grammar derived from data
  changes whenever an option code changes and cannot carry operator copy; the operator's slug is the
  issue's ask.
- *Resolving the category inside this module's endpoint*: would re-implement 214's resolve steps
  (current vs effective keys, legacy spellings) outside `catalog`; the storefront already has
  `categoryForKey`.

## R-3 — The filter set: model, validation and its canonical signature (OQ-4)

**Decision**: a landing page's filters are `[{ attributeKey, values[] }]`, 1–8 values over at most 4
attributes, each attribute flagged `isFilterable` with value type `select`, `multiselect`, `enum` or
`boolean`, each value an existing option code (`'true'` / `'false'` for boolean). No price range, no
numeric range. The **signature** is one canonical string, published as a pure function in
`packages/contracts/src/filter-landing-pages.ts` (no Zod import, usable from the storefront):

```
signature = join(';', for key in sort(keys): key + '=' + join('|', sort(unique(values[key]))))
```

with `%`, `;`, `|` and `=` percent-encoded inside keys and values, sorting by code point. The same
grammar is the CSV `filters` cell (R-13). The database holds a unique index on
(channel, category, signature). Shared vectors (`filter-landing-pages.vectors.ts`) are run by the
contracts, backend and storefront tests so the three sides cannot drift.

Validity is evaluated at read time against `catalogAttributeReadPort` (definitions ride the
custom-fields cache, 5 s TTL): an attribute no longer filterable, deleted, of another type, or a value
no longer an option makes the page **needs attention** — not served, not listed, not matched — never
silently widened or narrowed.

**Rationale**: the storefront's own query grammar is attribute key → values, so a landing page that
stores exactly that is matched by set equality without translation. Brand is an attribute in this
platform. A price-bounded listing depends on the visitor's price book and currency and on whether
price ordering is offered at all (feature 086 FR-023; `specs/conventions/pricing.md`), so it is not a
stable, indexable page (OQ-4). The caps keep a page meaningful and the matching cheap.

**Alternatives rejected**:
- *Stored price range evaluated for the anonymous audience*: the page would list different products
  to signed-in buyers than to crawlers, which is the cloaking pattern search engines penalise.
- *A free-form product filter (the `catalogProductFilterPort` tree)*: not a state the filter panel can
  produce, so it could never be linked to or matched.
- *Storing labels instead of option codes*: labels are per language and editable; codes are what the
  query carries.

## R-4 — The query form of a landing state redirects to the clean address (OQ-5)

**Decision**: the category route fetches its category's landing pages (R-7) and, before rendering,
compares the request's attribute filters — only when no price bound is present — with each active,
valid landing page served in L, by signature. On equality it answers `permanentRedirect` (308) to the
landing path with every non-filter parameter (`sort`, `limit`, `view`, `cursor`, tracking parameters,
anything else) carried over in its original order. The redirect is produced by a dynamically rendered
page, so it carries the storefront's non-storing cache headers; a test asserts the redirect is never
storable for longer than one hour (FR-014).

The same lookup serves the links: `FilterPanel` gains an optional `landingHref(state)` resolver, used
where it builds chip-removal and clear links; the category page renders a "popular selections" block
(`storefront/components/LandingPageLinks.tsx`) from the same list.

On a landing page the filter form submits to the **category** path with the landing filters as
selected values, so an unchanged submit returns through the redirect and a changed one lands on the
category state or on another landing page.

**Rationale**: the panel is a no-JavaScript GET form (Principle VII), so the only way a submit reaches
the clean address is a redirect. One address per chosen state consolidates links. 308 is what the
storefront already answers for permanent moves (`permanentRedirect`, spec 214).

**Alternatives rejected**:
- *Canonical only*: two addresses with identical content, and every submit leaves the visitor on the
  query form, whose links then spread.
- *Redirect in the middleware*: the middleware does not know category ids or landing pages and would
  need a per-request backend call or a per-channel map in memory (spec 213's machinery) for a lookup
  the page already makes.
- *Rewriting the form action client-side*: needs JavaScript; does not cover typed or shared links.

## R-5 — Indexing of other states and pagination (OQ-2, OQ-3)

**Decision**:
- Every category state keeps canonicalising to the category (unchanged).
- Setting `filter_landing_pages.noindex_filtered_listings` (`never` | `two_or_more_filters`, default
  `two_or_more_filters`, all-channels and per-channel values) is read by the backend and returned in
  the category landing index response (R-7) as `listingPolicy.noindexFromFilterCount: 2 | null`. The
  category page's `generateMetadata` sets `robots: { index: false, follow: true }` when the active
  count — attribute values plus one for any price bound, the same count the UI shows — reaches it.
  `seo`'s default robots is applied on top by the existing layer; the stricter wins.
- Pagination: a cursor state's canonical is the first page's address — the category's or the landing
  page's — and its robots directive is the one its filter state gives (OQ-3).

**Rationale**: OQ-2 — those states already canonicalise away, so `noindex, follow` converts a hint
into a directive and stops crawl budget leaking into the facet space, while `follow` keeps product
discovery. It is this module's setting because it is part of the faceted-navigation SEO policy the
module introduces; off ⇒ withdrawn, exactly as never installed. OQ-3 — a cursor is opaque and
unstable (it moves as products change), so a self-canonical would name an address that drifts; stable
numbered pages would have to come first, which is a listing feature of its own.

**Alternatives rejected**: a `seo` setting (would survive this module being off, so "off" would not
be "never installed" for the listing policy it introduces); counting attributes instead of values
(disagrees with the chip count the visitor sees); `noindex` on page 2+ (long-lived `noindex` pages
are treated as `nofollow` over time).

## R-6 — Content model (OQ-6)

**Decision**: per language version: `title` (≤ 160), `metaDescription` (≤ 400, optional), `heading`
(≤ 255), `introContent` and `footerContent` (Page Builder documents, ≤ `PAGE_BUILDER_CONTENT_MAX_BYTES`
each, optional). The storefront renders both through `CategoryContent` (the `PageBuilderRender`
boundary). The admin editor mounts a new zone **`filter_landing_page.content.editor`**
(`AdminZoneNameSchema` + `FilterLandingPageContentEditorZoneProps`, the shape of
`CategoryContentEditorZoneProps` plus `slot: 'intro' | 'footer'`), which `cms` fills with its existing
canvas — one more `zoneComponent` entry in `packages/modules/cms/src/admin/index.ts`. With `cms` off the
editor shows its own sentence instead of a canvas and the documents stay as stored.

Social-preview title and description are the title and meta description; no `seo` override row.

**Rationale**: one content model for listing pages (category content already is Page Builder); blocks,
sanitisation and module-presence rendering are the CMS' own; the zone keeps this module from naming
`cms` (it may be off). Title and description define the page rather than override a derived value.

**Alternatives rejected**: rich text (a second content model and sanitiser for listings); `seo`
overrides with a new `landing_page` entity type (`seo` would have to resolve this module's pages, and
the page's head would depend on `seo` being on); importing `@endora-commerce/page-builder-admin`
directly (the `cms` owner is switchable; `catalog` took the zone route for the same reason).

## R-7 — Storefront data flow and caching

**Decision**: two storefront-scope endpoints, both channel-resolved and fail-closed (an unresolved
channel answers 404), shared-cacheable per (channel, language) because they hold no personal data:

- `GET /api/v1/storefront/filter-landing-pages/categories/:categoryId` — the category's active, valid
  landing pages served in L (`id`, `signature`, `path`, `heading`, `position`) and the
  `listingPolicy`. Used by the category route (matching, links, robots) and the landing route
  (popular selections on the landing page too).
- `GET /api/v1/storefront/filter-landing-pages/resolve` — R-2 step 3.

The reference storefront fetches both with `revalidate: 300` and tags
`FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all` (`'filter-landing-pages'`),
`.category(categoryId)` and `catalog:categories` (so a category key change, which `catalog` already
revalidates, drops them too). New constants live in `packages/contracts/src/storefront-cache-tags.ts`.
On the backend, a per-channel in-process index (category id → landing summaries with paths per
language) answers both endpoints; it is invalidated by the module's own writes and by category events
through the Redis channel `b2b:filter_landing_pages:changed` (the `custom_fields` pattern), with a
60 s TTL as the fallback for attribute-definition changes, which emit no event. After each write the
module calls a `filterLandingPagesRevalidator` (`StorefrontRevalidator`) with the tags it made stale.

**Rationale**: the category page already makes cached, tagged backend reads; one more such read keeps
SC-003. A per-category list is small (tens), so the storefront needs no per-channel map in memory.

**Alternatives rejected**: a per-channel map in the middleware (spec 213's model) — that model exists
to answer before rendering on every request; landing matching is only needed on category routes,
which render anyway; embedding landing pages in `catalog`'s category tree response — would make
`catalog` read this module.

## R-8 — Sitemap: a contributed `landing` source (spec 217)

**Decision**: the module pushes one `SitemapSource` into `seoSitemapSourceRegistry` from a
contribution-only boot hook, declared as `nonBindingDependencies: [{ moduleId: 'seo', name:
'seoSitemapSourceRegistry', kind: 'contributes-to', reason: 'lists filter landing pages in each
channel sitemap' }]`:

- `type: 'landing'` (the slot 217 reserved), `contributorModuleId: 'filter_landing_pages'`.
- `list(channel, range, limit)`: keyset over landing page ids of the channel that are active and
  valid; per page, one entry per version whose language the channel serves **and** whose category the
  categories file lists in that language — asked of `catalog` through the new additive port method
  `catalogCategoryReadPort.reachableStorefrontPaths(ids, channelId, { memberOnly: true })` (R-16), so
  "landing entries ⊆ category entries" holds by construction; `path`, `logicalPath`, `lastModified =
  version.contentChangedAt`, `xDefaultPath` = the default language's path when it has a version.
- `changeEvents`: `filter_landing_pages.changed.v1` (new, R-9) and `sales_channels.membership_changed`.
  `dirtyFrom`: our event ⇒ `{ salesChannelIds, entityIds: landingPageIds }`; a category membership
  change ⇒ the whole `landing` type of that channel.
- The redirect filter, closed-channel and channel-`noindex` gates, chunking and rendering are 217's,
  applied centrally — nothing here re-implements them.

217 requires every `changeEvents` name to be in the published `SITEMAP_SOURCE_CHANGE_EVENTS` and
refuses the source otherwise. So PR-4 **appends** `'filter_landing_pages.changed.v1'` to that
constant in `packages/contracts/src/seo-sitemap.ts` — the additive step 217's plan reserves for this
feature ("contributes a `landing` source and appends its events"). See R-17 for what that requires
of 217 so that no `seo` file changes.

**Rationale**: FR-080 of 217 — a module that owns indexable pages contributes a type without changing
`seo`. The owner decides what is listable (217 R-5).

**Alternatives rejected**: `seo` reading this module's tables (Principle I); listing landing pages in
the categories file (they are a type of their own in Search Console and change on their own cadence).

## R-9 — Automatic redirects: a tracked address source (spec 213) and the module's change event

**Decision**: the module pushes one `UrlAddressSource` into `urlAddressSourceRegistry` (contribution
only, `contributes-to` edge), `entityType: 'filter_landing_page'`, `tracksMoves: true`:

| Member | Answer |
| --- | --- |
| `changeEvents` | `['filter_landing_pages.changed.v1']` |
| `compileAddresses(channelId, ids)` | per servable id, `visibility: 'public'` and its logical path per language; unservable ids absent |
| `visibleAddress(req, id, L)` | the path at L when servable, else `null` |
| `classifyPaths(channelId, items)` | `live` for every current landing address; never `former` |
| `resolveKeys(keys, viewer)` | `<channel code>/<page code>` or the id |
| `visibleToAdmin(ids)` | every existing id (landing pages carry no visibility rule) |
| `missing(ids)` | deleted ids |
| `formerAddresses` | empty — former addresses are 213's automatic rules |
| `addressesOf(ids)` / `listAddresses(channelId, …)` | current addresses per (page, language) |

**Change event** `filter_landing_pages.changed.v1` — `{ eventId, occurredAt, landingPageIds,
salesChannelIds, categoryIds, cause: 'write' | 'category' }` — emitted after commit by every landing
Command, and by the module's subscribers to `category.updated.v1`, `category.url_keys.updated.v1` and
`category.deleted.v1`, which look up the landing pages of that category. It is internal (not offered to
webhooks). This is how a category key change reaches 213's fast path **with landing ids**, rather than
213 putting category ids in the landing type's pending set.

**Rationale**: FR-026 of 213 — automatic redirects by registration; categories already work this way.
Re-emitting with our own ids keeps 213's "the event names the source's entities" assumption true.
Durability is 213's 15-minute reconcile, which needs no event.

**Alternatives rejected**: listing the category events in `changeEvents` (213 would add **category**
ids to the landing type's pending set — the reconcile would find nothing and the fast path would be
lost); keeping former slugs in this module (213 R-3 keeps former keys only where they predate it;
a new entity type uses the shared rules).

## R-10 — Warning when an address is a redirect rule's source (spec 214 OQ-4a's shape)

**Decision**: the validate endpoint and the import ask
`urlRedirectRuleReadPort.rulesAtSources(channelId, items)` (issue #2682's amendment) for the logical
path of every changed version; a hit is a warning (`LANDING_ADDRESS_SHADOWS_REDIRECT` with the rule id
and `applies`) — a confirmation in the editor, a per-row warning in an import. Declared
`degrades-without` with `whenAbsent: 'No warning is given when a landing page address is a URL
redirect rule source.'`; resolved only after `effectiveState.isPresent('url_redirects')`.

**Rationale**: the same reasoning and mechanism spec 214 ruled for category keys; one port, no new
coupling. **Alternatives rejected**: refusing the save (a migration may deliberately keep a rule).

## R-11 — Admin surfaces

**Decision**:
- Permissions `filter_landing_pages:read`, `filter_landing_pages:write` (advisory `requires:
  ['catalog:read']` on both: the category and attribute pickers read catalogue data through the
  module's own projections, but the category picker component calls catalog's tree endpoint).
- Routes `/filter-landing-pages` (list, `index: true`), `/filter-landing-pages/new`,
  `/filter-landing-pages/:id`. Sidebar entry under the catalogue group.
- Palette actions `open-filter-landing-pages` (→ list, `:read`) and `new-filter-landing-page` (→ `/new`,
  `:write`); keywords `landing page`, `seo`, `filter`, `facet`, Polish keywords in the bundle.
- List on the admin-kit data table with saved views; editor with kit fields, the existing category tree
  picker, an attribute/value picker fed by `GET …/filterable-attributes`, `ContentLanguageTabs` for the
  versions, the content zone (R-6), live warnings from `POST …/validate` (addresses, conflicts,
  redirect warnings, matching product count).
- Matching product count: `catalogProductFilterPort.countSellable` with the channel scope, the category
  subtree's product ids (`catalogCategoryReadPort.listProductIdsInSubtree`) intersected with
  channel membership (kernel `SalesChannelMembershipPort`), and the filter as an `and` group of
  attribute conditions — the anonymous floor the storefront listing applies.
- Designer review of the editor (`endora-commerce-designer`) before PR-3 merges.

**Alternatives rejected**: a tab on the category screen as the only surface (operators manage
landing pages across categories; a record tab is a follow-up); counting through the storefront API
(the admin has no storefront session).

## R-12 — Command Bus and audit

**Decision**: Commands `filter_landing_page.create`, `.update` (filters, active, position, versions —
one save of the editor), `.delete`, `.import` (one per applied file; counts and ids). All entities are
`@GlobalEntity()` (platform configuration bound to channels, like `seo_meta_overrides` and 213's rules),
so `audit-state.md`'s tenant rule does not restrict values: before/after carry the page and its
versions, except the two Page Builder documents, which are recorded as `{ bytes, sha256 }` per
language (a document may weigh 1 MiB; the audit row is not the content store). `changedFields` names
them when they change.

**Alternatives rejected**: one Command per version (an editor save is one operator act and one undo);
full documents in the audit row (audit table bloat, no reader needs the body).

## R-13 — Import and export (OQ-8)

**Decision**: the import/export centre owns the CSV grammar and the adapter (`import_export`, the
213/216 pattern). This module publishes `filterLandingPageReadPort.exportRows(filter, cursor, limit)`
and the aggregate `filterLandingPageCommandPort.importRows(rows, { dryRun, fileName })` (one
`filter_landing_page.import` Command per call; refusals per row in the report). Rows: one per landing
page × language (`contracts/csv-format.md`); the page's shared cells must agree across its rows; a row
whose language is absent from the file for an existing page leaves that version untouched (no delete by
omission); deletion is not offered by file (admin only). Page Builder documents are not in the file.
At most 50 000 rows per file; dry run reports every row.

**Rationale**: the shape a Magento store-view export maps onto row by row; long text stays one cell.
**Alternatives rejected**: wide `@<language>` columns; JSON cells; delete-by-omission (a partial file
would wipe versions).

## R-14 — Off-state, activation default (OQ-9, OQ-10)

**Decision**: `activation: { settingCode: 'filter_landing_pages.enabled', default: true }`. Off:
routes through `defineModuleRoutes` answer `503 MODULE_DISABLED`; the storefront checks presence from
`getServerContext().modules` before calling, and treats a 503 as "no landing pages, no policy", so the
landing route answers `notFound()` and the category route behaves byte-identically to today; the
sitemap registry withholds the `landing` type (contributor absent); 213's registry treats landing
targets as unknown (no redirect, nothing purged); the import/export entity is withdrawn; subscribers and
the boot work hook are gated; admin surfaces absent; nothing deleted. Retiring landing pages for good is
documented as: export, import the addresses into URL redirects, then switch off.

**Rationale**: XVII. **Alternatives rejected**: storefront fallbacks to the category while off (an off
module would still shape responses).

## R-15 — Tenancy and channel scoping

**Decision**: all three tables `@GlobalEntity()`; every storefront read resolves the request's channel
and filters by it; an unresolved channel ⇒ 404; channel-isolation tests (a landing page of channel A is
never resolved, listed, matched or linked on B). The listing shown on a landing page is the existing
catalogue listing call, so audience and price rules apply unchanged. Workers and subscribers run under
`enterSystemScope(reason)`. No organisation-scoped data is touched, so no "no-organization" path exists.

## R-16 — Category lifecycle and reachability

**Decision**: nothing is copied from `catalog`. Reachability and effective paths are asked of `catalog`
through one additive port method:

```ts
// catalogCategoryReadPort — feature 218, additive
reachableStorefrontPaths(categoryIds: readonly string[], channelId: string,
  options?: { memberOnly?: boolean }): Promise<Map<string, Map<string, string>>>;
// = 214's categoryStorefrontPaths (reachable only), optionally ∩ channel membership (217 ruling OQ-6)
```

The storefront route already relies on 214's resolve. Category deleted ⇒ the page shows "category
deleted" in the admin (from `catalogCategoryReadPort.findByIds`), is not served or listed, and is kept.

**Rationale**: the owner decides what is reachable (217 R-5); `effectiveUrlKeys` deliberately applies
no reachability (214 contract §1), and re-deriving it here (as `megamenu` does) is a second copy of a
rule that has already diverged once (217 research). **Alternatives rejected**: deleting landing pages
when a category is deleted (another module's event deleting this module's data; non-destructive is
cheaper to reason about and the operator sees the state).

## R-17 — Compatibility with specs 213, 214, 216, 217

- **213 (URL redirects)**: entity type `filter_landing_page` registered through the registry (R-9);
  `/c/` sources are allowed by 213 FR-013; automatic rules for landing moves are exact, language-scoped,
  "only when not found" 308s, compiled out while the address is live (`classifyPaths`). **Gap found**:
  213's contract says the fast path "adds each named entity id" from a `changeEvents` payload but does
  not say **how** a source's ids are read from a payload. This design emits its own event carrying
  `landingPageIds` (R-9) and asks 213 to state the rule — either a source method
  `entityIdsFrom(eventName, payload): string[] | null` (the shape of 217's `dirtyFrom`) or a payload
  field the source names. Until then SC-005 holds through the 15-minute reconcile. `rulesAtSources`
  (issue #2682) is consumed as `degrades-without` (R-10).
- **214 (category URL keys)**: `/c/<key>/<slug>` uses the space 214 left free; landing addresses use
  the effective key per language (`reachableStorefrontPaths`, R-16); the storefront reuses
  `categoryForKey` (R-2). No change to 214's files; one additive catalog port method in this feature.
- **216 (SEO metadata import/export)**: no interaction; landing pages are not `seo` override rows
  (R-6), so the SEO sheet does not list them.
- **217 (sitemap index)**: type `landing` (reserved), contributed without editing `seo`'s code. Two
  additive edits in files 217 creates are unavoidable and both are invited by 217's own design:
  1. `SITEMAP_SOURCE_CHANGE_EVENTS` gains `'filter_landing_pages.changed.v1'`
     (`packages/contracts/src/seo-sitemap.ts`). **Request to 217**: its T033 says "one static
     `ctx.subscribe` per event name"; for a contributor's append to change no `seo` file, the
     subscription must iterate the constant (`for (const name of SITEMAP_SOURCE_CHANGE_EVENTS)
     ctx.subscribe(name, …)`), which `check:subscribe-seam` accepts (it requires `ctx.subscribe`, not a
     literal). If 217 keeps hand-written calls, 218 PR-4 must add one line to
     `packages/modules/seo/src/backend/index.ts`.
  2. `SITEMAP_DYNAMIC_ROUTES` gains `'/c/[slug]/[landing]'` (`storefront/lib/seo/sitemap-routes.ts`
     after 217, `storefront/app/sitemap.ts` before) — the route table `check:storefront-indexability`
     reconciles; adding an indexable route requires it whatever the sitemap design.

## R-18 — Settings

| Code | Type | Scope | Default |
| --- | --- | --- | --- |
| `filter_landing_pages.enabled` | boolean | platform | `true` (activation, OQ-10) |
| `filter_landing_pages.noindex_filtered_listings` | string enum `never`, `two_or_more_filters` | all channels + per channel | `two_or_more_filters` (OQ-2) |

No secrets. Read through `settingsReadPort` inside the module.

## R-19 — Performance

- Category render: one extra cached fetch (Data Cache, 300 s, tag-revalidated); backend answer from
  an in-process index (< 1 ms per category at 500 pages). Matching is a signature compare over the
  category's list. SC-003 bench: a category with 500 landing pages, p95 of the render with and without
  the module.
- Landing render: 214's resolve + one resolve call + the existing listing call.
- Sitemap: ≤ 20 000 pages × languages per channel, one keyset query per part plus one catalog port
  call per part — well inside 217's budgets.
- Import dry run: 10 000 rows < 60 s (SC-006): attribute definitions and category keys loaded once per
  file, signatures computed in memory, one query per 1 000 rows for conflicts.
