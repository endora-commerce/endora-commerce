# Research: Product visibility rules (spec 202)

Measured against `origin/master` `c3e8a8755` (2026-11-25). Paths: `catalog/…` means
`packages/modules/catalog/src/…`, likewise for other modules; `PVR/…` means
`packages/modules/product_visibility_rules/src/…` (new). Every entry is decision → rationale →
alternatives rejected.

## R-1 Module ownership (spec OQ-9)

**Decision**: a new module **`product_visibility_rules`**, deactivatable, depending on `catalog`,
`price_lists`, `admin_roles`, `currencies`, `sales_channels`, `audit_logs`; consumed by `catalog`
(and, in the gated phase, `orders` and `quote_requests`) through ports declared
`nonBindingDependencies` kind **`degrades-without`**, probed with `effectiveState.isPresent` in
front of the call (`specs/conventions/module-composition.md` item 4a; precedent: `catalog`'s
`seoProductMetaPort` entry, `catalog/manifest.ts`).

**Rationale**: the feature is one policy with one owner: categories, mappings, designations,
rules and the derived flags change together and are switched off together (FR-073 "as if never
installed"). None of the candidate hosts owns that policy: `catalog` is `nonDeactivatable`
(cannot honour FR-073 as a whole), `price_lists` is locked on both axes
(`price_lists/manifest.ts:197-198`), `admin_roles` knows roles, not products. Principle I asks for
detachability; a separate module is the only shape whose off state removes every narrowing,
refusal and skip at once. The edges from the non-deactivatable hosts cannot be `dependencies`
(cycle: this module depends on them) and must not be `acknowledgedDependencies` (that would lock
this module on); `degrades-without` states the honest absent answer — "not narrowed" — and a
present-but-failing module still fails closed because the call is not caught.

**Rejected**: (a) extend `catalog` + `price_lists` + `admin_roles` — three owners for one policy,
no single off switch, `catalog` cannot be switched off; (b) an overlay module — the feature is
generic and tenant-agnostic (FR-075) and belongs in the platform, not in one deployment (Principle XV); (c) `refuses-without`
on the catalog edge — module off would 503 the product list, the opposite of "as never installed".

## R-2 Naming

**Decision**: module id `product_visibility_rules`; permission codes
`product_visibility:read`, `product_visibility:manage`; Command actions
`product_visibility.category.{create,update,delete}`, `product_visibility.role_mapping.set`,
`product_visibility.designation.{set,clear}`, `product_visibility.product_rule.{create,update,delete}`,
`product_visibility.website_rule.{attach,change,detach}`; admin routes under
`/api/v1/admin/product-visibility/…`.

**Rationale**: plural snake_case module id (Principle VI); a short permission/action prefix keeps
audit labels readable. **Rejected**: `product_visibility` (singular — refused by `check:naming`).

## R-3 Activation default (OQ-C)

**Decision** (owner: OQ-C A, I-3 A — FR-076, FR-077): `activation` deactivatable, **default off**.
The configuration exists only while the module is on — nothing can be prepared before the first
enable — so on first enable every unmapped fail-closed role (FR-023 as amended by OQ-G) sees no
products until an administrator maps it; the owner accepted that window, and the docs say to map
right after enabling (T094). The activation control states that switching it on applies FR-023 at
once and switching it off lifts every restriction (FR-073 warning). **Rejected**: a configuration
surface usable while off — contradicts FR-073 ("its screens and API are absent") and Principle XVII
("a deactivated module's own configuration surface MUST NOT be editable").

**Rationale**: every core module is composed on every instance; default on would make an upgrade
the "first enable" of OQ-10 on every instance, and every unmapped role holding `rfqs:handle` or `*`
would see no products the moment the release is deployed. **Rejected**: default on (OQ-10 read
literally).

## R-4 Catalogue price entry point (FR-001 – FR-007, RQ-1 A)

**Decision**: `price_lists` publishes a capability port **`catalogueReferencePricePort`**
(contracts/ports.md §3), implemented over `BookPricing`:

- `resolve({ currencyCode, designation: { priceListId, salesChannelId } | null, productIds })` →
  per product its lines (the product itself when it has no variants, else one per variant — the
  same lines `BookPricing.#listingLines` builds, `price_lists/backend/services/book-pricing.ts:650`),
  each `amount: string | null`. It resolves a **fixed profile** whose `books` are the currency's
  base book plus, when designated, the designated book with audience everyone — so tier 2
  (CATALOGUE) can only be that book and tier 1 (BASE) stands where it is silent (OQ-1 b). Quantity 1,
  no organization, no group, not signed in, the designation's channel (a placeholder of the
  currency's base context when undesignated — base books are channel-independent). Sale books are
  not in the profile, so the answer is the catalogue price, not a promotional price.
  Fixed-profile resolutions bypass the answer cache (`book-pricing.ts:296-302`), so the 60 s cache
  never delays this read. **`resolve` ignores the designated book's in-force state** (status,
  schedule window): it answers what the designation prices *when* in force, so flags built while
  the book is draft, scheduled or expired are already right the moment it comes into force. A book
  that no longer exists contributes no rows (base stands); its `not_found` status is applied at read
  time like every other not-in-force reason.
- `designationStatus({ currencyCode, priceListId, salesChannelId })` → `{ inForce: true, window }`
  or `{ inForce: false, reason }`, reasons `not_found | currency_mismatch | not_regular |
  audience_restricted | not_on_channel | not_active | outside_schedule` — the checks of
  `namedBookPublishability` (`book-pricing.ts:682-724`) plus `type = 'regular'`. Not in force ⇒ the
  currency has **no** catalogue price (OQ-1 d, RQ-1 A), applied by the **caller at read time**
  (scope resolution, line checks, rule evaluation), and the configuration screen shows the reason.
- `designatableBooks(currencyCode)` → regular, everyone books of the currency in **any** status
  (a draft or scheduled book may be designated — it shows "not in force" until it is), with their
  channel ids (the designation form's options; the server re-checks on save). Designation is
  refused only for `not_found`, `currency_mismatch`, `not_regular`, `audience_restricted` and
  `not_on_channel` (RQ-1 A); `not_active` and `outside_schedule` are accepted.

**Identity test** (pricing.md: "a new resolution path owes the same kind of identity test"):
for a channel whose only everyone book is the designated one, `resolve` equals
`resolveLinePrices` for a guest on that channel, per line (variants included), under every
precedence preset. Worked-example vectors for the three OQ-1 cases (designated row wins; designated
silent → base; designated out of window → null) go into `specs/pricing/worked-examples.md` and
`backend/test/integration/price_lists/worked-examples/`, and `current-model.md` lists the new
consumer.

**Rejected**: (a) `namedListPrices` — keyed by product only (drops variant rows), its fallback is
the channel's guest catalogue price *without* the book (not the base book), and it answers empty
while the book does not publish, conflating "not in force" with "unpriced"
(`book-pricing.ts:730-822`); (b) the price surface (`price_profile_prices`) — min over variants
only, includes sale tiers, withholds display-mode-`none` products, keyed by everyone profiles of a
channel (all everyone books, not one designated book), and lags by design; (c) a SQL reimplementation
in the new module — forbidden by FR-006 and by pricing.md ("never query `price_lists`' tables").

## R-5 Making the catalogue price queryable at list scale

**Decision**: module-owned derived tables (data-model.md §2): `product_catalogue_prices`
(product-level: a price exists in C on the product or on any of its variants; any such price > 0)
and `variant_catalogue_prices` (per variant), **rows only where a price exists**, keyed by
`(currency_code, generation, …)`; plus `catalogue_price_generations` (served / building generation
and the designation snapshot it was built for) and `catalogue_price_stale_products` (targeted
marks).

- **Targeted refresh**: a mark per (currency, product) → the `product_visibility_rules.flags`
  worker re-resolves the marked products through `resolve` in batches of 500 and replaces their
  rows of the **served** generation in one transaction (the price surface's R17 pattern).
- **Whole-currency rebuild**: a designation change or a catalogue-wide change builds generation
  n+1 in batches of 1 000 products, then swaps `served_generation` in one statement; generation n
  keeps serving until then, and is deleted after the swap.
- **Change feed**: R-6.
- **Read-time part**: the designated book's in-force state (schedule window, status, deletion,
  channel binding, audience) is read **per request** through `designationStatus` (one statement for
  all designated currencies) and a currency not in force contributes no condition — so a schedule
  boundary needs no rebuild and applies from the next request (FR-007, FR-062 for that case).

**Cost estimate (50 000 products, 150 000 variants, 3 currencies)**: product rows ≤ 150 000
(~10 MB with PK index), variant rows ≤ 450 000 (~35 MB). A whole-currency rebuild resolves 200 000
lines: the price-surface bench resolved 5 profiles × 50 000 products in 53 – 60 s
(`specs/pricing/read-paths-and-performance.md` §7), i.e. ~11 s per profile without variants;
with variants estimated 20 – 45 s per currency, inside the 150 s bound. A targeted refresh of one
product is one batch (< 0.5 s). Steady-state worker load: proportional to price writes.

**Rejected**: (a) live evaluation in the list request — ~11 s per currency per page at 50 000;
(b) storing per-category visibility — categories and mappings would then need a rebuild on every
config change, breaking FR-060's next request for configuration; per-currency facts make every
category a pure predicate; (c) `x_product_visibility_rules_*` extension columns on `products`
(`specs/178-extensible-columns/`) — the facts are per currency and per variant (not one column), an
extension column is written only inside a Command of the host (catalog), and the price facts change
on price-book writes, not catalog writes.

**Measured (T035, 2026-11-25, on `26a40f13a` + Phase 4, MikroORM 7; WSL2 dev box, Postgres 16 test
container with fsync off; `backend/test/perf/product_visibility_rules/admin-list-visibility.bench.ts`,
`PERF_RUN=true`):** 50 000 products, 150 000 variants, 3 currencies — whole rebuild per currency
**8.0 – 8.8 s** (bound 150 s); targeted base-price change → flags reflect it in **65 ms** after the mark
(bound 60 s, the worker's pickup latency excluded). The rebuild ends with `analyze` of the two flag
tables: without it the restricted deep page measured 185 ms p95 against 47 ms with it (stale planner
statistics after a whole generation is written).

## R-6 Price change feed from `price_lists`

**Decision**: `price_lists` emits one EventBus event **`price_lists.catalogue_prices_changed`**
from the writer's `afterBump` (`price_lists/backend/services/pricing-generation.ts` — run once per
change by the writing process, after commit), carrying the `SurfaceChange` description in names-only
form (contracts/events-and-errors.md §1). The module's subscriber (registered with `ctx.subscribe`)
turns it into marks: a change concerning the base book or a designated book's rows for products →
targeted marks; a book change with `selections: 'stored'` or category/attribute rows, a
`categories`/`attributes`/`all`/`channels` change → a whole-currency rebuild of the currencies it
names (all designated currencies when it names none). The status sweep already bumps when it flips
a book and so emits too. **Exception (commit fb8287a218)**: the Organization merge participant bumps
after each batch with `announceCataloguePrices: false`, which skips the announcement and the
watermark move together. A merge step publishes no event (spec 192 R-13), and it changes only
price-book audiences and display-mode overrides, which cannot move a catalogue price (the catalogue
reference reads every book as `everyone`). The cache clear, surface marking and cross-process
publish are unchanged. A **safety reconcile** rebuilds every designated currency nightly (a
repeatable BullMQ job), bounding a lost announcement.

**Rationale**: the facts that move a catalogue price are exactly the ones `price_lists` already
describes for its own surface (`surface-change.ts`); reusing the description avoids a second change
model. Catalogue events that move a price (category membership, attribute values, variants) already
reach `price_lists`, which bumps with a description — so the module needs no catalog subscription
for prices.

**Rejected**: (a) a `beforeCommit` hook on every price-book Command — the module would re-derive
what a write moved (duplicating `SurfaceChange` construction per action); (b) subscribing to the
Redis generation channel — carries no description (whole rebuild per write); (c) reading the price
surface's stale marks — another module's table.

## R-7 Admin read narrowing seam (FR-030 – FR-036)

**Decision**: `adminProductVisibilityPort` (contracts/ports.md §1):
`resolveScope(adminUserId)` → `{ kind: 'unrestricted' } | { kind: 'restricted', category, conditions,
servedGenerations } | { kind: 'no_category' }`, read **per request** (no cache: one role read
through `permissionService.resolveRole`, one mapping read, one `designationStatus` read — each an
indexed lookup), and two pure builders returning SQL over the module's own tables for the caller to
embed: `productPredicate(scope, { productId })` and `variantPredicate(scope, { variantId })`.
`no_category` yields `false`; `unrestricted` yields no clause at all (SC-003 byte-identical).

`catalog` applies it in every listing statement: both branches of `listProducts`
(`catalog-admin.service.ts:1748`; the un-narrowed `findAndCount` branch moves to the statement path
when a scope is restricted), `#productListCounts` (`:1922`, also on the early-empty return),
`resolveProductIds` (`:1946`), `listProductsByIds` (`:2036`), the admin search query
(`catalog-admin-search.service.ts:38-73`, inside the statement, so `hasMore` counts visible rows
only — FR-034), `listVariants` (`:2287`, RQ-3 A), and the price book grid, whose product page is
cut by `catalog`'s `pageProductsByAdminName` port (`price_lists/backend/services/price-book-reads.ts:426-440`)
— that port takes the caller's admin id and applies the same predicate; the grid's variant lines are
filtered with `filterVisible`. Writes through a visible parent never touch its hidden variants (spec
edge case, RQ-3 A). The list response carries
`visibility: { restricted, reason? }` only when restricted (FR-023 message; additive, absent for
unrestricted — SC-003).

**By-id routes**: one guard applied by `catalog` to every route whose path starts
`/api/v1/admin/catalog/products/:id` or `…/:productId` (and `…/variants/:variantId`), answering
`404 PRODUCT_NOT_FOUND` "Product not found." (the answer of `getProductById`,
`catalog-admin.service.ts:1977-1988`) or the variant route's own not-found when hidden. **Placement
is the oracle question**: the platform moves a route's declared `preHandler` chain to
`preValidation` (`packages/platform/src/http/guards-before-validation.ts`;
`module-admin-surfaces.md` item 3), so a guard declared there would answer 404 for a hidden id
with a malformed body where a non-existent id answers 400. The guard therefore runs **after schema
validation** as a **plugin-scope `addHook('preHandler')`** on the plugin that mounts the catalog
admin routes (threat-model TM-5: scope hooks run after validation and before the route-level
`preHandler` chain, where the platform appends other modules' API pre-interceptors —
`packages/platform/src/http/interceptors/dispatch.ts:19-98` — so no interceptor ever sees a hidden
id; a handler-first check would let them run), keyed on `request.routeOptions.url`, and it makes the
route answer **its own** not-found (a per-route map T036 derives and checks), not a generic 404. A
route whose handler answers a non-existent id with something other than its not-found **before**
looking the product up (a 422 on a semantically invalid body, say) gets its check inside its own
lookup instead of the shared guard. Bulk update narrows its id list (and the resolved "select all" set) in the request **and**
again in the worker for the requester (the worker already re-checks the requester's permission,
`catalog/manifest.ts` `admin_roles` comment). Guarantee: a contract test enumerates the app's
registered routes matching those prefixes (`app.printRoutes`/`onRoute` inventory) and, per route
and per request shape (valid body/query, schema-invalid body, schema-invalid query, semantically
invalid body), asserts that a hidden product's answer equals a random non-existent id's answer
(status, `error.code`) and that nothing was written — so a route added later is covered by construction (≈ 60 routes today,
`catalog/backend/routes.admin.ts:309-2032`, `routes.admin.url-keys.ts:32-47`).

**Rejected**: (a) filtering after paging — FR-031; (b) a hand-placed check per handler — ≈ 60
routes, the next one forgets; (c) `catalog` passing an id array (`= any(?::uuid[])`) of visible
products — up to 50 000 uuids per statement; (d) a `refuses-without` edge — off would 503.

## R-8 Line checks are live (gated phase; FR-037, FR-041, RQ-2 C)

**Decision**: `checkLines(scope, lines[{ productId, variantId? }])` resolves the lines through
`catalogueReferencePricePort.resolve` **live** (one batch, ≤ the order item bound) and applies the
category; refusal `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details[].path = 'items.<i>'` per
offending line (spelling fixed 2026-12-02 to the spec's `items.<i>`; raised by the port itself — R-23). Marker (`noFixedPrice`) computed from the same answer.

**Rationale**: the line check is the commercial guard; exact and cheap at line counts.
**Rejected**: reading the flags tables — inherits OQ-A's lag on the one path where a stale answer
lets a hidden product onto a quote. **Security note**: a refusal distinct from `PRODUCT_NOT_FOUND`
confirms existence of a product id the caller already holds; FR-041 requires naming the line, and
the caller supplied the id. Threat model item T-4.

## R-9 Product rule (FR-050, FR-056, FR-057)

**Decision**: `product_rules` row = name + `definition` (jsonb, Zod-validated, contracts/ports.md
§4): root `{ match: 'all' | 'any', conditions: [...] }`, condition kinds `attribute_boolean { key,
value }`, `attribute_choice { key, optionKeys[] }`, `catalogue_price { currencyCode, threshold:
'gt_zero' | 'gte_zero' }`, and one nesting level `group { match, conditions }`. Attribute keys are
validated on save against `catalogAttributeReadPort` (boolean / choice, not language- or
channel-scoped). Evaluation is a **pure function** over facts `{ status, archived, deleted,
attributeValues, flags }` — missing value ⇒ condition not met (FR-057); `active ∧ ¬archived ∧
¬deleted` is applied outside the rule (FR-051). Product-level price conditions read
`product_catalogue_prices` (a configurable parent meets "> 0 in A" when any variant does — FR-005).

**Rejected**: free expressions / SQL predicates in configuration (injection surface, not
previewable); reusing `price_lists`' attribute rows (different semantics).

## R-10 Governed channel membership (FR-051, FR-054, FR-055, FR-058)

**Decision**: a kernel **membership governor** contribution point in
`packages/platform/src/kernel/sales-channels/` (contracts/ports.md §5):

- A module registers `{ moduleId, entityTypes: ['product'], governs(em, channelId) → { ruleLabel }
  | null }` at boot and receives an unforgeable **write token**. The host filters a governor whose
  module is not effectively present (contribution-sink pattern; module off ⇒ nothing governed,
  FR-073).
- `MembershipMutationOptions` gains `onGoverned?: 'skip' | 'refuse'` (default **`skip`**) and
  `governorToken?`. For every mutation touching a `(channel, product)` pair on a governed channel:
  with the governing token → applied (and exempt from the at-least-one-channel floor and from the
  default fallback); `onGoverned: 'refuse'` → `409 CHANNEL_MEMBERSHIP_GOVERNED` naming the rule,
  nothing written; otherwise → that pair is skipped, the rest of the mutation proceeds, and the
  result lists `skippedGovernedChannelIds`. `replaceChannelsForEntity` keeps governed rows as they
  are and replaces the rest; `bindToDefaultIfEmpty` onto a governed default binds nothing;
  `removeFromChannel`'s fallback onto a governed default is treated as no fallback.
- **The at-least-one-channel floor** (feature 005 FR-008) is waived for a product in exactly two
  cases: a governor-token write, and a mutation whose request named a governed channel that was
  skipped (`bindToDefaultIfEmpty` onto a governed default; `replaceChannelsForEntity` whose desired
  set is only governed channels — a connector's create on its governed channel). Both end with the
  product on no channel until the rule admits it, which is FR-059's required state. Every other
  path keeps the floor: removing a product's last ungoverned channel without fallback is still
  `ENTITY_WOULD_HAVE_ZERO_CHANNELS`.
- `governs` reads the module's `website_rule_attachments` on the mutation's own `em` (same
  transaction, one PK lookup) — no cache, so an attach is effective on the next write in every
  process.
- Manual callers pass `onGoverned: 'refuse'`: `sales_channels/backend/routes.admin.ts:387-431`
  (channel-side add/remove) and `catalog-bulk-update.service.ts:562,570,576` (also refused at
  enqueue time when the patch names a governed channel). Automatic callers are unchanged:
  `catalog-admin.service.ts:518` (create), `:1159` (duplicate), import through catalog create, and
  connectors that call `salesChannelMembershipPort` (they get `skip`).
- **FR-055**: `productRuleGovernancePort` (`governedChannels()`, `meetsRule(channelId, productIds)`)
  for a connector that wants to avoid writing against the rule.
- Detach (FR-058) deletes the attachment row; memberships stay; the channel is ungoverned from the
  next write.
- Channel delete with `fallbackToDefault` onto a governed default is no fallback for products:
  refused `ENTITY_WOULD_HAVE_ZERO_CHANNELS` before any write (T100).

**Measured — product-membership writers on `c3e8a8755`**: catalog create `:518`, duplicate
`:1159`, bulk update `:562/:570/:576`, `sales_channels` channel-side routes `:394/:420`; no other
module in this repository writes `product` memberships (`import_export` creates through catalog;
`pim_connector`, `erp_connector` have no membership call). External connector packages call the
platform's `salesChannelMembershipPort` (`replaceChannelsForEntity` on create, `addToChannel`
otherwise), so the kernel governor intercepts them with no connector change. **Known side effect**:
such a connector also writes channel-scoped values through `catalogProductScopeWritePort.applyScopes`,
which runs the `product.scoped_values.import` Command (`catalog/backend/services/scoped-values-import.ts:241,304`).
**Today** a product not admitted to the governed channel has those cells refused with `SCOPE_INVALID`
by `resolveRequestScope` (`catalog/backend/services/scoped-values-state.ts:204`) — reported by the
connector as run warnings (counted, not transient, the record still applies and is not retried).
**With FR-093 (R-11)** they are stored for a governed channel while admission is pending, so the
warnings disappear and the product appears with its values on admission. A connector change that asks
`productRuleGovernancePort` first stays optional (FR-055).

**Rejected**: (a) refusing in each caller — misses connectors and the generic channel routes;
(b) a `sales_channels`-owned "governed" column written by the module — the kernel would then need a
presence check on a foreign module id, and governance state would live outside its owner;
(c) default `refuse` — connectors would fail every sync (OQ-8 says they must comply unchanged);
(d) a caching governor — an attach would leak writes for a TTL in other processes.

## R-11 Applying the rule and admission (FR-051, FR-053, FR-059, FR-061, FR-072)

**Decision**:

- **Preview** (FR-053): `POST …/website-rules/previews` enqueues a job that evaluates the draft
  (rule definition + target channels) over every live product and stores the join/leave **snapshot**
  per channel (`website_rule_previews`, `website_rule_preview_changes`); the screen polls. Confirm
  (`attach` / `change` Commands) names the preview id; it is refused when expired (15 min) or when
  the rule's `version` moved since. The apply job writes exactly the snapshot's joins and leaves
  (SC-004 "exactly what the preview announced"); anything that changed since is picked up by the
  normal triggers within 5 min.
- **Steady state**: product marks (`website_rule_stale_products`) from `product.created.v1`,
  `product.updated.v1`, `product.archived.v1`, `product.deleted.v1` and from flag refreshes that
  changed a product's row; a debounced job (every 30 s) evaluates marked products for every governed
  channel and applies the diff with the governor token. Designated-book window boundaries schedule a
  delayed job at `starts_at` / `ends_at` (from `designationStatus.window`). A whole-currency flag
  swap marks every product. A reconcile of each governed channel runs hourly (bounded drift).
- **Admission** (FR-059): automatic writers skip (R-10), so a created or duplicated product is on
  no governed channel until a job admits it (FR-059's zero-channel exception for governed channels).
  A `beforeCommit` command hook on **every** catalog Command that writes a global status, an archive
  flag, a channel-scoped status or channel-scoped values — measured at `c3e8a8755` (H1):

  | Command action | Where | Writes |
  | --- | --- | --- |
  | `product.update` | `catalog-admin.service.ts:693` | global status (and channel cells through the editor save) |
  | `product.restore` | `catalog-admin.service.ts:1525` | archive cleared |
  | `product.bulk_update` | `catalog-bulk-update.service.ts:599` | global status |
  | `product.bulk_update.undo` | `bulk-operation.service.ts:727` | restores pre-state, may re-activate |
  | `product.scopes.update` | `product-scopes.service.ts:862` | channel / channel × language status |
  | `product.scoped_values.save` | `commands/scoped-values.commands.ts:119` | channel-scoped values incl. status |
  | `product.scoped_values.import` | `services/scoped-values-import.ts:304` | connector `applyScopes` and the CSV import: channel-scoped values incl. status |
  | `product.scoped_values.copy_to_channels` | `commands/scoped-values.commands.ts:324` | text fields only (`copyable`, `:259-266`: name, description, alt texts, attachment / packaging names, string C×L attributes) — **no status**, so not hooked; its pending-channel writes go through T070 |

  (all but `copy_to_channels` declared hookable by `catalog`, T049, with a test that fails on an
  undeclared status writer)

  **Amended 2026-11-30 (owner decision, after the merge of `specs/193-admin-form-extensions/`
  D-300.8 / FR-113):** `product.bulk_update` is an audit summary row, not a Command; each product
  write of a bulk edit runs `product.bulk_update.item`, which is never hookable. The hook therefore
  cannot see a bulk status change, so `catalog` refuses it per product instead: a bulk edit (inline,
  queued, assistant tools) that would switch on a product on a governed channel — global status
  inactive → active (not archived), or the channel status → active on that governed channel —
  fails that product as `governed_reactivation` (`PRODUCT_REACTIVATION_GOVERNED`) and writes nothing
  for it; the other products proceed. Governed is the kernel membership governor's answer, nothing
  while the module is off (FR-073). The undo (`product.bulk_update.undo`) stays hooked and unchanged.

  **Amended 2026-11-30 (final review, FR-113 collision):** the bulk restore and the bulk channel
  status ran the hookable `product.restore` / `product.scopes.update` inside a reversible run, so the
  hook's side rows (a removed membership, a deleted admission, the post-admission flag) outlived an
  undo. They now run under actions of their own, `product.bulk_update.restore` and
  `product.bulk_update.scoped_status`, never hookable, on the inline and the queued path; the product
  editor's and the API's single `product.restore` / `product.scopes.update` stay hookable. A bulk
  restore that would switch on a product on a governed channel (archived → not archived with global
  status active, a member of the channel) fails that product as `governed_reactivation` too, refused
  inside its Command; the bulk channel status is refused before and inside its Command. A bulk
  channel status of a non-member is still stored pending admission (FR-093). Accepted limitation
  (owner ruling): the first-write exemption (FR-093, Q1 A) is not honoured by a bulk edit; the
  product editor is the path. **Consequence, resolved 2026-11-30 (coordinator ruling):** a bulk
  channel-status write no longer sets `post_admission_status_seen`, so after admit → bulk channel
  status `inactive` → product editor channel status `active` the editor's write was taken as the
  exempt first write and the product was not evicted. The admissions row now records the product's
  **effective channel status at admission** (`admitted_channel_status`: the stored channel cell read
  through `catalogProductReadPort.listChannelStatuses` on the admitting transaction, else the global
  status), and the first write after admission is exempt only when its effective `before` equals that
  record — nobody changed the channel status since. Otherwise it is an ordinary write: inactive →
  active evicts with the governor token and marks; the flag is still set on the first hooked write.
  A pending status stored before admission (FR-093) is what admission records, so Q1 A holds for it.
  Rows from before the column read `null` ("unknown") and are never exempt — a computed backfill
  would record a status a bulk edit may already have changed; `null` costs at most one evict and
  re-admission. No hook on the bulk path and no catalog → module call.
  removes, **in the same transaction** and with the governor token, every governed membership of a
  product whose status moves to `active` or whose archive is cleared — so a reactivation can never
  expose a stale membership; the job re-admits it within 5 min. **Channel-scoped status**
  (feature 163; written by `product.scopes.update` and the scoped-values save, which is how a
  connector switches a product on and off per channel): owner OQ-F A (FR-092) — a channel-scoped
  status moving to active **on a governed channel** is a reactivation for that channel; the same hook
  evicts that one membership and the job re-admits it. **Owner H2 A**: only the channel status (scope level `channel`) counts;
  per-language statuses decide only storefront per-language visibility and never reactivate. **Exception (FR-093, I-4 A, Q1 A)**: the
  first channel status write (scope level `channel`) on that channel after the product's admission is not a
  reactivation, even inactive → active — a connector's first sync after admission sets the
  per-channel state it was holding. The module records each admission in `website_rule_admissions`
  (channel, product, admitted_at, `post_admission_status_seen`): the apply job inserts and deletes rows
  and clears a channel's rows on detach; the reactivation hook deletes the row with each eviction it
  makes (so a re-admission starts a fresh row) and sets the flag in the same transaction (data-model
  N2). **Values before admission (FR-093)**: the
  refusal seam is `resolveRequestScope` (`scoped-values-state.ts:181-215`), shared by the admin save,
  the copy, the import / connector path and the read, plus the twin checks in
  `product-scopes.service.ts:243` and `url-key.service.ts:275`. It gains a `governedPending` option
  (channel → languages) that **callers** build from `productRuleGovernancePort.governedChannels()`
  (presence-probed; absent ⇒ empty ⇒ today's `SCOPE_INVALID`), so the function stays pure and the
  allowance is visible at each call site. Writes are stored and never add a membership; the product
  appears with them on admission. **Read side** (`scoped-values-read.service.ts:324`): an
  unrestricted admin may read the pending values of a governed channel (FR-093 as amended by the owner;
  documented in T094); every writer listed above stores pending values (N6); a restricted caller is already subject to FR-033 for the product. **Rejected**: letting
  `resolveRequestScope` call the port itself (a pure helper would acquire a cross-module dependency
  and a presence probe).
- **Designation rebuild and the rule (Q2 A)**: while a currency's new generation builds, the
  evaluator reads the **served** (previous) generation, so no product leaves and re-joins a
  governed channel because of the rebuild; only admin scopes drop the currency (TM-7 (4)). After the
  swap only products whose flags changed are marked. T068 must also prove that removing and re-adding a membership keeps the product's
  channel-scoped values (the bridge delete must not cascade into them).
- **Attribution** (FR-072): governor writes pass `source: 'website_rule:<ruleId>'` into the
  kernel's membership audit row (actor `system`); the rule name is resolvable from the id.

**Cost estimate**: evaluation reads attribute values through `catalogProductReadPort` in batches
of 1 000 (≈ 50 batches at 50 000 products, ~2 s) plus one flag read per batch. Each membership
change is one bridge statement, one audit row and one `sales_channels.membership_changed` event
(which the search index consumes per product). A first attach that removes 20 000 products:
~20 000 × (insert/delete + audit + event) ≈ 40 – 80 s in transactions of 500, plus 20 000 index
updates in `search`'s own queue (**that queue did not exist when this was written**; it is designed
in R-22). Steady state: a handful per change.

**Measured (T098, R-16):** the write path meets the estimate once batched — 34 288 admissions'
membership writes, ledger and status reads in ≈ 7 s (`addManyToChannel` / `removeManyFromChannel`,
2026-11-30; one write per product before: ≈ 3.9 ms each). The index updates are **not** in
search's own queue: `sales_channels.membership_changed` is dispatched to the search subscriber
inside the apply, one awaited `upsertProduct` per event (≈ 262 ms per product with a live
Meilisearch and 4 channels), which bounds a large attach (R-16). **Decided 2026-11-30 (owner, "Queue
index updates")**: `search` marks product ids in its own pending set and a `search.index_sync` worker
drains them in batches of 500, so the apply returns once memberships are committed and the index
catches up after — **R-22**, tasks T104 – T117.

**Rejected**: (a) applying a fresh evaluation at confirm — may move products the preview did not
announce (SC-004); (b) a synchronous preview — Principle X, seconds of work; (c) evicting on
deactivation instead of on reactivation — deactivations made while the module was off would leave a
stale membership to expose later.

## R-12 Room for a per-product manual override (plan constraint)

**Decision**: no override now. The room is structural: (1) the desired member set is computed by
the module in one function (`desiredMembers(channel) = { p | live(p) ∧ meets(rule, p) }`), so an
override is a second module-owned input (`… ∪ includes − excludes`), not a second writer; (2) the
kernel governor already distinguishes the governor's writes from everyone else's, so an override
screen writes through the module (token) rather than through the refused manual path; (3) the
audit `source` already names who moved a membership. **Rejected**: a `source` column on
`sales_channel_products` now — kernel schema change with no reader (YAGNI).

## R-13 Role mapping and fail-closed (FR-020 – FR-024, OQ-2, OQ-10)

**Decision** (owner: OQ-G 1, I-2 A — FR-020, FR-022, FR-023, FR-025, FR-026):
`visibility_role_mappings(admin_role_id PK, target 'category' | 'unrestricted',
visibility_category_id null unless target = category)`. Scope resolution, in this order:
1. role code `platform_admin` ⇒ unrestricted;
2. the role holds a **self-lifting permission** (`*`, `product_visibility:manage`,
   `platform.modules.activate`, `admin_users:manage`) ⇒ unrestricted, whatever is stored (a stored
   mapping is "without effect" and flagged on the overview);
3. mapped to `unrestricted` ⇒ unrestricted (FR-025: sees unpriced products too, no refusal, no
   marker);
4. mapped to a category ⇒ restricted;
5. unmapped and holding `rfqs:handle` ⇒ `no_category` (fail-closed);
6. otherwise unrestricted.
Mapping `platform_admin` or a role holding a self-lifting permission — to a category or to
unrestricted — is refused `409 ROLE_NOT_MAPPABLE`. The role's permissions come from the same
`permissionService.resolveRole` answer. A role deleted in `admin_roles` leaves an orphan mapping
row that matches nothing (no cross-module FK; the configuration screen hides it and the delete
Command of a category ignores it).

**Rejected**: FK to `admin_roles`' table with cascade — a cross-module FK adds a hard migration
edge for one cleanup; the orphan is harmless. Refusing to map only some self-lifting permissions,
or fail-closing unmapped `*` roles (the earlier OQ-2 reading) — superseded by OQ-G 1.

## R-14 Role screens (FR-024)

**Decision**: `admin_users`' `AdminRolesPage.tsx` gains two read-only zone hosts
(`admin_users.roles.list.columns`, `admin_users.roles.editor.aside`) through `AdminZone`; the module
contributes a category cell and a panel linking to its mapping screen. Mapping is edited only on
the module's screen (no zone panel that writes, so the "save once" rules of
`module-admin-surfaces.md` §Zone-panel editors do not apply). Module off ⇒ contributions absent.

## R-15 Off state (FR-073)

**Decision**: one off-state test per surface: config API absent (404/503 per the gate), admin
screens and palette absent, catalog reads byte-identical to an instance without the module,
membership writes not skipped/refused, workers paused (jobs left waiting), command hook not run,
flags and rules kept; re-enable restores configuration, enqueues a reconcile of every governed
channel and a rebuild of every designated currency.

The presence-epoch recorder runs while the module is off (one Redis INCR per presence change); the
only accepted exception to FR-073's never-installed rule, because it is what lets the module
reconcile when switched back on.

## R-16 Performance verification (SC-007)

**Decision**: `backend/test/perf/product_visibility_rules/admin-list-visibility.bench.ts`
(`PERF_RUN=true`): 50 000 products / 150 000 variants / 3 currencies; unrestricted vs restricted
first page, deep page, counts, select-all, search; budget restricted p95 ≤ unrestricted p95 + 50 ms
and ≤ 300 ms (architect-set, owner may override, recorded like D-5 in
`specs/pricing/read-paths-and-performance.md`); flag refresh latency (targeted ≤ 60 s, rebuild ≤
150 s).

**Measured (T035, same run as R-5):** the predicate in isolation over `products` — count p95
**6.1 ms → 23.4 ms** restricted, deep page (offset 20 000) p95 **7.8 ms → 46.6 ms**: inside restricted ≤
unrestricted + 50 ms and ≤ 300 ms. The budget against the real catalog list endpoint is asserted when
the catalog seam lands (Phase 5a).

**Measured (T098, 2026-11-30, on `1bffb8e668`; WSL2, 20 cores / 15 GB, load average 1 – 2.6 at the
start; Postgres 16 container with fsync off; same bench, `BACKEND_TEST_WORKERS=1`):** two runs of the
whole file at 50 000 products / 150 000 variants / 3 currencies, run 2 in brackets.

- Rebuild per currency **8.9 – 9.1 s** (9.2 – 9.2 s), bound 150 s — met. Targeted change → flags
  **71 ms** (82 ms), bound 60 s — met. SC-008 assertion green.
- Predicate in isolation: count p95 **5.8 → 33.3 ms** (6.7 → 37.1), deep page **17.2 → 38.2 ms**
  (22.4 → 70.8) — met.
- The catalog admin list over HTTP (`app.inject`, platform administrator vs a role mapped to a category
  `PLN > 0` / `EUR ≥ 0` that lets 48 574 of 50 003 products through), p95 unrestricted → restricted:

  | Surface | Run 1 | Run 2 | Restricted ≤ unrestricted + 50 ms, ≤ 300 ms |
  | --- | --- | --- | --- |
  | first page (50, with total and badges) | 52.6 → 113.0 ms | 49.9 → 126.2 ms | **not met** (+60 / +76 ms); ≤ 300 met |
  | deep page (offset 20 000) | 81.4 → 90.7 ms | 69.6 → 91.9 ms | met |
  | counts (`pageSize=1`: total and badges) | 37.1 → 117.7 ms | 41.1 → 132.2 ms | **not met** (+81 / +91 ms); ≤ 300 met |
  | search (`q` over 11 111 SKUs) | 106.5 → 111.4 ms | 119.9 → 114.8 ms | met |
  | select-all (`resolve-ids`, 1 111 matches) | 71.5 → 71.8 ms | — | met |
  | global search (`catalog.product`, 12 hits) | 71.7 → 75.8 ms | — | met |

  Method of this table: 30 iterations, unrestricted then restricted in two blocks. The excess was
  later traced to the predicate running three times per restricted request (see *T098 follow-up*
  below); the deep-page row was within only because its unrestricted side pays for the offset.
- Website rule attach (`catalogue_price PLN > 0` on a new, empty channel): the preview evaluates
  **19 418 products/s** (50 003 in 2.6 s); the apply admits **115 products/s** (34 288 in 297 s; run 2
  107/s). Each admission is one governor-token membership write plus its ledger row; the two reads
  R-11 added per admitted product (`listChannelStatuses` on the transaction, `findByIds` outside it)
  were measured by an A/B on the same build (an env switch, not committed, making
  `#effectiveChannelStatus` answer `null` — the parent commit's admit path) at 15 000 products /
  10 289 admissions: apply 117.8 s and 110.3 s with the reads, 107.5 s and 106.7 s without, i.e.
  **≈ 6 % (3 – 10 %)** of the apply — under the 15 % at which they would be batched per transaction,
  so they are not.
- Against the stated bounds: FR-061 / SC-005 (a rule change on the governed channel within
  5 minutes) — the apply of 34 288 admissions took 297 s and 320 s. What dominates it is in the
  follow-up below (not the membership write, as first assumed here).
- Restricted global search p95 75.8 ms: under the constitution's 200 ms product-search target.

**T098 follow-up (2026-11-30, coordinator ruling "fix the shortfalls; the targets stay"; same
machine and container; on `c66b1ba092`).**

*Where the apply's time goes.* The bench now times the post-commit dispatch of
`sales_channels.membership_changed` to **all** its subscribers (search, page revalidation), which
`EventBus.run` awaits one by one after each batch commits. Before any change, at 15 000 products /
10 289 admissions: apply 126.0 s, of which dispatch **86.3 s (8.4 ms per event)** and everything
else 39.7 s (3.9 ms per admission). In the bench no Meilisearch answers (every upsert fails on a
refused connection after its database reads), so 8.4 ms is the floor of that cost. With a live
Meilisearch 1.11 (one run, 1 500 products, 1 031 admissions, 4 channels, after the batching below,
every Meilisearch task succeeded): apply **270.4 s, dispatch 270.2 s — 262 ms per event, 3.8
admissions/s**; `upsertProduct` waits for one Meilisearch task per channel. At that rate 34 288
admissions take about 2.5 h.

*Batching (done).* The kernel gained `addManyToChannel` / `removeManyFromChannel` (set-based, per
entity the single call's outcome, audit row and event); the apply and the reconcile write a
channel's joins and leaves per batch, the admissions ledger in one statement per batch, the
admitted channel status read once per batch. The apply's own work: **39.7 s → 1.9 s** at 10 289
admissions, **≈ 7 s at 34 288** — R-11's write estimate (20 000 in 40 – 80 s) is met for the
write path. End to end at 50 000 products / 34 288 admissions (two runs, bench default):
apply **215 s and 258 s** (160 and 133 admissions/s), of which dispatch 208 s and 251 s.
Under FR-061's 5 minutes **only because no Meilisearch answers in the bench**; with a live search
index the apply is bounded by the search subscriber (≈ 262 ms per product at 4 channels), so
FR-061 / SC-005 is **not met** for a large rule change. No batched membership event exists in
`@endora-commerce/contracts`, and `search` is not among this plan's touched owners: the consumer
side (a batched upsert, or the index updates in search's own queue as this estimate assumed) is
handed back as a decision. **Decided (owner, 2026-11-30): "Queue index updates" — R-22; `search`
joins the touched owners; T104 – T117, closed by a re-run of this bench (T117).**

*Restricted first page and counts.* `EXPLAIN ANALYZE` at 50 000 products (category `PLN > 0` /
`EUR ≥ 0`, 48 574 visible): the predicate is a parallel hash semi-join over the flags,
**≈ 22 – 31 ms per statement**, and a restricted list with no other filter ran it three times —
total 23 ms, page 27 ms, badges 31 ms — against 6 + 10 + 10 ms unrestricted (**+55 ms in the
database**). The catalog list now sums the total from the badge rows when visibility is the only
narrowing (any status / archived mode; a [PG] case compares it with `resolve-ids`' own count):
two passes, **+32 ms in the database**. Shapes measured and rejected: `union all` per currency
87 ms, `exists … or exists …` 170 ms, `count(*) over ()` on the page 52 ms, one materialized CTE
for page and badges 61 ms (more than the two statements, no parallel plan), index-only scans
forced 29 ms (no gain). The remaining cost is the predicate itself (≈ 77 000 flag rows hashed per
statement at this size).

HTTP p95, unrestricted → restricted, after the change (100 iterations, unrestricted and
restricted interleaved, so a drifting background load weighs on both — the method of the first
table above was 30 in two blocks, and its noise was ± 50 ms on unchanged surfaces):

| Surface | Run E | Run F | + 50 ms budget |
| --- | --- | --- | --- |
| first page | 54.8 → 85.0 ms (+30) | 66.4 → 108.6 ms (+42) | met |
| counts | 44.4 → 77.6 ms (+33) | 54.2 → 104.8 ms (+51) | met in E, **missed by 0.6 ms** in F |
| deep page | 75.8 → 98.5 ms (+23) | 94.7 → 119.2 ms (+25) | met |
| search | 92.3 → 121.6 ms (+29) | 103.4 → 136.6 ms (+33) | met |
| select-all | 102.3 → 111.9 ms (+10) | 83.2 → 92.3 ms (+9) | met |
| global search | 75.8 → 75.3 ms | 73.0 → 78.0 ms (+5) | met |

Every surface ≤ 300 ms. Predicate in isolation (interleaved): count 6.2 → 33.8 / 5.7 → 22.1 ms,
deep page 10.8 → 52.9 / 10.3 → 54.1 ms. Rebuild 7.7 – 9.3 s, targeted 78 – 95 ms. The counts
surface sits at the budget (+33 / +51 ms): the bench is green in run E and red by 0.6 ms in run F.

*Owner ruling (2026-11-30): accepted.* The owner accepted the restricted counts p95 delta
(**+33 / +51 ms** over runs E and F against the **+50 ms** budget) as within budget. The residual is
the visibility predicate itself — the parallel hash semi-join over the flags, run in the two passes
that remain — and the five alternative query shapes measured above (`union all` per currency,
`exists … or exists …`, `count(*) over ()`, one materialized CTE, forced index-only scans) were all
worse or no better.

*Bench fixture.* Without an `analyze` after the fixture's bulk insert, the first restricted list
request took 32 – 36 s in two runs (slowest statement: the restricted count); with it, no request
passed 0.21 s. Not reproduced outside the bench — a risk to watch after a bulk import that
precedes autovacuum's analyze.

**T117 closing run (2026-12-01, on `dcba7f416c` + the bound below; same machine, WSL2, 20 cores /
15 GB; Postgres 16 container with fsync off, Redis 7, Meilisearch 1.11 in containers;
`BACKEND_TEST_WORKERS=1`).** The whole file twice at 50 000 products / 150 000 variants / 3
currencies (runs A and B; load average 4.0 and 1.7 at the start, 1.6 – 3.7 during), and the
`PERF_MEILI=true` case alone twice (live Meilisearch, four channels): once with the bench products
on the rule's channel only, once with them also on the other three channels
(`PERF_MEILI_MEMBERS=all`, every document re-written to four indexes — R-22 item 4's worst case).

- Rebuild per currency **8.3 – 9.1 s** (A) / **8.0 – 8.2 s** (B), bound 150 s; targeted change →
  flags **84 ms** / **143 ms**, bound 60 s. SC-008 green.
- Predicate in isolation, p95 unrestricted → restricted: count 7.3 → 31.3 / 7.7 → 30.7 ms, deep
  page 11.8 → 54.1 / 8.8 → 44.6 ms.
- Catalog admin list over HTTP, p95 unrestricted → restricted (100 iterations, interleaved):

  | Surface | Run A | Run B | + 50 ms, ≤ 300 ms |
  | --- | --- | --- | --- |
  | first page | 64.7 → 107.2 ms (+43) | 50.9 → 83.9 ms (+33) | met |
  | counts | 51.8 → 89.3 ms (+38) | 52.2 → 83.6 ms (+31) | met |
  | deep page | 83.5 → 103.8 ms (+20) | 100.8 → 120.2 ms (+19) | met |
  | search | 119.6 → 165.1 ms (+46) | 98.3 → 133.1 ms (+35) | met |
  | select-all | 108.9 → 105.5 ms (−3) | 90.7 → 95.7 ms (+5) | met |
  | global search | 80.2 → 80.1 ms (0) | 98.0 → 98.8 ms (+1) | met |

- Website rule attach on the queued index path (R-22): preview **15 200 / 16 400 products/s**;
  apply **17.5 s / 17.3 s** for 34 288 admissions (1 956 / 1 977 admitted/s; was 215 / 258 s), of
  which the awaited `membership_changed` dispatch **10.3 s / 10.2 s** — `search`'s mark **0.285 /
  0.284 ms** per event (9.8 / 9.7 s in all), `catalog`'s page revalidation 0.003 ms (in A and B the
  storefront revalidator was not configured in the harness, so that figure is its early return).
  Every admitted product pending after the apply (34 288), none indexed on the dispatch path.
- **Run C** (whole file once more, the bench now pointing `catalog`'s revalidation at a stand-in
  storefront that records the posted tags, so it runs its production path; load average 1.3 – 2.0):
  apply **16.6 s**, dispatch 9.8 s, `search`'s mark **0.266 ms**, `catalog`'s page revalidation
  **0.007 ms** per event (242 ms in all). Rebuild 8.2 – 8.8 s, targeted 81 ms. HTTP p95
  unrestricted → restricted: first page +33, counts +44, deep page +18, select-all +8, global
  search +4 ms — and **search 109.0 → 160.9 ms (+51.9), 1.9 ms over the +50 ms budget** (≤ 300 ms
  met). The admin list's search path is not touched by Phase 11; it is the predicate cost of the
  accepted counts residual (owner ruling above) — runs A, B, C: +46, +35, +52 ms. *Owner ruling (2026-12-01): accepted* under the
  same ruling as the counts residual (+51 ms): the restricted search surface's p95 delta of
  +46 / +35 / +52 ms against the +50 ms budget counts as within budget.
- FR-061 / SC-005 end to end with the live index (R-22 *Performance targets*): see R-22 — confirm →
  every admitted product searchable **35.4 s** and **36.0 s**.
- `search`'s dispatch regression bound in the bench: **1.5 ms** mean per event (measured 0.255 –
  0.341 ms at 50 000; 0.67 – 0.78 ms in a cold 1 500-product run).

## R-17 Threat-model amendments (`threat-model.md`, TM-1 – TM-16)

Decisions taken from the security review; task numbers in tasks.md § *Threat-model finding → task
map*.

- **Inventory = every catalog admin route** (TM-1, TM-5): the route-inventory test derives every
  `/api/v1/admin/catalog/**` route, not only the product-id prefix; product-free routes are an
  explicit allow-list in the test. Bulk operations (`catalog/backend/routes.admin.ts:479-560`) are
  narrowed in list/detail and undo, and the worker re-checks per product at write time for the
  requester. **Rejected**: filtering operations by requester only — another admin's operation can
  still carry hidden ids.
- **Error details naming another product** (TM-2) are redacted when that product is hidden
  (`URL_KEY_TAKEN` `heldByProductId/Name`, `catalog/backend/services/url-key.service.ts:309-337`, and
  a sweep of `catalog`, `price_lists`, `sales_channels`). The residual "already taken" oracle is
  accepted and documented (TM-15). This replaces OQ-E's premise that the oracle "names nothing".
- **Scope is a required, typed argument** (TM-3): `AdminProductVisibilityScope` gains an explicit
  `system` member; the catalog admin service's reads and writes take it as a required parameter and
  an architecture test fails on an omission; predicates are the union `none | sql | deny`;
  `resolveScope` never catches; off-request work resolves the requester's scope at execution.
  **Rejected**: an optional scope defaulting to unrestricted — a forgotten call site is a silent
  leak.
- **Self-lifting roles** (TM-4): owner OQ-G 1 — roles holding a lifting permission are always
  unrestricted and unmappable (R-13); a mapped role that later gains one is reported
  `mapping_without_effect` on the overview; the configuration write routes keep a scope check as
  defence in depth (unreachable end to end, unit-tested with a stubbed scope, T020); module
  activation/deactivation audit is verified in the lifecycle ledger (T024).
- **Flags race hardening** (TM-7): marks are cleared only if older than the refresh's read start; a
  targeted refresh writes under the generation row lock; marks survive a build and are re-applied
  after the swap; a partial build is never swapped; a served generation built for another
  designation contributes no condition (fail closed for the ≤ 150 s rebuild — supersedes R-5's
  "old generation keeps serving" for the designation case); a drift poll every 2 minutes on
  `catalogueReferencePricePort.changeWatermark()` bounds a lost announcement (the nightly rebuild
  stays as last resort).
- **SQL fragments** (TM-8): column identifiers from the caller are allow-listed by pattern; a test
  checks placeholder counts; no cache of scope or fragments.
- **Other admin read paths** (TM-9): plan.md § *TM-9 surfaces*, signed off (OQ-H), FR-083 – FR-088.
- **Governor token** (TM-10): identity-checked, boot-only, never in the container, `governs()`
  failure refuses, `source` only with the token, bridge-writer inventory test.
- **Preview and evaluation** (TM-11): creator check against the session, caps on concurrent
  previews and snapshot size, Zod bounds, attribute keys re-validated at evaluation.
- **Event as hint** (TM-12): validated, never a value source, capped, coalesced rebuilds.
- **Off state** (TM-13): activation texts say restrictions lift; release note says default off
  means no restriction until enabled.
- **Client caches** (TM-14): list routes send `Cache-Control: private, no-store`; the SPA drops its
  query cache on sign-out and `401` (verified or fixed in admin-shell).

## R-18 Rule-excluded products on sales-team purchase paths (FR-090, FR-091; owner OQ-B B, Q3)

**Decision**: `productRuleGovernancePort.excludedOnlyByRule(channelId, refs)` answers, per product
(or variant), whether it is absent from the channel **only** because the channel's website rule
excludes it: the channel is governed, the product is not a member, it is active, not archived or
deleted — and its **currently stored channel status** (scope level `channel`) is not `inactive`
(owner N1: the stored value counts whenever it was written — before admission, after admission or
left over from an earlier membership; inherited / no value counts as not inactive). Per-language
statuses are never read (H2 A); they decide only storefront per-language visibility. Built from the
module's own tables, the membership port and catalog read ports only.

**External dependency (not this spec)**: a PIM connector under a "follow publish" policy writes an
inactive channel status for a product hidden in every language, which under N1 makes such a product
drop out of the sales-team paths. A separate connector spec adds a setting to stop writing that
channel status for hidden-everywhere products; nothing in this plan depends on it. Callers keep today's check and add
this one as an allowance:
- `carts`: quote → cart conversion keeps such lines (*superseded 2026-12-02 by R-24: the accepted-quote conversion is `seedBasketFromApproved`; `cart-conversion-service.ts` is 9b-C3, resolved: unchanged*), and
  checkout / order placement does not drop or refuse them **when the cart line came from an accepted
  quote** (the line's quote origin is the condition, so the storefront cart is unaffected);
- `orders`: admin order create, preview, reorder and clone-to-quote accept them; for a restricted
  user the visibility-category check (FR-037, FR-039) runs first and is unchanged.
Module off or rule detached ⇒ no channel is governed ⇒ today's behaviour. The storefront listing,
search, type-ahead and product URL still hide the product (FR-051).

**Gate**: with Phase 9a, after spec 192 merges (conversion file is in 192's diff; the order paths
share 9a's gate, which the owner kept).

**Rejected**: re-adding the product to the channel for the duration of the order (a membership write
the rule would undo, visible on the storefront meanwhile); a separate "sales channel" requirement
(OQ-B A, not chosen).

## R-19 CRM opportunity → order / quote (FR-087, analyze round 2)

**Verified at `c3e8a8755`**: the CRM module creates no order or quote itself. "Create from
opportunity" (`crm/src/admin/components/CreateFromOpportunity.tsx:32-39`) navigates to the admin
screens `/orders/new` and `/quote-requests/new`, which submit `POST /api/v1/admin/orders` and
`POST /api/v1/admin/quote-requests`; the CRM admin API only **reads** orders and quotes
(`crm/src/admin/api.ts:275,286,594,607`), and the CRM backend has no product-line write. So FR-037 /
FR-041 checks (T081, T084) and the FR-091 allowance (T093) already cover the opportunity paths; no
extra task. T080 / T083 each add one case starting from an opportunity hand-off (same request body).

## R-20 Checkpoint 1 fix round — residual risks and accepted oracles (2026-11-26)

**In-handler routes and API pre-interceptors (T041, TM-1).** The catalog's hidden-product guard
answers a hidden product before the API pre-interceptor dispatcher, except on the nine routes
`HIDDEN_ANSWERS` (now `BY_ID_ROUTES`) marks `'in-handler'` (they parse their own query or body first): there the handler
asks at its own lookup, after the dispatcher, so a pre-interceptor on one of them would receive a
hidden product's id. `catalog/src/backend/hidden-product-guard.interceptors.test.ts` scans every
`phase: 'pre'` registration in `packages/` and `backend/src` (non-test source), requires its
`target` to be a string literal (or an array of them) and refuses any that names an in-handler
route; today the only pre-interceptors are the connectors' module-activation ones. **Residual
risk:** a module outside this repository (an overlay or third-party package composed by an
instance) is not scanned; the platform validates a target only against the route table, not
against this list. Such a module would see the id of a hidden product addressed by a restricted
administrator on those nine routes — not its data. Closing it needs a platform rule (the
dispatcher skipping, or the registry refusing, these identities), which is outside this feature's
modules; recorded for the platform owner.

**Accepted: a soft-deleted product the caller's rules let through (FR-088, 2026-12-02).** Every
route `BY_ID_ROUTES` marks `ANY` (duplicate, attribute-set preview, gallery, attachments, packaging
units, variant update and delete, and the link and redirect deletes, which never read the product)
answers a deleted visible product where the detail answers `404`: the same answer an unrestricted
administrator gets. A deleted product keeps its catalogue-price facts (the flag builds read every
product row), so the oracle is real; never for a product the rules hide.

**Accepted row-write oracles (FR-082, FR-094).** A restricted administrator's price-book rows write
is answered `PRICE_BOOK_ROW_LIMIT` against the book's full row count and `PRICE_BOOK_ROW_OVERLAP`
for an overlap with a hidden product's row (that row unnamed). Both reveal that rows they cannot list
exist; both are accepted, next to the bare SKU / URL-key "already taken" answer, because row writes
on hidden products stay accepted (FR-038) and hiding them would let a book exceed its limit or hold
overlapping rows. Spec Edge Cases records the same.

**Not changed, reported (checkpoint 1 F1 inspection).** The `orders`, `categories` and `customers`
CSV adapters carry no product-keyed data (order headers only; categories; accounts), so FR-085 does
not reach them. The audit log entry of a price-book delete or duplicate keeps the full `rowCount`
(audit log is accepted as is, FR-086).

**Price-book reads addressed by a product id (coordinator decision 2026-11-27).** `GET /price-books?productId=`
(the books holding a product, with that product's `matches` rows and prices), `GET /price-books/:id/product-lines`
and `GET /price-books/base-prices?productId=` answer a restricted administrator for any product id they name,
hidden or not. They are accepted as the read side of FR-038 (price-book work addressed by product or variant id
is not narrowed; owner P4: price books are outside the catalog narrowing except the grid, export and counts of
FR-030 / FR-094). They list nothing the caller did not name, so they reveal no hidden product's id, name or count;
their only admin callers sit behind screens (product editor, grid picker) a restricted administrator cannot open
for a hidden product. The write port's `booksPricingProduct` answers as the system with full counts; it has no
consumer, and any future consumer that serves an administrator must pass the caller's scope.

## R-21 Storefront listing and search cache after a governed membership change (FR-059, FR-061; owner ruling 2026-11-30)

**Found (quickstart walk P10).** After the rule evicted a product, `/en/search?q=…` (a key visited
once, earlier) still listed it on its first request, then was correct. The storefront's listing and
search reads (`listProducts`: catalogue, category, search, home) sit in Next's Data Cache with
`revalidate: 60` under the tag `catalog:products`, and Next serves an expired entry once while it
revalidates, so an idle key answers its last stored list, however old, to its first visitor. No
backend code sent that tag: spec 163 T155 left listings to their 60 s window
(`specs/163-product-data-scopes/tasks.md`, CACHE-1). The search index itself was current (it follows
`sales_channels.membership_changed`); the product page and type-ahead were already correct. Website
rule writes go through the kernel membership port with the governor token and announce
`sales_channels.membership_changed` after commit, exactly as a manual change does.

**Decision (owner, 2026-11-30): invalidate on governed changes.** `catalog`'s
`ProductPageRevalidation` takes each `sales_channels.membership_changed` with its channel; when a
batch carries a change on a channel a website rule governs (`productRuleGovernancePort.governedChannels`,
read once per batch behind `catalog`'s presence probe of `product_visibility_rules`), it also drops
`CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS.listings` (`catalog:products`) once. So the storefront shows a
governed channel's admitted set from the next request on every surface FR-059 names (listings,
search, type-ahead, URL), and FR-061's 5-minute bound holds for the storefront too. A failed read
of the governed channels drops the tag (over-invalidating is harmless). A channel no rule governs
keeps spec 163's 60 s window. Module off: nothing is governed and the port is not asked (FR-073).
Tests: `packages/modules/catalog/src/backend/services/product-page-revalidation.test.ts`.

**Amended 2026-11-30 (R-22).** Once `search` queues its index updates, the drop at commit happens
**before** the index holds the admitted products, so a Meilisearch-backed listing or search page
re-cached in between would keep the pre-catch-up answer. `search` announces
`search.index.products_synced` (channel ids) after each drained stretch, and the same
`ProductPageRevalidation` drops `catalog:products` again when a named channel is governed (T112,
T113). The drop at commit stays: it is what makes evictions and Postgres-served listings current at
once.

## R-22 Search index updates through `search`'s own queue (FR-059, FR-061, SC-005; owner decision 2026-11-30 "Queue index updates")

**Problem (measured, R-16 *T098 follow-up*).** The website-rule apply commits its memberships per
batch in ≈ 7 s for 34 288 admissions, but `EventBus.run` (`packages/platform/src/events/bus.ts`,
`run` → `dispatch`) then awaits every subscriber of every buffered
`sales_channels.membership_changed`, one event at a time. `search`'s subscriber
(`packages/modules/search/src/backend/index.ts`, `ctx.subscribe('sales_channels.membership_changed', …)`
→ `SearchEventSubscriber.onSalesChannelMembershipChanged` →
`SearchIndexer.upsertProduct`) reads one product and then, **per channel**, enqueues one
Meilisearch task and waits for it (`search-indexer.ts`, `upsertProduct`, `awaitTask`). Measured:
8.4 ms per event with no Meilisearch answering, **262 ms per event** with Meilisearch 1.11 at 4
channels. The 5-minute bound breaks at ≈ 1 100 admissions; 34 288 take ≈ 2.5 h. R-11's estimate
assumed "index updates in `search`'s own queue"; no such queue existed.

**Upstream drift checked (2026-11-30):** `git log 7f932d0f8c..origin/master -- packages/modules/search
packages/platform/src/events packages/platform/src/kernel/sales-channels` shows only `271f1b5c55`
(version bump, `CHANGELOG.md` + `package.json`). No queue exists in `search` on `origin/master` or
on any `origin/*` branch; the module has one in-process timer (the periodic full reindex,
`backend/plugin.ts`) and no BullMQ dependency.

**Decision.**

1. **A pending set, not a job per product.** Every per-product index update `search` makes —
   `sales_channels.membership_changed` (product), `product.created.v1`, `product.updated.v1`,
   `product.archived.v1`, `product.deleted.v1`, the subtree of `category.updated.v1` and
   `searchReindexPort.reindexProducts` — **marks** the product id in a Redis sorted set owned by
   `search` (`search:index_sync:pending`, member = product id, score = first-mark time, written
   `ZADD … LT` so a re-mark keeps the oldest time); a product `sales_channels.membership_changed`
   **also** adds its `channelId` to `search:index_sync:changed_channels`, **after** the `ZADD`
   (the order item 8 relies on). The handler returns after those writes. The
   attribute-settings, embedder and full-reindex paths stay direct writes (they write index settings
   or rebuild whole indexes; they are not per-product) — but **under the drain's lease** (review
   checkpoint 4, W3; owner: fix in 202): `SearchIndexSync.exclusive` takes the lease with its
   heartbeat, moves a dead pass's in-flight ids back to pending first, runs the reindex, releases
   and wakes the drain, so no drain pass writes beside a reindex and what was marked meanwhile —
   an eviction committed during it — drains after it and is the last state written. Lease held:
   retried each second up to the caller's wait, then `SearchIndexBusy`. The periodic sweep (and its
   index-settings check) does not wait: skip and retry at the timer's 60 s poll, its existing
   cadence after a failed sweep; *Reindex products* waits 30 s then answers 503; the CLI waits
   10 min then exits 1; `searchReindexPort.reindexAll` (catalog's `search_reindex` bulk
   operation) waits 5 min, then the operation is marked failed with the `SearchIndexBusy` message
   (its existing handling of any reindex failure; no automatic retry); `attribute.updated.v1`'s
   settings rewrite waits 10 s — its subscribers are awaited after the attribute write commits —
   and is then **deferred durably** (re-review W5): the flag `search:index_sync:settings_dirty` is
   set, a `warn` with `searchIndexSettingsDeferred: true` says so, and the next drain pass — not
   idle while the flag is set — takes it (`GETDEL`) and rewrites the settings under its lease
   before draining products; a failed rewrite sets it again (`error`, same field). Inline mode has no
   drain: the work runs at once. The embedder attach/detach is not wrapped (it writes no
   document). **The reindex writes in place** (`reindexChannel` wipes the live index with
   `deleteAllDocuments`, rewrites its settings and pushes — no index swap), so the lease is handed
   to it as a guard, trusted the way the drain trusts its own (a beat finding another token, or
   45 s without a confirming beat), and asked before every wipe, settings write and push: once
   lost, the reindex stops writing, `exclusive` throws `SearchIndexLeaseLost` (also when the work
   finished but the lease was lost meanwhile) and logs `searchIndexReindexLeaseLost: true`, and the
   caller reports a failure — the bulk operation is marked failed, the admin button answers 503
   ("stopped part-way … run it again"), the CLI exits 1, the sweep logs at `error` and retries at
   its 60 s poll (re-review W4).
2. **BullMQ is the clock, the set is the state** — the shape of the platform's command-outbox drain
   (`packages/platform/src/commands/outbox/{drain-worker,wake}.ts`) and of this module's sibling
   `product_visibility_rules/src/backend/workers/website-rule-worker.ts` (fixed job ids,
   `upsertJobScheduler`). New queue `search.index_sync`: a job scheduler ticks every **10 s**, and
   a mark enqueues one deduplicated wake job (`jobId: 'search.index_sync.wake'`, `delay: 1 000 ms`,
   `removeOnComplete` / `removeOnFail` so the id is free again), throttled to one add per second per
   process. A wake dropped because the id is still active is harmless: the drain loops until the
   set is empty, and the tick is the backstop. The worker is built only where
   `searchRunWorkers && moduleQueueRedis !== undefined`, with `concurrency: 1`, attached through
   `ctx.worker` (Principle X; `module-composition.md` §5).
3. **Claim before reading.** A drain pass takes a lease (`search:index_sync:lease`, `SET NX PX
   60 000` with a random token; **heartbeat** every 15 s while the pass runs — `PEXPIRE` only if the
   value is still the token, one Lua script — so a batch waiting out
   `search.index_task_timeout_seconds` (120 s default, operator-raisable) never outlives it; released
   by token compare; a pass that cannot take it returns). Its first act as holder is to move every id
   left in the **in-flight** set (`search:index_sync:inflight`) back to pending with its original
   score: only a holder has in-flight ids, so any found there belong to a pass that died (deploy,
   out-of-memory kill, stalled job). It then repeatedly **claims** up to **500** ids — one Lua script:
   `ZPOPMIN` from pending, `ZADD` into in-flight with the same scores — calls the new batched
   `SearchIndexer.syncProducts(em, productIds)`, and on success `ZREM`s them from in-flight. Because
   the ids leave pending **before** Postgres is read, a change committed while the batch is in flight
   re-marks the product and a later batch writes the newer state. With one drainer at a time (the
   lease) and Meilisearch processing an index's tasks in enqueue order, the last state read is the
   last state written — **last-write-wins by construction, no version field**. **A lost lease**
   (review checkpoint 4): the pass hands its lease to `syncProducts`, which asks it before **each**
   channel's enqueue and stops with `SearchIndexLeaseLost` once it is lost; the pass then neither
   completes nor puts back the batch (another holder may have re-queued and claimed those ids — a
   complete would drop its claim, a put-back would duplicate it), logs `error` with
   `searchIndexSyncLeaseLost: true` and the ids, and stops; the next holder re-queues the batch
   first. The lease counts as lost when a beat finds another token, or once 45 s — the 60 s TTL less one 15 s beat, so a write started just before the cut-off still lands while the lease holds — have passed
   since the last beat that confirmed it (a beat is skipped while `search` is absent —
   `check:entry-presence` — or the event loop stalled). The payload is ids
   only; nothing in a document is taken from an event. **Ids are UUIDs** (review checkpoint 4):
   a mark drops any id without the shape of a PostgreSQL `uuid`, and a pass completes any such id
   it claims (written past `mark` by an older release or by hand) without reading it — both logged
   at `error` with `searchIndexInvalidProductIds: true` and the ids.
4. **Dedupe key = product id, not (product, channel).** `syncProducts` reconciles every channel
   index against the product's current memberships and availability, as `upsertProduct` does today,
   so one id covers every channel. **Cost**: a rule attach touching one channel re-pushes each
   product's document to every other channel it belongs to — up to 4× the documents at 4 channels
   (still one task per channel per batch). Accepted for the first cut; it is step (a) of the tuning
   ladder below (T117: not needed — the re-push measured ≈ 5 s of catch-up at 34 289
   products and four channels). Rejected: a (product, channel) key — it needs the same per-product reads, dedupes
   less, and a product leaving channel A and joining B would be two members whose order matters.
5. **`syncProducts(em, ids)`** (`search-indexer.ts`), built from the batch reads
   `reindexChannel` already uses: `products.findByIds`, `categories.listAssignmentsForProducts`,
   `textInputs`, and per channel `channelMembership.filterEntityIdsInChannel` +
   `availability.describeChannelAvailability`. Per channel it enqueues **one** `addDocuments` (the
   publishable members) and **one** `deleteDocuments` (every other id of the batch: non-member,
   unpublishable, archived, or no longer existing — so `product.deleted.v1` needs no separate
   path), then awaits the channel tasks of the batch together. `upsertProduct` /
   `deleteProduct` become `syncProducts([id])`; `reindexCategorySubtree` marks its ids.
6. **Without a queue connection, inline.** Where `moduleQueueRedis` is `undefined` — the shared test
   server (`backend/test/helpers/test-server.ts`, "undefined on purpose") and any composition that
   states it has no queue — a mark is an immediate `syncProducts([id])`, which is today's behaviour
   (issue #240's create-then-search flows keep working in the harness). The mode is one module-owned
   registration, `searchIndexSync`, so a test opts into the queued path with
   `setupBackendServer({ moduleOverrides: { searchIndexSync: … } })` built on the harness's own
   `redis`, and drives the exported `runSearchIndexSyncPass` directly — the outbox's
   `runCommandOutboxDrainTick` precedent. A test that builds a BullMQ queue closes it.
7. **Failures.** Errors keep their full detail (user rule: never reduce logged error details):
   - `SearchIndexTaskFailed` gains `meilisearchError` — the task's **whole** `error` object
     (`message`, `code`, `type`, `link`) — and `indexUid`; an HTTP-level `MeilisearchApiError` /
     `MeilisearchRequestError` is logged with its `cause` (the full response body). Every failure
     log carries `{ module: 'search', queue, indexUid, taskUid, meilisearchError, error, productIds
     (the whole batch), attempt }`: `meilisearchError` is the task's `error` object or, for an
     HTTP refusal, the response body (same shape); `error` is the whole error — **every own
     property**, recursively (`search-error-detail.ts`), its `cause` included once. Only real
     secrets are redacted (the values of `authorization`, `proxy-authorization`, `x-api-key`,
     `api-key`, `api_key`, `apikey`, `cookie`, `set-cookie`, `token`, `password`, `secret`,
     `access_token` keys in any case, in objects, `Headers` and header tuples; in every string, URL
     userinfo, `apiKey` / `api_key` / `token` / `access_token` / `password` / `secret` query values
     and the token after `Bearer `), a timed-out request's `requestInit.body` is logged as its length, strings are
     capped at 8 KB ending `…[truncated N chars]`, and nesting below 8 levels ends in
     `[nested too deep]` (review checkpoint 4). `SearchEventSubscriber`'s `defaultLogger`, which
     today keeps only `err.message`, logs the full error the same way.
   - **The engine's fault** (review checkpoint 4, W1 / W2 — classified by `isDeterministic` in
     `search-index-sync.ts`; unknown means engine): an unreachable host, a request or task wait that
     expired (`SearchIndexTaskStillRunning`), a task or HTTP error whose Meilisearch `type` is
     `internal`, `system` (e.g. no space left on device) or `auth`, an HTTP 5xx, an HTTP 4xx whose
     Meilisearch code is not document-level (`invalid_index_uid`, `missing_payload`,
     `invalid_content_type`, `bad_request`, …) or that carries no Meilisearch body at all (a
     proxy's 402 / 409) unless it is a 413, any `invalid_request` that is not about a document (a
     setting, an index), a failed Postgres read: the batch's ids are moved from in-flight back to pending with their original
     scores (`ZADD … LT`), a back-off key (`search:index_sync:retry_at`, 2 s doubling to 60 s,
     cleared on the next success) makes the following ticks wait, the pass ends. Nothing is lost;
     the set's oldest score shows the lag. The back-off records the batch's **head** (its oldest
     product) and how many passes in a row that head failed; from the fifth the failure line
     carries `searchIndexSyncStuck: true`, `headProductId`, `headFailures`, `headAgeMs` (for an
     alert).
   - **Deterministic for the batch's documents**: a task refused with a document-level code
     (`missing_document_id`, `invalid_document_id`, `invalid_document_fields`,
     `invalid_document_geo_field`, `invalid_document_vectors_field`,
     `document_fields_limit_reached`, `payload_too_large`, `malformed_payload` — the
     `meilisearch@0.57` code list) — over a task or an HTTP refusal —, any HTTP 413, or a document
     the code could not build (`SearchDocumentBuildFailed`): the batch is bisected and
     retried down to single products; a single product that still fails is **quarantined** — moved
     to the sorted set `search:index_sync:poison` (score = when), logged at `error` with
     `searchIndexPoisoned: true`, the full error and the batch's ids — and **not** re-marked (a
     poison document must not block the set); its next write re-marks it, a later successful
     write removes it from the poison set, and the periodic full reindex retries it. The pass
     summary counts it. **Backstop**: should the products refused on their own reach **two and
     more than half of the claimed batch**, bisecting stops, nothing is quarantined, the batch goes
     back with the back-off and one `error` line says so (`searchIndexSyncPoisonBackstop: true`,
     `refusedProductIds`) — that is something about every document, not a few bad ones. A single
     refused product (a one-product batch included) is always quarantined, so one bad edit never
     wedges the queue. A small batch (two or three) with two bad products would trip the backstop on
     every pass: once the same head has failed five passes in a row (the stuck threshold), a trip
     quarantines the products refused on their own after all, puts the rest back without a
     back-off and logs one `error` line with both `searchIndexSyncPoisonBackstop` and
     `searchIndexSyncStuck` (re-review W2). The threshold reading "≥ 2 and more than half" was
     accepted at the re-review.
   - `ModuleDisabledError` from a gated port (`catalog` off): `rethrowIfModuleDisabled` first in
     the catch (`check:port-catches`); the ids are put back; the worker's work gate stops the pass.
8. **Post-sync announcement.** The drain emits **`search.index.products_synced`**
   (`{ eventId, occurredAt, channelIds, productCount }`, schema in `packages/contracts/src/search.ts`)
   with **only the channels a product membership change named** (`changed_channels`, item 1) —
   never every channel a document was written to, which would drop the listing tag on every product
   save and every PIM sync once one channel is governed; a stretch with no membership change
   announces nothing. While draining, at most once per 30 s it announces the current
   `changed_channels` without clearing them. When a pass ends it `SPOP`s all of `changed_channels`
   **first**, then reads the pending `ZCARD`: zero ⇒ announce them; non-zero ⇒ put them back and go
   on. Because a mark writes pending before its channel, a channel popped while its product is still
   pending is always seen as non-empty, and a channel added after the pop waits for the next empty
   set — no channel is announced before its products are indexed, none is lost. `catalog`'s
   `ProductPageRevalidation` (R-21) subscribes and drops `catalog:products` when a named channel is
   governed — the same `#touchesGoverned` read as for `sales_channels.membership_changed`. Without
   it, the tag R-21 drops at commit is dropped **before** the index holds the admitted products,
   and a listing or search page re-cached in that window would keep the pre-catch-up answer for
   an idle key (R-21's finding). Like `price_lists.catalogue_prices_changed` (TM-12), the event is a
   hint: the consumer reads only channel ids, and over-invalidating is harmless. Inline mode emits
   nothing (the index is current when R-21's own drop runs).
9. **Observability.** Each non-idle pass logs `info` `{ drained, batches, poisoned, pending,
   oldestPendingAgeMs, durationMs, channelIds }`; `warn` when `oldestPendingAgeMs` exceeds 4 min
   (the catch-up target below). An idle tick reads `ZCARD` and enters no system scope (the outbox
   rule, issue #120's escape-hatch audit row).

**Module off (Principle XVII, `module-activation.md`).** `search` off: `ctx.subscribe` drops the
events, so nothing is marked; `ctx.worker` pauses the drain; marks already pending stay in Redis and
drain on re-enable (state-based, so a late drain writes current state). Changes made while off are
caught by the periodic full reindex, exactly as today. `product_visibility_rules` off changes
nothing here. Hard uninstall leaves the `search:index_sync:*` keys (ids only); accepted.

**Durability (accepted risk).** The set is as durable as the Redis every BullMQ queue already
depends on (PVR's apply jobs included). The events that mark it are in-process and post-commit, so
a mark cannot be more durable than its source: a crash between commit and dispatch loses the event
today too. A lost set (Redis flushed) is repaired by the periodic full reindex
(`search.reindex_interval_minutes`, default 10); an operator who set it to 0 repairs with *Reindex
products*, and the operator documentation says so (owner, 2026-11-30, Q-S4: accepted risk, to be documented — T115). Rejected: a `search`-owned Postgres table — a commit per mark outside any transaction
(the subscriber runs after commit) is ≈ 1 – 5 ms with `fsync` on (**estimate**, not measured), i.e.
34 – 170 s on the dispatch path for 34 288 admissions, plus a migration and a tenancy
classification, for durability the in-process event cannot give anyway.

**Consistency window and how reads tolerate it.**

| Read | During catch-up after a governed change |
| --- | --- |
| Storefront PDP / URL, listings served from Postgres | current from commit (membership read live; R-21 drop at commit) |
| Storefront search, type-ahead, Meilisearch-backed listings — **evicted** product | never shown: every hit is hydrated through `catalogProductAvailabilityPort.filterAvailable`, which applies the live membership (`catalog/.../product-availability.service.ts`); `matchingProductIds` counts in Postgres. **Residual**: Meilisearch facet counts and `estimatedTotalHits` may include it until its batch drains (a count, never a name, price or URL) |
| Same — **admitted** product | absent until its batch drains, then shown from the next request (post-sync tag drop, item 8). Absent is FR-059's safe direction |
| Admin reads | unaffected (`catalog`'s Postgres; admin global search is `catalog`'s provider) |
| Harness / no queue connection | as today (inline) |

**Performance targets.**

- **Commit** (rule confirm → apply job returns, every membership committed and dispatched), 50 000
  products / 34 288 admissions, the T098 bench with the queued path: **asserted < 300 s** (FR-061 /
  SC-005); **target ≤ 60 s** — **estimate**: ≈ 7 s writes (measured) + 34 288 × (`ZADD` + `SADD` ≈
  0.1 – 0.3 ms + the throttled wake + `catalog`'s revalidation subscriber, **never timed alone**).
  The dispatch per `sales_channels.membership_changed` is measured **per subscriber** by T114
  (today 8.4 ms floor / 262 ms live, all subscribers together); T117 fixes a regression bound for
  `search`'s subscriber from that measurement (expected ≤ 2 ms — an estimate until then), so a
  return to a per-product Meilisearch wait fails the bench.
- **Index catch-up** (apply returned → pending and in-flight sets empty, every task succeeded),
  live Meilisearch 1.11, 4 channels, 34 288 products: **target ≤ 4 min**, so confirm → storefront
  search current stays inside FR-061's 5 minutes with the commit at ≤ 60 s. **The bound the bench
  asserts is the end-to-end one**: rule confirm → set empty **≤ 300 s** (T114, `PERF_MEILI=true`);
  the two partial targets are recorded, not asserted, so a 60 s / 4 min split cannot pass at 9 min. **Estimate**: 69 batches × (≈ 0.5 s
  reads + 1 – 3 s for one 500-document task per channel) ≈ 1.7 – 4 min — unmeasured. If the
  measurement misses, in this order: (a) **channel-scoped writes** — keep each id's hinted channels
  beside the mark (a membership change names one; any other event means "all") and write only
  those, removing item 4's up-to-4× re-push; (b) pipeline — enqueue batch *k + 1*'s tasks before
  awaiting batch *k*'s (safe: one drainer, per-index FIFO); (c) raise the batch to 1 000. If it still
  misses, the owner wording fallback (plan.md Q-S1) applies rather than a silent miss.
- **Steady state** (one product edit or admission): indexed ≤ 1 s wake + one batch; **target p95 ≤
  5 s**, worst case one 10 s tick when a wake is lost.
- **Measured (T117, 2026-12-01; replaces the estimates above; machine and containers as R-16's
  T117 closing run).** 50 000 products, a website rule admitting **34 289** on a new channel, four
  channels, Meilisearch 1.11, the drain driven by `runSearchIndexSyncPass` (one pass, 69 batches of
  500):

  | Bench products on | Commit (confirm → apply returned) | Catch-up (apply → set empty) | Confirm → set empty | Documents written per index |
  | --- | --- | --- | --- | --- |
  | the rule's channel only | **20.5 s** | **14.9 s** (2 297 products/s) | **35.4 s** | 34 289 into the governed index; the other three delete 34 286 ids each (3 written) |
  | all four channels | **16.2 s** | **19.8 s** (1 733 products/s) | **36.0 s** | 34 289 into each of the four |
  | the rule's channel only, `catalog`'s revalidation on its production path (run 3) | **15.9 s** | **15.9 s** (2 161 products/s) | **31.8 s** | as the first row |

  Every Meilisearch task succeeded (0 failed of 69 – 70 per index), nothing quarantined, no
  `error` line, no lag `warn`, one `search.index.products_synced` naming the governed channel, and
  the governed index held every admitted product; in run 3 `catalog` then dropped
  `catalog:products` at the stand-in storefront (asserted). Load average at the start of the three
  live runs 7.2 (right after a type-check), 2.5 and 1.2. Run 3's catch-up includes a 1.5 s wait for
  the apply's own page revalidation to settle. The live case ran alone (`-t`): four channels; in a
  whole-file run it is five (the attach case's channel stays). 34 289 rather than 34 288 because
  the targeted-price case, which zeroes one product's PLN price, did not run. Against the targets: commit ≤ 60 s **met**,
  catch-up ≤ 4 min **met**, end to end ≤ 300 s (asserted) **met** with ≈ 8× margin. The re-push of
  item 4 costs ≈ 5 s here, so **the tuning ladder was not needed** (no step applied). Not measured:
  the steady-state p95 (one product), and the catch-up on a Meilisearch with fewer resources than a
  20-core development machine — the drain's 4-minute lag `warn` is the production signal.
  `search`'s dispatch per event on the queued path: **0.255 – 0.341 ms** (estimate was ≤ 2 ms); the
  bench's regression bound is 1.5 ms.

**Test strategy.**

- Unit, no services (`packages/modules/search/src/backend/services/*.test.ts`): `syncProducts`
  over a fake Meilisearch client (one add + one delete task per channel per batch; missing,
  archived, non-member ⇒ deleted; tasks awaited; `SearchIndexTaskFailed` carries the whole error);
  the pass over an in-memory store with a clock (dedupe; claim-before-read — a mark during a batch is
  re-synced by the next; put-back keeps the oldest score; back-off honoured; lease excludes a second
  pass, the heartbeat keeps it through a batch longer than its TTL, release by token; in-flight ids of
  a dead pass re-queued by the next holder; bisect only for a deterministic failure (document-level
  code from a task or an HTTP refusal, any HTTP 413, a document build error) and quarantine the one poison
  document with its full Meilisearch error, the backstop backs off instead, any other
  `invalid_request`, an `internal` / `system` / `auth` failure or a 5xx puts the batch back, the
  fifth failure of one head is logged as stuck;
  idle tick enters no scope; announcement names only membership-change channels, throttled to 30 s,
  sent on empty, none for a stretch of product edits; inline mode syncs at once); every
  per-product subscription marks; `defaultLogger` logs the full error.
- **[PG]** (Postgres, Redis, Meilisearch — `pnpm run dev:infra:test`):
  `backend/test/integration/search/index-sync-queue.test.ts` — queued mode through
  `moduleOverrides`: a membership add (plain `addManyToChannel` on an ungoverned channel — the
  governor token is private to `product_visibility_rules`) is not in the index until a pass runs, then is; a remove is
  deleted; `search` off ⇒ nothing marked, the worker's work gate refuses (off-state case); an
  unreachable engine ⇒ ids kept, error log carries the Meilisearch detail. The Redis store's
  `ZADD LT` / `ZPOPMIN` / lease semantics against the real Redis in the same file.
- `catalog`: `product-page-revalidation.test.ts` — the new event drops the listings tag for a
  governed channel, not for an ungoverned one, and asks no port while `product_visibility_rules` is
  off.
- Perf: the T098 bench on the queued path (commit asserted, dispatch measured per subscriber) and,
  with a reachable Meilisearch (`PERF_MEILI=true`), confirm → empty asserted ≤ 300 s, the catch-up
  timed by driving passes to empty.

**Rejected.** (a) **One BullMQ job per product** (`jobId` = product id) — dedupes, but an OSS BullMQ
processor takes one job at a time, so batched upserts would need BullMQ Pro groups (a paid
dependency) or a hand-built batcher on top; 34 288 jobs of Redis bookkeeping for ids alone. (b)
**The command outbox** (`specs/176-command-hooks-outbox/`) — its unit is one Command execution × one
`afterCommit` handler, written in the Command's transaction; membership writes come from the kernel
membership service, not from a hookable Command, and the outbox batch is 50 rows delivered one at a
time. (c) **A batched membership event in `@endora-commerce/contracts`** — fewer events, but the
subscriber would still run inside the apply's dispatch and wait for Meilisearch; it changes a kernel
event every consumer reads. (d) **Not awaiting in the subscriber** (fire-and-forget upserts) —
unbounded concurrency against Meilisearch, no retry, no order, errors with no owner. (e) **Making
`EventBus` dispatch concurrent or unawaited** — a platform-wide semantic change (D-93's ordering of
deferred work before events) for one consumer's cost. (f) **Queueing only the membership event** and
keeping `product.*` inline — two writers: an inline upsert of state S2 can land before a drain's
write of S1 read earlier, and nothing re-marks the product, so the stale document stays until the
next sweep. One writer is what makes item 3 hold.

## R-23 Where the order and quote line checks live after spec 192 (FR-037, FR-039, FR-041, FR-042; owner answers 2026-12-02 Q1 – Q4)

Measured on `feat/193-product-visibility-rules` at `cc7bd1af46` (contains `master` `ba325b30f8`, spec 192
merged in PR #2009).

**Decision 1: the refusal is raised by `product_visibility_rules` itself.** The port gains
`assertLinesInCategory(scope, lines[{ productId, variantId?, path }])` (contracts/ports.md §1). It runs
`checkLines` and throws `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details = [{ path }]` for each
offending line, in input order. The details carry the path only: no category, price, flag or
product name (TM-15). The degrading shell `createDegradingAdminProductVisibility`
(`CON/product-visibility.ts:197`) resolves without asking the port when the module is absent or the
scope is `system` / `unrestricted`. A `no_category` scope refuses every line, failing closed like
`checkLines`.
*Rationale*: there is one raise site and one details shape for four callers in two modules, so the
callers cannot drift apart. The code is declared in `PVR/manifest.ts` `errorCodes` and routed to PVR's
bundle; with the module off it is never raised. *Rejected*: (a) each consumer builds its own `HttpError`
from `checkLines`. That gives four raise sites, and a consumer could leak the category name into
`details`. (b) A code owned by `orders` and by `quote_requests`. One code cannot have two owners in
the routing ledger (`BT/fixtures/error-code-routing/reference-ledgers.ts`).

**Decision 2: quote lines are checked inside the two operator Commands' `run`, not in a command
hook.** The two Commands are `makeCreateOnBehalfCommand` (`quote_request.create_on_behalf`) and
`makeModifyQuoteRequestCommand` (`quote_request.modify`), both in
`quote_requests/backend/commands/quote-request-admin-commands.ts` (lines 652 and 407).
`QuoteRequestAdminCommandDeps` (`:96`) gains `productVisibility`.
- **Create** checks every line (all are new, Q2). The check sits after `operatorLineProducts`
  (`:732`) and before the custom-field merge and numbering. The file's own rule applies: "every
  refusal comes before anything is numbered or written". `path = items.<i>` is the body index.
- **Modify** checks after `pairLines` (`:473`), and after `planLineGrouping`, which refuses a
  foreign group first. It runs before `em.remove(existing)` (`:498`). Line `i` is checked iff
  `paired[i] === null` (new, Q2), or its effective variant differs from the paired row's. The
  effective variant is `body.items[i].variantId` when the key is sent, else the row's. A by-id
  pairing (`line-carry-over.ts:132`) accepts a different variant of the same product, which is the
  Q4 case. A line with `splitFromId` is unpaired, so it is new and checked: an out-of-category
  product cannot be added again by splitting its line (FR-042, US3-2 "adds the same product in a
  new line").
  **Every checked line is judged on the variant it will be stored with**: the variant the write loop
  (`:500` on) computes. That is `body.items[i].variantId` when the key is sent, else the paired row's,
  else, for a `splitFromId` line, the split-from row's, else `null`. `checkLines` with no variant
  judges the product by any of its variants (FR-005). Passing the body's absent variant would
  therefore let an inherited non-qualifying variant through.
  A paired line with an unchanged variant is not checked, so quantity, price and removal stay
  free (FR-042).
- **Share** (`quote_request.share`, `commands/share-command.ts`) is not touched. No hook and no
  check (Q1).
- **Actor** (*amended 2026-12-03, owner decisions D2, D3; security review 3a*): the operator is a
  named `QuoteRequestOperator` — `{ kind: 'admin', adminUserId }` or `{ kind: 'system' }` — and the
  scope is `lineCheckScope(shell, operator)`: the named `system` scope without asking anyone, an
  administrator's through `scopeFor`. `quoteRequestCommandPort` decides the operator from the ambient
  actor in `services/command-port-operator.ts`: an administrator, an impersonating one included
  (`actorAdminUserId` is the real administrator), is `admin`; an administrator context with no id
  throws; an API key, a worker or another system context is the named `system` (D2). A **customer
  context that is not an impersonating administrator is never read as the system**: it is refused
  `403 FORBIDDEN` for every method before anything is read (D3, FR-095; R-25 decision 1). Nothing
  infers the system from a missing administrator id. This matches the `system` member of the scope
  union (TM-3), not an "unrestricted" default.
- **Coverage**: the admin route (`routes.admin.ts:160`, `:176` → `RfqAdminService` `:888` and modify) and
  `quoteRequestCommandPort.create` / `.update` (`services/quote-request-command-port.ts:74`, `:83`) both
  build these Commands, so every operator entry is covered. The CRM hand-off is the admin route (R-19).

*Rationale*: the existing / new decision exists only inside `run`, where `pairLines` runs against
the locked rows. *Rejected*:
- (a) A `beforeCommit` hook from `product_visibility_rules`. Neither action is in
  `QUOTE_REQUEST_HOOKABLE_ACTIONS` (`CON/quote-request-hooks.ts:139`: `create`, `resubmit` and `share`
  only), so declaring them would be a published contract change. Its hook data would have to carry
  the pairing result. The hook would run after the business id is numbered and after the stored rows
  are replaced, so the new / existing split could no longer be recomputed. Composition also refuses
  it: a hook module's manifest `dependencies` must reach the owner, and PVR's do not include
  `quote_requests` (`PVR/manifest.ts:57`). Adding that edge would make PVR require `quote_requests`.
- (b) The route. It misses `quoteRequestCommandPort`, and it runs before pairing.
- (c) A wrapper in `RfqAdminService`. It also misses the port, and it duplicates pairing.

**Command-hook ordering (the boot-time `commandHookOrder` requirement)**: this phase registers **no**
command hook. PVR's only hooks stay the six `beforeCommit` reactivation hooks on catalog actions
(`PVR/backend/index.ts:287-294`). Nothing is added on `quote_request.create`, `.resubmit` or `.share`,
so no `commandHookOrder` entry is needed and no other module's hook order changes. If a later change
ever puts a PVR hook on a `quote_requests` action, it first needs the dependency edge above.

**Decision 3: order paths are checked in `orders`' services, before anything is written.**
- **Admin create**: `OrderCreationAdminService.create` (`orders/backend/services/order-creation-admin-service.ts:136`).
  The check runs after `assertNoArchivedProducts` (`:196`), before the custom fields, the inline
  addresses and the working basket. The only caller is the route (`routes.ts:856`, built in
  `plugin.ts:650`). The API-key order intake (`order-api-intake-service.ts`) does **not** pass
  through it: it calls `cartService.addItems` and `placeOrder` itself (`:385`, `:392`). It is an
  integration path, not an admin one, and stays unchanged (no check, no allowance).
- **Preview**: the route `routes.ts:876`. The check runs after `assertCustomerInScope` (`:886`) and
  before any price or membership read. It is the same refusal as create (FR-039), not a per-line
  `messages` entry.
- **Admin reorder**: `OrderReorderService.reorder` (`services/order-reorder-service.ts:72`) takes a
  **required** `lineCheck: OrderLineCheck` (`orders/backend/services/admin-product-visibility.ts:78`:
  `AdminLineCheckOperator | { kind: 'buyer' }`). The admin route (`routes.ts:1498`) passes
  `{ kind: 'admin', adminUserId }`; the buyer route (`:1476`) passes `{ kind: 'buyer' }`, whose lines
  are not checked (FR-039, FR-097). The check runs after `loadArrangedOrderLines` (`:99`) and before
  `cartWrite.replaceItemsForCustomer`. `<i>` is the index of the order line in display order, the
  order `GET /admin/orders/:id` lists. *(As built in 9a-1; the first draft named an optional
  `operatorAdminUserId`, removed in review 3a so no caller can reach an unchecked write by leaving
  something out.)*
- **Admin clone-to-quote**: the required `CloneOptions.lineCheck` — the admin route (`routes.ts:1523`)
  passes `{ kind: 'admin', adminUserId }`, the buyer route (`:1540`) `{ kind: 'buyer' }`; an
  `actor: 'operator'` clone with the buyer's line check is refused. `OrderCloneToQuoteService.clone` (`services/order-clone-to-quote-service.ts:56`) checks
  after `loadArrangedOrderLines` and before `rfq.createForCustomer`, with `<i>` as for reorder. This
  path does not reach `quote_request.create_on_behalf`, so Decision 2 does not cover it.

The ports are wired like `inventory`'s (`inventory/backend/services/admin-product-visibility.ts`): a
module-local shell over `createDegradingAdminProductVisibility` with the presence probe
`effectiveState.isPresent('product_visibility_rules')`, and a `degrades-without` manifest entry in
`orders` and in `quote_requests`. A call made while the module is present is not caught
(`check:port-catches`).

**Decision 4: the marker is a product fact from the flags on lists and a live fact on quote
lines.**
- The admin product list rows and the product detail carry `noFixedPrice?: true` from a new port
  read, `noFixedPrice(scope, { productIds })`. It reads the same flags tables (`has_positive`) that
  narrow the list. The list row is visible because of the flags, so the marker must come from the
  same generation. If it came from a live read, a row could show the marker for a state the list
  does not reflect yet.
- The admin quote line projection (`quoteRequestItemSchema`, `CON/quote-requests.ts:46`, admin
  replies only) carries `noFixedPrice?: true` from `checkLines`, which is live (R-8).
- The server sends the product fact. The display rule of Q3 is the screens': shown while the line
  has no agreed price above 0, hidden once it has one. It is applied where the operator types the
  price, so the marker follows the field without a round trip.
- *Rejected*: (a) the server omits the field on priced lines. The create screen holds unsaved lines
  and must hide the marker as the price is typed, so the rule would live in two places. (b) Variant
  rows (`/variants`) gain the field. No quote screen offers a variant chooser: `RfqCreatePage.tsx` and
  `RfqDetail.tsx` mount `ProductPicker` / `ProductBrowserDialog` for products only. A variant reaches
  a quote line only through the API or a customer's line, where the line projection carries the
  marker per variant.

## R-24 The sales-team allowance for rule-excluded products (FR-090, FR-091; owner OQ-B B, Q3, N1, H2 A)

> **Re-measured at `f584b49da2` (2026-12-04, after the merge of `origin/master`; R-26 decision 4).**
> The line numbers below are those of `cc7bd1af46`; plan.md § *Sales-team allowance* and tasks.md
> Phase 9b carry the current ones. Three statements below are **corrected** there:
> - `addItems` asks availability only in `#resolveLine`. `cart-minimums.ts:395` is
>   `assertCartMeetsMinimums`, which only submit-for-approval calls. The batch minimums inside
>   `addItems` (`#judgeBatch`) read no availability.
> - Placement is now one Command (`order.place`). Its availability read precedes the quote vouch
>   inside the Command's `write`, so 9b moves the vouch first.
> - The cart view's own availability read (`carts/backend/routes.ts:521`) is a caller too.

**Measured**: every place that decides "this product is purchasable on this channel" on the paths of
FR-090 / FR-091. Two seams answer it.

1. **Membership read directly**:
   - `carts/backend/services/cart-conversion-service.ts:245`: `productIdsInRequestChannel` in
     `createCartFromQuoteRequest` (`:203`, route `POST /api/v1/cart/from-quote-request/:id`,
     `carts/backend/routes.ts:963`). This path copies **any** shared quote's products into the cart at
     the buyer's current list prices. It checks no `Approved` status, stamps no `quoteRequestId` and
     carries no agreement (`addItems`, `:275`). It is therefore **not** the conversion of an accepted
     quote, and its lines cannot be vouched as quote lines later. Owner answer 9b-C3 (2026-12-02): it is not.
   - `orders/backend/routes.ts:993`: the admin preview's `filterEntityIdsInChannel`.
2. **`catalogProductAvailabilityPort.filterAvailable`** (`catalog/backend/services/product-availability.service.ts:228`,
   SQL `product-availability.sql.ts:92`). This rule requires membership (`p.id in (members)`) and an
   effective status `coalesce(cl.status, c.status, ap.status) = 'active'`, so the **per-language**
   status at the scope language counts. That contradicts H2 A for a rule-excluded product. The
   callers on these paths are:
   - `carts/backend/services/cart-service.ts:1057` (`#resolveLine`, every add, including admin
     create's working basket and conversion's `addItems`);
   - `carts/backend/services/cart-minimums.ts:395` and `cart-approval-service.ts:215` (basket reads
     and approval);
   - `orders/backend/services/order-service.ts:1634` (total preview) and `:2136` (`placeOrder`), both
     through `placement-minimums.ts:152` `availableOnly`;
   - `orders/backend/routes.ts:1005` (admin preview);
   - `quote_requests/backend/services/rfq-service.ts:299` (`createForCustomer`, the operator's
     clone-to-quote).

   Paths with **no** channel filter today, verified:
   - `OrderReorderService.reorder` (owner ruling of 2026-08-21, comment at `:112`). Its
     `dropUnorderable` re-prices through `repriceLinesForCustomer` (`cart-service.ts:1493`), which
     reads prices and no membership;
   - `RfqService.seedBasketFromApproved` (`rfq-service.ts:1238`, used by the buyer's convert and the
     admin's `prepare-customer-basket`, `rfq-admin-service.ts:720`);
   - `cartWritePort.replaceItemsForCustomer` (`carts/backend/services/cart-read-port.ts:105`).

   These seed a basket without asking. The refusal comes later, at the basket reads and at
   placement.

**Decision: one allowance, owned by `catalog`, asked for explicitly by the caller.** The scope
`ProductAvailabilityScope` (`CON/product-scopes.ts:365`) gains the additive optional field
`admitRuleExcluded?: true`. When it is set and `product_visibility_rules` is present, catalog's
`filterAvailable`:
1. runs today's statement;
2. for the ids it dropped, asks `productRuleGovernancePort.excludedOnlyByRule(channelId, ids)`
   (catalog already declares that port `degrades-without`, T070);
3. re-checks only the ids answered `true` with a sibling condition,
   `ruleExcludedAvailabilityCondition`. That condition is today's rule with the membership clause
   removed and the status taken as `coalesce(c.status, ap.status)`: the channel row, never a
   language row (H2 A, N1). Not deleted, not archived, publication window and audience apply
   unchanged.
4. answers the union.

Without the flag, or with the module absent, nothing changes (FR-073).

**What "as if the product were on that channel" keeps (FR-090)**: everything a member would be
refused for, except the per-language status (H2 A). This includes the publication window and the
audience. A rule-excluded product restricted to another organisation, or outside its window, is
absent for another reason and is dropped as today.
**9b-C1 — resolved 2026-12-02 (owner)**: confirmed; only the website rule is bypassed (spec.md
*Session 2026-12-02*, FR-090).

**Owner answers for 9b (2026-12-02; all resolved)**:
- **9b-C2 — resolved: no, as today (the exception covers only the accepted-quote conversion)**. A customer's checkout of a cart an operator **reordered**
  (FR-091), holding a rule-excluded product. Q3 names checkout only for a converted quote. The planned
  default is today's behaviour: the reorder seeds the line, and the customer's placement refuses it
  as an out-of-channel product, because the line has no quote origin. T090 pins the seeding and, so that an answer changing it shows, the customer's refusal at placement.
- **9b-C3 — resolved: not an accepted-quote conversion, as today**: the buyer's `POST /cart/from-quote-request/:id`, which copies a
  quote's products into the cart at list prices with no agreement. Is it a "conversion of an accepted
  quote" under FR-090? The planned default is no: today's behaviour. Its lines carry no quote binding
  that placement could vouch for, so keeping them would let a buyer's ordinary cart line hold a
  rule-excluded product.

**Who asks, and on what condition (callers own the "when", catalog owns the "what")**:

| Path | Caller change | Condition |
| --- | --- | --- |
| **Conversion of an accepted quote**: the buyer's convert-to-order and the admin `prepare-customer-basket` (`rfq-service.ts:1212` → `seedBasketFromApproved` `:1238` → `replaceItemsForCustomer` with `sourceQuoteRequestId`) | none at seeding: no channel filter; the lines carry `quoteRequestId` and the agreement; covered by the rows below | `Approved` quote (checked at `:1243`) |
| Buyer's `POST /cart/from-quote-request/:id` (`cart-conversion-service.ts:203`, `:245`) | **none in this plan**: today's behaviour (9b-C3 resolved 2026-12-02) | — |
| Basket reads and approval (`cart-minimums.ts:395`, `cart-approval-service.ts:215`) and the cart view | `availableRecords` asks a second time with the flag, for the products of lines whose `quoteRequestId` is set | the line carries `quoteRequestId`. Its only writer is `replaceItemsForCustomer` with `sourceQuoteRequestId` (`cart-read-port.ts:105`, issue #167); no buyer route writes it |
| Placement (`order-service.ts:2136`) and total preview (`:1634`) | `availableOnly` gains `admitRuleExcludedIds`; ids of lines bound to the **vouched** source quote are admitted | the quote origin is verified by placement's existing vouching (`#quoteCommitmentRefusal` `order-service.ts:1727`, `#vouchedQuoteRequestSource` `:1798`, issue #167): a line whose claimed quote does not vouch gets no allowance |
| Admin order create (`order-creation-admin-service.ts:136`) | `addItems(..., { admitRuleExcluded: true })` for the working basket. The option reaches the one availability read inside `addItems`, `#resolveLine` (`cart-service.ts:1057`); the batch minimums re-use the vetted products and read no availability (corrected 2026-12-04, R-26 decision 4). Plus the `placeOrder` option `admitRuleExcluded: true` (admin create only, beside `atChannelDefaultLanguage`) | the caller is the admin create service |
| Admin preview (`routes.ts:993-1010`) | non-members re-asked with the flag and treated as members; `filterAvailable` with the flag | always (operator route) |
| Admin reorder (`routes.ts:1483`) | none: reorder has no channel filter and its re-pricing reads no membership (verified); the seeding is a test case. Whether the **customer's checkout** of that cart keeps the line is answered: it does not (9b-C2, 2026-12-02) | — |
| Admin clone-to-quote (`routes.ts:1507` → `rfq-service.ts:299`) | `RfqCustomerPort.createForCustomer` option `admitRuleExcluded: true`, passed only when `actor: 'operator'` | operator actor |

**Rationale**: the availability rule is `catalog`'s (`carts/backend/services/cart-availability.ts`
says so: "nothing here tests a status, a window or an audience"). An allowance computed at each
caller would have to re-implement the window, the audience and the channel status, and it would
drift. The port stays the single definition of "excluded only by the rule" (contracts/ports.md §2),
and catalog is already its consumer.

**Rejected**:
- (a) A union at each caller (`available ∪ excludedOnlyByRule`). `excludedOnlyByRule` reads neither
  the audience nor the window, so a product restricted to another organisation would be admitted.
  That is "absent for another reason", which FR-090 says to drop.
- (b) Catalog computes "governed and not a member" in SQL without the port. That duplicates the
  port's N1 definition.
- (c) A new purchase-path port on `product_visibility_rules`. It would be a second availability
  rule.
- (d) Adding `carts` / `orders` → `product_visibility_rules` edges. They are not needed once catalog
  holds the allowance.

**Off / detached**: no channel is governed, `excludedOnlyByRule` answers `false`, and every path is
today's (FR-073, FR-058).

## R-25 Who the line checks apply to, and the two ways around them (FR-095 – FR-103; owner decisions 2026-12-03 D1 – D5, D7 – D10, P1 – P4)

Measured on `feat/193-product-visibility-rules` at `920f022807` (block 9a-1 built). Paths as above;
`CON/` is `packages/contracts/src/`, `BT/` is `backend/test/`.

**Decision 1: the customer refusal lives in `quote_requests/backend/services/command-port-operator.ts`,
and the operator is decided first in every port method** (FR-095, D2, D3, P3).
- `commandPortOperator` maps the ambient `CommandActor` (`platform/src/commands/actor.ts:26`):
  - `actorAdminUserId !== null` ⇒ `{ kind: 'admin', adminUserId }`. An impersonation context sets
    `actorAdminUserId` to `impersonation.realAdminUserId` (`actor.ts:28-34`) with `kind: 'customer'`,
    so an impersonating administrator is judged as that real administrator (US5-8);
  - `kind === 'admin'` with no id ⇒ throws, as built in 9a-1;
  - **`kind === 'customer'` with no administrator ⇒ `403 FORBIDDEN`** (new): an existing code, no
    `details`, no refusal token — the platform sentence for `FORBIDDEN` applies. It is the port's own
    authorisation, not a visibility rule, so it is decided without asking `product_visibility_rules`
    and holds whatever that module's state (P3);
  - anything else (`system`, an API key) ⇒ the named `{ kind: 'system' }` (D2).
- Today every method of `QuoteRequestCommandService` (`services/quote-request-command-port.ts`)
  parses its input, and `#options` validates `source`, **before** `this.deps.operator()` runs. FR-095
  says "before it reads or writes anything", and a customer context must learn nothing — not even
  whether its body is well formed. So each method resolves the operator as its first statement and
  passes it on; `#options` takes the resolved operator.
- *Rationale*: the operator is already decided in this one function for all seven methods
  (`create`, `update`, `setCustomFieldValues`, `assign`, `approve`, `cancel`, `sendDocument`), so a
  refusal there covers "every method" by construction, including methods added later.
- *Rejected*:
  - (a) a check in each method — seven places that can drift;
  - (b) treating the customer as the system (today) — D3;
  - (c) gating on `product_visibility_rules` — P3 says the refusal is not a visibility rule;
  - (d) a `401` — the caller is authenticated; it is not allowed.
- **Callers in the tree**: none. `quoteRequestCommandPort` is provided (`quote_requests/backend/index.ts:718`)
  and named as `custom_fields`' aggregate port (`CON/custom-fields.ts:119`), but no module resolves it
  at `920f022807`. The refusal therefore changes no in-tree path; it is a behaviour change for
  composers' overlay modules (upgrade note, P4). Its test drives the port under a customer
  `TenantContext` directly.

**Decision 2: one restriction predicate, read through the existing degrading shell.** `CON/product-visibility.ts`
gains `isRestrictedAdmin(shell, adminUserId): Promise<boolean>` = `narrowsAdminProducts(await
shell.scopeFor(adminUserId))`: `restricted` and `no_category` (fail-closed) are restricted (FR-023,
the glossary's "restricted includes fail-closed"); `system` and `unrestricted` (platform
administrator, self-lifting, mapped unrestricted, unmapped non-fail-closed — FR-100) are not. The shell
(`createDegradingAdminProductVisibility`, `CON/product-visibility.ts:256`) answers `system` without
resolving the port when `effectiveState.isPresent('product_visibility_rules')` is false — which is
"absent, disabled or switched off" (`platform/src/kernel/lifecycle/effective-state.ts:104`; the
module's activation setting is folded into presence). A failure while present is **not** caught
(TM-3 (4)): the request answers 5xx, never "unrestricted".
- *Rationale*: the same predicate that decides whether a list is narrowed decides the refusal, so
  "restricted" cannot mean two things (FR-098 – FR-100, FR-102, FR-103 all say "mapped to a category,
  or fail-closed").
- *Rejected*: (a) reading `admin_roles` and the mapping table from `api_keys` / `admin_users` — a
  second implementation of FR-023 and a read of another module's table (Principle I); (b) a new port
  method `isRestricted(adminUserId)` on `AdminProductVisibilityPort` — the shell already answers it
  and a new method is one more contract surface for every implementer.

**Decision 3: `api_keys` and `admin_users` read it through `degrades-without` edges; `customers`
asks `admin_users`** (FR-098 – FR-100; Dependencies *API keys and impersonation*).
- `api_keys`: `nonBindingDependencies` gains `{ moduleId: 'product_visibility_rules', name:
  'adminProductVisibilityPort', kind: 'degrades-without', whenAbsent: 'API keys are created as today;
  no administrator is refused for their product visibility' }`. The shell is built in
  `api_keys/backend/index.ts` beside `listAdminPermissions` (`:81`), with the presence probe and
  `lazyPort`, exactly as `orders/backend/index.ts:714-717` builds `createOrderLineVisibility`.
- `admin_users`: the same edge (`whenAbsent: 'every administrator may start an impersonation as
  today, and /admin/me carries no restriction'`). `product_visibility_rules` reaches `admin_users`
  transitively, so the edge must be non-binding; the precedent is the `assets_library`
  `degrades-without` entry in the same manifest (`admin_users/manifest.ts:127`).
- `customers`: **no new edge.** Its impersonate route already calls `admin_users`' `impersonationPort`
  (`customers/backend/index.ts:383`, `admin_users` in its `dependencies`). `ImpersonationPort`
  (`CON/admin-users.ts:295`) gains `assertMayStart({ adminUserId }): Promise<void>`, answered by
  `ImpersonationService`, so the policy has one owner and one raise site.
- *Rejected*: (a) a `customers` → `product_visibility_rules` edge — a second raise site for the same
  refusal that could drift from `admin_users`' sentence or order; (b) binding `dependencies` — would
  make `api_keys` and `admin_users` (both platform-critical) undeactivatable with, or require,
  an off-by-default module.

**Decision 4: where each refusal sits — after the route's permission, before any target lookup** (P2).
- **API key** (FR-098): the first statement of `ApiKeyService.create`
  (`api_keys/backend/services/api-key-service.ts:86`), before the scope ceiling
  (`API_KEY_SCOPE_NOT_HELD`, `:99`) and before `#validateCreate`, which reads the binding's
  organisation and customer account. The route's own steps before it are `requireAdmin('integrations:manage')`
  and the body schema (`routes.ts:56-59`), neither of which looks anything up. A restricted
  administrator therefore gets the same answer whatever the scopes and binding they send.
  `create`'s `createdByAdminUserId` becomes **required** (`string`): its only caller is the route,
  which always has it, and a key minted with no named issuer could not be judged (security review 3a:
  never infer the system from a missing id). No system issuer exists in the tree; none is added
  (YAGNI). This is a composer-facing change (upgrade note).
- **Impersonation, organisations route** (`POST /api/v1/admin/organizations/:id/impersonate`,
  `admin_users/backend/routes.impersonation.ts:71`): `requireAdmin('customers:impersonate')`, the body
  schema, then `ImpersonationService.start` (`services/impersonation-service.ts:58`). In `start`, the
  refusal comes after the caller's own checks (`isUuidShape(adminUserId)`, the administrator row,
  `:76-82` — about the caller, not the target) and **before** `findInOrganization` / `findById`
  (`:89-95`), the audit, the reason row and the session.
- **Impersonation, customers route** (`POST /api/v1/admin/customers/:id/impersonate`,
  `customers/backend/routes.admin.ts:461`): its guard chain `forCustomerSubResource` runs
  `requireCustomerId` (shape → 404) and `requireCustomerExists` (lookup → 404) **before** the handler
  reaches `start` (`routes.admin.ts:258-284`). A refusal only in `start` would answer 404 for an
  unknown customer and 403 for a known one — the oracle P2 forbids. So this route's chain becomes
  `[requireAdmin('customers:impersonate'), refuseRestrictedImpersonationStart, requireCustomerId,
  requireCustomerExists]`, where the new pre-handler calls `impersonationPort.assertMayStart` for the
  acting administrator before any customer lookup. `start` keeps its own check (defence in depth, and
  the only check for the organisations route and any other caller of the port).
- The administrator's own session is untouched by a refusal: no cookie is set, no shadow cookie,
  no session row (FR-099).
- **Refusals are logged, not audited.** Each refusal writes one structured `warn` log line (request
  id, administrator id, the action, the reason; no category, no target id) through the module's logger,
  so an operator can find repeated attempts. *Rejected*: an audit entry — the audit log records
  Command Bus writes and a refusal writes nothing; neither route audits its other refusals today
  (`API_KEY_SCOPE_NOT_HELD`, binding validation, `CUSTOMER_NOT_FOUND`).
- *Rejected*: (a) only in `start` — breaks P2 on the customers route, as above; (b) only in the two
  routes — a third entry (an overlay calling `impersonationPort.start`) would be unchecked; (c) before
  `requireAdmin` — a caller without the permission must keep getting today's permission refusal, and
  FR-100 orders the refusal after the route's permission check.

**Decision 5: the envelope — `details.reason` is the stable reason, `details.code` the sentence
token, in `_i18n`'s bundle** (FR-100, P1).
- Wire shape of both refusals: `403`, `error.code = 'FORBIDDEN'`,
  `error.details = { reason: 'product_visibility_restricted', code: '<token>' }` with
  `<token>` = `product_visibility_restricted_api_key_create` or
  `product_visibility_restricted_impersonation_start`. Nothing else in `details` (every scalar there
  becomes an interpolation parameter, `platform/src/http/error-envelope.ts:505`; none may hint at a
  category, a condition, or mapped versus fail-closed).
- How the sentence is found: the envelope looks up `errors.<CODE>.<details.code>` in the bundle the
  routing map assigns to `FORBIDDEN` (`error-envelope.ts:470-515`, issue #65). `FORBIDDEN` is declared
  by `_i18n` (`_i18n/src/manifest.ts:177`, client namespace `core`), so the two sentences go in
  `packages/modules/_i18n/i18n/{en,pl}.json` as `errors.FORBIDDEN.product_visibility_restricted_api_key_create`
  and `errors.FORBIDDEN.product_visibility_restricted_impersonation_start`, and the two tokens join
  `FORBIDDEN.tokens` in that manifest beside `organization_cannot_transact`. The raise sites write the
  token as a **literal** (`check:error-translations` reads literal `details.code` values at
  `new HttpError(…)` sites, `backend/scripts/check-error-translations.ts:1187`).
- **Why not the spec's dotted keys**: FR-100 names the keys `product_visibility_restricted.api_key_create`
  and `.impersonation_start`. A token may not contain a dot: the bundle key grammar is
  `^errors\.([A-Z][A-Z0-9_]*)(?:\.([a-z][a-z0-9_]*))?$` (`check-error-translations.ts:963`). The plan
  keeps FR-100's meaning — one stable reason `product_visibility_restricted` beside `FORBIDDEN`, two
  sentences selected per action — and spells the sub-key with `_`. **Settled by owner decision D11**
  (spec.md *Session 2026-12-03*): underscores, a spelling change only; the texts are P1's verbatim.
- *(Amended by owner decision D16, 2026-12-04)* The screens do **not** reuse these sentences for the
  disabled actions: each reads its own short hint (`core` `apiKeys.create.restricted.hint`,
  `customers` `detail.impersonate.restricted.hint`, en and pl, at most about 80 characters). FR-100's
  sentence is used only as the server refusal's message and, on a stale screen, as the fallback the
  page shows from that refusal. `core` is loaded whatever `product_visibility_rules`' state.
- The port's customer refusal (Decision 1) carries **no** reason and no token: it is not a
  visibility refusal.
- *Rejected*:
  - (a) `details.code = 'product_visibility_restricted'` with one sentence — P1 fixes two texts;
  - (b) extending the envelope and the check script to a two-segment token
    (`errors.FORBIDDEN.<reason>.<action>`) — a platform change to the error pipeline every module
    shares, and to a 95 KB check script, for a spelling; Complexity Tracking would need it for no
    behaviour gain;
  - (c) a new error code `PRODUCT_VISIBILITY_RESTRICTED` — D3 / D5 say "an existing code; no new
    error code";
  - (d) the sentences in PVR's bundle — the envelope cannot route a `FORBIDDEN` token to a second
    bundle (one owner per code), and the bundle is absent when the module is not installed.

**Decision 6: the Admin UI learns the restriction from `/api/v1/admin/me`** (FR-102).
- `GET /api/v1/admin/me` (`admin_users/backend/routes.admin.ts:106`) gains
  `productVisibilityRestricted?: true`: present only when the caller is restricted (Decision 2) and the
  module is present; absent otherwise, so an unrestricted answer is byte-identical to today's (the
  `noFixedPrice?: true` precedent, SC-003). It names no category and does not say mapped or
  fail-closed. `adminMeResponseSchema` (`CON/admin.ts:101`) gains the optional field.
- `admin-kit`'s `useAuth()` (`admin-kit/src/lib/auth.tsx:448`) exposes
  `productVisibilityRestricted: boolean` from it. `ApiKeysPage.tsx`, `ApiKeyCreatePage.tsx`
  (`api_keys/src/admin/pages/`) and `CustomerDetail.tsx` (`customers/src/admin/pages/`) read it —
  no module UI calls another module's API.
- **An unreadable scope while the module is present does not break sign-in.** `/me` catches a failure
  of this one read, logs it in full (the error object, the administrator id, the request id) and omits
  the field; a `ModuleDisabledError` is re-thrown, which is the form `check:port-catches` accepts
  ("names `ModuleDisabledError` itself"). This fails open **only for a courtesy flag**: the refusals
  themselves (FR-098, FR-099) never catch, so an administrator whose scope cannot be read gets 5xx on
  create and start, never a key or a session. The route already rules that a convenience is never a
  sign-in dependency (its preferences read, `routes.admin.ts:122-136`); `adminRolePort` is uncaught
  there because `admin_roles` is a hard dependency, which `product_visibility_rules` is not.
  *Rejected*: no catch — every administrator's sign-in, including the operator who would switch the
  module off on **Platform → Modules**, would depend on an optional, off-by-default module; recovery
  would need the deployment-owned platform-availability CLI.
- `/me` is read at sign-in and on `refresh()`. A mapping change after that leaves a stale screen; the
  server still refuses (the disabled state is a courtesy, FR-102), and the two screens show the
  refusal's translated sentence when a `403` carries `details.reason = 'product_visibility_restricted'`
  instead of the generic permission text (stale-screen fallback).
- **Accessibility** (*settled by owner decision D16*): no hover text. The kit has no tooltip
  primitive, and hover-only text is unreachable by touch and fails WCAG 1.4.13. Each disabled action is
  focusable with `aria-disabled="true"`, does nothing when activated, and carries a short hint
  **always visible beside the control**, linked by `aria-describedby`, so keyboard, touch and
  screen-reader users reach it. In a row menu the entry uses the kit's
  `RowActionMenuItem.disabledReason` (`admin-kit/src/components/RowActionMenu.tsx`: focusable,
  `aria-disabled`, no action), because Radix skips a natively `disabled` item on the arrow keys.
  Precedent for `aria-disabled` on a button: `admin-kit/src/components/save-session/SaveSessionActions.tsx`.
  While restricted, the API key create form's fields are disabled and the empty key list offers no
  create action.
- *Rejected*: (a) a new `GET /api/v1/admin/product-visibility/me` — every consuming screen would call
  another module's route and handle its 404 when the module is absent; (b) per-module affordance
  fields (`meta.canCreate` on the key list, a flag on the customer detail) — three modules each
  restating the same fact, and `customers` would need its own edge; (c) inferring it on the client
  from permissions — the mapping is not in the permissions.

**Where the "Log in as customer" actions are** (FR-102, US5-11): at `920f022807` the only one is on
the customer detail (`CustomerDetail.tsx:659-665`, label `detail.action.impersonate`, en
"Impersonate", pl "Zaloguj jako klient"). No organisation screen offers one: a search of
`packages/modules/organizations/src/admin`, `packages/admin-shell/src` and `admin/src` for
`impersonat` finds only the banner shown *during* an impersonation
(`admin-shell/src/components/ImpersonationBanner.tsx`) and the audit-log filter. The server route
`POST /api/v1/admin/organizations/:id/impersonate` has no Admin UI caller. **Settled by owner decision
D12**: FR-102 covers the customer detail's "Impersonate" action, and any future Admin UI entry that
starts an impersonation; the server refusal still covers both API routes (FR-099). The designer
confirms at checkpoint 3d-2 that no other entry exists.

**Decision 7: the overview warnings** (FR-103, FR-086).
`productVisibilityRoleWarningSchema` (`CON/product-visibility.ts:512`, today `['audit_logs_read']`)
gains `integrations_manage` and `customers_impersonate`. `VisibilityConfigService.overview`
(`PVR/backend/services/visibility-config.service.ts:138`) adds each for a role whose effect is
`mapped` or `sees_no_products` and whose permissions include `integrations:manage` or
`customers:impersonate` — the same condition as the audit warning. The screen
(`PVR/admin/components/RolesSection.tsx:200`, `admin/lib/labels.ts:31`) renders them per role with
new PVR bundle keys `roleWarning.integrations_manage` / `roleWarning.customers_impersonate` (en + pl):
the role's users cannot create API keys / log in as a customer while restricted. With the module off
there is no overview (FR-073). The permission codes are literal (only `*` is a wildcard,
`CON/admin-roles.ts:78`, and a `*` role is self-lifting, so never warned). *Note*: the audit warning's
code is `audit_log:read` (`audit_logs/src/manifest.ts:72`), as the spec now writes it (D14).

**Decision 8: the D8 residual window is bounded by the session lifetime, 30 days.**
`ImpersonationService.start` mints the session through `sessionPort.createSession({ kind:
'impersonation', … })` (`impersonation-service.ts:135`, the only mint site of an impersonation
session); `auth`'s `SessionService.createSession` sets `expiresAt = now + SESSION_TTL_SECONDS`
(`auth/backend/services/session-service.ts:14`, `:51`: **30 days**), fixed at creation and never
renewed by activity (`touchLastSeen` stamps `lastSeenAt` only). Nothing impersonation-specific caps
it; an administrator's sign-out ends only their admin session (`admin_users/backend/routes.public.ts:95`).
A running impersonation ends early when:
- the administrator ends it (`POST /api/v1/admin/impersonation/end`);
- `admin_users` withdraws the administrator's credentials — `#withdrawCredentials`
  (`admin_users/backend/services/admin-user-service.ts:359`) calls `destroyAllForAdmin`, which revokes
  their own sessions **and the impersonations they started** (`auth/.../session-service.ts:166-176`).
  Its callers: `update` with `status: 'inactive'` (`:524`), a password change through `updateSelf`
  (`:640`), `resetPassword` (`:695`), `restoreFromCli` (`:731`) and `softDelete` (`:749`). **A role
  change does not call it**, so mapping the role to a category leaves the session running;
- `mfa` enforces or withdraws the administrator's second factor (`factor-withdrawal.ts:46`,
  `mfa-admin-enforcement.service.ts:52`);
- the customer's sessions are revoked: `destroyAllForCustomer` removes every session whose
  `customerAccountId` is the customer's (`session-service.ts:131-148`), impersonations included — on a
  customer block or delete (`customer_accounts/backend/commands/customer-account-lifecycle.commands.ts:80`,
  `:119`, `:174`) or a customer credential withdrawal (`customer_accounts/backend/services/credential-withdrawal.ts:53`).

**So the accepted window is up to 30 days.** The documented operator remedy is to deactivate that
administrator or reset their password, which ends the impersonations they started. *For the owner*:
D8 was accepted without this figure.

## R-26 After the merge of `origin/master` (`f584b49da2`): order placement as one Command, admin quick order on behalf, the import dry run, and the 9b seams (2026-12-04)

**Context**: the merge brought master's "order placement is one Command" (#1887, #2165, #2166): the
`order.place` hookable action (`contracts/src/order-hooks.ts:111`) and `orderCommandPort.place`
(`orders/backend/services/order-command-port.ts:169`). The deprecated `orderPlacementPort` now
delegates to it (`orders/backend/index.ts:982-997`). The merge also brought the products-import dry
run that holds field rules (`specs/193-admin-form-extensions/` D-300.95; that spec number collided
with this one's until it was renumbered to 202). Before block 9b is built, four questions were raised. The owner answered decisions 1 and 2 with
the recommended answers on 2026-12-04: **D18** and **D19** (spec.md; plan.md § *Open for the
product owner*, items 5 and 6; `analysis.md` round 7).

**Who writes the lines an order or a quote is made of** (measured at `f584b49da2`; every caller of
`addItems`, `replaceItemsForCustomer` and `createForCustomer` outside tests):

| Writer | Caller | Actor | Visibility-category check |
| --- | --- | --- | --- |
| `cartService.addItem` (`carts/backend/routes.ts:707`), `one-click-service.ts:196`, `cart-conversion-service.ts:131` and `:273`, `shopping-list-service.ts:393` and `:459`, `quote_requests/backend/routes.customer.ts:177` | buyer routes | customer, or an impersonating administrator acting as the customer (FR-097) | none, by design (D4) |
| `order-api-intake-service.ts:381` | `POST /api/v1/external/orders` | API key | none, by design (FR-096) |
| `order-creation-admin-service.ts:332` | admin order create | administrator | **yes** (`:214`, FR-037) |
| `order-reorder-service.ts:175` | admin / buyer reorder | administrator / buyer | **yes** for the administrator (`:114`, FR-039) |
| `order-clone-to-quote-service.ts:116` | admin / buyer clone-to-quote | administrator / buyer | **yes** for the administrator (`:106`, FR-039) |
| `rfq-service.ts:1353` (`seedBasketFromApproved`) | buyer convert-to-order, admin `prepare-customer-basket` | either | none: the lines are the approved quote's, checked when added (FR-041); an existing line stays (FR-042) |
| `quick-order-build-service.ts:182` (`cart`), `:236` (`quote_request`) | `POST /api/v1/admin/quick-order/build` | **administrator** | **none** (decision 2) |

### Decision 1 — `orderCommandPort.place` (answer A, owner D18; item 5; threat model TM-20)

**Measured**:
- The port places the customer's active basket, or the working basket `workingBasketId` names.
  It checks no permission ("the caller is the gate", `order-command-port.ts:44`).
- Placement re-judges channel availability (`order-service.ts:2207-2213`) but runs no
  visibility-category check, whoever the caller is.
- The audit origin follows the ambient actor (`orders/backend/commands/order-place.command.ts:45-55`):
  - a `customer` actor gives `storefront`;
  - an impersonation gives `on_behalf`;
  - an `admin` actor without an impersonation, or `system`, gives `integration`.
- In-tree callers:
  - the buyer's one-click (`quick_order/backend/routes.one-click.ts:77` → `one-click-service.ts:214`,
    behind `requireCustomer` and two organisation permissions);
  - the deprecated `orderPlacementPort`, which has no in-tree caller.
- Admin order create does not use the port: it calls `OrderService.placeOrder` (`:340`) after its own
  FR-037 check. The API intake calls it at `order-api-intake-service.ts:388`.
- Before the merge, `orderPlacementPort.placeOrder` had the same gap. The merge did not open it.

**Decision (D18)**: no change to the port in this spec.
- Record it as an accepted residual: TM-20, and the FR-088 documentation, which lists the port
  among the callers that are judged by who acts.
- The follow-up, FR-095-style caller rules on `orderCommandPort.place` and `cartWritePort`, is the
  open item in tasks.md § *Open items outside this spec*.

**Rationale**:
1. No shipped route reaches the port as an administrator. Reaching it would take an overlay route.
2. `place` takes no lines: it places what a basket holds. The table above shows every
   administrator writer of a basket is checked except the quick-order build. Decision 2 closes
   that one. After that, an administrator-actor placement can only order lines a buyer or a
   checked writer put there.
3. FR-095's caller rules do not transplant.
   - FR-095's customer refusal (D3) would break the one-click buy, the port's only caller.
   - FR-095 judges an impersonating administrator as the real administrator, but on the buyer
     routes FR-097 / D4 say they act as the customer. `ambientAdminUserId`
     (`order-command-port.ts:215`) resolves `impersonation.realAdminUserId` first, so re-using it
     would contradict D4.
   - The only arm left open is an `admin` actor without an impersonation (origin `integration`),
     and it has no caller in the tree.

**Alternatives**:
- (B) **Line check in `place` for an `admin` actor without an impersonation**. Kept as the owner's
  alternative (plan.md item 5):
  - `OrderCommandService.place` hands `placeOrder` an internal `lineCheck`;
  - `placeOrder` runs `assertOrderLinesInCategory` over the basket's lines inside the `write`,
    before the first side effect, through the existing `orders` shell
    (`orders/backend/services/admin-product-visibility.ts`; `orders` already declares the
    `degrades-without` edge for 9a-1).

  Cost: one task, plus an upgrade-note line (FR-101). It is not the default, because it guards one
  entry to the basket's lines and not the writers.
- (C) **A `beforeCommit` hook on `order.place` owned by `product_visibility_rules`**. Rejected:
  - the hook runs **last**, after the order, stock, credit, promotions and the payment row are
    written (`order-hooks.ts:19-23`), so the `422` would come after every `409` and break D1's
    ordering;
  - the hook data carries ids only, not the lines (`order-hooks.ts:25-26`);
  - it needs a new `product_visibility_rules` → `orders` edge;
  - its `origin` puts admin create and an impersonated checkout under one value (`on_behalf`),
    where FR-037 and FR-097 treat them differently.
- (D) **Refuse an `admin` actor without an impersonation outright**. Rejected: it changes the port's
  contract for work an administrator queued (`withSystemScopeActingFor`, origin `integration`),
  which the platform supports. That is a decision beyond product visibility.

### Decision 2 — admin quick order on behalf (answer A, owner D19, FR-104; item 6; threat model TM-21)

**Measured**:
- **Routes**: `POST /api/v1/admin/quick-order/import` (`quick_order/backend/routes.admin.ts:80-93`)
  and `POST /api/v1/admin/quick-order/build` (`:96-139`). Both are guarded by `orders:write` only
  and are used by the shipped "Quick order on behalf" screen
  (`quick_order/admin/pages/QuickOrderOnBehalfPage.tsx:112`, `:130`).
- **Import**: resolves pasted SKUs with the literal audience `'unrestricted'` and no sales-channel
  narrowing (`catalog-lookup.ts:61`, `:88`, `:102`). Each recognised row returns `productId`,
  `variantId`, `resolvedVariantSku`, and a `below_minimum` warning with the product's minimum
  (`contracts/src/quick-order.ts:69-90`). For a restricted administrator, a hidden product's SKU is
  recognised, and its ids come back.
- **Build, target `cart`**: `cartWritePort.addItems` into the customer's basket on the request's
  channel (`quick-order-build-service.ts:182`). The basket judges the buyer's audience and channel
  only. The customer can then order the lines. This is the counterpart of admin reorder (FR-039),
  which is checked.
- **Build, target `quote_request`**: `RfqCustomerPort.createForCustomer(..., { minimums: 'warn' })`
  (`:236`). This creates a quote request for the customer. It is the counterpart of operator quote
  create (FR-041), which is checked.
- Neither route is in the route inventory. That test is scoped by prefix to `/api/v1/admin/catalog/`
  (`backend/test/contract/catalog/visibility-route-inventory.test.ts:43`). The right home for these
  routes is the TM-9 surfaces table and FR-088's documentation, not that test.

**Decision (D19, FR-104, US5-14 – US5-18)**: in this spec, block 9c (tasks T135 – T138a). Its gate
is met (`analysis.md` round 7).
- **Build**: before the target module is asked, every line is checked with `assertLinesInCategory`
  for the administrator, for both targets: `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, `items.<i>`,
  nothing written. The operator is passed as a required, named `AdminLineCheckOperator` (security
  review 3a), never inferred from `actor: 'operator'`. The buyer's build is not checked (FR-097).
- **Import**: for a restricted administrator, a recognised row whose product (or, for a variant
  row, whose variant, FR-005) is not visible is moved to `rejected` with `product_not_found`, the
  answer an unknown SKU gets. This follows quick order's own "absent alike" rule (issue #227,
  `import-pipeline.ts:91-101`) and FR-030's narrowing.
  - The summary counts are computed after narrowing, so they reveal nothing.
  - A merged row that holds a hidden product is rejected under the line it was reported on.
- **Wiring**: a module-local shell over `createDegradingAdminProductVisibility`, as in
  `orders/backend/services/admin-product-visibility.ts`, plus a `degrades-without` entry in
  `quick_order`'s manifest. With the module absent or off, behaviour is today's.

**Rationale**: FR-037, FR-039 and FR-041 promise that a restricted administrator cannot put a
hidden product on an order or a quote through an admin entry path. FR-087 says the same of other
modules' entries. The quick-order build is such an entry, with a shipped screen. The import is a
product-data read of the same class as the products import TM-9 refuses, but at line level, so
narrowing is possible and cheaper than a refusal.

**Alternatives**:
- (B) refuse both routes with `403` for a restricted administrator, as FR-098 does: simpler, but it
  takes the tool from a representative whose lines are all visible;
- (C) accept as a known gap: contradicts FR-037 / FR-041's promise on a shipped screen.

### Decision 3 — products import dry run (confirmed, with a correction to the premise)

**Measured**:
- `product_visibility_rules` registers **no** refusal on the import Command:
  - its only hook there is `reactivation-scoped-values-import`
    (`product_visibility_rules/backend/index.ts:293`), which runs `applyStatusWrite`
    (`website-rule.service.ts:499`);
  - `applyStatusWrite` removes a reactivated product from a governed channel with the governor token,
    or records the first post-admission write. It never refuses (FR-092, FR-093);
  - the module registers no `admit` middleware: the only registration in the tree is the example
    fixture `backend/src/apps/example/modules/command_middleware_fixture/`.
- Cells for a governed channel that is pending admission are planned **identically** by the dry run
  and the real run. Both use the same `importDeps`, including `governedChannels`
  (`catalog/backend/index.ts:1095`, `catalog-bulk-import.service.ts:252-253`,
  `scoped-values-import.ts:476` → `pendingScopeOptions`). So a `SCOPE_INVALID` refusal is predicted
  alike.
- The `products` key is added by `withProductStatusHookData` (`scoped-values-import.ts:426`) for our
  hook. It is not part of the published `ProductScopedValuesHookData`, and a field rule does not read
  it.
- A restricted administrator never reaches either run: the products import answers `403` first
  (FR-085, `import_export/backend/routes.ts:43-45`).

**Decision**: the merge's resolution stands. `scoped-values-import.dry-run.test.ts` compares the
field-rule hook data without `products`. What the dry run cannot show is a **side effect**, not a
refusal: a real run that moves a product's channel status to active on a governed channel takes the
product off that channel until the rule re-admits it (FR-092). The PVR module page says so in its
import section (T093b).

### Decision 4 — block 9b on the merged tree

Every 9b file except `order-service.ts` is unchanged by the merge; the anchors moved through this
branch's own 9a work. The new anchors are in plan.md § *Sales-team allowance* and tasks.md Phase 9b.
Four design statements change:
1. **Placement**: the allowance lives inside the `order.place` Command's `write`. The quote vouch
   moves **before** the availability read, keeping the documented lock order. The admitted ids are
   those of lines bound to the vouched quote. The total preview is reordered alike. Nothing is added
   to the hook data or the outbox.
2. **`addItems`** has one availability read (`#resolveLine`); R-24's minimums claim is corrected.
3. **The cart view** (`carts/backend/routes.ts:521`) is a caller. An admitted line reads available
   and is judged on its minimums, but gets no product link (FR-051).
4. **Where the flag may live**:
   - on placement, only in `OrderService.placeOrder`'s internal options: never on `OrderPlaceOptions`,
     never forwarded by `orderCommandPort.place`, never derived from `origin`;
   - on `createForCustomer`, as an explicit option reaching only the create path's
     `#acquirableProductsById` (`:592`), never derived from `minimums: 'warn'`, which the quick-order
     build also passes.
