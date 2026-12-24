# Research: Filter landing pages

**Feature**: `specs/218-filter-landing-pages/` | **Date**: 2026-12-17
**Measured against**: `origin/master` `84b4071b9e`; spec 214 at `origin/feat/214-category-url-keys`
(PR #2679, approved, not merged); spec 217 at `origin/feat/217-sitemap-index` `0da348f93c`
(PR #2696, after its architecture review and re-review — its head may still move; R-17 lists what this
design takes from it); spec 213 at `origin/feat/213-url-redirects` `c128a4ab28` plus the #2682
amendment as agreed. Every file cited was read at those commits.

Each decision: **Decision → Rationale → Alternatives rejected**. Owner rulings OQ-1 – OQ-10 were
recorded 2026-12-17 (spec.md § *Owner rulings*); the tasks that implement one keep their `[OQ-n]`
tag for traceability.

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
| Every indexable storefront route is classified and its pattern is in the storefront's route table | `backend/scripts/check-storefront-indexability.ts`; `SITEMAP_DYNAMIC_ROUTES` (`storefront/app/sitemap.ts` today; spec 217 T051 moves it to `storefront/lib/seo/sitemap-routes.ts` and keeps it as the storefront's route table, the check's second author — 217 research R-1, R-16) |
| A channel's crawler policy is `seo`'s: setting `seo.default_robots` (all-channels + per channel), interpreted only in `robots-policy.ts`, served at `GET /api/v1/storefront/seo/robots-policy` | `packages/modules/seo/src/manifest.ts`, `packages/modules/seo/src/backend/services/robots-policy.ts`, `packages/modules/seo/src/backend/routes.ts` |
| The robots-policy answer is tolerant of members a reader does not know, by design (an additive member is safe) | `packages/contracts/src/seo.ts` `storefrontRobotsPolicySchema` doc block |
| The storefront reads that policy once per channel per minute, and the middleware hands it to the render in a request header it writes or deletes on every request; `seo` off (`503 MODULE_DISABLED`) is "no policy, definitively" | `storefront/lib/seo/crawler-policy.ts`, `storefront/lib/seo/robots-directive.ts` (`forwardRobotsDefault`), `storefront/middleware.ts` |
| Search results are indexable today: `/search` declares itself indexable, emits hreflang alternates and canonicalises every `?q=` to `/search`; `/search` is a sitemap static route | `storefront/app/(catalog)/search/page.tsx` (`generateMetadata`, doc block), `storefront/app/sitemap.ts` `SITEMAP_STATIC_ROUTES` |
| `/catalog` takes `q`, `filter[attr.*]`, `minPrice`/`maxPrice`, `sort`, `limit`, `view`, `cursor`, and canonicalises every state to `/catalog` with alternates; `/search?q=` renders `CatalogPage` but keeps its own `generateMetadata` | `storefront/app/(catalog)/catalog/page.tsx` (`generateMetadata`, query parsing), `search/page.tsx` |
| Neither listing's `generateMetadata` reads `searchParams` today; the middleware hands the query to the render only as `x-search` | the two pages above; `storefront/middleware.ts` |
| `sales_channels.membership_changed` payload: `{ channelId, entityType, entityId, op }` | `packages/platform/src/kernel/sales-channels/sales-channel-membership.service.ts` `emitMembershipChanged` |
| Spec 214 leaves `/c/<key>/…` unclaimed for this feature | `specs/214-category-url-keys/research.md` R-2, R-17; spec.md Edge Cases |
| Spec 213's address-source registry is open to landing pages | `specs/213-url-redirects/research.md` R-8, R-19; spec FR-026 |
| Spec 217's declared registry `seoSitemapSourceRegistry`: a source is `{ contributorModuleId, type, list, connect }`, built around `createSitemapChangeRelay()`; the contributor reports its own changes; no list of types or change events exists; the index orders files by type code; `landing` named as 218's type | `specs/217-sitemap-index/contracts/sitemap-sources.md` §1, §2a; `spec.md` FR-080 – FR-082; `research.md` R-2, R-4 (branch `origin/feat/217-sitemap-index`) |
| Spec 213's address source names `changeEvents`; the ids an event names are read by `changedIds(event, payload)` (spec 213 T089a, in place of the `entityIdsFrom` the #2682 amendment proposed); the 15-minute reconcile is the bound | `specs/213-url-redirects/contracts/events-and-ports.md` §3; issue #2682 |

## R-1 — A new module, `filter_landing_pages` (OQ-7)

**Decision**: a new module `filter_landing_pages` (package `@endora-commerce/mod-filter-landing-pages`,
`packages/modules/filter_landing_pages/`). `dependencies: ['assets_library', 'auth', 'catalog', 'settings']`; the file
import (PR-7) adds `admin_roles` (may this administrator read the catalogue) and `_i18n` (the report's
sentences), neither of which an operator can switch off. Every other relation is non-binding (R-8, R-9,
R-10, R-13).

**Rationale**: the domain is "operator-chosen listing pages with content": it owns records,
addresses, content, a storefront contract, a sitemap type, an address source and an import entity. It
does **not** own the filtered-listing robots policy (ruling OQ-2 (b), R-5). That is ownership, not code size (agent rules). Its one hard need — categories
and attributes — is `catalog`, which is `nonDeactivatable`, so the binding edge costs no operator a
switch. `settings` is likewise non-deactivatable. It is switchable on its own (XVII).

**Alternatives rejected**:
- *Inside `seo`*: `seo` describes pages (meta, robots, sitemaps, crawler files); this feature
  *serves* pages. Switching `seo` off would withdraw shop pages along with robots policy.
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
   path at L (always built on the effective key, so never a second hop); otherwise render. When both
   apply, the one redirect is **temporary (307) if either part is temporary, else permanent (308)**: a
   temporary answer must not be made permanent by composition (214's redirect for a non-effective key
   is permanent; the resolve's other-language redirect is temporary, so their composition is
   temporary). Vectors in `contracts/storefront-api.md` §3.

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

**Casing and encoding** (review nit): values are compared exactly as the catalogue listing compares
them — `attributeFilterMatches` (`packages/modules/catalog/src/backend/services/attribute-filter-match.ts`)
is an exact, case-sensitive string match — so the signature applies **no** case folding and no Unicode
normalisation to keys or values. A request value is the query value decoded exactly once (as
`URLSearchParams` does: `%62osch` ⇒ `bosch`, `+` ⇒ space). So `filter[attr.brand]=BOSCH` does not equal
a landing page stored with `bosch` and is not redirected; it is a different listing state (which lists
the products whose value is `BOSCH`). The vectors cover upper case, mixed case, percent-encoded and
`+`-encoded values, and values containing `%`, `;`, `|`, `=`.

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

The landing page's canonical is its **bare** address — never the carried parameters (ruling OQ-5,
spec FR-018): the landing route builds the canonical from the resolve answer's `paths.canonical`, which
has no query part, and ignores `searchParams` when building metadata. A shared vector set asserts it
for `sort`, `limit`, `view`, `cursor`, `utm_*` and `gclid`.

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

## R-5 — Listing robots: the filter threshold owned by `seo` (rulings OQ-2, A, B); catalogue search results route-declared (ruling C); pagination (OQ-3)

**Rulings** (spec.md § *Owner rulings*): **OQ-2** — `noindex, follow` on category listing states with
two or more active filter values, behind a per-channel setting defaulting to "two or more"; breaking,
shipped through the integration branch with an upgrade note; **(a)** no canonical beside that
`noindex`; **(b)** owned by `seo` (or by `catalog`'s listing route if `seo` cannot own it cleanly) —
never by `filter_landing_pages`, because it must apply whether or not landing pages are on. **A** — no
hreflang alternates beside it either. **B** — the threshold rule covers `/c/<key>` and `/catalog`
through the same code path (its search part superseded by C). **C** — search `noindex` is structural:
spec 217's ruling OQ-13 makes `/search` `noindex, follow` in every state, with no canonical and no
alternates, declared by the route itself (217 PR-4, T050a) and held by `check:storefront-indexability`;
so no search-results setting exists, and `/catalog?q=…` follows the search route's rule if it renders
the same results.

**Verified against the code** (Grounding table): `storefront/app/(catalog)/search/page.tsx` is
indexable today — its doc block says so, `generateMetadata` returns the canonical `/search` and
hreflang alternates for every request; `/catalog`'s `generateMetadata` likewise answers canonical
`/catalog` plus alternates for every state, and its query parsing accepts `q`, `filter[attr.*]` and
price bounds exactly as a category. **`/catalog?q=…` renders the same results as `/search?q=…`**: the
search page's body is `<Hook search.top/>{await CatalogPage(props)}<Hook search.bottom/>` with the same
`searchParams`, its doc block calls it "functionally identical to `/catalog?q=…`", and its only extra
behaviour is a fire-and-forget phrase record. Hence `/catalog?q=…` takes the search route's rule,
declared by the catalogue route (FR-075). Neither listing's `generateMetadata` takes `searchParams`
today; `/catalog`'s must start to (the search page is 217's to change).

**Decision — the threshold is `seo`'s; the catalogue's query rule is the route's.**

- **Setting** in `seo`'s manifest, group `seo`, all-channels plus per-channel values like
  `seo.default_robots`; labels in `packages/modules/seo/i18n/{en,pl}.json`, admin surface = the
  Settings module's SEO group, no new screen: `seo.noindex_filtered_listings` — `enumOptions:
  ['never', 'two_or_more_filters']`, default `two_or_more_filters`, for `/c/<key>` and `/catalog`.
- **No search-results setting** (ruling C): the first answer to ruling B — a separate boolean
  `seo.noindex_search_results`, chosen over a third enum value — is withdrawn with its header
  `x-robots-search-results` and the `noindexSearchResults` policy member. With 217 OQ-13 the search
  page's `noindex` is structural and checked; a switch could only be turned off by failing the check.
- **`/catalog?q=…`** — route-declared, like the search page: when `q` is non-blank the catalogue
  route answers `noindex, follow` with no canonical and no alternates, **whatever the setting, the
  backend version, or whether `seo` is on** — it is not a crawler-policy choice but the same page as a
  search result. It shares the pure helper and the metadata function with the threshold rule, so the
  two cannot disagree about what a query is or how the head is built.
- **Interpretation** of the setting in `packages/modules/seo/src/backend/services/robots-policy.ts`,
  the one place `seo` reads stored robots tokens.
- **Wire**: the answer of `GET /api/v1/storefront/seo/robots-policy` gains an **optional** member
  `listings: { noindexFromFilterCount: number | null }` (`storefrontRobotsPolicySchema` in
  `packages/contracts/src/seo.ts`; additive — an older storefront drops it, a newer storefront reading
  an older backend sees it absent and applies no threshold, FR-074). An unreadable stored value gives
  `null` and is logged; it never costs the channel its default robots.
- **Storefront — one code path for both surfaces**: `storefront/lib/seo/crawler-policy.ts` carries the
  member in its cached read; the middleware forwards it to the render in one request header
  (`x-robots-filtered-listings`) that it writes **or deletes on every request** (the
  `forwardRobotsDefault` rule in `robots-directive.ts`). A new `storefront/lib/seo/listing-metadata.ts`
  is the single function the category and catalogue pages' `generateMetadata` pass their metadata
  through: it calls the pure `listingIsNoindex({ surface, attributeFilters, hasPriceBound, q }, policy)`
  — `catalog` with a query is always true; otherwise the threshold — and either adds `robots: { index:
  false, follow: true }` and drops `alternates` entirely (OQ-2 (a), ruling A) or returns the page's
  metadata unchanged, byte for byte. The count is attribute values plus one for any price bound; sort,
  `limit`, `view` and `cursor` never count; a query is a non-blank `q` (the search page's own trim
  rule). The pure helpers live in `packages/contracts/src/seo.ts` so a custom storefront applies them.
- **Stricter wins**: the channel's default robots reaches the response through the existing seam;
  the listing directive is the page's own. Both only restrict.
- **Scope**: `/c/<key>` and `/catalog`. The search page is not touched — its robots are 217's (OQ-13,
  T050a, T051). A landing address never takes the rule (spec FR-019): it is a different route, and a
  category state equal to a landing page redirects before metadata (R-4).
- **Off-state (Principle XVII)**: `seo` off ⇒ `503 MODULE_DISABLED` ⇒ the reader holds "no policy,
  definitively" ⇒ the header is deleted ⇒ every category and catalogue state **without a query** is as
  before this feature. `/catalog?q=…` keeps its `noindex`: it is the catalogue route's declaration, as
  the search page's is, not `seo` behaviour, so an off `seo` does not withdraw it. `filter_landing_pages`
  on, off or absent changes nothing (FR-072). `seo`'s description mentions only the threshold (FR-073).
- **Delivery**: one pull request (`plan.md` PR-9) — `seo`'s setting and wire member, the contracts
  helpers, and the storefront half including the catalogue's query rule; no task of it depends on any
  landing-page task.

**Rationale for `seo` over `catalog`'s listing route**:
1. `seo` already owns per-channel crawler policy end to end — `seo.default_robots`, `robots.txt`,
   `llms.txt`, the sitemap — with an endpoint, a per-minute storefront reader, a middleware seam and
   the "only adds restrictions" contract. The listing rules are one more answer in that pipeline: no
   new endpoint, no new request per page, no new cache.
2. They need no catalogue data: the settings are configuration, and the count and query presence are
   functions of the request's query, computed where the query grammar lives (the storefront pages).
   `seo` gains no port and no edge.
3. The off-state is the one operators already expect: the SEO switch withdraws robots policy.
4. `catalog` is non-deactivatable; a
   `catalog`-owned rule would split robots policy across modules whose answers the storefront would
   have to combine, and its listing responses are Data-Cached and tag-revalidated, so a setting change
   would need revalidation plumbing the robots-policy reader does not.

**Alternatives rejected**:
- *`filter_landing_pages` owns the setting* (this design's first draft): switching landing pages off
  would have withdrawn a policy that has nothing to do with them; ruled out by OQ-2 (b).
- *`catalog`'s listing route owns it*: see rationale 4.
- *A new `seo` endpoint for the listing policy*: a second per-minute read per channel for values the
  existing answer can carry additively.
- *`noindex` beside the canonical*: contradictory signals (OQ-2 (a)).
- *Keep language alternates on a `noindex` state*: overruled by ruling A — they name the bare listing
  in other languages, the canonical's signal by another name.
- *A `seo.noindex_search_results` switch* (the first answer to ruling B): withdrawn by ruling C — the
  search page's `noindex` is structural in 217, so the switch could only be turned off by failing
  `check:storefront-indexability`.
- *`/catalog?q=…` settings-driven, or left as today*: the same results would be `noindex` at `/search`
  and indexable at `/catalog`.
- *Redirect `/catalog?q=…` to `/search?q=…`*: changes navigation for a robots question; out of scope.
- *Counting attributes instead of values*: disagrees with the chip count the visitor sees.
- *Separate code for `/catalog`*: ruling B asks for the same code path; one function keeps the two
  surfaces and the query rule from drifting.

**Pagination (ruling OQ-3)**: a cursor state's canonical is the first page's address — the category's
or the landing page's — and its robots directive is the one its filter state gives; on a state that
carries a listing `noindex`, there is no canonical and no alternates (OQ-2 (a), ruling A). A cursor is opaque and
unstable (it moves as products change), so a self-canonical would name an address that drifts; stable
numbered pages are issue #2698. *Rejected*: `noindex` on page 2+ (long-lived `noindex` pages are
treated as `nofollow` over time).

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
  landing pages served in L (`id`, `signature`, `path`, `heading`, `position`). Used by the category
  route (matching, links) and the landing route (popular selections on the landing page too). It
  carries **no** robots policy: that is `seo`'s (R-5).
- `GET /api/v1/storefront/filter-landing-pages/resolve` — R-2 step 3. Its `paths.alternates` and
  `xDefault` leave out versions the index records as empty (R-20).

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

## R-8 — Sitemap: a contributed `landing` source in spec 217's declared registry (ruling OQ-7)

Designed against `specs/217-sitemap-index/contracts/sitemap-sources.md` §1 and §2a (branch
`origin/feat/217-sitemap-index`, `0da348f93c`, after 217's architecture review: per-channel jobs,
fencing, `sitemap_file.contributor_module_id`, presence classification, the pages route), spec 217
FR-080 – FR-082, research R-4, R-11, R-20, tasks T007 / T007a / T017.

**What 217's review changed for a contributor** (the `SitemapSource` interface itself did not change;
it is now tier *additive-only*, so it can only gain optional members — 217 research R-20):

1. **The source must register whenever this module is effectively present.** A build classifies every
   type by its contributor's presence; an effectively present contributor with no registered source —
   failed to register, or refused as a duplicate — makes **the build fail** for the channel
   (`last_error` names the type and the module; the served generation stays served). So registration
   is a contribution-only boot hook with no presence probe and no condition, and a unit test asserts it
   registers with exactly the type `landing`.
2. **Off and absent are handled by `seo`, not here.** `contributorModuleId` is stored on every file
   (`sitemap_file.contributor_module_id`): while `filter_landing_pages` is installed but switched off,
   its files are copied forward unchanged into a new generation and withheld from serving; when it is
   absent from the composition, they are dropped. The source answers nothing about its own presence.
3. **Switching on marks only `landing`** (`*`); switching off causes no work. No subscriber of ours is
   needed for either.
4. **Retiring the type on purpose** (not planned): register a source answering nothing for one
   release, then drop the registration — never drop it at once.
5. **Bulk writes**: 217 asks a contributor whose bulk path emits no per-entity event to report the run
   itself; this module's import Command (PR-7) emits `filter_landing_pages.changed.v1` with the ids it
   touched, so the existing subscriber covers it.
6. `seo`'s `notify` now writes per-channel pending marks and calls a throttled wake; the contributor's
   call is unchanged and still never throws.
7. The central pipeline's steps are now numbered 2 – 6 (`list` is step 1); none is the source's.
8. `SitemapEntry.path` is **bare** — no `?`, no `#` (217 FR-018, ruling OQ-13, at `0da348f93c`); the
   pipeline drops an entry that carries one. Landing paths are bare by construction (R-2), and T060
   asserts it.

**Decision**: the module builds one `SitemapSource` around `createSitemapChangeRelay()` and pushes it
into `seoSitemapSourceRegistry` from a contribution-only boot hook, declared as
`nonBindingDependencies: [{ moduleId: 'seo', name: 'seoSitemapSourceRegistry', kind: 'contributes-to',
reason: 'lists filter landing pages in each channel sitemap' }]` (217 contract §5):

- `contributorModuleId: 'filter_landing_pages'`; `type: 'landing'` (matches `^[a-z][a-z0-9]{1,23}$`,
  is not `pages`; 217 research R-2 names it as this feature's type; the registry refuses a duplicate,
  so a unit test asserts the source registers).
- `list(channel, { after, before }, limit)` → `{ entities, next }`: keyset over landing page ids of
  `channel.id` (key = the id as text, strictly increasing, `after < key < before`), active pages with
  valid filters, at most `limit` entities. Per page one `SitemapEntity` with one `SitemapEntry` per
  version whose language is among `channel.languages`, is servable (data-model §3) and whose category
  `catalogCategoryReadPort.reachableStorefrontPaths(ids, channel.id)` answers in
  that language (R-16) — so "landing entries ⊆ category entries" holds by construction — and whose
  emptiness record says it lists at least one product (R-20, review S1). `path` is the
  prefixed path, `logicalPath` the path without the prefix, `lastModified` the version's
  `contentChangedAt` (never "now", 217 FR-030), no `images`. `xDefaultPath` is the
  `channel.defaultLanguage` entry's path when it has one — exactly where the landing page head declares
  `x-default` — else `null`. A page with no listable entry is not an entity. One keyset query plus one
  catalog port call per `list`.
- `list` applies the owner's reachability only. It applies **no** crawler policy — no channel gate, no
  redirect filter, no indexability, no de-duplication, no `loc`-length rule: 217's central pipeline
  (§2a, steps 2 – 6) applies those to every source, this one included (spec FR-021).
- `connect` is the relay's `connect`; the registry calls it once on acceptance. When `seo` is not in
  the composition the push is dropped and `notify` reports to nobody.
- **Change reporting** — the module's own `ctx.subscribe` handlers in
  `packages/modules/filter_landing_pages/src/backend/index.ts`, gated on this module's presence, call
  the relay's `notify` after commit:
  - `filter_landing_pages.changed.v1` (R-9; emitted by every landing Command and re-emitted on the
    category events with the affected landing ids) ⇒ `notify({ salesChannelIds, entityIds:
    landingPageIds })`;
  - `sales_channels.membership_changed` with `entityType: 'category'` ⇒ `notify({ salesChannelIds:
    [channelId], entityIds: null })`, and `category.deleted.v1` ⇒ every channel: the first category
    assigned, or the last one removed or deleted, changes every category there (issue #2680). Both
    also drop the landing index and the storefront's copies.
  Not reported here, by design: a channel's languages, URL or robots (`seo`'s own channel-wide
  triggers), this module being switched on or off (`seo` reacts to `module.activation.changed` for
  any module that registered a source — derived from the registry; on ⇒ only `landing` is marked), and
  attribute-definition changes that make a page "needs attention" (no event exists; 217's reconcile is
  the bound — the bound's length is 217 research R-4's).
- **Index position**: none to choose — the index orders files by type code, then part, so
  `sitemap-landing-<n>.xml` sorts between `cms` and `products`.
- **Admin label**: none added. 217 FR-082 shows an unlabelled type by its code; a label in `seo`'s
  admin card (`SEO/src/admin/lib/labels.ts`) is optional copy in `seo`, a follow-up, not this feature.

Nothing here edits `seo`, `packages/contracts/src/seo-sitemap.ts` or the storefront's sitemap proxy;
217's structural test (T007a) would refuse a contributor's event name in those files, and nothing
needs one.

**Rationale**: 217 FR-080/FR-081 — a module that owns indexable pages contributes a type, keeps it
fresh and has it withheld while off, without changing `seo`; the owner decides what is listable (217
R-5) and knows which of its writes change its pages (217 R-4).

**Alternatives rejected**: `seo` reading this module's tables (Principle I); listing landing pages in
the categories file (they are a type of their own in Search Console and change on their own cadence);
calling `notify` from the write path rather than from subscribers to the module's own event (two code
paths for one fact, and the category re-emission would need a third); reporting every change as the
whole type (`entityIds: null`) — correct but re-renders every landing part of the channel on each
edit.

## R-9 — Automatic redirects: a tracked address source (spec 213) and the module's change event

**Decision**: the module pushes one `UrlAddressSource` into `urlAddressSourceRegistry` (contribution
only, `contributes-to` edge), `entityType: 'filter_landing_page'`, `tracksMoves: true`:

| Member | Answer |
| --- | --- |
| `changeEvents` | `['filter_landing_pages.changed.v1', 'sales_channels.membership_changed']` — the second because a channel's category assignments decide which categories it shows (issue #2680), and so every landing address on it |
| `changedIds(eventName, payload)` | for `filter_landing_pages.changed.v1`: the payload's `landingPageIds` (parsed with the event schema; `[]` when it names none); a payload that does not parse ⇒ `'*'`, every landing page (the contract's answer where the source cannot say; cms answers the same); `sales_channels.membership_changed` ⇒ `'*'`, or `[]` when the payload's `entityType` names anything but `category`; another event name ⇒ `[]`. The member of spec 213's `UrlAddressSource` contract (`packages/contracts/src/url-redirects.ts`, T089a) that replaced the `entityIdsFrom` proposed in the #2682 amendment |
| `compileAddresses(channelId, ids)` | per servable id, `visibility: 'public'` and its logical path per language; unservable ids absent |
| `visibleAddress(req, id, L)` | the path at L when servable, else `null` |
| `classifyPaths(channelId, items)` | `live` only for the current address of a version that is **servable** at (channel, L) — the data-model §3 predicate `compileAddresses` already applies (active, filters valid, category reachable, language offered, channel active); otherwise not `live`, so 213 does not compile away a rule whose source answers 404 (review S3, spec FR-032). Never `former` |
| `resolveKeys(keys, viewer)` | `<channel code>/<page code>` or the id — only for a viewer who holds `filter_landing_pages:read`, or the system; nothing for anyone else |
| `visibleToAdmin(ids, viewer)` / `labels(ids, viewer, L)` | for a viewer who holds `filter_landing_pages:read`, or the system (`adminUserId` `null`): every existing id; for anyone else none, as the contract's "under the owner's own admin read rule" asks and as `cms` (`cms.read`) and catalog do with theirs. The permission is read through `admin_roles`' `permissionService`, a binding dependency since the import (#2989). The label is the version's heading at L, else the page code (PR #3003 review: the first version answered every id to every viewer) |
| `missing(ids)` | deleted ids |
| `formerAddresses` | empty — former addresses are 213's automatic rules |
| `addressesOf(ids, { includeDependents })` / `listAddresses(channelId, …)` | current addresses per servable (page, language), on the page's own channel; no dependents; `listAddresses` pages whole pages in id order |

**Change event** `filter_landing_pages.changed.v1` — `{ eventId, occurredAt, landingPageIds,
salesChannelIds, categoryIds, cause: 'write' | 'category' }` — emitted after commit by every landing
Command, and by the module's subscribers to `category.updated.v1`, `category.url_keys.updated.v1` and
`category.deleted.v1`, which look up the landing pages affected. It is internal (not offered to
webhooks). **Which landing pages a category event affects** (review S2): `category.updated.v1` carries
only `categoryId` (`packages/modules/catalog/src/backend/commands/category.commands.ts`), so it cannot
say whether activation or the parent changed; and either change makes every **descendant** reachable or
unreachable. The subscriber therefore takes the category's **subtree** — the category and its
descendants, derived from one `catalogCategoryReadPort.listAll()` read by parent links — and re-emits
for every landing page of a category in it. `category.url_keys.updated.v1` affects the category's own
pages only (category addresses are flat, `/c/<key>`, so a key change moves no descendant).
`category.deleted.v1` re-emits the deleted category's own pages only, with no tree read: `category.delete` refuses a category with live children
(`409 CATEGORY_HAS_CHILDREN`), so no descendant is left to announce
(changed in the review of PR-2; the earlier rule re-emitted every page under any missing or inactive
ancestor). Events carry at most 1 000 ids;
larger sets are split. The category events of one commit are collected and announced together
(`contracts/sources-and-events.md` §1): one per category would read the whole tree once per renamed
category of an import. A timer or a tick does not do it, because the bus awaits every subscriber of an
event, `search`'s re-index among them, before it dispatches the next. This is how a category key change reaches 213's fast path **with landing ids**, rather than
213 putting category ids in the landing type's pending set.

**Rationale**: FR-026 of 213 — automatic redirects by registration; categories already work this way.
Re-emitting with our own ids keeps 213's "the event names the source's entities" assumption true, and
`changedIds` (213's contract, T089a) is how 213 reads them, so SC-005 holds within seconds. Durability is 213's
15-minute reconcile, which needs no event and stays the safety net.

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
- Permissions `filter_landing_pages:read`, `filter_landing_pages:write` (no `requires`:
  the channel, category and attribute pickers read through the module's own routes, so the two codes
  are enough; PR-3b replaced the catalogue's picker component, which needed `catalog:read`).
- Routes `/filter-landing-pages` (list, `index: true`), `/filter-landing-pages/new`,
  `/filter-landing-pages/:id`. Sidebar entry under the catalogue group.
- Palette actions `open-filter-landing-pages` (→ list, `:read`) and `new-filter-landing-page` (→ `/new`,
  `:write`); keywords `landing page`, `seo`, `filter`, `facet`, Polish keywords in the bundle.
- List on the admin-kit data table with saved views; editor with kit fields, the existing category tree
  picker, an attribute/value picker fed by `GET …/filterable-attributes`, `ContentLanguageTabs` for the
  versions, the content zone (R-6), live warnings from `POST …/validate` (addresses, conflicts,
  redirect warnings, matching product count).
- Matching product count, **per language**: `catalogProductFilterPort.countSellable` with `scope:
  { channelId, languageTag: L }` — which applies effective availability at (channel, language) for the
  anonymous audience: the scoped status, the publication window and the channel's audience rule
  (`CatalogSellableProductQuery.scope`, `packages/contracts/src/catalog.ts`, feature 163) — over the
  category subtree's product ids (`catalogCategoryReadPort.listProductIdsInSubtree`) intersected with
  channel membership (kernel `SalesChannelMembershipPort`), and the filter as an `and` group of
  attribute conditions. It is computed by the catalogue's filter evaluation, not by rendering the
  storefront listing (whose attribute matching also reads per-channel attribute overrides), so the
  editor labels it approximate (review nit; spec FR-041).
- Two per-language warnings from the same counts (review S1): `LANDING_NO_MATCHING_PRODUCTS` (count 0
  — the version will be `noindex` and unlisted, FR-023) and `LANDING_DUPLICATES_CATEGORY` (count equal
  to the same call without the filter — the page would duplicate the category page). Warnings only.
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
them when they change. No Command records a revert, as `category.content.update` records none: landing
pages have no undo in 0.117.0.

**Alternatives rejected**: one Command per version (an editor save is one operator act and one audit entry);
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

The manifest `description` — what the platform modules screen shows beside the switch — and
`module.description` in `i18n/{en,pl}.json` warn that switching off makes every landing address answer
"not found" and say to retire landing pages through URL redirects first (ruling OQ-9, FR-052), in the
manner of spec 217's T057a for `seo`. On by default (ruling OQ-10): with the filtered-listing robots
rule in `seo` (R-5), this module being on changes no storefront answer until a landing page exists
(FR-053, SC-004).

**Rationale**: XVII. **Alternatives rejected**: storefront fallbacks to the category while off (an off
module would still shape responses); off by default (no upgrade effect left to protect against).

## R-15 — Tenancy and channel scoping

**Decision**: both tables `@GlobalEntity()`; every storefront read resolves the request's channel
and filters by it; an unresolved channel ⇒ 404; channel-isolation tests (a landing page of channel A is
never resolved, listed, matched or linked on B). The listing shown on a landing page is the existing
catalogue listing call, so audience and price rules apply unchanged. Workers and subscribers run under
`enterSystemScope(reason)`. No organisation-scoped data is touched, so no "no-organization" path exists.

## R-16 — Category lifecycle and reachability

**Decision**: nothing is copied from `catalog`. Reachability and effective paths are asked of `catalog`
through one additive port method:

```ts
// catalogCategoryReadPort — feature 218, additive
reachableStorefrontPaths(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>>;
// = 214's categoryStorefrontPaths (reachable only) ∩ the categories the channel shows (issue #2680)
```

The storefront route already relies on 214's resolve. Category deleted ⇒ the page shows "category
deleted" in the admin (from `catalogCategoryReadPort.findByIds`), is not served or listed, and is kept.

**Rationale**: the owner decides what is reachable (217 R-5); `effectiveUrlKeys` deliberately applies
no reachability (214 contract §1), and re-deriving it here (as `megamenu` does) is a second copy of a
rule that has already diverged once (217 research). **Alternatives rejected**: deleting landing pages
when a category is deleted (another module's event deleting this module's data; non-destructive is
cheaper to reason about and the operator sees the state).

## R-17 — Compatibility with specs 213, 214, 216, 217

- **213 (URL redirects)**: entity type `filter_landing_page` registered through the address-source
  registry (R-9); `/c/` sources are allowed by 213 FR-013; automatic rules for landing moves are exact,
  language-scoped, "only when not found" 308s, compiled out while the address is live
  (`classifyPaths`). How the fast path reads a source's ids from a `changeEvents` payload is settled by
  the #2682 amendment: `UrlAddressSource.changedIds(event, payload)`, which this source
  implements over `landingPageIds`; the 15-minute reconcile stays the safety net. `rulesAtSources`
  (same amendment) is consumed as `degrades-without` (R-10).
- **214 (category URL keys)**: `/c/<key>/<slug>` uses the space 214 left free; landing addresses use
  the effective key per language (`reachableStorefrontPaths`, R-16); the storefront reuses
  `categoryForKey` (R-2). No change to 214's files; one additive catalog port method in this feature.
- **216 (SEO metadata import/export)**: no interaction; landing pages are not `seo` override rows
  (R-6), so the SEO sheet does not list them.
- **217 (sitemap index)**, at `0da348f93c`: the `landing` source plugs into the declared registry with
  its own change relay (R-8), registers unconditionally (a present contributor without a source fails
  the build), and edits no file of 217 — no `seo` file, no contracts file, no storefront sitemap file.
  The two requests this design's first draft made of 217 (append to `SITEMAP_SOURCE_CHANGE_EVENTS`;
  make `seo` subscribe by iterating it) are **withdrawn**: 217's current design has no such list and
  `seo` subscribes to nothing for sources. One storefront edit remains, and it is the landing route's,
  not the sitemap's: `SITEMAP_DYNAMIC_ROUTES` — which 217 keeps as the storefront's route table, the
  second author of `check:storefront-indexability` (217 research R-1, R-16) — gains
  `'/c/[slug]/[landing]'` in the PR that adds the route (PR-4), in `storefront/lib/seo/sitemap-routes.ts`
  once 217's T051 has moved it there, else in `storefront/app/sitemap.ts`. Until PR-5 merges the table
  claims a route the sitemap does not list yet; documented (spec Assumptions).
- **217 and `/search`** (217 at `0da348f93c`, ruling OQ-13): 217 never lists `/search` in the
  sitemap, drops it from `SITEMAP_STATIC_ROUTES` and `LLMS_TXT_PAGE_TITLES`, and makes the search page
  declare `noindex, follow` with no canonical and no alternates in every state (T050a, T051; research
  R-22), held by `check:storefront-indexability`. PR-9 does not touch the search page or the route
  table. 217's T050a asserts the outcome, not which code produced it, and names 218 PR-9 as giving the
  same answer with a query; since ruling C, PR-9 no longer touches `/search` at all, so there is no
  overlap left on that page.
- **217 and the `seo` listing rule (R-5)**: 217's PR-4 rewrites `seo`'s manifest description and
  `module.description` (217 T057a/T057b) and edits `storefront/lib/seo/crawler-policy.ts` (217 T057);
  this feature's PR-9 edits the same description and the same file. Whichever lands second merges both
  sentences and both members; neither replaces the other.

## R-18 — Settings

| Code | Owner | Type | Scope | Default |
| --- | --- | --- | --- | --- |
| `filter_landing_pages.enabled` | `filter_landing_pages` | boolean | platform | `true` (activation, ruling OQ-10) |
| `seo.noindex_filtered_listings` | `seo` (R-5, ruling OQ-2 (b)) | string enum `never`, `two_or_more_filters` | all channels + per channel | `two_or_more_filters` |

No secrets. `filter_landing_pages` reads no robots setting.

## R-19 — Performance

- Category render: one extra cached fetch (Data Cache, 300 s, tag-revalidated); backend answer from
  an in-process index (< 1 ms per category at 500 pages). Matching is a signature compare over the
  category's list. SC-003 bench: a category with 500 landing pages, p95 of the render with and without
  the module.
- Landing render: 214's resolve + one resolve call + the existing listing call.
- Emptiness record (R-20): one `listSellable(limit 1)` per (page, language) when the record is
  missing or older than 15 minutes, bounded to 8 at a time; at most 20 000 × languages per channel per
  15 minutes, spread over reads.
- Sitemap: ≤ 20 000 pages × languages per channel, one keyset query per part plus one catalog port
  call per part — well inside 217's budgets.
- Import dry run: 10 000 rows < 60 s (SC-006): attribute definitions and category keys loaded once per
  file, signatures computed in memory, one query per 1 000 rows for conflicts.

## R-20 — Empty landing pages are `noindex` and unlisted (review S1)

**Decision**: a version whose listing shows no product to an anonymous visitor on its channel in its
language is still served (`200`, content, an empty listing), but is not offered to search engines
(spec FR-023):

- **The page itself** decides from what it renders: when the listing the landing route renders has no
  product (the first page, or the requested cursor page), `generateMetadata` answers `robots: { index:
  false, follow: true }` with **no canonical and no alternates** — the same no-mixed-signals shape as
  the `seo` listing rule (rulings OQ-2 (a), A). A crawler is an anonymous visitor, so the decision a
  crawler sees is the anonymous one.
- **Everything that speaks for the page from elsewhere** — the sitemap source, the other versions'
  alternates (`resolve`'s `paths`) and the category index's `hasProducts` (FR-016) — reads the module's **emptiness record**: per (page, language), has
  at least one product, evaluated with `catalogProductFilterPort.listSellable({ productIds: subtree ∩
  membership, filter, scope: { channelId, languageTag: L }, limit: 1 })` — effective availability at
  (channel, language) for the anonymous audience. It lives in the per-channel index (R-7), is refreshed
  when missing or older than 15 minutes. The module's own writes and category events drop the records
  of the categories the event names, not the channel's others: an import of categories would
  otherwise make every landing page of the channel read its products again. A category that moves also
  changes what its old and new ancestors list; their records follow within the 15 minutes, as after a
  product change. The sitemap source fills the records of its `list` page in one bounded pass before
  answering and leaves out empty versions and their alternates.
- **The category index asks for no more than its links need** (2026-12-24): in the operator's order,
  until 25 pages list a product (24 links, and one because a landing page leaves itself out), 8 at a
  time, and for at most 300 ms. A page not asked about, or not answered in time, goes without the member
  and is linked; the answer is recorded for the next request.
- **Staleness, accepted and documented**: product changes emit nothing this module subscribes to, so a
  version that becomes empty or non-empty reaches the other versions' heads, and "popular selections",
  within 15 minutes (and the storefront's own 5 minutes) and the
  sitemap at 217's next reconcile (6 hours) or the next landing or category event. The page's own
  directive is never stale.
- **Editor**: the per-language count and the two warnings of R-11.

**Rationale**: an empty landing page is thin content or a soft 404; advertising it costs crawl budget
and quality signals. Serving it `200` keeps the operator's content reachable and changes nothing for a
visitor.

**Alternatives rejected**: answering 404 for an empty page (a page flips between 200 and 404 with stock
and audience, and the operator's content disappears); one `countSellable` per entry inside `list`
without a record (10 000 queries per part); subscribing to product events to keep the record exact
(the catalogue's busiest stream, for a bound the 15-minute refresh already gives).
