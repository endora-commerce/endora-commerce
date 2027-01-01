# Research: Category URL keys per sales channel and language (feature 214)

**Measured against**: `origin/master` `d7693f88` (2026-12-17), re-checked at `f3825832ea` for the
review of `819af306ad`, and `origin/feat/213-url-redirects` `c128a4ab28` (the approved, merging head;
earlier reads at `57bf65b1` and `f7982b61`) for spec 213 (read with `git show`, not checked out). Every file cited was read there.
Each decision is **Decision → Rationale → Alternatives rejected**. **Rulings dated 2026-12-17, made
on the owner's behalf; owner informed, no override** (spec.md § *Rulings*): OQ-1 – OQ-3 as
recommended, OQ-4 accepted with two conditions (R-19, R-20). Review of `819af306ad` (B1, S1–S7,
N1–N6) is folded in; R-21 carries ruling OQ-5 (the legacy-spelling 308, allowed with six conditions). The owner added that breaking changes
belong in now, while adoption is low. Decisions that implement a ruling cite it as `ruling OQ-n`.

## What exists today (grounding)

| Fact | Where |
| --- | --- |
| A category has `name` per language and **one** `slug` (≤ 160). Kebab-case is enforced **only** by the admin and command-port schema; the categories file accepts any non-empty slug, so live slugs outside the grammar can exist and are served by exact match | `packages/modules/catalog/src/backend/entities/category.entity.ts`, `createCategoryRequestSchema` in `packages/contracts/src/catalog.ts`; `import_export/src/backend/services/adapters/categories.adapter.ts` (`cell('slug')`), `catalog-bulk-import.service.ts` |
| The storefront tree orders siblings by `sort_order` **only** — equal values come back in heap order | `getCategoryTree` (`orderBy: { sortOrder: 'asc' }`) in `catalog-query.service.ts` |
| Slug uniqueness is **per parent**, live rows only: `categories_parent_slug_unique` on `(coalesce(parent_category_id, 0-uuid), slug) where deleted_at is null` | `packages/platform/src/migrations/20260424T165847_core_foundation_init.ts:125` |
| Storefront category page finds the node by walking the whole tree, first slug match wins; canonical and alternates are the same path under each language prefix | `storefront/app/(catalog)/c/[slug]/page.tsx` (`findCategory`, `localizedAlternates`) |
| The storefront tree is **not** filtered by `sales_channel_categories`: every live, active category under active ancestors is in every channel's tree | `CatalogQueryService.getCategoryTree`, `packages/modules/catalog/src/backend/services/catalog-query.service.ts:2674` |
| The backend sitemap **does** filter categories by membership, and lists one URL per channel language on the same slug | `packages/modules/seo/src/backend/services/sitemap-generator.service.ts:165-198` |
| Listing narrowing by `filter[category]` = slug, `findOne(Category, { slug })` (ambiguous with duplicate slugs) | `catalog-query.service.ts` `#categoryTreeIds`; `storefront/lib/api/catalog.ts:104` |
| Search indexes `categorySlugs` per product and filters on them | `packages/modules/search/src/backend/services/search-indexer.ts`, `search-query.service.ts` |
| Page-builder links and buttons store a category **slug** and emit `/c/<slug>` | `packages/cms-components/src/utils/link-href.ts`, `components/button-link.ts`; list/grid blocks read the storefront tree (`CategoryList.tsx`, `CategoryGrid.tsx`) |
| Megamenu builds `/c/<slug>` from `catalogCategoryReadPort.listAll`, caches resolved menus in Redis, and is **not** invalidated on category writes | `packages/modules/megamenu/src/backend/services/category-tree.ts:51`, `megamenu/src/backend/index.ts:256-290` |
| Product keys: Global = `products.slug`, `product_url_keys (product_id, sales_channel_id, language_code null⇒Channel, key)`, exclusion constraint one product per (channel, key), one writer `UrlKeyService.lockAndCheck` with advisory locks, interactive vs integration mode | `product-url-key.entity.ts`, `url-key.service.ts`, migration `20261030T113904_catalog_scope_model_url_keys.ts` (installs `btree_gist`) |
| Product resolution: effective key served; another current key ⇒ 308; former key ⇒ 308 only while `seo` on; key of another channel language ⇒ 307; unavailable ⇒ 404 | `url-key-resolution.service.ts`, `storefront/app/(catalog)/p/[slug]/resolution.ts` |
| One URL seam per product: `productPath({ key, languageCode, channel })` over `storefrontPagePath` | `packages/contracts/src/product-url-keys.ts:73`, `storefront-language-path.ts` |
| Categories file: columns `id` (export only), `slug`, `parent_slug`, `sort_order`, `name_en`, `is_active`; rows matched **by slug**; one Command for the file, all-or-nothing | `packages/modules/import_export/src/backend/services/adapters/categories.adapter.ts`, `catalog-bulk-import.service.ts:131` |
| Products file grammar `<field>@<channel>` / `<field>@<channel>/<language>`, tokens `INHERIT`/`NULL`, key conflicts skipped and reported | `import_export/src/backend/services/adapters/products-csv-grammar.ts` |
| Category Commands: `category.create/update/delete/content.update/inventory_thresholds.set`, shared by admin routes and `catalogCategoryCommandPort` | `packages/modules/catalog/src/backend/commands/category.commands.ts` |
| `category.updated.v1` ⇒ storefront `catalog:categories` revalidation **and** search re-index of the subtree; content saves use a separate event to avoid the re-index | `catalog/src/backend/index.ts:1542-1557`, `search/src/backend/services/search-event-subscriber.ts:233` |
| Spec 213 (at `c128a4ab28`): categories get **no** former-address table; `url_redirects` **observes** moves — a known-addresses table compared with the category source's answer, triggered by the source's `changeEvents` and a 15-minute sweep — and makes "only when not found" 308 entity-target rules; owners emit no new event; hidden-target rules resolve lazily in the routes' not-found branch (`notFoundOrRedirect`, incl. `/c/[slug]`); `categoryStorefrontPaths(categoryIds, channel)` is the one catalog function for category addresses; T090 hands the decision to 214 | 213 `research.md` R-3, R-8, R-19, R-20, R-21; `contracts/events-and-ports.md` §1, §3; `contracts/storefront-map.md` §7; `tasks.md` T041, T084, T090 |

---

## R-1 — Extend `catalog`; one new table, the Global key stays on the category

**Decision**: `catalog` owns category keys. A new table `category_url_keys` holds Channel and
Channel × language keys (`language_code` null ⇒ Channel key), the exact shape of
`product_url_keys`. The Global key stays `categories.slug`. No new module.

**Rationale**: a category's address is the category's own data; `catalog` owns the category, its
storefront resolution and the product precedent. Keeping the Global key in `slug` means every
existing reader of `slug` — search documents, `filter[category]`, page-builder links, the categories
file, `CatalogCategoryRecord`, megamenu — keeps reading the same value (US3). The product shape is
already known to operators, the docs, the file grammar and the admin.

**Alternatives rejected**:
- *A `url_keys` module shared by products and categories*: moves the non-deactivatable product key
  model out of its owner for a second entity; a module justified by code reuse, not domain.
- *A `{ language: key }` JSON column on `categories`*: no channel scope (issue point 3), and
  per-channel uniqueness cannot be a database constraint on JSON.
- *Global key in a key row too (`sales_channel_id` null)*: a nullable channel breaks the exclusion
  constraint's per-channel meaning and duplicates `slug`.

## R-2 — Flat keys, unique per channel; no hierarchical paths

**Decision**: `/c/<key>` is one segment. A key names at most one category per channel (R-3).
Moving a category in the tree changes no address. `/c/<key>/<anything>` is not a category address
and stays free for #2668.

**Rationale**: the issue recommends it and the product model is flat; breadcrumbs already show the
hierarchy. A hierarchical address makes every tree move a mass address change of a whole subtree
(redirect churn through spec 213, sitemap churn) and every key change of a parent a change of every
descendant's address. Magento's hierarchical `url_path` addresses are old addresses, which spec 213's
prefix and pattern rules map in one hop (213 US5); they need not be the new addresses.

**Alternatives rejected**:
- *Hierarchical only (`/c/elektronarzedzia/akcesoria`)*: uniqueness per parent would survive, but
  every move is a cascade of moves; resolution needs a path walk; two route shapes for #2668 to
  avoid.
- *Optional hierarchical mode per instance*: two resolution and emission paths, two test matrices,
  and a mode switch that itself changes every address. YAGNI.

## R-3 — Uniqueness rules and which channels a category is on

**Decision** (the invariants the writer holds, FR-004):
- **I-1** A key text is at most one live category's Channel or Channel × language key per sales
  channel, across all that channel's languages (row against row: exclusion constraint
  `category_url_keys_one_category_per_channel_key`).
- **I-2** A Global key equals no other live category's Global key (unique index
  `categories_slug_live_unique` on `slug where deleted_at is null`, replacing
  `categories_parent_slug_unique`) and no other live category's Channel or Channel × language key
  on any channel (writer check under the lock).
- **I-3** A Channel or Channel × language key equals no other live category's Global key (writer
  check under the lock).
- **I-4** Keys are normalised (NFC, lower case) and must match the existing slug grammar
  (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, ≤ 160).
- Keys may be set on **every** sales channel, and for every language that channel offers; there is
  no membership check (ruling OQ-2).

**Rationale**: the storefront serves every reachable category on every channel today, so a Global
key is in use on every channel and must be unique everywhere; a Channel key is in use on one
channel. I-3 is deliberately simpler than the product rule (where a Channel key may equal another
product's slug if that slug is effective in no language of the channel): with I-3, at most one
category holds a key text on a channel in any role, so resolution needs no tie-break and the admin
message is always one holder. The cost — an operator cannot reuse a text that is another
category's Global key — is small, because Global keys are the ones operators pick deliberately.
Category, product, CMS and blog keys live under different first segments (`/c/`, `/p/`, `/<slug>`,
the blog prefix), so no cross-entity check exists (FR-006).

**Alternatives rejected**:
- *Keep uniqueness per parent and resolve by tree order*: the defect in the issue.
- *The product rule verbatim* (Global keys checked against Channel keys only "where effective")*:
  needs a per-language effective-key computation of the holder inside every check and an extra
  conflict kind for "becomes effective when an override is removed" — complexity for a case nobody
  asked for.
- *Membership-scoped keys (only channels in `sales_channel_categories`)*: the storefront ignores
  membership, so a category not bound to channel C is still served there at its Global key, and a
  Channel key of a bound category could collide with it. Making the storefront honour membership
  would hide categories that shops show today — a behaviour change outside this feature (ruling OQ-2;
  filed as issue #2680, which also covers the backend sitemap's divergent membership filter).

## R-4 — Resolution: a backend resolve endpoint, the page reads by id

**Decision**: `GET /api/v1/catalog/categories/resolve/:key?channel=<code>&language=<code>`
(storefront scope, the request's resolved channel and language — the product resolve's context).
The two query parameters exist for the storefront's Data Cache, which keys a `fetch` by its URL
(`storefront/lib/api/catalog.ts` `setCurrency`, `storefront/lib/api/forms.ts` `getPublicForm` — the
same reason, review S5). The backend still decides C from the request (Constitution XII) and
refuses `400 VALIDATION_FAILED` when `channel` names another channel than the one resolved (codes
compared case-insensitively). `language` is the **requested tag**, not a claim to check: L =
`resolveScopeLanguage(channel, language ?? Accept-Language)` (`packages/contracts/src/product-scopes.ts`)
— the channel's language matching it case-insensitively, else one sharing its base language (`en` →
`en-US`), else the channel default — the product resolve's rule (re-review N-A). The answer is a
function of (key, C, requested tag), which is exactly the cache key, so it is never cached under the
wrong context. Absent parameters are allowed (non-reference clients that do not cache by URL). For a `:key` inside the key grammar it answers,
in order:
1. the reachable category whose **effective** key at (C, L) is `key` → `{ kind: 'category',
   categoryId, key, globalKey, paths }`;
2. else a reachable category for which `key` is **another current key at (C, L)** — its Global key
   overridden at L by a Channel or Channel × language key, or its Channel key overridden at L —
   → `{ kind: 'redirect', key, languageCode, path, permanent: true }` (308);
3. else a reachable category whose effective key at another language L′ of C is `key` →
   the same with `permanent: false` (307), to its address at L;
4. else `404 CATEGORY_NOT_FOUND`.

Step 3 considers only languages the channel **offers**: a Channel × language row left behind by a
removed language never answers, neither as a 307 nor otherwise (review N2; the edge case of
spec.md).

**A `:key` outside the grammar** (anything a visitor or an old link can send: `Akcesoria`,
`akcesoria_ogrod`, `wiertarki.html`), at most 160 code points, else 404 with no read:
5. the **legacy spelling** of research R-21 — `category_upgrade_slug_renames.old_slug = :key`
   (exact stored string, no folding) on a row marked `legacy_redirect` — whose category is reachable
   ⇒ `redirect` `permanent: true` to its effective address at (C, L), computed now (ruling OQ-5);
   unreachable ⇒ 404;
6. else the spelling normalised (NFC, lower case): when that is inside the grammar and steps 1–3
   answer for it ⇒ `redirect` to that answer's address at (C, L) — `permanent: true` for a step-1 or
   step-2 answer, the step-3 answer's own `permanent: false` otherwise. A key that differs from a
   stored key only in case (`/c/Drills`) is therefore **redirected to the canonical spelling, never
   served** (review N1): one address per page;
7. else 404.

The legacy step runs before the case fold because the two can disagree: a category stored as
`Akcesoria` and another stored as `akcesoria` were both served before the upgrade, at different
addresses, and the first one's old address must keep leading to it (R-21).

"Reachable" is the tree's rule: live, active, every ancestor active (FR-008) — decided before any
answer naming the category, so an unreachable category's key answers exactly the absent key's 404.
`paths` is `{ canonical, alternates[], xDefault }` built with `categoryPath` (R-6): one alternate per
channel language, `xDefault` the unprefixed address on the channel default language's effective key
(the product rule of `specs/167-storefront-locale-path/`).

The category page calls the resolve, `permanentRedirect`/`redirect`s on a redirect (re-checking the
path shape, as `isProductPagePath` does), then renders by `categoryId`, and narrows the listing by
`globalKey` (R-6).

Steps 1–3 serve **current** keys only, so they need neither `seo` nor `url_redirects` (FR-009). A
**former** key is spec 213's business (R-5): with no live category at the address, the storefront
middleware's automatic rule answers before the page renders.

**Rationale**: the product page's proven shape (`resolution.ts`), which keeps the redirect
semantics, the open-redirect guard and the 404-not-410 rule in one backend place. One indexed
lookup per step (R-14); no tree walk on the storefront.

**Alternatives rejected**:
- *Keep `findCategory` over the tree, matching `urlKey`*: the tree is cached per channel and
  language for five minutes and carries only the effective key; steps 2–3 would need every
  category's every key in every tree payload.
- *Resolve in the storefront middleware from a published map*: spec 213's map is for rules; current
  keys change on every operator save and would need their own map and freshness bound.

## R-5 — A former key is kept through spec 213, not reserved by `catalog`

**Decision**: categories get **no** former-key table and **emit no move event**. Spec 213 observes
category addresses itself (213 R-8 at `c128a4ab28`): its catalog `category` source (`tracksMoves:
true`) answers every effective path per channel × language through `categoryStorefrontPaths`
(R-10), `url_redirects` compares that with its known-addresses table, and a difference becomes an
automatic "only when not found" 308 rule targeting the category. 214's part is (a) the address
functions of R-10 and (b) announcing every key change on an event the source lists in its
`changeEvents` — `category.url_keys.updated.v1` (any key change) and `category.updated.v1` (Global
key, activation, parent) — so a move becomes a rule in seconds; 213's 15-minute sweep repairs a
lost event. A former key reserves nothing: another category may take it, and is then served (213
Story 4 scenario 4). This is the path spec 213 T090 calls the default: `tracksMoves: true` (ruling OQ-4).

**Rationale**:
- The issue asks for it ("through #2666, targeting the category, not a path").
- Spec 213 R-3 draws the line: *an entity whose key is reserved against its siblings keeps its own
  former keys; an entity without reservation uses rules.* Reservation exists for products because a
  product's former key is a search-ranked product address that the takeover flow protects. A
  category address is re-used legitimately (a seasonal category, a restructured tree), and spec
  213's "only when not found" rule gives exactly that: the redirect lives until a category takes the
  address.
- No new table, no takeover flow, no redirect list in the category panel, no `seo` gate, no
  50-per-channel cap, no event of 214's own for 213: the product machinery's cost buys nothing here.
- The rule targets the category (entity target), so `a → b → c` never chains.

**Consequences, accepted** (ruling OQ-4): with `url_redirects` off a key change leaves no redirect (213
R-7, "off means absent"; on re-enable 213 re-baselines without rules); before spec 213's automatic
redirects ship, a key change leaves no redirect at all — exactly today's slug behaviour, so not a
regression; a move whose events were lost becomes a rule within one 213 sweep (15 minutes).

**One narrow exception, R-21**: addresses the *upgrade* takes away from a reachable category — a
slug outside the key grammar — keep a catalog-owned 308, because they are not an operator's key
change and must keep working whether or not `url_redirects` is installed. It is written once by the
migration, reserves nothing and has no write path; R-5's rule holds for every key change made after
the upgrade. (Ruling OQ-5: allowed, with the conditions R-21 implements.)

**Alternatives rejected**:
- *`category_url_redirects` with reservation, the product shape*: duplicates spec 213 for one
  entity, needs a takeover flow and its admin UI, and would switch 213's category source to
  `tracksMoves: false` with former keys through `formerAddresses` (213 T090's other branch) — more
  code in both specs for no visitor-visible gain.
- *Emitting a move event from 214's Commands* (this spec's first draft, matching 213's first draft):
  213 dropped `storefront_address.moved.v1` because the in-process bus is not durable (213 review
  B3); observation through the source is durable and needs nothing from 214 beyond R-10 and R-9.
- *Both (catalog-owned former keys and rules)*: two answers to "why does `/c/x` redirect".

## R-6 — Emitters: `slug` stays the Global key; `urlKey` is added

**Decision**:
- `packages/contracts/src/category-url-keys.ts` publishes `categoryLogicalPath(key)` = `/c/<encoded
  key>` and `categoryPath({ key, languageCode, channel })` = `storefrontPagePath` over it — the
  category twin of `productPath`, and the only place a category URL is composed.
- Storefront reads add a field, never change one: `CategoryNode` gains `urlKey` (effective key at
  the request's channel and language); a product's `categories[]` gains the same. A consumer builds
  the link with `categoryLogicalPath(urlKey)`, **unprefixed**: the storefront localises tree links
  itself, as today. (A ready-made `path` field was dropped by owner ruling, 2026-12-18: it doubled
  the tree's growth for a value every consumer can compute — SC-003.) `slug` keeps the Global key
  everywhere (FR-012).
- `filter[category]`, search's category filter and every stored reference (page-builder link,
  button, e-mail link, `categorySlugs` in search documents) keep the **Global key** (FR-013,
  FR-014). A stored link therefore lands in one permanent redirect where a narrower key overrides
  the Global key — the product links' behaviour today.
- Storefront emitters switch to `categoryLogicalPath(urlKey)`: the category page (via the resolve's `paths`), home page
  tiles, not-found tiles, product breadcrumbs, the storefront sitemap, `CategoryList` and
  `CategoryGrid` in `cms-components`. A storefront unit test refuses a template literal composing
  `/c/${…slug}` under `storefront/app`, `storefront/components` and `packages/cms-components/src/components`
  outside the two stored-link resolvers.
- **Named exceptions** (review N5), each kept on the Global key on purpose and listed in the guard's
  allow-list with this reason: `packages/page-builder-admin/src/email/EmailEditorPane.tsx` (the two
  `toAbsoluteStorefrontUrl(`/c/${…}`)` links of the e-mail builder — an e-mail is sent once and read
  for years, has no channel language of its own, and the Global key resolves on every channel, with
  one 308 where overridden); `storefront/components/Footer.tsx` (four literal demo links,
  `/c/fasteners` … `/c/safety`, which name Global keys of the demo data; literals are outside the
  guard's template-literal population anyway, and are named so a reader does not take them for a
  missed emitter). The guard's search roots grow by `packages/page-builder-admin/src` so the
  exception is explicit rather than out of reach.
- Backend emitters: `seo`'s sitemap and `megamenu` read effective keys through
  `catalogCategoryReadPort.effectiveUrlKeys(categoryIds, channelId)` (R-16).

**Rationale**: `slug` is used as an **identifier** by search, filters and stored content, and as a
**URL** by the emitters. Products changed `slug`'s meaning on listings (feature 163) because no
product filter used the slug; for categories, changing it would break search filtering, page-builder
listing blocks (`categorySlug` props) and every headless consumer filtering by `slug`. Adding fields
is compatible (Principle II); every emitter in the tree is enumerated in tasks.md and guarded by the
test.

**Alternatives rejected**:
- *Change `slug` to the effective key (the product precedent)*: breaks `filter[category]` and
  search for any category with a narrower key, silently.
- *Accept effective keys in `filter[category]` too*: search would need catalog's key table to
  translate; two meanings for one parameter.
- *Rewrite stored page-builder links to effective keys on save*: links are per document, not per
  channel and language; the Global key plus one redirect is the honest encoding.

## R-7 — One writer: `CategoryUrlKeyService.lockAndCheck`

**Decision**: a catalog service, `packages/modules/catalog/src/backend/services/category-url-key.service.ts`,
is the only writer of `category_url_keys` and of `categories.slug` (create, update, import, port).
On the caller's Command `em`: plan the rows and the Global key after the writes, lock every key it
touches (`pg_advisory_xact_lock(hashtextextended('catalog.category-url-key:' || key, 0))`, sorted,
`lock_timeout` 5 s — the product helper `lockUrlKeys` generalised by prefix), check I-1 – I-3 under
the locks, write, flush (a residual `23P01`/`23505` is a taken key, never a 500), and return
`{ changed, before, after, issues }`. Modes as for products: `interactive` throws
`409 CATEGORY_URL_KEY_TAKEN` (Channel/Channel × language) or `409 CATEGORY_SLUG_TAKEN` (Global — the
existing code, kept for clients); `integration` skips and reports. The pure helpers `effectiveKeyAt`
and `keysInChannel` of `url-key.service.ts` are reused (they are typed on `KeyRowLike`).

A writer-ownership test (`category-url-key-writer-ownership.test.ts`, the T149 precedent) fails when
any other file in `catalog` writes `category_url_keys` or assigns `Category.slug`.

**Amended by P4-11** (review of PR #2797; *Implementation notes — PR-4* below): every writer takes the
category key namespace `catalog.category-url-keys` shared before its key locks, and a categories file
past 64 key locks takes it exclusively instead of locking each key.

**Rationale**: the product writer's lessons (advisory locks in sorted order, constraint as backstop,
one place for the rules) apply unchanged; reusing the product service itself is not possible — it
is built around product membership, hidden products and governed channels.

**Alternatives rejected**: *a generic writer for both entities* — a refactor of a stable,
heavily-tested product service for a second caller with different rules (R-3); *rely on constraints
only* — I-2 and I-3 span two tables and cannot be one constraint.

## R-8 — Upgrade: data migration, zero URL change, and what is breaking

**Decision**: one `catalog` migration (scaffolded with `migration:new -- --module catalog --name
category_url_keys`; no number is chosen):
1. creates `category_url_keys` with its constraints (data-model.md);
2. **brings every live slug into the key grammar** (review B1). Only the admin and command-port
   schemas enforce kebab-case (`createCategoryRequestSchema`, `packages/contracts/src/catalog.ts`);
   the categories file accepts any non-empty slug (`categories.adapter.ts`, the `cell('slug')` read),
   and the storefront serves a slug by exact match (`findCategory` in
   `storefront/app/(catalog)/c/[slug]/page.tsx`), so `Akcesoria`, `akcesoria_ogrod` or
   `wiertarki.html` can be live, served addresses today — which 214's resolve, folding case and
   refusing everything outside the grammar, would never reach. A slug outside
   `^[a-z0-9]+(-[a-z0-9]+)*$` (or over 160) gets the **target spelling**
   `slugify(slug, { maxLength: 160 })` — `packages/contracts/src/text-normalization.ts`, the one slug
   builder `check:diacritic-folds` holds (lower case, diacritics folded including `ł`, every other
   run collapsed to `-`) — or `category-<first 8 hex of the id>` when that is empty;
3. **de-duplicates on the target spelling** (ruling OQ-1), which now also catches case and spelling
   variants (`Akcesoria` and `akcesoria`) that exact-match de-duplication misses. In each group the
   slug goes to, in order: the category the storefront **served at that exact spelling**; then one
   served at its own (other) spelling; then the rest — within each class the order of
   `getCategoryTree` (reachable first, then depth-first by `sort_order`, with `created_at`, `id` as
   the tie-break the tree never had). Every other member becomes `<parent's slug>-<slug>`, where the
   parent's slug is its **final** slug after this pass (categories are processed top-down, so a
   parent renamed in the same pass gives its new slug — review N3), cut to 160 characters with a
   trailing hyphen trimmed, else `-2`, `-3` … until free among all slugs; a root category takes
   `-2`, `-3` …;
4. **flags ties** (review S1): the storefront tree orders siblings by `sort_order` **only**
   (`getCategoryTree`, `orderBy: { sortOrder: 'asc' }`), so between two reachable categories whose
   depth-first positions differ only below an equal `sort_order`, the order production showed was
   heap order — undefined. Where the keep decision (step 3) or the served-at decision (step 5) fell
   to `created_at`/`id`, the record row carries `tie = true`: the migration may have kept the slug on
   the category production was *not* showing;
5. **records every change** in `category_upgrade_slug_renames` (category id, old slug, new slug,
   `reason` ∈ `grammar` | `duplicate` | `grammar_and_duplicate`, `tie`, `tie_category_id` — the
   other category of the tie, coordinator ruling Q1 of 2026-12-21 — `legacy_redirect`,
   `renamed_at`, `announced_at`) and raises one PostgreSQL `NOTICE` per row (best effort);
   `legacy_redirect` is true on the row of the category the storefront served at an old spelling
   outside the grammar — the row the resolve's legacy step reads (R-21);
6. drops `categories_parent_slug_unique` and creates `categories_slug_live_unique` on `slug where
   deleted_at is null`.

Steps 2–5 run in TypeScript inside `up()` (`this.execute` reads the live categories, computes the
plan, and writes it with parameterised updates and inserts; the NOTICEs come from one closing
`do $$ … $$` block that loops over the rows this run inserted — `where renamed_at = <this run's
timestamp>` — and raises one `NOTICE` each, so the TypeScript plan and the echo cannot disagree — the read-then-write shape of
`packages/modules/crm/src/migrations/20261208T130308_crm_quote_led_mode.ts`), because a second,
SQL-side slug builder is exactly what `check:diacritic-folds` exists to prevent (`unaccent` is not
installed and would not fold `ł` either). The migration imports `slugify` from
`@endora-commerce/contracts`, which no migration has done before; that is deliberate — a later change
to `slugify` cannot alter this migration's effect on a database it already ran on (re-runs find
nothing outside the grammar), and on a fresh database there is nothing to normalise.

The record is read back in three places: `GET …/categories/:id/url-keys` answers `upgradeRenames`
(with `reason` and `tie`), and the category panel shows "This URL key was changed by the upgrade
from `<old>`" with the reason and, on a tie, "the storefront's order between this category and
`<other>` was undefined; check which one should hold `<slug>`"; the resolve's legacy step (R-21); and
the upgrade note's queries. `down` restores the per-parent index and drops `category_url_keys`; it
keeps renamed slugs and keeps `category_upgrade_slug_renames` (the record outlives a rollback;
stated in the doc block). **After `down()` an old spelling no longer resolves**: the rolled-back
storefront serves stored slugs by exact match, and the stored slug is the new one — the doc block and
the upgrade note say so. **`up → down → up` works** (re-review N-B): the table and its indexes are
created `if not exists`, `categories_slug_live_unique` with `create unique index if not exists` and
the per-parent index dropped `if exists`; the second `up` finds every slug already in the grammar and
unique, so it plans nothing and inserts no row.

After the migration, catalog's boot announces each recorded category once (R-22), so search, the
menu cache, the sitemaps and spec 213 catch up with slugs SQL changed behind their backs.

**Constitution XIII exception, recorded** (review S7; plan.md § *Complexity Tracking*): the
migration writes `categories.slug` outside the Command Bus — a data migration cannot run Commands
(no actor, no composed container) — and `category-url-key-writer-ownership.test.ts` excepts the
migration file by path. The rename record is the audit substitute: one durable row per change, with
the reason.

**Where the rename log lives, alternatives rejected**: *migration output only* — lost with the
deploy log, and `migrate` output is not where an operator looks a week later; *rows in
`audit_log_entries` written by SQL* — a kernel table whose rows a Command writes (D-288 shapes,
actor columns), and a hand-written audit row is exactly the bypass Constitution XIII forbids;
*a boot hook replaying the renames as Commands* — a second, deferred write of a fact the migration
already knows, run on every boot until it marks itself done. A small catalog-owned table is durable,
queryable and shown where the operator works.

**Address changes, narrowed** (review S1): no Channel or Channel × language key exists after the
upgrade, so every effective key is the slug. Three kinds of row change: (a) a duplicate that was
unreachable at its address — no live address changes; (b) a slug outside the grammar — its
category's address changes, and the old spelling answers one 308 to the new one (R-21), so every
link keeps working; (c) a `tie` — the slug may have moved away from the category production showed;
the row is flagged, the panel says so, and the upgrade note's pre-upgrade query lists such groups so
an operator can set `sort_order` first and avoid it. SC-001 is stated over (a) and (b) and excludes
(c).

**Breaking change classification** — recorded in the upgrade note and the changesets; the change
**stays marked breaking** (ruling OQ-1; the owner prefers breaking changes now, while adoption is
low). Changesets are `minor` with a *Breaking* paragraph, because `major` is refused in `0.x` (D-225,
`specs/conventions/release-intent.md`):
- **Data**: duplicate live slugs are renamed and slugs outside the key grammar are normalised
  (only where they exist). *Breaking for those rows*; the old spelling of a normalised slug keeps
  answering a 308.
- **Behaviour**: a slug equal to another live category's slug under a different parent is now
  refused `409 CATEGORY_SLUG_TAKEN` (admin, port, file). *Breaking for integrations that relied on
  per-parent uniqueness* (Magento-style trees imported with name-derived slugs).
- **API**: additive on the wire — new response fields, new endpoints, a new port method, a new event.
  The required `urlKey` on `CategoryNode` and `productDetailSchema.categories[]` breaks code that
  builds those values by hand (the changeset's Breaking paragraph and the upgrade note).
- **Storefront**: the reference storefront changes; a custom storefront keeps working unchanged
  (Global keys still resolve) but must adopt the resolve endpoint and link on `urlKey` to serve
  narrower keys.

**Alternatives rejected**: *refuse the migration while duplicates exist* — blocks `migrate` on data
the operator may not know about; *keep per-parent uniqueness for Global keys and make Global keys
unique only on the storefront's first-match rule* — the defect itself; *rename by appending the id*
— unreadable addresses.

## R-9 — Events and cache invalidation

**Decision**:
- A key write emits **`category.url_keys.updated.v1` `{ categoryId }`** (new; schema in
  `packages/contracts/src/catalog.ts` beside the other category events). A write that changes the
  Global key emits `category.updated.v1` as well, because search documents carry the slug.
- Subscribers (each `ctx.subscribe`, so gated on the subscriber's presence):
  `catalog` → `catalogCategoryRevalidator.revalidate(['catalog:categories'])` (the storefront tree,
  the resolve answers and category content share that tag); `megamenu` → its existing
  `MegamenuInvalidator` drops every cached resolved menu (Redis) and posts its storefront tag — also
  on `category.updated.v1`, `category.created.v1` and `category.deleted.v1`, closing today's gap where
  a renamed category stayed in the cached menu; `seo` → `seoSitemapService.markAllStale()`.
- After the upgrade, catalog's boot announces `category.updated.v1` once per category the migration
  changed (R-22), which reaches every subscriber above and search.
- No address-move event: spec 213 observes moves through its category source, triggered by
  `category.url_keys.updated.v1` and `category.updated.v1` in the source's `changeEvents` (R-5, R-10).

**Rationale**: a Channel key change does not touch any product document, so re-indexing a subtree
for it (`category.updated.v1`'s search consumer) would be waste — the reason `category.content.updated.v1`
exists. Megamenu's Redis cache is shared by every API process, so dropping its keys is the whole
invalidation; the storefront side is the revalidation tag, the existing pattern.

**Alternatives rejected**: *reuse `category.updated.v1` for everything* — subtree re-index on every
key edit; *a `changedFields` array on `category.updated.v1`* — changes the payload of an event
consumers parse strictly (contract surface: domain events add fields under review; a new event is
cleaner).

## R-10 — The category address functions: the seam shared with spec 213

**Decision**: catalog exports (internally) three functions over the same key reads —
`categoryStorefrontPaths(em, categoryIds, channel)` (effective logical path per channel language of
each **reachable** category), `listCategoryStorefrontPaths(em, channel, cursor, limit)` (the same,
paged, for 213's sweep) and `classifyCategoryPaths(em, channel, items)` (which (language, path)
pairs are live: resolve steps 1–2, not step 3). The resolve answer's `paths`, `effectiveUrlKeys`
and spec 213's catalog `category` source (`compileAddresses`, `classifyPaths`, `addressesOf`,
`listAddresses`) are built on them; signatures and the adapter table in
`contracts/ports-and-events.md` §4. Whichever of 214 PR-1 and 213 PR-2 lands first creates
`packages/modules/catalog/src/backend/services/category-storefront-paths.ts`; the other imports it.

**Composition on the storefront** (`ports-and-events.md` §6): 213's middleware public map first,
where automatic rules are compiled out while the address is live per `classifyCategoryPaths`; then
214's resolve; then 213's lazy `notFoundOrRedirect` only on the resolve's 404. Every target on both
sides is an effective path, so no chain forms; two bounded two-hop cases (the recompile window and a
trailing slash on a non-effective current key) are documented.

**Rationale**: spec 213 T041 asks for exactly one place that computes category addresses so 214
changes it once; defining the signatures here makes both specs agree before either is built.
Classifying every current key as live (not only the effective one) is what keeps an automatic rule
from firing on an address 214 serves or redirects itself.

## R-11 — Admin: a section in the category panel, saved with it

**Decision**: the category side panel of `CategoriesTree.tsx` keeps the slug field, relabelled
**URL key**, and gains a collapsed section **Different address per sales channel or language** — a disclosure
button (`aria-expanded`) over admin-kit's `EditorSection` and `Table`, each cell an admin-kit
`ScopedField` (the product editor's "Use value from *parent scope*" control, feature 174) around an
`Input`; no new primitive. Rows: each sales channel (Channel key cell), then each of its languages
(Channel × language key cell); an inherited cell shows the inherited key read-only; each row shows the effective path with
the language prefix and the source badge. Orphan rows (language no longer offered) show "No longer
applies" with a remove action. Data: `GET /api/v1/admin/catalog/categories/:id/url-keys`; save:
the panel's existing `PATCH /api/v1/admin/catalog/categories/:id` (and `POST` on create) gains an
optional `channelUrlKeys` list — so one save is one Command, `category.update` (or
`category.create`), whose before/after carry the keys. A `409` maps its `conflicts[]` to cells.

No new permission (`catalog:read` reads, `catalog:write` writes), no new route in the shell, no
palette action: the panel is reached from the category tree, which already has its palette entry
(Principle XVI is met by the existing screen). Strings in `packages/modules/catalog/i18n/{en,pl}.json`.

**Rationale**: the category panel is where the slug lives today; a separate screen would split one
record's address across two saves (the "zone-panel editors save once" convention). The product
editor's scope switcher is a whole-editor concept categories do not have.

**Alternatives rejected**: *a scope switcher for categories* — a large UI change for one field;
*a separate `PUT …/url-keys` from the panel* — two saves, two audit entries for one operator action.
`PUT` is not added for API clients either: `PATCH` with `channelUrlKeys` covers it (YAGNI).

## R-12 — Categories file and the command port

**Decision**:
- Columns `urlKey@<channel code>` and `urlKey@<channel code>/<language>`, the products grammar
  (`products-csv-grammar.ts` patterns for channel code and language; unknown channel or language ⇒
  file error naming the header). Cells: a key ⇒ set; `INHERIT` ⇒ remove the own key; empty ⇒ no
  change; `NULL` ⇒ row error (a key is never null). Export writes one column per channel and per
  channel language, own keys only.
- Identity (ruling OQ-3): a row with an `id` cell naming a live category is matched by id, and its `slug`
  cell sets the Global key; otherwise by `slug`, as today. A bare `urlKey` header is an alias of
  `slug`; both in one file ⇒ the whole file is refused. The export writes `id` — it already does
  (`exportHeader` begins with `id`, `categories.adapter.ts:26`), but no test holds it (the adapter has
  no test file), so a round-trip test is added (tasks T045).
- Shadow warnings (ruling OQ-4a, R-19): a written key whose address is the source of an existing
  URL redirects rule is reported as a `warnings` entry of the report, per row; the file never stops
  for it.
- Conflicts: a taken scoped key is skipped and reported per row (`CATEGORY_URL_KEY_TAKEN`, key,
  scope, holder id and name) — the row and the file still apply (integration mode). A taken Global
  key on a **create** is a row error (a category cannot exist without one) and, as today, a row error
  stops the whole file; on a rename it is skipped and reported.
- `CategoryImportRow` gains optional `id` and `urlKeys`; `catalogBulkImportPort.importCategories`
  passes them to the writer in integration mode inside the file's one Command.
- `catalogCategoryCommandPort.setUrlKeys(id, writes, options)` — new method, one Command
  `category.url_keys.set` per call, integration mode, answering `{ outcomes: CategoryUrlKeyWriteOutcome[] }`
  (`{ written: true }` or `{ written: false, issue }`, the product outcome shape). `create`/`update`
  keep their signatures; a slug in their input goes through the writer in interactive mode
  (unchanged error for a taken slug).

**Rationale**: the issue asks for the product grammar and conflict reporting; matching by `id` is the
only way a file can rename a Global key. The import stays one Command, as today.

**Alternatives rejected**: *per-row Commands (the products file)* — changes the categories file's
all-or-nothing contract for unrelated columns; *integration mode taking over keys* — refused by the
issue and the product rule.

## R-13 — Off-state (Principle XVII)

**Decision / statement**: `catalog` is non-deactivatable, so keys and current-key resolution are
always present. The interplay with switchable modules:

| Module off | Effect |
| --- | --- |
| `url_redirects` | Its subscription to `category.url_keys.updated.v1` / `category.updated.v1` is gated with it; no rule is made, and on re-enable 213 re-baselines without replaying (213 R-7, R-8). A former key answers 404 unless it is still a current key (FR-009). |
| `seo` | No effect on category keys or redirects (unlike product former keys). The backend sitemap is absent as today. |
| `url_redirects` (shadow warning, R-19) | The port is not resolved; no key save warns or asks for confirmation. |
| `megamenu` | Its subscription is gated; no menu cache. |
| `import_export` | No categories file; the port write still works. |
| `cms` | Page-builder category blocks are absent; nothing else changes. |
| `search` | `filter[category]` falls back to the catalog query, still by Global key. |

Off-state tests: url_redirects off + key change ⇒ no rule, former Global key still 308 when it is
still current, a fully replaced key ⇒ 404; seo off ⇒ category 307/308 unchanged; megamenu off ⇒ the
key write succeeds and nothing posts a menu revalidation.

## R-14 — Performance

**Decision**: resolution step 1–2 is two indexed reads (`category_url_keys (sales_channel_id, key)`
and `categories (slug) where deleted_at is null`), plus the holder's own rows for the channel
(≤ 1 + languages) and its ancestor chain for reachability (bounded by the tree depth the reads already
cap); step 3 reuses the step-1 rows. The tree read adds one query per request:
`select category_id, language_code, key from category_url_keys where sales_channel_id = ?`
(≤ categories × (languages + 1) rows, typically far fewer), joined in memory. The storefront caches
the tree and resolve answers per channel and language under `catalog:categories` (300 s, flushed on
write); the resolve URL carries `?channel=&language=` (R-4) so each (C, L) is its own Data Cache entry —
`apiGet` keys by URL, and a key valid on two channels or in two languages answers differently in each.
A key outside the grammar costs one more indexed read (`category_upgrade_slug_renames (old_slug)
where legacy_redirect`), only on that path. Budget: SC-003; a perf test in `backend/test/perf/catalog/category-url-key-resolve.bench.ts`.

**Alternatives rejected**: *a Redis map of all category keys per channel* — the database answer is
already a few index lookups; another cache to invalidate is not justified at category volumes.

## R-15 — Tenancy (XI) and channel scoping (XII)

`category_url_keys` is `@GlobalEntity()`, like `categories` and `product_url_keys`: an address belongs
to a sales channel, not an organisation. The resolve endpoint
reads the channel from the request scope (the kernel's resolver) and fails closed — a request whose
channel does not resolve is answered `400 UNKNOWN_SALES_CHANNEL` by the platform before the route
runs. No bridge table is read (R-3, ruling OQ-2); `sales_channel_categories` keeps its
meaning for the backend sitemap. Audit state may carry key values: categories are platform-global
(`specs/conventions/audit-state.md`).

## R-16 — Contract surface

- `CatalogCategoryReadPort.effectiveUrlKeys(categoryIds, channelId)` — a new method on an existing
  container (`catalogCategoryReadPort`; interfaces are additive-only, the addition is compatible).
  Applies no reachability beyond "live" (the product port's I8 note), documented.
- `CatalogCategoryCommandPort.setUrlKeys(…)` — a new method, additive.
- `CategoryImportRow` — new optional fields (write direction: compatible).
- `CatalogCategoryRecord.slug` — unchanged meaning (Global key); doc comment updated.
- HTTP: `CategoryNode` and `productDetail.categories[]` gain the required `urlKey`; new
  `categoryKeyResolutionSchema`, `categoryPagePathsSchema`, admin `categoryUrlKeysResponseSchema` and
  `channelUrlKeys` on the create/update request (optional). New error codes `CATEGORY_URL_KEY_TAKEN`
  and `CATEGORY_NOT_FOUND` in `packages/contracts/src/errors.ts` (neither exists; `CATEGORY_SLUG_TAKEN`
  does, `errors.ts:178`), declared in the catalog manifest's error list beside `CATEGORY_SLUG_TAKEN`
  with English and Polish sentences.
- Events: `category.url_keys.updated.v1` (new, internal; not pushed into `webhookEventRegistry`).

- Ruling OQ-4a additions: error code `CATEGORY_URL_KEY_SHADOWS_REDIRECT` (409); optional
  `confirmRedirectShadows` on the create/update request (write: compatible); optional `warnings` on a
  `setUrlKeys` outcome (read: an added optional field); a new member `url_key_shadows_redirect` in
  `BulkImportReport.warnings`' inline `kind` union — not an exported closed-set alias, so D-302's
  marker rule does not apply, but the admin import report gains a label for it in the same PR and the
  changeset names it; `upgradeRenames` on the admin url-keys read. A new method
  `rulesAtSources` on spec 213's `urlRedirectRuleReadPort` (a 213 contract change, issue #2682, listed in
  `contracts/ports-and-events.md` §7 item 9) and catalog's `degrades-without` edge on it.

No `@deprecated` is needed: nothing is removed or narrowed.

## R-17 — Compatibility with the neighbours

- **Spec 213**: R-5, R-10; the category business key in 213's CSV (`category slug path`) keeps
  working and, since Global keys become unique, a bare Global key is enough (suggested to 213).
- **#2673 / spec 216 (SEO metadata bulk)**: the `@<channel>/<language>` grammar of R-12 is the one
  216 extends for meta titles and descriptions in the same file; nothing here claims a `meta*` column.
- **#2668 / spec 218 (landing pages)**: `/c/<key>/…` stays unclaimed; landing pages register their own
  address source; 213 observes their moves (213 R-8, R-19).
- **#2667 (sitemap index)**: the backend sitemap emits one URL per channel language on the effective
  key; an index or `xhtml:link` alternates build on that without touching keys.

## R-18 — Settings

None. The model has no tunable (no caps, no reservation period). Principle IV.

## R-19 — Warn when a new key lands on a URL redirects rule's source (ruling OQ-4a)

**Decision**: no reservation; a **warning** when a key write makes a category live at an address
that is the source of an existing `url_redirects` rule on that channel.

- **What is checked**: the addresses that *become live* through the write — for every (C, L), the
  paths `classifyCategoryPaths` reports live after the write and not before (a new key at its
  scope, a Global key change on every channel where it applies). Rules matched: exact-source rules
  on channel C or on all channels, with language L or no language, enabled, **not** targeting this
  same category (an automatic rule pointing back at the category — `a → b → a` — is the expected
  dormant case, 213 R-8). Prefix and pattern rules are not reported (a category address is never
  meant as their target, and listing every covering pattern is noise).
- **Effect named in the warning**, from the rule's `applies`: an "only when not found" rule stops
  applying while the category lives there (the live page shadows it — 213's
  `LAZY_RULE_OVER_LIVE_PAGE` reasoning); an "always" rule keeps redirecting, so the category is not
  reachable at that address.
- **Admin (interactive)**: the save is refused `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` with
  `details.shadows[] = { channelId, languageCode, key, path, ruleId, applies }`; the panel shows the
  list in a confirmation dialog, and the same request sent again with `confirmRedirectShadows:
  [<keys>]` saves — the product `confirmTakeover` shape. The confirmed list is recorded in the audit
  entry's `after.confirmedRedirectShadows`.
- **File and command port (integration)**: the key is written; the row gets
  `warnings[{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }]`; `setUrlKeys`
  outcomes gain optional `warnings[{ kind: 'shadows_redirect', ruleId, applies }]`. Never a refusal.
- **How catalog asks, without depending on `url_redirects`**: a read method on spec 213's existing
  `urlRedirectRuleReadPort` (container owned by `url_redirects`, declared in
  `packages/contracts/src/url-redirects.ts`):

  ```ts
  /** Exact-source rules in force at these (language, logical path) pairs on the channel — for an
   *  owner warning about shadowing (spec 214). Rules targeting `exceptTarget` are left out. Answers
   *  ids and `applies` only: no target, no name (a caller may not see every target). */
  rulesAtSources(salesChannelId: string,
                 items: readonly { languageCode: string; logicalPath: string }[],
                 exceptTarget?: { entityType: string; entityId: string }):
    Promise<Array<Array<{ ruleId: string; applies: 'always' | 'if_not_found' }>>>;
  ```

  `catalog` declares `nonBindingDependencies: [{ moduleId: 'url_redirects', name:
  'urlRedirectRuleReadPort', kind: 'degrades-without', whenAbsent: 'Category URL key saves no
  longer warn about redirect rules at the same address; nothing else changes.' }]` and resolves the
  port **per use, only after** `effectiveState.isPresent('url_redirects')` — never in a `catch`
  (`check:port-catches`). Absent ⇒ no call, no warning, the save proceeds (Constitution XVII: off
  behaves as never installed). The check is a **pre-flight read before the Command** (a port call is
  its own unit of work, composition item 2a.7): a rule created between the check and the commit is
  not reported — acceptable for a warning. One call per channel per write (the file batches per
  channel).
- **Constitution I**: catalog names only the published contract type and the container name; no
  import of `url_redirects` internals; `url_redirects` gains no dependency on `catalog`.

**Alternatives rejected**:
- *Hard reservation of rule sources*: refused by the ruling.
- *`urlRedirectMapPort.redirectSources`* (213's sitemap method): answers "would be redirected" over
  the compiled map, where "only when not found" rules over a live page are already compiled out and
  pattern rules count — the wrong question, and booleans cannot say which rule or its effect.
- *A catalog-side registry that `url_redirects` contributes a checker to*: the same decoupling with
  an extra seam; a `degrades-without` read port is the established shape (`admin_notifications` in
  catalog's manifest).
- *Check inside the Command's transaction*: crosses a deactivatable module's port inside a
  non-deactivatable owner's write; a broken `url_redirects` must never fail a category save.

## R-20 — Release gate: 214 never ships before spec 213's automatic redirects (ruling OQ-4b)

**Decision**: 214's implementation PRs (PR-1 – PR-5) target an integration branch
`integration/214-category-url-keys`; it reaches `master` as one merge request, **only after** spec
213's integration merge request (`integration/213-url-redirects`, which carries 213 PR-7's automatic
redirects) is on `master`. Two checks enforce it (tasks T061, T062):
1. a unit test on the 214 integration branch, `backend/test/unit/catalog/category-url-keys-release-gate.test.ts`,
   that fails unless the composed manifests contain `url_redirects` and catalog's `category` address
   source declares `tracksMoves: true` with `category.url_keys.updated.v1` in `changeEvents`, and
   `urlRedirectRuleReadPort` declares `rulesAtSources` (issue #2682) — i.e. unless 213's automatic redirects and the
   214 hand-off (contracts/ports-and-events.md §7) are in the tree being merged;
2. the integration MR's checklist item: `git merge-base --is-ancestor <213 integration merge commit>
   origin/master` holds, and no release PR is open that holds 214's changesets without 213's (213's
   ship in the same or an earlier release).

**Rationale**: without 213, 214 lets operators change category addresses freely with no redirect
from the old one — a regression in expectation, if not in behaviour (OQ-4 accepted that only with
213 present). The test makes the gate mechanical; the checklist item covers the release-PR timing
the test cannot see.

**Alternatives rejected**: *a runtime feature flag hiding Channel keys until `url_redirects` is
present* — couples a non-deactivatable module's behaviour to a switchable one's presence, against
XVII; *merging 214's PRs to `master` one by one behind docs saying "do not use yet"* — the release
PR would carry them regardless.

## R-21 — Legacy spellings: the one category redirect catalog owns (review B1; ruling OQ-5)

**Ruling OQ-5** — Ruling dated 2026-12-17, made on the owner's behalf; owner informed, no override: the legacy 308 is **allowed**, with six conditions, each
implemented below and held by a test.

**Decision**: the old spelling of a slug the upgrade normalised (R-8 step 2) keeps answering a
**308**, on every channel and in every language — the slug was channel- and language-agnostic, so it
was served everywhere. The data is the rename record itself: rows with `legacy_redirect = true` (one
per old spelling, held by a partial unique index on `old_slug`), read by the resolve's step 5 (R-4).
It is **the one category redirect catalog owns**; every other former category address goes through
URL redirects (ruling OQ-4).

1. **Target = the effective key, computed per request** (condition 1). The row stores the category
   id, never a path: the answer is the category's effective address at the request's (C, L), built
   with `categoryPath` exactly as a current-key 308 is. A key changed after the upgrade (Global,
   Channel or Channel × language) therefore moves the target with it — the old spelling answers one
   hop to the **new** effective key, never a chain through the upgrade's spelling. Test: T025.
2. **Exact match on the stored string** (condition 2). `old_slug = :key`, byte for byte as stored
   (case, `_`, `.`); the lookup adds no case folding of its own. **What runs first**: spec 213's
   middleware, on every document request, *before* the page — its normalisation (213 R-5: percent
   re-encoding, trailing slash, and lower-casing unless the channel's `url_redirects.case_sensitive`
   is on) is used **only to match rules**; a request no rule answers reaches the category page with
   the segment as the visitor sent it, and only then does 214's resolve run. So:
   - `/c/Akcesoria` (recorded legacy spelling) — 213: its automatic rule from the old path is stored
     normalised as `/c/akcesoria` under the case-insensitive default, which is a live address (the
     category that kept `akcesoria`), so it is compiled out and does not answer; the request reaches
     the resolve, whose exact legacy lookup answers 308 to the right category. With
     `case_sensitive` on, the automatic rule is `/c/Akcesoria` and answers first — to the same
     category (an entity target resolves to its effective address). Either way, one hop, same place.
   - `/c/akcesoria_ogrod` (legacy, lower case) — 213's automatic rule (not live, so active) answers
     first when `url_redirects` is on; the resolve's legacy step answers when it is off. Same target.
   - `/c/AKCESORIA_OGROD` (a case variant of a legacy spelling) — **not** answered by catalog: the
     lookup is exact, and the N1 fold that follows only reaches *current* keys (`akcesoria_ogrod` is
     not in the grammar ⇒ 404). With `url_redirects` on and its case-insensitive default, 213's
     automatic rule matches it upstream. This is deliberate: catalog adds no folding beyond 213's.
   - **N1 is unchanged and separate**: after a legacy miss, a key that is a *current* key up to case
     (`/c/Drills`) answers one 308 to the canonical spelling. That fold applies to current keys only,
     never to the legacy lookup, and it is what keeps one address per page whether or not 213 is
     installed.
3. **Editor: a read-only list** (condition 3). The category panel shows the category's rows with
   `legacy_redirect = true` in a read-only list **"Former spellings (upgrade)"** (`pl`: **"Dawne
   zapisy adresu (aktualizacja)"**) — old spelling, the address it now leads to on each channel, when
   the upgrade made it. No create, no edit.

   **Addition beyond the ruling, pending the migration session's confirmation** (delta review F1):
   the ruling granted the read-only list only. The design also offers a *Disable* action, because it
   is cheap. If the migration session drops it, `contracts/admin-api.md` §3a, T071, T072 and the
   T040/T041 action go, and nothing else changes. As designed: one Command,
   **`category.former_spelling.disable`** — named for what it does: it switches a row off and never
   deletes it, so the audit after-state is the record with the flag cleared, not an absent record
   (`specs/conventions/audit-state.md`). It runs over catalog's own row, behind the existing
   `catalog:write`, through `POST …/categories/:id/former-spellings/:renameId/disable` and one button
   with a confirmation. The row must survive because it is the XIII audit substitute of the migration
   (plan.md § *Complexity Tracking*). The Command sets `legacy_redirect = false` and
   `legacy_redirect_disabled_at`. The audit entry records `before`/`after` (`{ renameId, oldSlug,
   legacyRedirect }`). **Undo keeps its pre-state in the Command's own revert record**, not read back
   from the audit entry (audit-state.md). Undo sets the flag back and clears the timestamp; that is
   safe because the partial unique index has no other holder for that spelling, and an old spelling
   can never be a key. Both the Command and its undo emit `category.url_keys.updated.v1`, so the
   storefront drops its cached answer for that spelling, whether a 308 or a 404. Once disabled, the
   old spelling answers 404 (or a 213 rule, if one exists). The rename notice (R-8) still shows.
4. **Never emitted** (condition 4). An old spelling is never a sitemap URL, an hreflang alternate, a
   canonical or an `x-default`: every emitter builds from effective keys (R-6), and the 308 response
   carries no document. A test asserts it across the storefront sitemap, the backend sitemap, the
   category page head and the megamenu (T070).
5. **Independent of `url_redirects` and `seo`** (condition 5), like the current-key redirects of
   R-4 steps 2–3 and like products' current keys: it lives in catalog's resolve and reads catalog's
   table. Off-state tests in T035; the module page says so and names it as the one category
   redirect catalog owns (T056).
6. **The tie case is tested** (condition 6): T007 case (q) asserts the deterministic winner of a
   tie-flagged pair — the earlier `created_at`, then the lower `id` — and that the result is
   identical on a second copy of the same data.

**Why catalog, not url_redirects**:
- FR-026 is "the upgrade changes no address the storefront served" — it must hold with
  `url_redirects` absent or off; an upgrade that silently depends on an optional module breaks it
  on exactly the instances that do not run that module.
- Writing rules into `url_redirects`' table from catalog's migration is a write into another
  module's data (Constitution I, and `check:module-boundary` R2); doing it through 213's command
  port needs a composed container a migration does not have.
- When `url_redirects` **is** present, 213's observation also sees the move and creates an
  automatic `if_not_found` rule from the old path (review N4); point 2 above shows the two never
  disagree on the target.

**Why this does not contradict ruling OQ-4** ("former keys through URL redirects, no reservation";
R-5): OQ-4 is about keys an **operator** changes after 214. Legacy spellings are created once, by
the upgrade, for addresses the upgrade takes away; they lie **outside** the key grammar, so no
current or future key can ever equal one — they reserve nothing, need no takeover flow and cannot
collide with a key or with 213's precedence for current keys. The table has no growth path (rows are
only ever switched off).

**Alternatives rejected**:
- *Keep serving non-grammar slugs as they are* (relax the grammar for legacy keys): the resolve would
  have to match arbitrary, case-sensitive strings (`.html`, `_`, upper case), case variants would
  stay distinct addresses, the admin could not edit them under the schema it has, and every
  key-grammar rule would gain an exception.
- *Refuse the migration while such slugs exist*: blocks `migrate` on data the operator may not
  know about (the same reason R-8 rejects it for duplicates).
- *Rules in url_redirects created by the migration*: above.
- *Answer old spellings by case-folding only*: misses `_` and `.html`, and sends `Akcesoria` to the
  wrong category when `akcesoria` also existed.
- *Store the target path at upgrade time*: a later key change would make the legacy 308 point at a
  former key, a two-hop chain (condition 1).
- *Delete the row on removal*: erases the migration's only audit record (XIII substitute).

## R-22 — Announcing the upgrade's changes once, as a chunked queue job (review S2, re-review N-C)

**Decision**: the migration emits no event, so search documents keep the old `categorySlugs`, the
megamenu Redis cache keeps old links, the sitemaps stay fresh-looking, and spec 213 waits for its
sweep. An instance whose slugs came from files may have most of its categories renamed, so the
announcement is **bounded work on a queue**, not a boot step (Constitution X; the pattern of
`packages/modules/quote_requests/src/backend/workers/rfq-expiry-sweep-worker.ts` — a queue factory,
a consumer built only when the process runs workers, the queue closed on shutdown):

- **Boot only enqueues.** catalog's `ctx.onBoot` runs one `select exists(… where announced_at is
  null)`. When true, it adds one job to the `catalog-category-upgrade-announce` queue with the fixed
  `jobId` `catalog-category-upgrade-announce`, so the `start` and `worker` processes booting together
  enqueue it once. Boot never waits for it. No rows ⇒ one select, nothing enqueued.
- **A failed job never blocks a later one** (delta review F2). BullMQ ignores an `add` whose id
  exists in **any** state, so the job is added with `attempts: 5` and an exponential `backoff` of
  30 s, plus `removeOnComplete: true` and `removeOnFail: true`. It retries in place first; once the
  last attempt fails it is removed, so the next boot's `add` (still seeing unannounced rows) enqueues
  a fresh one. It departs from the cited precedent's retention on purpose: this job is a one-off with
  a fixed id, and a retained failure is exactly what would block it. A failure is logged at `error`
  with the count of rows still unannounced.
- **At-least-once, in chunks of 200** (delta review F3). Lost events would not self-heal for search:
  nothing re-indexes it automatically. Each chunk is therefore a **claim, emit, confirm** cycle:
  1. In one transaction, claim up to 200 rows `where announced_at is null and (announcing_at is null
     or announcing_at < now() - interval '10 minutes') order by renamed_at, id for update skip
     locked`, set `announcing_at = now()`, and commit.
  2. Emit the chunk's events.
  3. Set `announced_at = now()` on exactly those rows.

  A crash between 1 and 3 leaves rows with `announcing_at` set and `announced_at` null. After the
  10-minute claim lease they are claimed again — by the retry, or by the job the next boot enqueues
  — and re-emitted. Every consumer is idempotent, and a repeat costs at most one chunk's subtree
  re-indexes. `skip locked` and the lease keep two live consumers from claiming the same row at once.
  The cost is one extra column and one extra `update` per chunk. The job loops until a claim comes
  back empty.
- **No subtree is re-indexed twice.** A category with a renamed **ancestor** (any row of the table)
  gets `category.url_keys.updated.v1` instead of `category.updated.v1`: the ancestor's
  `category.updated.v1` already makes search re-index the whole subtree, while the lighter event
  still reaches catalog's revalidation, megamenu, seo and spec 213 (both are in its `changeEvents`).
  Only the topmost renamed categories cause re-indexing.
- **Revalidation once per chunk.** The chunk's emits run inside `catalogCategoryRevalidator.batch()`
  — a small catalog-internal scope that collects the `catalog:categories` revalidations its own
  subscribers request and posts the tag once when the scope ends. Megamenu's drop and seo's
  `markAllStale` stay per event: each is idempotent and cheap (Redis deletes, one update), and the
  job's concurrency of 1 bounds the rate; noted in plan.md § *Risks*.
- **Full envelopes.** Each event is `{ eventId: randomUUID(), occurredAt: <ISO now>, categoryId }`,
  parsed against `categoryUpdatedEventSchema` / `categoryUrlKeysUpdatedEventSchema` before it is
  emitted — the shapes Commands publish (consumers parse strictly, issue #2428).

What self-heals without this job, for the record: spec 213's 15-minute sweep (only while
`url_redirects` is present), the megamenu cache TTL, the `catalog:categories` TTL and the sitemaps'
regeneration. **Search does not** — hence at-least-once.

Each consumer subscription is `ctx.subscribe`, so a module that is off misses the announcement; the
upgrade note tells an operator whose `search` was off during the upgrade to run
`pnpm --filter backend run search:reindex` after switching it on (search does not reindex on
activation by itself — confirm while implementing, and drop the sentence if it does).

catalog is non-deactivatable, so its enqueueing boot hook is outside `check:entry-presence`'s
population; it is a separate `onBoot` from any contribution hook (the mixed-boot-hook rule).

**Alternatives rejected**: *emit from `onBoot` in one transaction* (the previous revision) —
unbounded, blocks boot, and fires every consumer synchronously for every renamed category;
*an explicit upgrade-note step only* — operators skip notes, and the stale menu is visible to every
visitor; *emitting from the migration* — no bus in a migration; *a full search reindex* — far more
work than the subtrees involved, on every instance.

## Implementation notes — PR-1

Decisions taken while implementing PR-1 (Phases 1–3 of `tasks.md`) that the documents above do not
make, or make differently. Each is local to PR-1 unless it says otherwise.

- **N-1 — contract fields that wait for their producers.** `CategoryNode`/`categoryNodeSchema`
  `urlKey` and `path` and `productDetailSchema.categories[]` `urlKey`/`path` move to PR-2, which
  produces them (a required field with no producer would fail every tree read). `CategoryImportRow`
  `id?`/`urlKeys?` and the widened `BulkImportReport.fieldErrors` doc comment move to PR-4, with the
  import writer; `url_key_shadows_redirect` is already in `BulkImportReport.warnings`. Until PR-4 the
  bulk import still assigns a created category's slug itself, so the writer-ownership test
  (T016) lists `catalog-bulk-import.service.ts` as the one exception, to be removed by PR-4.
- **N-2 — the migration runs all SQL through `this.execute`**, including the read of the tree; a
  category whose parent is missing or soft-deleted counts as an unreachable root for the de-dup
  order. Case (n)'s "200-character slug is cut to 160" cannot be seeded: `categories.slug` is
  `varchar(160)`, so the test covers the 160-character cut only.
- **N-3 — conflict entries name the requester's scope** (`channelId`, `languageCode` of the write
  that collided, `null`s for a Global key), and `heldByCategoryName` is picked with
  `pickOperatorText` in the admin's response language; admin-kit's `pickCategoryDisplayName` is not
  importable from a backend module. The response language is the administrator's stored preferred
  language (`request.responseLanguage()`), as for every admin error, not `Accept-Language`; the
  contract test sets the preference.
- **N-4 — `SCOPE_INVALID` gains the token `category`** (`details.code: 'category'`) so its sentence
  names a category key, not a product's; the manifest declares the token.
- **N-5 — `CATEGORY_URL_KEY_SHADOWS_REDIRECT` is not declared in PR-1.** Spec 213's
  `urlRedirectRuleReadPort.rulesAtSources` does not exist yet, so nothing can raise the code, and
  `check:error-translations` (P7) refuses a declared code nothing names, with a ledger that may only
  shrink. PR-1 therefore ships only the shape — `categoryUrlKeyShadowsRedirectDetailsSchema`, the
  `shadows_redirect` write-outcome warning and the `url_key_shadows_redirect` import warning — and
  `confirmRedirectShadows`, accepted and validated with no effect yet. The `ERROR_CODES` member,
  the manifest declaration, the en/pl sentences and the minted-ledger entry move to the change that
  raises it (T064/T067, PR-5); PR-3's dialog matches the code string, which also names it.
- **N-6 — refusal statuses.** The writer's "unknown category" refusal is `404 NOT_FOUND`, the code
  every category route already answers, not `CATEGORY_NOT_FOUND`; `CATEGORY_NOT_FOUND` is what the
  former-spelling disable answers for an unknown category (its row errors stay `404 NOT_FOUND`). A
  key that fails the grammar or the size limit on the admin routes is refused by the route schema
  with `400 VALIDATION_FAILED` — the status every catalog admin route gives a schema failure —
  rather than admin-api §3's `422`; the writer's own refusals (`SCOPE_INVALID`) stay `422`.
- **N-7 — the second event.** A Command has one `event`; when a key write also changes the Global
  key, `category.update` emits `category.updated.v1` as its event and `category.url_keys.updated.v1`
  through the EventBus inside `run`, so both are buffered to commit. `CategoryAdminService` now
  receives the bus from `index.ts` for this. `changedFields` is added to the audit state only when
  the request carried key fields. `category.delete` releases every key and emits no
  `category.url_keys.updated.v1` — `category.deleted.v1` already tells every consumer.
- **N-8 — `T020`'s tests** live in `backend/test/contract/catalog/category-url-keys-ports.test.ts`
  (both ports against a real database) rather than in a
  `catalog-category-command-port.test.ts`, which does not exist; the port's input is validated by a
  zod schema before the Command runs.
- **N-9 — former-spelling disable.** The undo Command
  (`category.former_spelling.disable.undo`) is built from the revert record the disable kept, as
  `applyUndo` expects; there is no undo route in PR-1 (see N-17 for where the record is kept). The "the old spelling answers its 308 again
  after undo" assertion needs PR-2's resolve and moves to T040/T041.
- **N-10 — revalidation batching** is a catalog-internal AsyncLocalStorage scope
  (`services/category-revalidation-batch.ts`): every category subscriber calls
  `revalidateCategories`, and inside an announcement chunk the tag is posted once per chunk. The
  platform's `StorefrontRevalidator` has no `batch()`; adding one is a platform change PR-1 does not
  need.
- **N-11 — the announcement** parses its payload with `categoryUrlKeysUpdatedEventSchema`; there
  is no `categoryUpdatedEventSchema` to parse `category.updated.v1` with, so that payload is typed
  only. The boot hook enqueues fire-and-forget (a Redis outage logs and never blocks boot) and
  creates the queue lazily; the consumer runs in `enterSystemScope`. "A failed job is removed and
  the next boot enqueues it again" is covered at the announcer and the job-options level, not
  against a live Redis. Whether `search` reindexes on activation by itself (R-22's last paragraph)
  was **not** confirmed in PR-1; it is left to the upgrade note (T058).
- **N-12 — the Polish copies of the two docs pages land with PR-1, not PR-6.**
  `check:docs-translations` refuses an English page whose Polish copy is stale or whose heading
  outline differs, so T022's English fragment cannot merge alone. The Polish pages under
  `docs/i18n/pl/` carry the same sections and are re-pinned; T057 keeps the pages PR-2 to PR-5 touch.
- **N-13 — `catalog-bulk-update.service.ts` gains `rethrowIfModuleDisabled`** in the catch of
  `governedScopedReactivations`. `check:port-catches` follows aliases by spelling, module-wide:
  the migration's planner, fed by `this.execute` (an alias spelling elsewhere in catalog), made the
  property spellings `id` and `productId` aliases, and the existing catch around the
  `salesChannelMembership` calls was then reported. The rethrow is what the check asks for and is
  correct in its own right (a switched-off owner is the run's answer, not a per-product failure);
  renaming the migration's locals did not break the chain.
- **N-14 — the announce consumer opens its system scope at the `new Worker` callback itself**
  (`enterSystemScope` in the worker file), not through an injected `scope`, which is the site
  `check:entry-scope` judges.
- **N-15 — the category key writer locks the category first** (review of PR #2719, item 1).
  `lockAndCheck` and the delete's `releaseAll` take `select … for no key update` on the category row
  (under the same 5 s `lock_timeout`) **before** they read the category or its key rows, then lock
  the key texts. Two writes of one category's keys serialise there, so the second plans from what
  the first committed: no false `409 CATEGORY_URL_KEY_TAKEN` with empty `conflicts`, no inherit
  silently losing a concurrent change. A row lock rather than an advisory key per id: the
  soft-delete updates the row, so it serialises with a key write without a second lock space, and
  `no key update` leaves a product insert referencing the category (`key share`) unblocked. The lock
  order is always category, then keys. Covered by two deterministic overlap tests in
  `category-url-key-concurrency.test.ts`.
- **N-16 — a chunk still leased after a quick restart is announced by a follow-up job** (review of
  PR #2719, item 2). When a job's claims come back empty while rows are left unannounced (a run that
  died, restarted within the 10-minute lease), it enqueues one follow-up job delayed to the earliest
  lease's end plus 5 s, under the id `catalog-category-upgrade-announce-lease-<end in epoch ms>`.
  The id differs from the running job's (BullMQ ignores an `add` under an existing id, and `:` is
  refused in custom ids) and is the same for every process that sees the same lease, so they enqueue
  one. **Re-enqueue, not throw:** a leased chunk is not a failure — throwing would log an error and
  spend attempts on a healthy state, and the retries' exponential backoff (30 s × 2ⁿ, ~7.5 min over
  5 attempts) would have to be stretched past the lease, which also delays the retry of a real
  failure. A follow-up that cannot be enqueued is logged; the next boot enqueues the job again.
  `CategoryUpgradeAnnouncer.pendingLease` reads the lease end from the database's clock, which set
  the claims.
- **N-17 — the former-spelling disable keeps its revert record in the record row** (review of PR
  #2719, item 3). The route answered 204 and dropped the Command's `RevertRecord`, so no later undo
  could use it. `category_upgrade_slug_renames.legacy_redirect_revert` (jsonb, nullable) now holds
  it, written in the disable's transaction; `category.former_spelling.disable.undo` takes the row id,
  reads the record from there, restores through `applyUndo` and spends it (`null`), and answers
  `404 NOT_FOUND` for a row with nothing to undo. **Persisted, not returned:** audit-state §4 puts a
  reversible Command's pre-state in its own operation row, and this row is exactly that operation's
  subject — one disable per row at a time, since a disabled row cannot be disabled again — so a
  separate operation table would hold one row per record row with nothing else in it. Returning the
  record instead would make PR-3's panel the keeper of the pre-state across a reload, and would
  change §3a's `204`. The column is added to the migration's `create table` and, for a table an
  earlier run created, by `add column if not exists`.
- **N-18 — the migration locks `categories` before its data step** (review of PR #2719, item 4):
  `lock table "categories" in share row exclusive mode`, through `this.execute`, right before the
  read of the tree and held to the end of the migration's transaction. An old instance's write during
  a rolling deploy waits for the swap instead of failing `create unique index` or leaving an
  unrecorded slug outside the grammar; reads go on. Test (w) asserts the order and the held lock.
- **N-19 — a category write posts `catalog:categories` once** (review of PR #2719, nit). A Global
  key change announces `category.updated.v1` and `category.url_keys.updated.v1`, and catalog's
  subscriber of each posted the tag. `CategoryAdminService` (both its constructions, the port's and
  the routes') now runs every Command inside `withDeferredCategoryRevalidation`, N-10's scope in a
  form that posts after the write without awaiting the post, so the answer never waits on, or fails
  with, the storefront; the Command Bus dispatches the commit's events before it resolves, so both
  subscribers record into the one scope. Inside an outer batch (an announcement chunk) it joins it.
- **N-20 — the review's smaller fixes** (review of PR #2719, nits). The migration reads
  `created_at` as UTC text to the microsecond (a JS `Date` keeps milliseconds), so its sibling order
  is §5b's; a second `up()` that records an old spelling with a legacy redirect clears the flag of an
  earlier record of the same spelling (the storefront serves the newer holder there), so
  up → down → up survives an import re-creating it. `effectiveKeysFor` reads in chunks of 1 000 ids.
  `listCategoryStorefrontPaths` scans the next candidates by id and walks **up** from them (a
  missing, deleted or inactive ancestor, or a cycle within 1 000 levels, makes a candidate
  unreachable), so a page costs the page, not the tree, and a page before the last stays full. The
  writer-ownership scan also reads `backend/src` (overlays included) and `packages/platform/src`,
  and in a file importing the `Category` entity flags any `.slug =` and `assign(…slug…)`, besides
  `nativeUpdate` / `upsert` / `insert` / the query builder anywhere. The announce boot hook is
  `enqueueCategoryUpgradeAnnounceOnBoot`, tested on its own.

## Implementation notes — PR-4

Decisions taken while implementing PR-4 (Phase 6 of `tasks.md`) that the documents above do not
make, or make differently.

**Status: P4-1 – P4-10 decided by the coordinator, 2026-12-21.** In particular:
`exportCategoryUrlKeys` is an additive port method and catalog is its only implementer (P4-1); new
categories are created first, and the docs carry the note to split a file that both renames a key
away and gives it to a new category (P4-5); slugs are matched normalised, among live categories only
(P4-6); a Global key change through the file announces both `category.url_keys.updated.v1` and
`category.updated.v1` (P4-8). P4-11 was added by the review of PR #2797.

- **P4-1 — the export reads own keys through a new port method.** No published read answered a
  category's **own** Channel and Channel × language keys (`effectiveUrlKeys` answers the effective
  key, which cannot tell an own key from an inherited one). `CatalogBulkImportPort` gains
  `exportCategoryUrlKeys(): Promise<CategoryUrlKeyExportRow[]>`, the categories twin of
  `exportScopedValues`; the export reads the channels from `salesChannels.listAll()` as the
  products export does, and a key of a language its channel no longer offers has no column.
- **P4-2 — `CategoryImportRow.urlKeys` entries echo their file column.** They are
  `CategoryImportUrlKey` (`CategoryUrlKeyWrite` on a channel, plus an optional `column`), the
  `ProductImportCell.column` precedent, so a refused key's `fieldErrors` entry names the header as
  the file spells it. A refused Global key is reported under `slug`; the adapter renames it
  `urlKey` for a file that used the alias.
- **P4-3 — file-level refusals share one error.** `ImportFileError` (import_export's `adapter.ts`)
  is what the service answers `400 VALIDATION_FAILED` with one `header` issue per entry;
  `ProductsFileError` extends it, so its message and answer are unchanged. The adapter field
  `importHeaderAliases` (`{ slug: ['urlKey'] }`) lets the service's required-header check accept the
  alias while `importHeader`, which the admin screen lists, still names `slug`.
- **P4-4 — the grammar helpers are shared, not copied.** `products-csv-grammar.ts` exports
  `scopeColumnPattern`, `channelsByCode`, `resolveScopeColumn` and `scopeColumnKey`, which
  `parseProductsHeader` now uses too; the products file's messages are unchanged.
- **P4-5 — new categories are created first, in one writer call.** Creating them one by one
  through `createCategory` cost ~7 ms a row (5 000 rows: 134 s against SC-006's 30 s). The writer
  gains `createCategories` (one lock pass, one I-2 read with `= any(?::text[])`, one flush; a taken
  key refuses `409 CATEGORY_SLUG_TAKEN` naming every conflict, in either mode), and the import
  creates the file's new categories before it applies renames and scoped keys in file order. So a
  new category cannot take a Global key a rename in the same file gives up; the docs say to split
  such a change. Measured: 5 000 rows with four key columns, 15.4 s.
- **P4-6 — slugs are matched normalised, among live categories.** A row's `slug` and
  `parent_slug` are compared after `normaliseCategoryUrlKey` (stored slugs are in the grammar since
  the upgrade), so `Buty` names `buty` instead of creating a second category (plan.md § *Release
  gate*, part 3). A slug outside the grammar after normalisation is a row error. The import read
  every category before, soft-deleted ones included, so a row could update a deleted category that
  shared its slug; it reads live ones only now.
- **P4-7 — no-op writes are not sent.** The import compares each row's keys with the stored ones
  and calls the writer only with writes that change something, so an unchanged file takes no key
  lock, writes no key, records no key counts and emits nothing. The audit entry gains
  `urlKeys: { written, skipped }` only when the file wrote or refused a key.
- **P4-8 — events.** `category.url_keys.updated.v1` once per category whose keys changed, and
  `category.updated.v1` beside it when the Global key changed (ports-and-events §5, "a Global key
  change through any writer"), emitted inside the Command so the bus delivers them on commit. A new
  category that got only its Global key announces nothing, as the import never announced a created
  category. The run collects catalog's own `catalog:categories` revalidations and posts the tag
  once (`withDeferredCategoryRevalidation`, N-19).
- **P4-9 — the writer-ownership test missed the bulk import.** Its `create(Category, { … slug })`
  pattern (`[^}]*`) stopped at the first nested `}`, so `em.create(Category, { id, ...(p ? {
  parentCategoryId: p } : {}), slug })` read clean and the exception for
  `catalog-bulk-import.service.ts` was never exercised. The test now reads each call's whole
  argument list, pinned by two sample writes, and the exception is removed (review of PR #2719,
  item 5).
- **P4-10 — no shadow warnings here.** The `url_key_shadows_redirect` report warning needs spec
  213's `rulesAtSources` (issue #2682) and stays with T066/T067 in PR-5.
- **P4-11 — the categories file's key locks are bounded (review of PR #2797).** R-7's one lock per
  key, all held to the end of the file's one transaction, grew with the file: 1 200 rows with 600
  scoped keys held 1 800 advisory locks at once. Each occupies a slot of the server's shared lock
  table, which holds `max_locks_per_transaction` × (`max_connections` + `max_prepared_transactions`)
  slots, ~6 400 on a stock server, so a 5 000-row file with Channel × language keys could fail with
  "out of shared memory" and starve every other session while it ran.
  - **Chosen: one coarse namespace lock, shared and exclusive.** Every category key writer takes
    `catalog.category-url-keys` first: **shared** before its category row lock and its per-key locks
    (the admin create, update and delete, the port's `setUrlKeys`, a small file). A categories file
    whose upper bound of per-key locks exceeds `CATEGORY_URL_KEY_LOCKS_MAX` (64) takes it
    **exclusively**, and the writer then takes no per-key lock. The bound is computed before any
    category key lock: each new Global key, plus, per row that renames or carries key cells, both
    Global keys, its cells and its category's stored keys. The file then holds one category key
    lock, however large it is. The writer takes no per-key lock only when it is handed a
    `CategoryUrlKeyNamespaceLock`. Only `lockCategoryUrlKeyNamespace` makes one, and a writer handed
    one taken on another entity manager refuses it.
  - **Why it conflicts correctly.** Shared holders run side by side and still serialise on their keys,
    as before. The exclusive holder waits for every shared holder and they for it, so a single-key
    write and a bulk write of one key never both pass their checks. That covers I-2 and I-3 (a Global
    key against a key row), which no constraint backs.
  - **Why it is deadlock-free.** The order is always the category tree lock (when taken), then the
    namespace, then the category row, then the keys in sorted order. The file decides between shared
    and exclusive before it takes any category key lock, so no transaction upgrades a shared hold; two
    upgrading transactions would deadlock. The namespace comes before the row lock, so a single write
    never holds a category row while it waits for a file that will want that row.
  - **Its cost.** While a large file runs, single-key writes wait for it. The namespace therefore
    waits up to 30 s, the SC-006 ceiling of a whole 5 000-row file, rather than the 5 s of a key lock,
    which would refuse every admin key save during an import. The key and row locks keep their 5 s. A
    file at or under the bound keeps per-key locks, so it blocks only the keys it touches. A shared
    wait that runs out is refused `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` (PR-6), which says a
    categories file is importing, rather than the `55P03` that answered `500 INTERNAL`. The file's own
    exclusive wait running out refuses the whole file `409 CATEGORIES_IMPORT_IN_PROGRESS`, and a
    write whose keys all equal the stored ones takes no lock at all, so an ordinary edit never waits
    (coordinator ruling on PR-6). A 5 s key or row lock timing out waits on another single write, and
    is refused `409 CATEGORY_URL_KEY_WRITE_CONTENDED`, after `ORGANIZATION_WRITE_CONTENDED`; a smaller
    file whose shared wait runs out is refused as a whole `409 CATEGORIES_IMPORT_IN_PROGRESS`, like a
    large one, and one whose key or row lock runs out as a whole `409 CATEGORY_URL_KEY_WRITE_CONTENDED`
    (ruling after PR #2809). No lock timeout of the category key writer answers `500 INTERNAL`.
  - **Rejected: a fixed set of hash buckets** (e.g. 64, locked in sorted order). This bounds every
    writer structurally, but a single writer can lock its buckets only after it has read the category
    under its row lock, while a file holding buckets then wants rows. That is the same row-then-key
    inversion, and the file would need all buckets anyway to be deadlock-free, which is the exclusive
    namespace by another name, with false sharing between unrelated keys besides.
  - **Rejected: escalating to the exclusive mode once a transaction passes the bound.** A shared hold
    upgraded mid-transaction deadlocks against another upgrader.
  - **Left as it is.** A single write still locks its own keys one by one. Their number is bounded by
    one category's scopes (both Global keys, plus its own and planned rows on channels × languages),
    not by a file. The product key writer (`lockUrlKeys` for `catalog.url-key:`) is unchanged. Its
    file applies one product per Command (feature 174), so its locks do not accumulate.
  - **Tests.** `category-url-key.service.test.ts` checks the order of statements: the shared namespace
    then sorted keys, the exclusive namespace and nothing else for 5 000 keys, and the refusal of a
    foreign lock. `category-url-key-concurrency.test.ts` checks a bulk write and a single write of one
    key in both orders: the second waits and is refused, and exactly one category holds the key. It
    also checks one advisory lock for 200 bulk keys through `pg_locks`. `categories-url-keys.test.ts`
    polls `pg_locks` from another connection during a 1 200-row file and sees at most one category key
    lock held by the importing backend, against 1 800 before.
