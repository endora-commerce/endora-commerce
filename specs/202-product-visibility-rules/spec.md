# Feature Specification: Product visibility rules — admin roles by catalogue price, and a configurable website rule

**Feature Branch**: `202-product-visibility-rules`
**Created**: 2026-11-24
**Status**: Accepted with conditions (2026-12-07; see `acceptance-final.md`). History: owner decisions of 2026-11-24 recorded under *Owner decisions*; all
clarifications answered under *Clarifications* (OQ-9 left to the architect); clarify exhausted;
plan and tasks done; analyze clean (round 3, 2026-11-25; Phase 11 re-analysed 2026-11-30; Phases 9a / 9b re-analysed in round 5, 2026-12-02, with the owner answers Q1 – Q4 and 9b-C1 – C3); build waits for owner go. **Reopened 2026-12-03**:
the owner decisions D1 – D15 (*Session 2026-12-03*) add FR-095 – FR-103, SC-010 and User Story 5
and amend FR-037, FR-039, FR-041, FR-086 and FR-088; clarify for them is exhausted; plan, tasks and the threat model took them up as block 9a-3
(research R-25) and analyze round 6 (2026-12-03) is clean; D16 and D17 (*Session 2026-12-04*)
amend FR-102 and FR-103 at checkpoint 3d-2. D18 – D21 (*Session 2026-12-04 — owner answers after the
master merge*, research R-26) add FR-104 and US5-14 – US5-18 (the admin quick order on behalf,
block 9c) and amend FR-037, FR-038, FR-039, FR-041, FR-088, FR-090, FR-091, FR-101 and US4-10; analyze
round 7 (2026-12-04) is clean for blocks 9b and 9c, with test and text fixes listed for the
architect; D22 – D26 (*Session 2026-12-07*) are the owner's confirmations at the final acceptance.
**Reopened 2026-12-09** (PR #2388): D27 (*Session 2026-12-09*), the upstream maintainer's ruling on
product feeds, amends FR-087 (a restricted user is refused product feed create, token rotate and
file download), FR-038, FR-088 and FR-101 and adds US5-19 – US5-23. The owner closed D27's open
points on 2026-12-11 (OP-27a – OP-27e): feed duplicate and the delivery target update are refused
too (FR-087, US5-24 – US5-28); edit, generate, earlier links and the screens stay as they are.
Plan (§ *Review round 1 — PR #2388*), tasks (T139 – T149, checkpoint 3f) and the threat model
(TM-22) took D27 up on 2026-12-11, and analyze round 8 (2026-12-11, after the `origin/master` merge)
is clean for them; the build waits for the builder.
**Amended 2026-12-11** after the security review of the D27 build: D28 – D30 (*Session 2026-12-11 —
owner direction after the security review of the D27 build*) give a restricted user a feed's masked
link, not the working one, and narrow the two draft previews and a run's issues (FR-105 – FR-107,
US5-29 – US5-38); they amend FR-038, FR-087, FR-088 and FR-101 and narrow OP-27d. The same session
records that FR-033 stands as written against the batched bulk pre-check, and adds FR-108 and
US4-14 and US4-15 (website-rule passes never overlap, also when a pass's exclusivity is lost). Plan
(§ *Review round 1, addendum 2*), tasks (T150 – T160, checkpoint 3g) and the threat model's task map
took them up on 2026-12-11, and analyze round 9 (2026-12-11, `analysis.md`) found no gap in this spec;
its warn items for the architect (test and task text) are listed there. The owner's position of
2026-12-11 (relayed by the coordinator): the product owner's choices under D29 and D30 and the
reading of the run counts are **built as written**; a different answer later is a change request.
The build waits for the builders.
**Amended 2026-12-14** after the security review of the D28 – D30 build (review round 1, checkpoint 3g
follow-ups): D31 (*Session 2026-12-14*) withdraws the product owner's reading of the run counts as an
accepted oracle. A restricted user is given a feed's and a run's recorded counts as withheld (`null`)
on every admin read (FR-109, US5-39 – US5-41); it amends FR-088, FR-101 and FR-107 and replaces
US5-38's first half. Plan (§ *Review round 1, addendum 3*) and tasks (T161 – T170) take it up.
**Amended 2026-12-14 (continued)** after the D31 build's review: D32 (*Session 2026-12-14 (continued)*)
refuses a restricted user feed generate and any feed edit that changes which products or prices the
file holds (FR-110, US5-42 – US5-47); it amends OP-27c, FR-087, FR-088, FR-101 and US5-40 and closes
D31's open point. Plan (§ *Review round 1, addendum 4*) and tasks (T171 – T178) take it up.
**Amended 2026-12-15** (maintainer ruling on PR #2388): the D32 residual — the edit's comparison
was made against the pre-handler's read, before the write — is **not accepted**; `update` re-checks
the selection fields against the row it loads under a row lock inside the write (D32, *Maintainer
ruling 2026-12-15*; FR-110). Plan (§ *Review round 1, addendum 5*) and tasks (T179 – T183) take it up.
**Acceptance**: `acceptance-final.md` (2026-12-07) — accepted with conditions; the branch is ready to be prepared for the upstream PR once the pre-PR steps listed there are done
**Input**: Issue #1908 (product visibility for admin roles by catalogue price, and a configurable
website rule), with the owner decisions of 2026-11-24.
**Depends on**: `specs/192-quote-request-draft-share/` (issue #1901) for the quote-request and
admin-kit product-search parts only — see *Dependencies and sequencing*.

## Context

Some B2B merchants sell part of their catalogue only through their sales team — offers prepared in
the Admin UI for products that must never appear on the storefront (customer-specific items, small
accessories). Their sales representatives work in different markets and may offer only the products
they can price in their own currency; a product with no catalogue price must not be offered at all,
and a product whose catalogue price is zero may be offered only by people allowed to negotiate the
price.

The platform cannot express either rule today.

### What the code does today

Verified against `origin/master` `67351db04` (2026-11-24). Paths are relative to the repository
root; `catalog/…` means `packages/modules/catalog/src/…`, and likewise for other modules.

- **F1 — Admin product reads have no per-role narrowing.** The admin product list
  `GET /api/v1/admin/catalog/products` (`catalog/backend/routes.admin.ts:601-602`), `POST
  …/products/resolve-ids` (`:692`), `POST …/products/batch-by-id` (`:1021-1024`) and the detail
  `GET …/products/:id` (`:724-727`) are gated by the permission `catalog:read` alone. The list
  answers `total` and per-status `counts` beside the page
  (`catalog/backend/services/catalog-admin.service.ts:1748-1754`); its only channel narrowing is an
  optional, caller-chosen `salesChannelId` (`:1856-1860`). Further by-id routes hang off the same
  product (`/content`, `/scopes`, `/scoped-values`, `/scope-overview`, `/attribute-set-preview`,
  `/gallery`, `/editor-preference`, and `/variants`, which the price book grid reads —
  `price_lists/admin/lib/price-books-api.ts:287`) and the writes (`PATCH`, `archive`, `restore`, `duplicate`,
  `bulk-update`) are gated by `catalog:write`.
- **F2 — Admin global search ignores who is asking.** The search contract hands every provider the
  caller's `adminUserId` (`packages/contracts/src/admin-search.ts:267`); the product provider
  forwards only the text, fields and limit (`catalog/backend/admin-search-provider.ts:77-85`) and
  returns every product that is not deleted (`:87-121`), through a database `ILIKE` query
  (`catalog/backend/services/catalog-admin-search.service.ts:38-40`).
- **F3 — The same list endpoint serves many screens.** The admin-kit product browser and quick
  picker read it (`packages/admin-kit/src/components/product-browser/product-browser-api.ts:43`,
  `packages/admin-kit/src/components/product-picker/ProductPicker.tsx:202`, detail at `:259`); the
  picker and browser are used by the product editor, order create, the price book grid, the price
  explainer, SEO, the product-feed template preview and both quote-request screens
  (`RfqCreatePage.tsx`, `RfqDetail.tsx`). The list is also called directly by, among others,
  `blog` (related products, `blog/admin/components/RelatedProductsPicker.tsx:40`), `cms`
  (catalogue preview, `cms/admin/components/AdminCatalogPreviewProvider.tsx:76`), `crm`, `projects`
  and `tasks` (their `admin/api.ts`), `price_lists` (display-mode overrides,
  `price_lists/admin/pages/DisplayModeOverridesPage.tsx:149`) and the admin-shell home page's
  product count (`packages/admin-shell/src/modules/home/HomePage.tsx:98`). Filtering the endpoint
  therefore changes every one of them.
- **F4 — One role per admin user; the platform administrator is a fixed role.** An admin user holds
  one `adminRoleId` (`admin_users/backend/entities/admin-user.entity.ts:42-44`). The
  platform-administrator role has the code `platform_admin`, is never deletable and grants the
  wildcard `*` (`admin_roles/backend/services/platform-administrator-role.ts:18-22`); any other
  role may also be given the wildcard (`admin_roles/backend/services/admin-role-service.ts:227`).
- **F5 — There is no separate "create quote" permission.** Every admin quote-request route —
  list, read, create and edit alike — is gated by `rfqs:handle`
  (`quote_requests/backend/routes.admin.ts:59`; declared in `quote_requests/manifest.ts:556`, which
  requires `price_lists:read`). Spec 192 keeps `rfqs:handle` as "the quote-handling permission".
  The holders of the permission that lets a role create offers are therefore exactly the holders
  of the permission that lets it see quotes.
- **F6 — Quote lines accept any non-archived product.** An operator's line for a product outside
  the quote's channel is only a warning (`PRODUCT_UNAVAILABLE_IN_SCOPE`,
  `quote_requests/backend/services/rfq-admin-service.ts:1089`); edit runs through `modify`
  (`:839`). The nearest precedent of a per-user narrowing is the sales-rep scoping of
  organizations on the same screens (`:298-303`, `:1111`). Spec 192 is changing this file now; the
  line numbers will move.
- **F7 — Price books.** A book has one currency, an audience (`everyone`, customer groups,
  organizations), a status and a schedule (`price_lists/backend/entities/price-list.entity.ts:49-73`).
  The per-currency system book is the currency's **base book**, which holds **only fixed product
  rows and variant rows** (fixed, or an adjustment of the product's base) — category, attribute and
  "all" rows and product-level adjustments exist only in other books
  (`specs/pricing/current-model.md` §1.1, *Row rules*; `price_lists/backend/services/book-resolver.ts:260-261`).
  A fixed amount may be `0`, and the resolver treats zero as a price and "no row" as unpriced
  (`current-model.md` §1.2). A non-base book applies only on the sales channels it is bound to;
  every engine entry point takes a sales channel. A book's schedule is read at resolution time; a
  status sweep moves the admin-visible status every 5 minutes. The engine answers from a 60-second
  per-process cache, cleared on every audited price-book write. The nearest precedent for "the
  price on one named book" is `namedListPrices` (product feeds pinned to a book —
  `price_lists/backend/services/pricing-service.interface.ts`), which also needs a channel.
- **F8 — The storefront already honours channel membership everywhere.** Product detail answers
  `404 PRODUCT_NOT_FOUND` for a product outside the request's channel
  (`catalog/backend/services/catalog-query.service.ts:2070-2071`); listings apply membership with
  status and audience as one condition (`:1154`) and fail closed (`:3300`); type-ahead uses the same
  membership (`catalog/backend/services/catalog-quick-search.service.ts:32-38`); the search index
  is wired to the membership port and reacts to `sales_channels.membership_changed`
  (`search/backend/index.ts:118-120`, `:243`).
- **F9 — Nothing owns a channel membership.** The membership row is `(sales_channel_id,
  product_id)` and nothing else (`catalog/migrations/20260912T094557_catalog_sales_channel_products.ts`).
  Inside this repository, products enter channels on create (`bindToDefaultIfEmpty`,
  `catalog-admin.service.ts:518`), on duplicate (`copyMemberships`, `:1159`), by bulk update
  (`addToChannel`, `catalog/backend/services/catalog-bulk-update.service.ts:562`, `:570`) and by
  manual edits; PIM connectors (tracked separately) also add products to their connection's
  channel on every synchronisation. Whoever wrote last wins.

## Owner decisions (2026-11-24)

The owner ruled on the shape before this spec was written; each decision below is encoded in the
requirements it names.

1. **Visibility categories** are defined by per-currency catalogue price conditions ("> 0",
   "≥ 0"); the currencies are any currency active on the platform. → FR-010 – FR-013.
2. **Catalogue price** is what the pricing engine resolves from a price book designated per
   currency in the Admin UI (default: that currency's base book), for quantity 1, no customer,
   valid now; category, attribute and "all" rows and adjustments count; price 0 is not "no price";
   no price makes the product invisible to every restricted category; a configurable parent is
   visible when at least one variant qualifies. → FR-001 – FR-007.
3. **Role → category mapping** in the Admin UI; an admin user has exactly one role. Unmapped roles
   holding the quote-handling permission `rfqs:handle` (the offer-creation permission, F5) are
   fail-closed on every filtered surface; the platform
   administrator is always unrestricted; other unmapped roles are unrestricted. → FR-020 – FR-026
   (amended 2026-11-25 by OQ-G and I-2: a role holding a self-lifting permission is always
   unrestricted and never mapped; a role can be mapped to "unrestricted").
4. **Server-side filtering** for restricted users of every admin product read that shares the
   product list endpoint (list, detail, resolve-ids / select-all, admin global search, the offer
   product browser and picker, and with them order create, the price grid, the price explainer,
   the product editor and SEO), with correct totals and paging; a hidden product answers as absent.
   → FR-030 – FR-038; further admin surfaces decided 2026-11-25 (OQ-D, OQ-E, OQ-H) → FR-080 –
   FR-088.
5. **Quote requests**: the server refuses creating or editing a line with a product outside the
   user's category; existing lines stay; a product visible only through a "≥ 0" condition at price
   0 carries a fixed, translated "no fixed price" marker. Sequenced after spec 192 merges.
   → FR-040 – FR-043.
6. **Website rule**: a named, configurable rule over product attributes and price conditions
   decides storefront sales-channel membership and is its source of truth; the default keeps
   today's storefront unchanged; the rule is a reusable named concept so a later "sales mode"
   feature can reuse it. PIM connectors must not re-add the channel against the rule; the connector
   change is a separate spec, and what the platform exposes for it is a design point. → FR-050 –
   FR-059; sales-team purchase paths and channel-level status (2026-11-25: OQ-B, OQ-F, I-4) →
   FR-090 – FR-093.
7. **Timing**: Admin UI changes apply on the next request; storefront membership follows within
   5 minutes; a scheduled price book becoming valid or expiring counts as a price change.
   → FR-060 – FR-062 (amended 2026-11-25 by OQ-A: admin read filtering follows a price-row change
   within 60 s and a catalogue-wide or designation change within 150 s; configuration and in-force
   changes stay next-request; order and quote line checks stay exact).
8. **Audit, permissions, off-state, languages**: configuration changes are audited; dedicated
   manage and read permissions; off means as never installed; Polish and English for every string.
   → FR-070 – FR-075; activation default off and configuration only while on (2026-11-25: OQ-C,
   I-3) → FR-076, FR-077.

## Clarifications

### Session 2026-11-24

- **OQ-1** — Price context of the catalogue price (FR-001, FR-002) → (a) **B**: a sales channel is
  set together with each designated book, and the catalogue price is resolved for that channel;
  (b) **i**: when a designated non-base book is in force but does not price a product, the base
  book's price stands; (c) **i**: only regular books with the *everyone* audience in that currency
  can be designated; (d) **i**: a designated book that is not in force (draft, expired, outside its
  schedule) means no catalogue price in that currency (fail-closed), even where the base book has a
  price. With no designation, the base book is used; a base book is channel-independent, so no
  channel is needed then.
- **OQ-2** — Who is fail-closed while unmapped (FR-023) → **A**: every role holding `rfqs:handle`
  or the wildcard `*`, except the platform-administrator role. *Amended 2026-11-25 by OQ-G*: a role
  holding `*` (or any other self-lifting permission) is now always unrestricted and never
  fail-closed; the fail-closed set is the unmapped roles holding `rfqs:handle` and none of the
  self-lifting permissions.
- **OQ-3** — How far "absent" reaches (FR-033) → **A**: every catalog admin route addressed by a
  product id, reads and writes, treats a hidden product as absent. **Plus**: the server refuses a
  restricted user's admin order-create line whose product is outside their category, with the same
  refusal as quote lines (FR-037). Price-book and SEO edits addressed by product id are not refused.
  Other modules' product-id inputs (blog, CMS, CRM, tasks and the like) are out of scope.
  *Refined 2026-11-25 by OQ-D, OQ-E and OQ-H*: cross-references, assistant tools, inventory lists,
  price history and the products import/export are now decided individually (FR-080 – FR-088).
- **OQ-4** — Existing out-of-category quote line (FR-042) → **A**: the line stays fully editable
  (quantity, price) and removable; its product cannot be changed; that product cannot be added in a
  new line.
- **OQ-5** — Variants → **A**: per variant — the picker lists only qualifying variants of a visible
  parent, a line with a non-qualifying variant is refused, and the marker is per variant.
- **OQ-6** — Which channels a website rule governs (FR-051) → **A**: a rule may be attached to any
  number of storefront channels; a channel has at most one rule.
- **OQ-7** — Rule conditions and activation (FR-050, FR-053) → (a) **A**: attribute conditions on
  boolean and choice attributes that are neither language- nor channel-scoped; (b) **A**: the
  join/leave preview is a mandatory confirmation step.
- **OQ-8** — Other writers on a governed channel (FR-054, FR-055) → for now, manual and bulk
  membership writes on a governed channel are **refused**; automatic writers (product create's
  default binding, duplicate, import, connectors) are **skipped** on a governed channel, so
  connectors comply unchanged; a port that connectors can ask is also available. The owner expects
  a manual change may be needed later: the design must not preclude a later per-product manual
  override (plan constraint, not a feature now — see *Dependencies and sequencing*).
- **OQ-9** — Module ownership → architect decides; the product owner's recommendation (a new
  module consuming `catalog`, `price_lists` and `admin_roles` through ports) stays a
  recommendation.
- **OQ-10** — First enable (FR-023) → **A**: accepted; until mapped, such roles see no products,
  and the configuration screen shows them as "sees no products".
- **OQ-11** — "The default keeps today's storefront" (FR-052) → **A**: the platform ships no rule
  attached to any channel; an instance attaches its own after the preview of FR-053.
- **OQ-12** — Marker for unrestricted users (FR-043) → **A**: the marker is shown only to restricted
  users.
- **Admission on a governed channel** (stated with the answers) → a product that a governed
  channel's rule has not yet admitted — newly created, or reactivated (by a connector or anyone
  else) — is not on that channel; a qualifying product may appear up to 5 minutes late. There is no
  window in which such a product is exposed before the rule admits it (FR-059).

### Session 2026-11-25

- **RQ-1** — A designated book that stops fitting (FR-001, FR-007) → **A**: designating a non-base
  book for a channel is refused unless the book is bound to that channel (and is a regular
  *everyone* book of that currency, OQ-1 c). If the designated book is later deleted, unbound from
  that channel or moved off the *everyone* audience, it counts as **not in force** — no catalogue
  price in that currency, fail-closed as OQ-1 (d), with no fallback to the base book — and the
  configuration screen flags the designation. Price-book administration is **not** blocked by a
  designation: deleting, unbinding or re-audiencing a designated book is allowed as today.
- **RQ-2** — Other admin paths that put a product on an order or quote (FR-037, FR-039, FR-043) →
  **C** (the recommendation): the admin order preview answers a line with a product or variant
  outside a restricted user's category the way admin order create does (the same refusal, naming
  the lines); admin reorder and admin clone-to-quote refuse such lines per variant with the same
  refusal (naming the lines, nothing created). The "no fixed price" marker is **not** shown on order
  create — it stays on quote screens only.
- **RQ-3** — Non-qualifying variants outside the picker (FR-005, FR-033) → **A** (the owner
  overruled the recommendation B: non-qualifying variants should not be displayed): for a restricted
  user, the product detail, the variant list (`/variants`), the price book grid and every other
  catalog admin route addressed by a product id show only the qualifying variants of a visible
  product; a non-qualifying variant addressed by id answers exactly as an absent product does.
  Restricted roles are not expected to edit products; if one holds `catalog:write`, its users still
  cannot see or edit non-qualifying variants (see *Assumptions*).

### Session 2026-11-25 — plan stage

Owner answers to the questions raised while planning. OQ-A – OQ-H are the owner questions of
`plan.md` (*Open questions for the owner*); I-2 – I-4 came from an instance's adoption plan and are
recorded here in generic terms.

- **OQ-A** — Timing of data-dependent changes (FR-060, FR-062) → **A**: bounded lag accepted. Admin
  read filtering follows a targeted catalogue-price change (a product or variant row on the base or
  designated book) within **60 s**, and a catalogue-wide change (category, attribute or "all" rows;
  a category membership or attribute value such a row selects by) or a change of a currency's
  designation within **150 s**. While a designation change is being applied, that currency
  contributes nothing: restricted users see no product that qualifies only through that currency
  (fail-closed, never early). A role, category, mapping or user's-role change, and a designated
  book entering or leaving force (schedule, status, deletion, unbinding, audience), apply from the
  next request. Order and quote **line** checks are always exact. → FR-060, FR-062, SC-008.
- **OQ-B** — Rule-excluded products on sales-team purchase paths → **B** (the owner answered
  "B, probably" — recorded as decided, with mild uncertainty; worth confirming at acceptance): quote → cart
  conversion and admin order create / preview accept a product that is absent from the request's
  channel **only** because that channel's website rule excludes it; a product absent for any other
  reason is still refused or dropped as today. → FR-090, FR-091.
- **OQ-C** — Activation default → **A**: the feature ships **off**; an operator turns it on.
  → FR-076.
- **OQ-D** — Cross-references to hidden products → **A**: links, grouped items and bundle options
  of a visible product that point to a hidden product are left out for restricted users; a write
  naming a hidden target answers not-found. → FR-080.
- **OQ-E** — Assistant tools and unique-key oracles → **A**: the assistant (prompt) tools' product
  reads are narrowed by the invoking user's scope; the bare SKU / URL-key "already taken" answer is
  accepted and documented, while the holder's id and name are never named to a user who cannot see
  that product (threat model TM-2). → FR-081, FR-082.
- **OQ-F** — Channel-level status as reactivation (FR-059) → **A**: a product's channel-scoped status
  moving to active on a governed channel counts as a reactivation for that channel; the membership
  is removed in the same transaction and the rule re-admits the product within 5 minutes.
  → FR-059, FR-092.
- **OQ-G** — Roles that could lift their own restriction → **1** (a new option; amends OQ-2): a role
  holding any **self-lifting permission** — `*`, `product_visibility:manage`,
  `platform.modules.activate` or `admin_users:manage` — is **always unrestricted**, cannot be mapped
  to a category and is never fail-closed. The fail-closed set is: unmapped
  roles holding `rfqs:handle` and none of the self-lifting permissions. → FR-022, FR-023, FR-026.
- **OQ-H** — Other admin read paths that return product data (threat model TM-9) → the plan's table
  is signed off as recommended (the owner answered "probably fine" — recorded as decided, with mild uncertainty):
  inventory admin lists and the inventory assistant "set stock" tool narrowed; inventory writes by
  product id accepted; price history by product answers as absent for a hidden product; a price
  change's lines leave hidden products out; price-book row writes accepted, row reads covered by the
  grid narrowing; products export and import through `import_export` refused (`403`) for a
  restricted user; audit log and admin notifications accepted (the configuration overview warns
  when a mapped role holds `audit_log:read`); product feeds, CMS, blog, CRM and tasks accepted.
  → FR-038, FR-083 – FR-088. *(Superseded in part 2026-12-09 by D27: a restricted user's product
  feed create, token rotate and file download are refused, and from 2026-12-11 (owner, OP-27a,
  OP-27b) feed duplicate and the delivery target update too; FR-087.)*
- **I-2** — Explicit "unrestricted" mapping → **A**: a role can be mapped to **unrestricted** as well
  as to a category; such a role sees everything an unrestricted user sees, including products with
  no catalogue price. → FR-020, FR-025.
- **I-3** — Configuring before enabling → **A**: the configuration is available only while the
  feature is on (FR-073). On first enable, unmapped fail-closed roles see no products until an
  administrator maps them; an instance configures right after enabling. Accepted. → FR-077.
- **I-4** — Channel-scoped values for a not-yet-admitted product → **A**: per-language and
  channel-scoped values (status included) that a connector writes for a governed channel are stored
  even while the product is not on that channel only because the rule has not admitted it yet, so
  on admission it already has its correct per-language state; the first channel-scoped status write
  on that channel after admission does not count as a reactivation (OQ-F). → FR-093.
- **Release of the order checks before spec 192** — superseded: spec 192 (PR #2009) merged to `master` on
  2026-11-30 and the gate is released. What 192 changed for these phases is in the *Gate met* note at the head
  of Phase 9a in tasks.md.
- **Q-1** — Is the first channel-scoped status write after admission exempt even when it really
  changes inactive → active? → **A**: yes. The rule has already admitted the product, so it shows on
  the channel at once; every other channel-scoped move to active follows the ordinary reactivation
  path (FR-092). → FR-092, FR-093.
- **Q-2** — A website rule's price condition during a designation rebuild → **A**: it keeps using the
  previous evaluation of that currency until the new one is ready, so a governed channel never drops
  and re-adds products because of the rebuild. Restricted admin users stay fail-closed for that
  currency during the rebuild (OQ-A). → FR-060, FR-061.
- **Q-3** — How far OQ-B reaches → (a) **yes**: admin reorder and admin clone-to-quote also accept a
  product absent from the channel only because of the website rule (the category check still
  applies to restricted users); (b) **yes**: checkout of a cart converted from an accepted quote
  keeps such a line through order placement (the product-owner proposal in FR-090 is now an owner
  decision). → FR-090, FR-091.

### Session 2026-11-25 — analyze stage

- **H2** — Which "channel-scoped status" counts for FR-090 – FR-093 (`analysis.md` H2) → **A**: only
  the product's **channel status** — its general status on that channel (the channel row) — counts.
  It alone decides whether a product is "inactive on that channel" for the sales-team paths
  (FR-090, FR-091) and whether a move to active is a reactivation (FR-092). **Per-language
  statuses** (channel × language) decide only storefront visibility in that language: they never
  make a product inactive on the channel for the sales-team paths, and a per-language status change
  is never a reactivation. Values stored before admission (FR-093) therefore have no effect on
  FR-090 / FR-091. → FR-090 – FR-093, US4 scenarios 6, 9, 10, 12. *Refined by N1 below*: the
  channel status counts whenever it was stored.
- **N1** — A channel status stored before admission, or left over for a product the rule excludes
  (`analysis.md` round 2, N1) → **A**: the **channel status always counts** for FR-090 / FR-091,
  whenever and by whomever it was stored — including values stored while the product was pending
  admission and values left over on a channel whose rule excludes the product. A product inactive
  on that channel by its channel status is not sold through the sales-team paths. Per-language
  statuses never count. Context: a PIM connector will get a setting so that it no longer writes an
  inactive channel status merely because a product is hidden in every language (a separate
  connector spec — see *Dependencies and sequencing*). → FR-090, FR-091, FR-093.
- **N6** — Which writers may store values pending admission → approved as proposed: every writer of
  channel-scoped values — the admin product save, copy to channels, connectors and the scoped-values
  CSV import — stores per-language and channel-scoped values for a governed channel the product is
  not yet admitted to, and an unrestricted admin user can read those pending values. → FR-093.
- **Client analyze N4** — Product references in `crm`, `projects` and `tasks` (mentions, opportunity
  links) → **accepted**: not narrowed. Creating an order or a quote from an opportunity MUST go
  through the same order and quote create paths that carry the refusals of FR-037 and FR-041 (the
  architect verifies). → FR-087.
- **N7** — Owner confirmation of the remaining product-owner text (the owner: "I approve them all")
  → each of the following is an owner decision:
  - the Polish marker text **"brak ustalonej ceny"** beside "no fixed price" (FR-043);
  - narrowing every catalog aggregate count for restricted users (FR-031);
  - bulk-operation list, detail, undo and execution rules (FR-033);
  - the not-cacheable header on the admin product list in every state (FR-036);
  - rules only narrow, never resurface inactive, archived or deleted products (FR-079);
  - a single overview permission warning, for `audit_log:read` (FR-086);
  - every item formerly listed as a product-owner proposal under *Assumptions*.
- **Client analyze N8** — Does a channel status going from inactive to inherited count as "moving to
  active" (FR-092)? → product-owner clarification, consistent with N1 (no stored value is not
  inactive) and OQ-F, not a new owner question: **yes**, when the inherited global status is
  active; no, when it is inactive. → FR-092.

### Session 2026-11-30 — search index queue (research R-22, plan.md *Owner answers — Phase 11*)

- **Q-S1** — Does FR-061's "including the storefront search index within 5 minutes" still hold now
  that the membership commits first and the search index catches up through its own queue? →
  **accepted as proposed**: the sentence now closing FR-061 — a change is applied when the
  membership has committed; the search index, search and type-ahead reflect it within the same 5
  minutes, measured from the change; a product leaving the channel is never shown by search or
  type-ahead after its membership change commits; only facet counts may include it until the index
  has caught up. SC-005 carries the same wording. → FR-061, SC-005.
- **Q-S2** — May `search` queue **every** per-product index update (product create, edit, archive,
  delete, category rename, organisation merge), not only membership changes, so that a saved or
  edited product appears in storefront search about 1 – 11 s after the save? → **yes**. → FR-061
  (no new FR: the 5-minute bound is unchanged); research R-22 item 1; tasks T108 – T111.
- **Q-S3** — During a catch-up, may facet counts and the estimated total include an evicted product
  (its name, price and URL are never shown)? → **accepted**. → FR-059, FR-061.
- **Q-S4** — Losing Redis data while `search.reindex_interval_minutes = 0` leaves the index stale
  until the next change of the product or a manual "Reindex products" → **accepted risk, to be
  documented for operators**: keep the periodic reindex on, or reindex after a Redis loss. → T115.
- **Earlier the same day (R-16)** — the restricted admin product list's p95 delta of +33 / +51 ms
  against the +50 ms budget (SC-007) → **accepted**.

### Session 2026-12-01 — owner rulings

- **R-16, restricted admin search** — the p95 delta of +46 / +35 / +52 ms (runs A, B, C) against the
  +50 ms budget (SC-007) → **accepted** under the same ruling as the counts residual (+51 ms).
- **FR-076, activation confirm (tasks.md WT-4)** — the confirm stays the manifest description beside
  the module switch, because the platform has no confirm-on-enable hook → **accepted**; not built.

### Session 2026-12-02 — owner answers for Phases 9a / 9b (spec 192 interplay)

- **Q1** — Does sharing a quote (spec 192 `quote_request.share`,
  `POST /api/v1/admin/quote-requests/:id/share`) re-check existing out-of-category lines? → **No
  re-check.** The FR-041 check applies only when a line is added or its product is changed; a share
  changes no line (consistent with FR-042). → FR-041, FR-042.
- **Q2** — After a share, a revision re-sends lines without ids and 192 pairs them with `pairLines`
  (192 FR-011). What is an existing and what is a new line for FR-041 / FR-042? → **192's pairing
  decides**: a line paired by `pairLines` is an existing line (FR-042: it stays, stays editable, its
  product unchanged); an unpaired line is a new line (the FR-041 check applies). Refusals name the
  line as `items.<i>`. → FR-041, FR-042.
- **Q3** — The "no fixed price" marker (FR-043) against 192's unpriced lines and `QUOTE_INCOMPLETE`
  → **Hide once priced**: on a quote line the marker is shown only while the line has no agreed
  price above 0; it stays in the product picker and the search, and on unpriced lines. The marker
  never blocks a share; `QUOTE_INCOMPLETE` stays driven only by missing agreed prices; the marker
  text stays visually and verbally distinct from 192's unpriced state. The fixed N7 text is
  unchanged. → FR-043.
- **Q4** — A revision changes only the variant of a `pairLines`-paired line (same product, different
  variant) → **treated as a new line for the check**: the new variant must pass the FR-041 category
  check like an added line; the line's price and quantity are unaffected; consistent with FR-005.
  → FR-041, FR-042.
- **9b-C1** — What does "as if the product were on that channel" (FR-090) keep? → **Only the website
  rule is bypassed.** The publication window and the audience restrictions STILL apply to a
  rule-excluded line: a line outside its window, or restricted to another audience, is absent for
  another reason and is dropped or refused as today. → FR-090, FR-091.
- **9b-C2** — Does a customer's own checkout of a cart that an operator reordered keep a
  rule-excluded line? → **No, as today.** The exception covers only the accepted-quote conversion
  (Q3). Admin reorder seeds the line (it has no channel filter today); the customer's later
  checkout refuses it as an out-of-channel product, because the line has no vouched quote origin.
  → FR-090, FR-091.
- **9b-C3** — Is the buyer's `POST /cart/from-quote-request/:id` an accepted-quote conversion? →
  **No, as today**: it copies a quote's products into the cart at list prices with no agreement and
  drops rule-excluded lines. The accepted-quote conversion is the one that seeds the cart from the
  approved quote (`seedBasketFromApproved`): the buyer's convert-to-order and the admin
  prepare-customer-basket. → FR-090.

### Session 2026-12-03 — owner decisions on who the line checks apply to, and two ways around them

Phase 9a-1 checks admin order and quote lines against a restricted administrator's category
(FR-037, FR-039, FR-041). These decisions settle who is checked when the caller is not an
administrator on an admin route, and close two ways a restricted administrator could put a hidden
product on an order or a quote without passing a check. The ids D1 – D6 are distinct from the
2026-12-02 answers Q1 – Q4.

- **D1** — The 9a changes break composers of `orders`, `quote_requests` and `contracts`. Must their
  changesets be major? → **No: the level stays minor.** The packages are 0.x, where a minor bump
  already signals a breaking change. The upgrade note of the next version
  (`docs/docs/upgrading-an-instance/`, English and Polish) MUST list the composer-facing breaking
  changes: the required `productVisibility` option of the `orders` and `quote_requests` modules;
  the required `lineCheck` option of reorder and clone; `OrderCreationAdminService.create`
  requiring `adminUserId: string`; the `kind` that now names a `QuoteRequestOperator`; the new
  port methods; that for a restricted administrator `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` comes
  before `404` and `409`; and that a restricted administrator can keep, re-quantity or remove an
  existing line with a hidden product on a quote modify (Q2, Q4, FR-042). → FR-101.
- **D2** — Which scope applies when an API key, the system or a worker calls
  `quoteRequestCommandPort`? → **The system scope (unrestricted)**, as today; this MUST be
  documented. The external order intake `POST /api/v1/external/orders` (API key, `orders:write`)
  stays unchecked by the admin visibility rules (research R-23 decision 3). → FR-095, FR-096.
- **D3** — A customer context (not an impersonating administrator) calling
  `quoteRequestCommandPort` is treated as the system today, so it could create a quote on behalf,
  modify lines, approve, cancel, assign, send a document or write custom fields with no check. →
  **`403 FORBIDDEN` for every method of the port** (an existing code; no new error code). An
  administrator impersonating a customer is still checked as that real administrator. → FR-095.
- **D4** — What does an administrator impersonating a customer do on the buyer routes? → **They act
  as that customer**: the buyer reorder and clone run no administrator check, and their lines come
  only from the customer's stored order. This MUST be documented. A restricted administrator cannot
  start an impersonation (D5). → FR-097.
- **D5** — **New requirement**: a restricted administrator (role mapped to a category, or
  fail-closed) MUST be refused with `403 FORBIDDEN` when creating an API key, and when starting the
  impersonation of a customer, because each would let them place a hidden product on an order or a
  quote through a path with no administrator check. Unrestricted administrators are unaffected. With
  `product_visibility_rules` absent or off, nothing is refused. The refusal's message is distinct
  from a missing permission and names no category. API keys created earlier by an administrator who
  is now restricted are **not** revoked (confirmed by D7).
  → FR-098 – FR-100.
- **D6** — How customer impersonation is scoped to the customers an administrator serves is a
  pre-existing concern of the core `admin_users` and `customers` modules, handled separately from
  this spec. → *Out of Scope*.
- **Accepted oracle** — On a quote modify, a paired stored line whose product is hidden **and**
  archived answers `409 PRODUCT_ARCHIVED`. The administrator already holds that line, so the answer
  reveals only that its product is archived. → FR-088, *Edge Cases*.
- **P1 – P4** — first written as product-owner proposals; **accepted by the owner on 2026-12-03 as
  written** and now owner decisions:
  - **P1** — The wording of the two refusal texts (FR-100). The reason identifier and message keys
    (`product_visibility_restricted`, `.api_key_create`, `.impersonation_start`) are decided under
    D5, which left their choice to the product owner.
  - **P2** — The refusals of FR-098 and FR-099 come before the target is looked up (the customer,
    the organisation, the key's binding), so a refused administrator learns nothing about the
    target (FR-100).
  - **P3** — D3's refusal applies whatever the state of `product_visibility_rules`: it is the port's
    own authorisation, not a visibility rule (FR-095).
  - **P4** — The upgrade note of D1 also lists the D3 and D5 behaviour changes (FR-101).
- **D7** — API keys created earlier by an administrator who is now restricted: revoke, flag or warn?
  → **Leave them as they are, with no warning.** → FR-100.
- **D8** — An impersonation session that is running when the administrator's role becomes restricted:
  end it? → **No: it runs until it expires or is ended as today.** The refusal applies only to
  starting a session. The residual window is accepted explicitly: for at most the remaining lifetime
  of a session started before the change, the administrator can act as that customer on the buyer
  routes, which have no administrator check (FR-097). → FR-100, *Edge Cases*.
- **D9** — Should the Admin UI offer the refused actions to a restricted administrator? → **No:
  "Create API key" and every "Log in as customer" entry (the customer screen; see D12 — no
  organisation screen has one) are disabled for a restricted or fail-closed administrator, with a
  reason saying why** (since D16, a short hint always visible beside the control). With the
  module absent or off they behave as today. → FR-102.
- **D10** — Should the configuration overview warn about these permissions? → **Yes**: a warning,
  as for `audit_log:read` (FR-086), when a role mapped to a category or fail-closed holds
  `integrations:manage` or `customers:impersonate`. → FR-086, FR-103.
- **D11** (owner, after the plan of block 9a-3, research R-25 decision 5) — The refusal's message
  keys cannot contain a dot (the error-translation check accepts a sub-key `[a-z][a-z0-9_]*` only).
  → **Spell them with underscores**: `product_visibility_restricted_api_key_create` and
  `product_visibility_restricted_impersonation_start`. The answer is `403 FORBIDDEN` with
  `details = { reason: 'product_visibility_restricted', code: <that key> }`, nothing else in
  `details`. A spelling change only; the meaning of P1 and FR-100 is unchanged. → FR-100, FR-102,
  US5-1, US5-3, US5-11.
- **D12** (owner) — FR-102 names "Log in as customer" actions on the organisation screens, but no
  organisation screen has one; the only one is on the customer detail screen, labelled "Impersonate"
  (pl "Zaloguj jako klient"). → **FR-102 covers that customer-detail action, and any future Admin UI
  entry that starts an impersonation.** The server refusal still covers both API routes (FR-099).
  → FR-102, US5-11, D9.
- **D13** (owner, research R-25 decision 8) — How long is the D8 residual window? → **Up to 30 days,
  kept and documented.** An impersonation session lasts at most 30 days from its start (the session
  lifetime of `auth`, not renewed by activity). Neither a role change nor the administrator signing
  out of the Admin UI ends it. It ends sooner when the administrator ends it; when that administrator
  is deactivated or deleted, or their password is changed or reset; when a second factor is enforced
  or withdrawn for them; or when the customer is blocked or deleted. The documented remedy is to
  deactivate the administrator or reset their password. → FR-100, *Edge Cases*.
- **D14** (spelling) — The audit-log read permission is `audit_log:read` (the spec wrote
  `audit_log:read`). → FR-086, FR-103, D10, *Assumptions*.
- **D15** (architect deviation, accepted by the product owner) — `customers` reads no visibility
  scope: its impersonate route asks `admin_users` (`ImpersonationPort.assertMayStart`) before it
  checks whether the customer exists, so the answer does not depend on the customer's existence
  (P2). One module owns the refusal. → *Dependencies and sequencing*.
- **Product-owner clarification** (consistent with D9 and FR-060, to be confirmed at acceptance) —
  A screen opened before the user's role was mapped may still show the actions enabled; the server
  refuses from the next request (FR-100), and the screen then shows the same FR-100 sentence instead
  of the generic permission message. → FR-102.

### Session 2026-12-04 — owner decisions at checkpoint 3d-2 (screens and overview)

- **D16** — How does a disabled action say why? FR-102 asked for a tooltip, but the admin kit has no
  tooltip primitive, and a hover-only text is unreachable by touch and fails WCAG 1.4.13. → **No
  hover text. Each disabled action carries a short reason, always visible beside the control and
  linked to it by `aria-describedby`**, so keyboard, touch and screen-reader users reach it. The
  reason is a short hint of at most about 80 characters; FR-100's full sentence stays the server
  refusal's message only. The hints:
  - `core` `apiKeys.create.restricted.hint` — en "Limited product visibility: this role cannot
    create API keys.", pl "Ograniczona widoczność produktów: ta rola nie może tworzyć kluczy API.";
  - `customers` `detail.impersonate.restricted.hint` — en "Limited product visibility: this role
    cannot log in as a customer.", pl "Ograniczona widoczność produktów: ta rola nie może logować się
    jako klient."

  While the role is restricted, the API key create form shows its fields disabled, and the empty
  API-key list offers no create action. → FR-102, D9, US5-11.
- **D17** — How do the overview warnings of FR-103 read? → **They describe the permission in words,
  as the audit-log warning does, and do not show the permission code; the role is named by the row
  the warning sits on.** The pl `customers_impersonate` warning reads "Ma uprawnienie do logowania się
  jako klient, ale przy ograniczonej widoczności produktów jej użytkownicy nie mogą z niego
  korzystać."; the en text is unchanged. → FR-103, US5-12.

### Session 2026-12-04 — owner answers after the master merge (research R-26, plan.md items 5 – 8)

The merge of `origin/master` made order placement one Command and brought two admin entry points
into view that this spec did not name. The architect's ruling (research R-26, threat model TM-20,
TM-21) put four questions to the owner (plan.md § *Open for the product owner*, items 5 – 8). The
owner answered them on 2026-12-04.

- **D18** (item 5) — The in-process order placement port (`orderCommandPort.place`) places the lines
  a basket holds. How is a call by an administrator without an impersonation judged? → **A: accepted
  and documented; no code change in this spec.** The port is judged by who acts and its caller is the gate: a customer acts as the
  buyer, an administrator impersonating a customer acts as that customer (FR-097), an API key, a
  worker or the system acts with the system scope (FR-096), and an administrator without an
  impersonation is not checked by this feature. No shipped admin route places through the port; the
  lines it places come from a basket, every administrator entry that chooses a basket's lines is
  checked (FR-037, FR-039, FR-104), and the lines of an approved quote copied into a basket were
  checked when they were added (FR-041, FR-042). The FR-088 documentation carries this row; the threat model
  records it (TM-20). Caller rules for `orderCommandPort.place` and `cartWritePort`, on the pattern
  of FR-095, are a follow-up outside this spec. → FR-088, *Edge Cases*, *Out of Scope*.
  *Superseded in part 2026-12-27 (issue #2389)*: `place` now refuses an administrator without an
  impersonation with `403 FORBIDDEN`; `cartWritePort` declares its caller's duty and refuses nobody.
- **D19** (item 6) — The admin quick order on behalf (the "Quick order on behalf" screen,
  `POST /api/v1/admin/quick-order/import` and `/build`) is an administrator entry that FR-037,
  FR-039 and FR-041 did not name. Must it apply the same line checks? → **A: yes, in this spec, as
  block 9c.**
  - The build checks every line before anything is written, for both targets (the customer's basket
    and a new quote request for the customer), with the refusal of FR-037 / FR-041:
    `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, each refused line named `items.<i>`.
  - The import answers a SKU whose product or variant is hidden from the administrator exactly as an
    unknown SKU.
  - The administrator is named explicitly by the request, never inferred.
  - With `product_visibility_rules` absent or off, both behave as today; `quick_order` declares that
    it degrades without the module.
  - *Clarification of D19 (product-owner, 2026-12-04, from the checkpoint 3e security review; not a
    new owner decision)*: "exactly as an unknown SKU" is read together with D1 and FR-033, so that
    no part of the answer tells hidden from unknown. A hidden product SKU or hidden variant SKU
    answers `product_not_found`, as an unknown SKU does. Attribute columns are matched against the
    visible variants only, so a hidden variant answers `variant_not_resolved`, exactly as a
    combination no variant has; it never makes a row ambiguous, and a product whose variants are
    all hidden answers `variant_not_resolved` for every row. The earlier wording, "product not
    found" for a row resolved to a hidden variant through attribute columns, would have shown that a
    hidden variant exists. Answering every row of a product whose variants are all hidden as
    `variant_not_resolved`, while a product with no variants is accepted as a simple product, shows
    a restricted user that the visible product has variants they cannot see. This is accepted: the
    product itself is visible to them, and no hidden variant's identity or count is revealed.
  → FR-037, FR-039, FR-041, FR-088, FR-101, FR-104, US5-14 – US5-18.
- **D20** (item 7) — Operator quote create flags a line whose product the website rule excludes
  with the advisory warning `PRODUCT_UNAVAILABLE_IN_SCOPE`, although FR-090 keeps such a line
  through conversion. → **Leave it.** The warning refuses nothing; FR-091's list of admin paths
  stays closed. → FR-091.
- **D21** (item 8) — How does the buyer's cart show a line kept by FR-090? → **Confirmed: it reads
  as available and is judged on its minimums, and it carries no link to the product page**, because
  that page still answers as for an absent product (FR-051). → FR-090, US4-10.

### Session 2026-12-07 — owner confirmations at the final acceptance

The owner confirmed on 2026-12-07 the two product-owner clarifications and the six build decisions
that the checkpoint acceptances (`acceptance-checkpoint-9c.md`, `acceptance-checkpoint-9a-2.md`)
had left open for him. They change no behaviour already built; D22 closes the clarification
inside FR-104, D23 – D26 confirm the decisions of block 9a-2.

- **D22** — For a restricted administrator, does a quick-order build line naming a product or
  variant that does not exist get refused like a hidden one? → **Confirmed: yes**, as
  `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` naming `items.<i>`, so the answer never tells a hidden
  product from a missing one (D1, FR-033). Unrestricted administrators keep today's answers. → FR-104, US5-14.
- **D23** — The Modify marker rule. → **Confirmed**: on the quote Modify screen the line's stored
  agreed price decides whether the marker shows, until the operator edits the price field; from then
  on the typed price decides. Create follows the typed price; the overview follows the stored price.
  → FR-043.
- **D24** — The copy of the refusal on the order and quote screens. → **Confirmed**: the row note
  EN "Outside your visibility category. Remove this line to continue." / PL "Poza Twoją kategorią
  widoczności. Usuń pozycję, aby kontynuować."; the reason beside the disabled button EN "Remove the
  marked lines to continue." / PL "Usuń oznaczone pozycje, aby kontynuować." → FR-037, FR-041, FR-104.
- **D25** — Save and Create stay disabled while a marked line remains. → **Confirmed.** The mark is
  lifted by removing the line (in Modify also by choosing another product or quantity 0), never by a
  retry. → FR-037, FR-041.
- **D26** — A marker read that fails after a write already committed. → **Confirmed**: the write
  answers without the marker and the full error is logged; reading the quote's detail still fails
  loudly. → FR-043.

### Session 2026-12-09 — maintainer ruling on product feeds (PR #2388)

The upstream maintainer posted this ruling publicly on PR #2388 on 2026-12-09. It is the human's
answer, recorded here as given; the product owner did not decide it. Verbatim:

> **Product feeds and restricted roles.** At the moment a user whose role is mapped to a visibility
> category (or fail-closed) and who holds `product_feeds:write` can create a feed, rotate its token,
> or download its file, and the result holds full data for products outside their category. The
> ruling is that, with the module present and on, those three actions answer `403 FORBIDDEN` with
> `details.reason = product_visibility_restricted` and their own codes, the same as API-key creation
> and impersonation start. Please add the refusals (and their en/pl messages) through the same port
> and pattern as FR-103; add tests for a restricted user, an unrestricted user, and module off
> (nothing changes); update FR-087, the docs table at `product-visibility-rules.md:356`, and the
> refusal table at `:477`. Webhooks stay as they are: they carry ids and SKUs only, and the existing
> `integrations:manage` warning already covers them. Please state that in the docs table.

- **D27** (maintainer ruling on PR #2388, 2026-12-09) — May a restricted user (FR-023: mapped to a
  category, or fail-closed) holding `product_feeds:write` create a product feed, rotate its token or
  download its file? → **No.** With `product_visibility_rules` present and on, each of the three
  actions answers `403 FORBIDDEN` with `details.reason = 'product_visibility_restricted'` and a code
  of its own, in English and Polish, the same as the API-key create and impersonation start
  refusals. Unrestricted users, and everyone while the module is absent or off, are unaffected.
  Webhooks are unchanged: they carry ids and SKUs only (the maintainer's statement; this spec has not
  verified the payloads), and the configuration overview's `integrations:manage` warning (FR-103)
  covers them; the documentation table states so. → FR-087, FR-088, FR-101, US5-19 – US5-23;
  extended 2026-12-11 by the owner's answers to OP-27a – OP-27e below (feed duplicate and the
  delivery target update refused too) → US5-24 – US5-28.
  - *Reading of the ruling (product owner)*: in this spec FR-103 is the configuration overview
    warning; the refusal pattern, the reason, the code keys and "nothing that exists is withdrawn"
    are FR-098 – FR-100 (D5, D7, D11, P2). The ruling's "the same port and pattern as FR-103" is
    read as that pattern. The docs lines it cites are
    `packages/modules/product_visibility_rules/docs/product-visibility-rules.md` (the surface table
    and the *Refusals for a restricted administrator* table).
  - *Product-owner choices, to be confirmed by the maintainer, as P1 and P2 were*: the three code
    keys (D11's underscore spelling, noun before verb as the existing two):
    `product_visibility_restricted_product_feed_create`,
    `product_visibility_restricted_product_feed_token_rotate` and
    `product_visibility_restricted_product_feed_download`; their en / pl sentences (FR-087), on
    FR-100's template and the product feeds screens' own words ("link", "Pobierz plik"); and that
    the refusal comes after the route's permission check and before the feed is looked up (P2); and
    the FR-101 addition (the upgrade note and the `product_feeds` module page list the refusals,
    following P4). *(2026-12-11: the placement is confirmed by the owner, see below; the three keys,
    their sentences and the FR-101 addition remain product-owner choices.)*
  - *Product-owner reading of "download its file"*: both admin routes that return a feed's file,
    the published file and a past run's file, are the one download action and share its code.
  - **Open points (raised 2026-12-09 for the maintainer; all closed 2026-12-11 by the owner)**. The
    project owner on our side answered them on 2026-12-11; each answer below is recorded as given,
    and the product owner did not decide it. The owner also confirmed that every D27 refusal,
    including the two added here, comes after the route's permission check and before the feed is
    looked up, and applies only while `product_visibility_rules` is present and on: with the module
    off or absent, and for unrestricted users, the behaviour is today's.
    - **OP-27a — Feed duplicate** (`POST /api/v1/admin/product-feeds/:id/duplicate`,
      `product_feeds:write`) creates a new feed and returns its new token and public URL, the same
      result as create. Unrefused, it reaches what D27 refuses on create. The product owner
      recommends treating it as create (the same refusal and code), but that is the maintainer's
      call.
      - **Closed 2026-12-11 (owner)**: refused like create, `403 FORBIDDEN` with
        `details.reason = 'product_visibility_restricted'`, but with a code of its own,
        `product_visibility_restricted_product_feed_duplicate`. → FR-087, US5-24.
    - **OP-27b — Delivery target and runs.** `PUT /api/v1/admin/product-feeds/:id/delivery` sets
      where a feed's published file is pushed, and a run (`POST …/:id/generate` or the schedule)
      then delivers the file there; `POST …/:id/delivery/test` only checks the connection. A
      restricted user holding `product_feeds:write` can so send a feed's file to a target of their
      choosing without downloading it.
      - **Closed 2026-12-11 (owner)**: `PUT /api/v1/admin/product-feeds/:id/delivery` is refused,
        `403 FORBIDDEN` with `details.reason = 'product_visibility_restricted'` and the code
        `product_visibility_restricted_product_feed_delivery_update`. `POST …/:id/delivery/test`
        stays allowed, because it only checks a connection and delivers no product data. → FR-087,
        US5-25, US5-26.
    - **OP-27c — Edit and generate.** `PATCH /api/v1/admin/product-feeds/:id` (the selection, the
      template, the price book) and `POST …/:id/generate` on an existing feed change what its
      existing public URL serves.
      - **Closed 2026-12-11 (owner)**: unchanged. Neither hands the file to the restricted user;
        refusing them goes beyond the ruling. → FR-087.
      - **Superseded in part 2026-12-14 by D32 (owner)**: generate, and an edit that changes what the
        file selects or prices, are refused; the rest of the edit stays allowed. See *Session
        2026-12-14 (continued)*. → FR-110.
    - **OP-27d — Earlier links held by a restricted user.** A restricted user who copied a feed's
      public URL before their role was restricted (or who created the feed then) can still read it
      through the public route, which checks no administrator. FR-087 keeps existing feeds and
      tokens working (as D7 for API keys); this residual is recorded for the maintainer's
      confirmation, as D7 confirmed D5.
      - **Closed 2026-12-11 (owner)**: unchanged and documented, as D7 does for API keys. → FR-087,
        FR-088.
      - *(Narrowed 2026-12-11 by D28: "held" links are only those obtained before the restriction;
        no admin response gives a restricted user a working link any more. See the session below.)*
    - **OP-27e — Screens and overview.** The ruling asks for no disabled feed actions in the Admin
      UI (as FR-102 does for API keys and impersonation) and no overview warning for a restricted
      role holding `product_feeds:write` (as FR-103); none is required. FR-086's "the only
      permission warnings" stays true.
      - **Closed 2026-12-11 (owner)**: no disabled buttons and no overview warning in this round.
        FR-086's "only permission warnings" stays true. → FR-087.
  - *Product-owner choices on the owner's answers (2026-12-11)*: the en / pl sentences of the two new
    codes (FR-087), on the same template and the feed screens' own words ("Duplicate" /
    "Duplikuj", "Save delivery settings" / "Zapisz ustawienia dostarczania"); that
    `DELETE …/:id/delivery` (removing the target), `GET …/:id/delivery` and
    `GET …/:id/delivery/attempts` stay unchanged, as the owner refused only the `PUT`.

### Session 2026-12-11 — owner direction after the security review of the D27 build

The security review of the D27 build (commits `e3eb410ea2` – `f878dc3069`) found three ways a
restricted user still reads hidden products' data through `product_feeds`. The project owner's
direction for them: close the product-feed bypasses directly, within the module's scope, without a
round-trip to the maintainer; the maintainer's ruling (D27) is that a restricted user must not get
the whole catalogue through feeds. D28 – D30 are the decisions relayed under that direction on
2026-12-11, recorded as given; the product owner did not decide them. Each applies only while
`product_visibility_rules` is present and on and the acting user is restricted (FR-023: mapped to
a category, or fail-closed); unrestricted users, and everyone while the module is absent, disabled
or switched off (FR-073), keep today's behaviour.

- **D28** (owner direction, 2026-12-11; review finding B1) — The feed's admin read model carries the
  working public link (`token.url` with `urlIsLive: true`), since the token is stored recoverably.
  The list, the detail and `PATCH` answer with it on `product_feeds:read` or `:write`,
  and the public route checks no administrator, so a restricted user could read any existing feed's
  link and fetch the full file: the create, rotate and download refusals of D27 were moot for
  existing feeds. OP-27d accepted only links the user obtained before the restriction, not obtaining
  them now. May a restricted user see a feed's working link? → **No.** Every admin response that
  carries a feed's token view gives a restricted user the **masked** form: `url` is the public URL
  built from the token's prefix and `…` (not a working link) and `urlIsLive` is `false`, the same
  wire shape as a token issued before the token became recoverable; `prefix`, `rotatedAt` and
  `revokedAt` are unchanged, and a revoked or absent token still answers `url: null`. Nothing is
  revoked: the link keeps serving the channels that fetch it. → FR-105, FR-087, FR-088, FR-101,
  US5-29 – US5-32; OP-27d narrowed below.
  - *Product-owner record (Admin UI)*: the feed screen's link card already renders the masked form:
    it shows `…<prefix>…` with the copy `feeds.link.masked` (en: "This link was issued before the
    platform could store it readably, so only its beginning is known. Replace it to get one you can
    copy."; pl: "Ten link został wydany, zanim platforma potrafiła go zapisać w sposób
    odczytywalny, więc znany jest tylko jego początek. Zastąp go, by dostać taki, który da się
    skopiować.") and no copy button. For a restricted user that copy is not true (the link was not
    issued early) and it points at *Replace*, which D27 refuses. OP-27e (no feed UI work this round)
    stands, so **no UI change** is made; the inaccurate copy is an accepted residual, and a
    restricted-specific hint is left to the owner (see FR-105).
- **D29** (owner direction, 2026-12-11; review finding W1) — The two draft previews read products
  outside the user's category: `POST /api/v1/admin/feed-previews/template` renders a full feed item
  (product data and resolved prices) for any product id, not narrowed by the user's visibility; and
  `POST /api/v1/admin/feed-previews/selection` answers `matchedCount` and a sample of `{ id, sku,
  name }` over the whole catalogue. May a restricted user preview hidden products? → **No; both are
  narrowed by the user's visibility.** The template preview of a hidden product answers exactly as
  for an unknown product id (same status, code and message), so it is no existence oracle; the
  selection preview's count and sample hold only products visible to the user. → FR-106, FR-038,
  FR-088, FR-101, US5-33 – US5-35.
  - *Product-owner choices under D29, to be confirmed by the owner*: a hidden variant of a visible
    product named by id answers as a variant id that does not exist (the preview's own not-found
    for a variant; FR-005 answers such a variant on the catalog routes as an absent product); with
    no variant named, a hidden variant is never picked; and a product with no visible variant
    answers as a product that does not exist.
- **D30** (owner direction, 2026-12-11; review finding W2) — A run's issue list
  (`GET /api/v1/admin/product-feeds/:id/runs/:runId/issues`, `product_feeds:read`) and its CSV export
  (`GET …/issues/export`, `product_feeds:write`) name the product id, variant id, SKU, output name
  and detail of every product the run flagged, hidden ones included; the module itself calls the
  export "the same disclosure as the artefact by another route". → **Narrowed, not refused**: for a
  restricted user both hold only issues of products visible to them; the rows of hidden products are
  left out, and whatever the response counts matches the rows it holds. Narrowing keeps the run's
  diagnostics usable and matches how other admin reads are narrowed (FR-031, FR-083). → FR-107,
  FR-038, FR-088, FR-101, US5-36 – US5-38.
  - *Product-owner choices under D30, to be confirmed by the owner*: issues that name no product
    (feed-level issues) are kept; an issue whose product or variant no longer exists is left out,
    because its visibility cannot be shown (fail-closed, as FR-023); an issue naming a hidden
    variant of a visible product is left out (FR-005); the severity and reason filters and the page
    limit apply to the rows the user may see.
  - *Product-owner reading of the run counts* (2026-12-11): the run's recorded counts and a feed's
    `publishedItemCount` were to stay as recorded for every user, as an accepted oracle ("how many,
    not which"). **Superseded 2026-12-14 by D31**: that reading was wrong, because a restricted user
    who may edit a feed's selection and generate it (OP-27c) can make the counts answer for a
    selection of their own choosing, which tells *which*. See *Session 2026-12-14*.
- *OP-27d narrowed by D28*: the owner's answer of 2026-12-11 ("unchanged and documented") covers only
  a link a restricted user **obtained before their role was restricted** (copied then, or received
  from create or rotate then). It does not cover obtaining a link now: from D28 no admin response
  gives a restricted user a working link. → FR-087, FR-088.
- **Product-owner record — FR-033 and the batched bulk pre-check** (code review of `ba94b336c9`,
  2026-12-11). The bulk edit now reads visibility once per chunk of 25 products before writing them;
  status and attribute writes have no re-check inside their write transaction (restore and the scope
  Command keep one). FR-033 says a queued operation MUST NOT write a product hidden from the
  requester "at the moment of the write"; the 2026-11-25 owner approval (N7) covers the bulk
  execution rules, and threat model TM-1 [block] requires "the worker re-check must be per product
  at write time, not per request". → **FR-033 stands as written.** Relaxing it to "checked at most
  one chunk before the write" would change an owner-approved MUST and a block finding, which is the
  owner's call, not the product owner's; meeting it is a code fix that needs no product decision
  (for example the batched read kept, plus a cheap per-product re-check at each write, inside its
  transaction where the write has one).
  The code goes back to the developer. If the owner prefers to accept the chunk window instead, FR-033,
  TM-1 and the documentation of FR-088 must say so together. → FR-033 (unchanged), TM-1 (unchanged).
- **Product-owner record — website-rule passes do not overlap** (code review of `0226c41509`,
  2026-12-11). The build runs website-rule membership passes one at a time across worker processes,
  because two overlapping passes could let an older result land after a newer one; the spec did not
  record that guarantee. The review found the exclusivity can lapse while a pass is still running
  (for example when the database ends an idle transaction that holds it). The guarantee is a
  consequence of FR-061 (membership follows the latest change), not a new product choice, so it is
  recorded as a requirement with no mechanism named. → FR-108, US4-14. *Update 2026-12-11*: the
  lost-holder case the review found is now part of the requirement (US4-15), and the architect's
  plan covers it with a fencing epoch.

### Session 2026-12-14 — owner decision after the security review of the D28 – D30 build

- **D31** (owner decision, 2026-12-14; security review finding WARN-1 on the D28 – D30 build) — A
  restricted user (FR-023: mapped to a category, or fail-closed) may still edit a feed's selection
  rule and price book and generate it (OP-27c, maintainer ruling; unchanged). A run's counts are
  computed over the whole catalogue, so a selection narrow enough to name one product, run and read
  back through its counts, tells whether a product the user cannot see exists. The product owner's
  reading under D30 that the counts are an accepted oracle revealing "how many, but not which" was
  wrong. May a restricted user read a feed's or a run's recorded counts? → **No.** While
  `product_visibility_rules` is present and on, every admin read that carries them gives a
  restricted user the counts as **withheld**: the value `null`, and the answer marks itself with
  `countsWithheld: true` (a field present only for such a user, the convention of
  `withheldMemberCount` in `price-books`). Edit and generate stay allowed (OP-27c). Unrestricted
  users, everyone while the module is absent, disabled or off, and the system scope get answers
  byte-identical to today's (SC-003). A failure to read the user's visibility is not caught: it
  answers a `5xx`, never the counts (TM-22). → FR-109, FR-088, FR-101, FR-107, US5-38 – US5-41.
  - *Which values are counts* (product-owner reading, from the routes as built): a run's
    `consideredCount`, `emittedCount`, `skippedCount`, `warningCount` and `issueOverflow`; its
    artefact's `itemCount` and `byteSize` (the file's size grows with each item it holds); a feed's
    `publishedItemCount`; and a run's `failureDetail` when the run failed with
    `skip_threshold_exceeded`, whose text states two of the counts. The answers that carry them: the
    feed list, the feed detail (with its `lastRun`), the feed edit and token revoke answers (they
    return the feed), the runs list and the run detail. The Admin UI shows a withheld count as "—"
    with a short explanation, never as `0`.
  - *Open for the owner (recorded, not decided)*: some values are not counts but follow from them —
    a run's `status` (`empty` when nothing was emitted; `completed_with_warnings`; `failed` with
    `skip_threshold_exceeded`), whether a run published (`publishedAt`, `publishedArtefactId`,
    `artefact` present or `null`) and whether a delivery attempt followed. D31 names the counts; it
    does not withhold these, so a selection narrow enough to name one product still tells empty from
    not empty through them. Closing that is a further owner decision (for example withholding
    `status` too, or refusing a restricted user `generate`, which OP-27c allows).
    **Closed 2026-12-14 by D32** (owner): a restricted user may no longer generate a feed nor change
    what it selects or prices, so no run outcome answers for a selection they wrote.

### Session 2026-12-14 (continued) — owner decision after the review of the D31 build

- **D32** (owner decision, 2026-12-14; residual found by the D31 builder) — After D31 a run's
  `status` (`empty` against `succeeded`, a `failed` run with `skip_threshold_exceeded`), whether it
  published and whether a delivery followed still tell a restricted user (FR-023: mapped to a
  category, or fail-closed) whether a selection they wrote matches a product they cannot see.
  May a restricted user generate a feed, or change what it selects or prices? → **No.** While
  `product_visibility_rules` is present and on, a restricted user is refused, the same way as the
  five D27 refusals (`403 FORBIDDEN`, `details` exactly `{ reason: 'product_visibility_restricted',
  code }`, a translated sentence in English and Polish, one `warn` log line, nothing written):
  - **feed generate** (`POST /api/v1/admin/product-feeds/:id/generate`) — code
    `product_visibility_restricted_product_feed_generate`; refused after the route's permission check
    and before the feed is looked up, as D27 (P2);
  - **a feed edit that changes what the file selects or prices** (`PATCH
    /api/v1/admin/product-feeds/:id` whose body changes a selection field, FR-110) — code
    `product_visibility_restricted_product_feed_selection_update`. Every other edit (the name, the
    slug, the schedule, enabled) stays allowed.

  Scheduled runs of existing feeds keep running in the system scope; D31's withheld counts stay as
  built; unrestricted users, everyone while the module is absent, disabled or off, and the system
  scope are byte-identical to today (SC-003). This **goes beyond the maintainer's ruling** of
  2026-12-11 (OP-27c: edit and generate allowed because neither hands the file to the user). The
  owner's reason, recorded as given: *a restricted user who controls a feed's selection and can run
  it learns about hidden products from any run outcome* — the counts (closed by D31) were one such
  outcome; the status, the publication and the delivery are others, and withholding each in turn
  leaves the next. Refusing the control closes them together. → FR-110, FR-087, FR-088, FR-101,
  OP-27c, US5-40, US5-42 – US5-47.
  - *Architect's choices under D32, to be confirmed by the owner*:
    - **The selection fields** (from `updateProductFeedRequestSchema` and what a run reads; FR-110):
      `selectionRule`, `salesChannelId`, `priceListId`, `currencyCode`, `pricePresentation`,
      `taxCountry`, `languageCode` and `feedTemplateId`. Each one decides which products the file
      holds or which prices it carries: the rule and the channel decide which products are
      considered; the price book, the currency, the price presentation and the tax country decide the
      prices, and a product without a price, or a gross price without a tax rate, is skipped; the
      language picks the texts and links through the language chain, and a required field left empty
      or a link that cannot be built skips the product; the template decides the fields, and a
      required field, an image, a category mapping or a product type the product cannot meet skips
      it. The name, the slug (it names the file and the link's path, not what the file holds), the
      schedule and enabled change none of that and stay allowed.
    - **Compared to the stored value.** A body that sends a selection field with the value the feed
      already holds (after the same normalisation the write applies: currency and tax country in
      upper case, an empty tax country as none, ids compared without regard to case, the rule
      compared as parsed) is not a change and passes: the Admin UI's settings form re-sends the rule
      and the price fields on every save. A value that cannot be parsed is not the stored one and is
      refused. One changed selection field refuses the whole request: nothing is written, not even
      the allowed fields of the same body.
    - **What the comparison reads.** The refusal reads the user's restriction first; only for a
      restricted user whose body carries a selection field does it read that feed's stored selection
      fields, and nothing else (no catalog, no run). When the feed does not exist, or its id is
      malformed, the refusal does not answer and the route answers as today (`404` / `400`), the
      same answer every writer gets. It reveals nothing a writer may not already read: the edit's own
      answer returns the whole feed, selection included, to anyone allowed to edit it (FR-105,
      FR-109 apply to it). This is the one D27-style refusal that is not decided before the feed is
      looked up; its decision depends on the feed by definition.
    - **Admin UI**: no control is disabled (OP-27e stands); the settings form sends a selection field
      only when the user changed it; the refusal's sentence is shown where the action's error is
      shown today (the feed screen's *Generate now*, the feed list's row action and the settings
      form's save), never a generic failure.
  - *Maintainer ruling, 2026-12-15 (PR #2388), verbatim*: "The D32 residual: not accepted as a
    residual. Please make `update` re-check against the row it loads, inside the write, so a value
    that is unchanged against the pre-handler's read but changed against the stored row is still
    refused. Please add a test for the interleaving: another administrator's edit lands between the
    pre-handler and the write, and the restricted user re-sends the old value, which gets a 403 and
    leaves nothing written." → **The residual is closed.** The pre-handler stays as the early answer
    (it refuses before the body is parsed or the bindings are validated). The authoritative check is
    inside the write: for a restricted user, the update Command loads the feed under a row lock
    (`SELECT … FOR UPDATE`, held until the transaction ends, so no other edit can commit between the
    check and the write) and compares the sent selection fields with that row by the same rule; a
    change is the same refusal (code, `details`, sentence, one `warn` line), and nothing is written,
    audited or emitted. The restriction comes from the route's one restriction read of the request,
    passed to `update` explicitly; it is not cached. Unrestricted users, the module off and the system
    scope take today's path unchanged (SC-003). → FR-110, T179 – T183.
  - *Open for the owner (recorded, not decided)*: a feed **template** edit (`PATCH
    /api/v1/admin/feed-templates/:id` and its field routes, `product_feeds:write`) changes which
    products every feed using that template skips, and a restricted user may still change a feed's
    schedule or enable it, so a scheduled run of a selection they did not write can still answer
    through its status. D32 names the feed's own edit and generate; it does not refuse template edits
    or schedule changes.

## User Scenarios & Testing *(mandatory)*

The examples use four categories an operator might configure: **domestic** (currency A > 0),
**export** (currency B > 0), **service** (A > 0 or B > 0) and **management** (A ≥ 0 or B ≥ 0).
They are examples of configuration, not shipped data.

### User Story 1 - A restricted user finds only the products their category allows (Priority: P1) — MVP

A domestic sales representative searches the admin product list, opens a product, uses the admin
global search and selects "all matching" for a bulk action. Everywhere they see only products with
a catalogue price above zero in currency A; the counts and pages are those of what they can see.

**Why this priority**: The core of the issue; every other part builds on the server knowing what a
user may see.

**Independent Test**: Five products (A > 0 only, B > 0 only, both > 0, A = 0 only, no price) and
three users mapped to domestic, export and management; call each enforced read and compare.

**Acceptance Scenarios**:

1. **Given** a product priced only in currency B, **When** a domestic user lists, searches or
   opens it by id, **Then** it is not listed and its detail answers exactly as for a product that
   does not exist; **When** an export user does the same, **Then** it is found.
2. **Given** a product with no catalogue price in any currency, **When** any restricted user
   searches, **Then** it is not found.
3. **Given** a product whose only catalogue price is 0 in currency A, **When** a domestic user
   searches, **Then** it is not found; **When** a management user searches, **Then** it is found.
4. **Given** 30 products of which 12 are visible to a domestic user, **When** the user pages
   through the list 10 at a time, **Then** the total is 12, the pages hold 10 and 2, and the
   status counts add up to 12.
5. **Given** the platform administrator, **When** they use any of these reads, **Then** they see
   exactly what they see today.
6. **Given** a role holding `rfqs:handle`, none of the self-lifting permissions
   (FR-026) and mapped to nothing, **When** a user with it opens the product list, **Then** it is
   empty and the screen says the role has no product visibility category.
7. **Given** a role without `rfqs:handle` and mapped to no category, **When** a user
   with it opens the product list, **Then** they see what they see today.
8. **Given** a product hidden from a domestic user, **When** the user calls any catalog admin route
   addressed by its id — a sub-resource read, update, archive, restore, duplicate, or a bulk update
   naming it — **Then** the server answers exactly as for a product that does not exist and changes
   nothing.
9. **Given** a domestic user creating an order in the Admin UI, **When** the request has a line for
   a product (or a variant) outside their category, **Then** the server refuses it, naming the line,
   and no order is created; **When** an unrestricted user sends the same request, **Then** the
   behaviour is today's.
10. **Given** a product hidden from a domestic user, **When** the user edits its price-book rows or
    its SEO data by product id, **Then** the edit behaves as today (not refused).
11. **Given** a role holding the wildcard `*` (not the platform-administrator role), or any other
    self-lifting permission together with `rfqs:handle`, **When** a user with it opens the product
    list, **Then** they see what they see today: the role is always unrestricted and cannot be
    mapped (OQ-G; amends the earlier reading of this scenario, which expected an empty list).
12. **Given** a visible configurable product with one qualifying and one non-qualifying variant,
    **When** a domestic user opens its detail, its variant list, any other catalog admin route
    addressed by its id, or the price book grid, **Then** only the qualifying variant is shown;
    **When** the user addresses the non-qualifying variant by its id (read or write), **Then** the
    server answers exactly as for a product that does not exist and changes nothing; **When** the
    user (holding `catalog:write`) saves the product, **Then** the non-qualifying variant is
    unchanged.
13. **Given** a domestic user, **When** they preview an order total in the Admin UI, reorder a past
    order or clone an order into a quote request, and a line's product or variant is outside their
    category, **Then** the server refuses with the same refusal as order create, naming the lines,
    and nothing is created; **When** an unrestricted user does the same, **Then** the behaviour is
    today's.
14. **Given** a management user and a product whose only qualifying price is 0, **When** they add it
    on admin order create, **Then** no "no fixed price" marker is shown.
15. **Given** a role holding `rfqs:handle` and mapped to **unrestricted**, **When** a user with it
    uses any of these reads, **Then** they see exactly what they see today, including products with
    no catalogue price (I-2).
16. **Given** a visible product linked to a hidden product (a related link, a grouped item or a
    bundle option), **When** a domestic user reads the visible product's links, grouped items or
    bundle options, **Then** the hidden target is left out; **When** they save a link, grouped item
    or bundle option naming the hidden target, **Then** the server answers as for a product that
    does not exist and changes nothing (OQ-D).
17. **Given** a product hidden from a domestic user, **When** the user asks an admin assistant tool
    about it (by name, SKU or id), including the inventory "set stock" tool, **Then** the tool
    answers as for a product that does not exist and writes nothing (OQ-E, OQ-H).
18. **Given** a domestic user creating a product whose SKU or URL key a hidden product already
    holds, **When** they save, **Then** the save is refused as "already taken" and the answer names
    neither the holder's id nor its name (OQ-E).
19. **Given** a product hidden from a domestic user, **When** the user lists inventory, reads the
    product's price history, or reads a price change's lines, **Then** the product is left out of
    the lists and its price history answers as for a product that does not exist; **When** the user
    runs a products export or import, **Then** the server refuses it with `403` (OQ-H).
20. **Given** a product priced only by a base-book row in currency A, **When** that row is removed,
    **Then** a domestic user stops seeing the product within 60 s; **When** a domestic user adds the
    product to an admin order line in that window, **Then** the line is refused at once (line checks
    are exact — OQ-A).

---

### User Story 2 - An administrator configures categories, price books and role mapping (Priority: P1)

An administrator names the categories, sets their currency conditions, designates which price
book holds each currency's catalogue price and maps each admin role to a category, all in the
Admin UI, without a deployment.

**Why this priority**: US1 has nothing to enforce without configuration; the merchant's role
matrix is data, not code.

**Independent Test**: Create a category "export: B > 0", map a new role to it, assign the role to
a user, and observe US1's export behaviour for that user without them signing in again.

**Acceptance Scenarios**:

1. **Given** a category with conditions "A > 0" and "B ≥ 0", **When** it is saved, **Then** a
   product qualifies for it when it meets at least one condition.
2. **Given** a currency with no designated book, **When** catalogue prices in it are evaluated,
   **Then** that currency's base book is used.
3. **Given** a role's mapping is changed from domestic to export, **When** a user with that role
   makes their next request, **Then** the export category applies.
4. **Given** an administrator holding only the read permission of this feature, **When** they open
   the configuration, **Then** they see it and cannot change it.
5. **Given** any configuration change, **When** it is saved, **Then** the audit log records who
   changed what, before and after.
6. **Given** the platform-administrator role, or any role holding a self-lifting permission
   (FR-026), **When** an administrator tries to map it to a category or to "unrestricted", **Then**
   the Admin UI does not offer that, and the server refuses it.
7. **Given** currency B designated to a non-base *everyone* book together with channel X, **When** a
   product has a row in that book, **Then** its catalogue price in B is the engine's price for
   channel X; **When** the book is in force but has no row pricing the product, **Then** the base
   book's price stands; **When** the book is not in force (draft, expired, outside its schedule),
   **Then** the product has no catalogue price in B, even if the base book prices it.
8. **Given** a book whose audience is not *everyone*, **When** an administrator tries to designate
   it, **Then** the Admin UI does not offer it, and the server refuses it.
9. **Given** the feature is enabled for the first time, **When** the configuration screen is
   opened, **Then** every unmapped role holding `rfqs:handle` and none of the self-lifting
   permissions is listed as "sees no products"; roles holding a self-lifting permission are listed
   as "unrestricted (cannot be mapped)" (OQ-G).
10. **Given** an *everyone* book of currency B that is not bound to channel X, **When** an
    administrator tries to designate it for B with channel X, **Then** the Admin UI does not offer
    it, and the server refuses it.
11. **Given** currency B designated to a book with channel X, **When** an administrator deletes the
    book, unbinds it from channel X or changes its audience from *everyone*, **Then** the price-book
    change is saved as today; from then on no product has a catalogue price in B (the base book is
    not used in its place), and the configuration screen flags the designation as not in force.
12. **Given** a role holding `rfqs:handle`, **When** an administrator maps it to **unrestricted**,
    **Then** its users see what an unrestricted user sees, the role screens show "unrestricted",
    and the change is audited (I-2).
13. **Given** a role mapped to a category, **When** an administrator later gives the role a
    self-lifting permission in role administration, **Then** from the next request its users are
    unrestricted, the stored mapping has no effect, and the configuration screen flags the role
    (FR-026).
14. **Given** a fresh upgrade of an instance, **When** nobody has turned the feature on, **Then** no
    user sees anything different and the configuration screens are absent; **When** an
    administrator turns it on, **Then** the configuration screens appear and unmapped fail-closed
    roles see no products until mapped (OQ-C, I-3).
15. **Given** currency B is re-designated to another book, **When** a domestic-B user lists products
    while the change is being applied, **Then** products that qualify only through B are not listed;
    within 150 s they are listed again according to the new book (OQ-A).

---

### User Story 3 - A sales representative can only quote what they may sell (Priority: P2; after spec 192)

On the quote-request create and edit screens, the product browser and picker list only the
representative's visible products; the server refuses a line with any other product; a product
the user sees only through a "≥ 0" condition at price 0 is marked "no fixed price".

**Why this priority**: Closes the gap a client-only filter would leave; sequenced after spec 192
because that spec is rewriting the same screens and service.

**Independent Test**: As a domestic user, send a quote create request with one visible and one
hidden product; then, as a management user, add a product priced 0 in currency A.

**Acceptance Scenarios**:

1. **Given** a domestic user, **When** they create a quote request with a line for a product
   priced only in currency B, **Then** the server refuses the request and names the line; no quote
   is created.
2. **Given** an existing quote with a line whose product has since left the user's category,
   **When** the user saves another change to the quote, **Then** that line stays on the quote;
   **When** the user changes that line's quantity or price, or removes it, **Then** the change is
   saved; **When** the user changes that line's product, or adds the same product in a new line,
   **Then** the server refuses it.
3. **Given** a management user and a product whose only qualifying price is 0, **When** it appears
   in the offer product search and on the quote line, **Then** it carries the marker "no fixed
   price", in the user's interface language; **When** an unrestricted user sees the same product,
   **Then** no marker is shown.
4. **Given** an unrestricted user, **When** they add any non-archived product, **Then** the
   behaviour is today's.
5. **Given** a visible configurable product with one qualifying and one non-qualifying variant,
   **When** a restricted user opens the offer picker, **Then** only the qualifying variant is
   offered; **When** they send a line with the non-qualifying variant, **Then** the server refuses
   it; the marker is decided per variant.

---

### User Story 4 - The storefront shows what the website rule says (Priority: P2)

An administrator defines a named rule — for example "attribute *flag A* is true and the catalogue
price in currency A is > 0" — and attaches it to a storefront sales channel. From then on, the
rule alone decides which products are members of that channel: products the rule excludes stay
sellable through the sales team but are absent from the storefront.

**Why this priority**: Lets a merchant keep sales-team-only products off the storefront without
hand-maintaining channel membership, and without a PIM connector undoing it.

**Independent Test**: Attach a rule to a channel; change a product's flag attribute; check the
storefront listing, type-ahead, search and product URL within 5 minutes.

**Acceptance Scenarios**:

1. **Given** no rule attached to a channel, **When** the feature is installed and enabled, **Then**
   the channel's membership is exactly what it was.
2. **Given** a rule attached to a channel, **When** a product stops meeting it (attribute value,
   catalogue price, or a price book's schedule starting or ending), **Then** within 5 minutes the
   product is absent from that channel's listings, search, type-ahead and URL (answered as an
   absent product), and stays available in the Admin UI.
3. **Given** a governed channel, **When** an administrator adds or removes a product on it by a
   manual edit or a bulk update, **Then** the server refuses the change with a translated message
   naming the website rule, and the membership is unchanged; **When** a product is created,
   duplicated, imported or synchronised by a connector, **Then** the governed channel's membership
   is not written by that writer (other channels are written as today).
4. **Given** the rule references an attribute a product has no value for, **When** it is
   evaluated, **Then** that condition is not met for that product, and no other product is
   affected.
5. **Given** a rule is edited, **When** it is saved, **Then** the audit log records the before and
   after, and the governed channels follow within 5 minutes.
6. **Given** a governed channel, **When** a new product that meets the rule is created, or an
   inactive product that meets it is reactivated (by a connector or anyone else — globally, or by its
   channel status on that channel, OQ-F, H2), **Then** it is not on the channel's listings,
   search, type-ahead or URL until the rule admits it, and it is admitted within 5 minutes.
7. **Given** a channel that already has a website rule, **When** an administrator attaches a second
   rule to it, **Then** the server refuses; **When** the same rule is attached to a second
   storefront channel, **Then** both channels are governed by it.
8. **Given** a rule to attach or a change to an attached rule, **When** the administrator saves it,
   **Then** the Admin UI first shows how many products would join and leave each governed channel
   and applies nothing until the administrator confirms.
9. **Given** a governed channel and a product not yet admitted to it, **When** a connector writes the
   product's per-language or channel-scoped values (status included) for that channel, **Then** the
   values are stored and the product stays off the channel; **When** the rule admits it, **Then** it
   appears with those values; **When** the connector's first channel-status write on that
   channel after admission arrives — even one that changes the channel status from inactive to
   active — **Then** it does not count as a reactivation and the product shows at once (I-4, Q-1);
   **When** the connector later changes a per-language status on that channel, **Then** it is never a
   reactivation (H2).
10. **Given** a product excluded from a governed channel only by its website rule, **When** a buyer
    converts an accepted quote that has a line for it into a cart on that channel, **Then** the line
    is kept and the buyer can check out and place the order with it; in the cart the line reads as
    available, is judged on its minimums, and carries no link to the product page (D21, FR-051);
    **When** an administrator
    creates or previews an order, reorders a past order, or clones an order into a quote on that
    channel with that product, **Then** the channel membership check does not refuse it (the
    visibility-category check of FR-037 and FR-039 still applies to restricted users); **When** the
    product is absent from the channel for any other reason (inactive, archived, inactive on that
    channel by its channel status, or not a member of an ungoverned channel), **Then** the behaviour
    is today's (OQ-B, Q-3); per-language statuses play no part in this (H2).
11. **Given** a governed channel whose rule has a price condition on currency B, **When** B's
    designation is changed and its new evaluation is being built, **Then** the channel keeps its
    membership as evaluated before the change (no product drops and re-appears because of the
    rebuild); once the new evaluation is ready, membership follows within 5 minutes (Q-2).
12. **Given** a sales-team-only product on a governed channel whose channel status is active but
    whose per-language status is inactive in every language (so the storefront never shows it),
    **When** a buyer converts an accepted quote with it and checks out, or an administrator creates,
    previews or reorders an order with it on that channel, **Then** the line is kept and the order is
    placed as for any available product (H2).
13. **Given** a product the rule excludes from a governed channel whose channel status on that
    channel is inactive — stored while it was pending admission, or left over — **When** a buyer
    converts an accepted quote with it, or an administrator creates, previews or reorders an order,
    or clones an order into a quote, with it on that channel, **Then** it is treated as absent for
    another reason (today's
    behaviour), not as rule-excluded (N1).
14. **Given** a website-rule membership pass that runs longer than the database's idle-transaction
    timeout, **When** another worker process starts a pass while the first is still running,
    **Then** the second does not write membership until the first has ended, and the governed
    channel's membership ends as the newer evaluation computes it (2026-12-11, FR-108).
15. **Given** a website-rule membership pass whose exclusivity is lost while it is still running
    (the database connection that holds it is ended or dropped), **When** another worker process
    starts a pass, applies its result, and the first pass then reaches its next membership write,
    **Then** the first writes nothing more, the channel's membership is the newer pass's result,
    and the first pass's unwritten work is not lost: a later pass applies it (2026-12-11, FR-108).
---

### User Story 5 - A restricted user cannot step around the line checks (Priority: P2; after Phase 9a-1)

A restricted sales representative must not reach a hidden product through a path that has no
administrator line check: an API key they create, a customer they impersonate, a direct call of
the quote command port from a customer context, or the quick order on behalf of a customer (D19).
Nor may they take the whole catalogue's product data out through a product feed they create, a feed
link they rotate or a feed file they download (D27, 2026-12-09), nor through a feed they duplicate or
a delivery target they set for a feed (owner, 2026-12-11, OP-27a, OP-27b), nor read a feed's working
link, preview a hidden product or read the run issues of hidden products (owner direction,
2026-12-11, D28 – D30).

**Why this priority**: Without it, the order and quote line checks of FR-037, FR-039 and FR-041 can be
bypassed by any restricted user who also holds `integrations:manage` or `customers:impersonate`
(owner decision D5, 2026-12-03).

**Independent Test**: As a domestic user whose role also holds `integrations:manage` and
`customers:impersonate`, try to create an API key and to impersonate a customer; repeat as an
unrestricted user and with the feature off; call `quoteRequestCommandPort` from a customer context.
As a domestic user holding `orders:write`, paste one visible and one hidden SKU into the quick order
on behalf, then build to the customer's basket and to a quote request with the hidden line.
As a domestic user whose role also holds `product_feeds:write`, create a product feed, rotate an
existing feed's token, download its file, duplicate it and save its delivery settings, then test its
delivery connection; read the feed list and an existing feed's detail, edit the feed and revoke its
link, and compare the link each answer gives; preview a template on a hidden product and a selection
that matches hidden products; read and export the issues of a run that flagged hidden products;
repeat as an unrestricted user and with the feature off.

**Acceptance Scenarios**:

1. **Given** a domestic user whose role holds `integrations:manage`, **When** they create an API
   key, **Then** the server answers `403 FORBIDDEN` with `details = { reason:
   'product_visibility_restricted', code: 'product_visibility_restricted_api_key_create' }` and that
   key's sentence, no key is created and no token is returned; the answer names no category.
2. **Given** a user whose role is fail-closed (no category) and holds `integrations:manage`,
   **When** they create an API key, **Then** they get the same refusal.
3. **Given** a domestic user whose role holds `customers:impersonate`, **When** they start
   impersonating a customer through `POST /api/v1/admin/organizations/:id/impersonate` or
   `POST /api/v1/admin/customers/:id/impersonate`, **Then** the server answers `403 FORBIDDEN`
   with `details = { reason: 'product_visibility_restricted', code:
   'product_visibility_restricted_impersonation_start' }` and that key's sentence, and no
   impersonation starts; the answer is the same
   whether the target exists or not (P2).
4. **Given** an unrestricted user (the platform administrator, a role holding a self-lifting
   permission, a role mapped to unrestricted, or an unmapped role that is not fail-closed), **When**
   they create an API key or start an impersonation, **Then** the behaviour is today's.
5. **Given** `product_visibility_rules` is absent or switched off, **When** a user whose role would
   be restricted creates an API key or starts an impersonation, **Then** the behaviour is today's.
6. **Given** an API key created by a user before their role was mapped to a category, **When** the
   key is used after the mapping, **Then** it keeps working with its scopes (not revoked, D5).
7. **Given** a customer context that is not an impersonating administrator, **When** it calls any
   method of `quoteRequestCommandPort` (create on behalf, modify lines, approve, cancel, assign,
   send a document, write custom fields), **Then** the call is refused with `403 FORBIDDEN` and
   nothing is read or written for it.
8. **Given** an administrator impersonating a customer, **When** a `quoteRequestCommandPort` call in
   that session adds a line outside the administrator's category, **Then** it is refused as on the
   admin route (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`), judged by the real administrator's scope.
9. **Given** an API key with `orders:write`, **When** it places an order through
   `POST /api/v1/external/orders` with any product, **Then** no visibility-category check runs;
   **Given** an API key, a worker or the system, **When** it calls `quoteRequestCommandPort`,
   **Then** it acts with the system scope and no line is refused by this feature.
10. **Given** an unrestricted administrator impersonating a customer, **When** they reorder or clone
    an order through the buyer routes, **Then** the lines come only from that customer's stored
    order and no visibility-category check runs.
11. **Given** a domestic or fail-closed user whose role holds `integrations:manage` and
    `customers:impersonate`, **When** they open the API keys screen and a customer's detail screen,
    **Then** "Create API key" and "Impersonate" are disabled and stay reachable by keyboard, and
    each shows beside it, always visible and linked by `aria-describedby`, its short hint
    (`apiKeys.create.restricted.hint`, `detail.impersonate.restricted.hint`) in the interface
    language, naming no category (D16); **When** they open the API key create form directly,
    **Then** its fields and submit are disabled and the hint is shown; **When** their API-key list is
    empty, **Then** it offers no create action; **Given** an unrestricted user, or the feature off,
    **Then** the actions are enabled as today.
12. **Given** a role mapped to a category, or fail-closed, that holds `integrations:manage` or
    `customers:impersonate`, **When** a holder of `product_visibility:read` opens the configuration
    overview, **Then** that role's row shows a warning that describes the permission in words, not
    by its code (D17); **Given** an
    unrestricted role holding them, **Then** no such warning is shown.
13. **Given** a user who started impersonating a customer while unrestricted, **When** their role is
    mapped to a category during the session, **Then** the session continues until it expires (at
    most 30 days after its start) or is ended, and their next attempt to start an impersonation is
    refused (D8, D13); **When** an operator deactivates that administrator or resets their password,
    **Then** the session ends.
14. **Given** a domestic user holding `orders:write` and a customer they may order for, **When** they
    build a quick order on behalf to that customer's basket with one line whose product (or variant,
    FR-005) is outside their category, **Then** the server answers
    `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, naming that line as `items.<i>` by its index in the
    request, and the customer's basket is unchanged, its other lines included (D19, FR-104).
15. **Given** the same user, **When** they build the same lines to a quote request for the customer,
    **Then** the server gives the same answer and no quote request is created (D19, FR-104).
16. **Given** a domestic or fail-closed user, **When** they import pasted rows into the quick order
    on behalf whose SKU names a hidden product or a hidden variant, **Then** each such row is
    answered exactly as a row whose SKU is unknown (rejected as product not found, with the same
    fields), and the import's summary counts it as an unknown SKU would be counted; **When** a row's
    attribute columns fit only a hidden variant, **Then** it is answered exactly as a combination no
    variant has (rejected as variant not resolved, with the same fields), a hidden variant never
    makes a row ambiguous, and a product whose variants are all hidden answers every row as variant
    not resolved (D19, FR-104).
17. **Given** an unrestricted user, or `product_visibility_rules` absent or switched off, **When**
    they import or build a quick order on behalf, **Then** the behaviour is today's (FR-073); **Given**
    a domestic user whose lines are all visible, **When** they build, **Then** the build answers as
    today.
18. **Given** a buyer, or an administrator impersonating that buyer, **When** they use the buyer's
    own quick order (import and build), **Then** no visibility-category check runs (FR-097).
19. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:write`, **When**
    they create a product feed, **Then** the server answers `403 FORBIDDEN` with `details = { reason:
    'product_visibility_restricted', code: 'product_visibility_restricted_product_feed_create' }` and
    that key's sentence in the interface language; no feed is created and no token or URL is
    returned; the answer names no category (D27, FR-087).
20. **Given** the same user and an existing feed, **When** they rotate its token, **Then** the server
    answers `403 FORBIDDEN` with `code: 'product_visibility_restricted_product_feed_token_rotate'`;
    the feed keeps its current token, its public URL keeps serving, and no new token or URL is
    returned; the answer is the same whether the feed exists or not (D27, FR-087).
21. **Given** the same user and a feed with a published file and a past run with a file, **When**
    they download the published file or the run's file, **Then** the server answers
    `403 FORBIDDEN` with `code: 'product_visibility_restricted_product_feed_download'` and no file
    content; the answer is the same whether the feed, the run or the file exists, and whoever created
    the feed (D27, FR-087).
22. **Given** an unrestricted user (the platform administrator, a role holding a self-lifting
    permission, a role mapped to unrestricted, or an unmapped role that is not fail-closed) holding
    `product_feeds:write`, **When** they create a feed, rotate its token or download its file,
    **Then** the behaviour is today's; **Given** `product_visibility_rules` is absent or switched off,
    **When** a user whose role would be restricted does the same, **Then** the behaviour is today's
    (D27, FR-073).
23. **Given** a feed created, or a token rotated, before its creator's role was mapped to a category,
    **When** an outside channel fetches the feed's public URL after the mapping, **Then** it is served
    as today and the feed's scheduled runs go on; nothing is revoked or flagged (D27, FR-087).
24. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:write`, and an
    existing feed, **When** they duplicate it, **Then** the server answers `403 FORBIDDEN` with
    `details = { reason: 'product_visibility_restricted', code:
    'product_visibility_restricted_product_feed_duplicate' }` and that key's sentence in the
    interface language; no feed is created and no token or URL is returned; the answer is the same
    whether the feed exists or not and names no category (owner, 2026-12-11, OP-27a; FR-087).
25. **Given** the same user and an existing feed, with or without a delivery target, **When** they
    save its delivery settings (`PUT /api/v1/admin/product-feeds/:id/delivery`), **Then** the server
    answers `403 FORBIDDEN` with `details = { reason: 'product_visibility_restricted', code:
    'product_visibility_restricted_product_feed_delivery_update' }` and that key's sentence; no target
    is created or changed, the stored target (if any) and its credentials stay as they were, and the
    next run delivers where it did before; the answer is the same whether the feed exists or not and
    names no category (owner, 2026-12-11, OP-27b; FR-087).
26. **Given** the same user and a feed that has a delivery target, **When** they test its delivery
    connection (`POST /api/v1/admin/product-feeds/:id/delivery/test`), **Then** the behaviour is
    today's: the connection is checked and no file is delivered; no visibility refusal is given
    (owner, 2026-12-11, OP-27b; FR-087).
27. **Given** an unrestricted user (the platform administrator, a role holding a self-lifting
    permission, a role mapped to unrestricted, or an unmapped role that is not fail-closed) holding
    `product_feeds:write`, **When** they duplicate a feed or save its delivery settings, **Then** the
    behaviour is today's (owner, 2026-12-11; FR-087).
28. **Given** `product_visibility_rules` is absent or switched off, **When** a user whose role would be
    restricted duplicates a feed or saves its delivery settings, **Then** the behaviour is today's
    (owner, 2026-12-11; FR-073, FR-087).
29. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:read`, and a
    published feed whose token is live and recoverable, **When** they read the feed list
    (`GET /api/v1/admin/product-feeds`) or the feed's detail (`GET …/:id`), **Then** each feed's
    `token` carries the masked form: `url` is the public URL built from the token's prefix and `…`,
    which serves nothing, and `urlIsLive` is `false`; `prefix`, `rotatedAt` and `revokedAt` are as
    stored; no part of the answer carries the token's plaintext (D28, FR-105).
30. **Given** the same user with `product_feeds:write`, **When** they edit the feed (`PATCH …/:id`),
    **Then** the answer's `token` is masked as in scenario 29; **When** they revoke its link
    (`POST …/:id/token/revoke`), **Then** the link stops serving as today and the answer's `token`
    has `url: null` and `urlIsLive: false`, as for every user after a revoke; no answer carries a
    working link (D28, FR-105).
31. **Given** an unrestricted user (the platform administrator, a role holding a self-lifting
    permission, a role mapped to unrestricted, or an unmapped role that is not fail-closed), **When**
    they read the list or the detail or edit the feed, **Then** the answer carries the working link
    with `urlIsLive: true`, as today; **Given** `product_visibility_rules` is absent or switched off,
    **When** a user whose role would be restricted does the same, **Then** the answer is today's,
    the working link included (D28, FR-073, FR-105).
32. **Given** a feed whose link a restricted user's answers mask, **When** an outside channel
    fetches the feed's public URL, **Then** it is served as today; nothing is revoked, rotated or
    flagged by the masking (D28, FR-087, FR-105).
33. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:read` and
    `catalog:read`, **When** they preview a template draft (`POST /api/v1/admin/feed-previews/template`)
    on a product hidden from them, **Then** the server answers exactly as for a product id that does
    not exist (`404 NOT_FOUND`, the same message) and renders nothing; **When** they name a variant
    hidden from them of a product they may see, **Then** the answer is exactly that of a variant id
    that does not exist; **When** they name no variant, **Then** the preview never picks a hidden
    variant, and a product with no visible variant answers as a product that does not exist
    (D29, FR-005, FR-106).
34. **Given** the same user, **When** they preview a selection
    (`POST /api/v1/admin/feed-previews/selection`) whose criteria match visible and hidden
    products, **Then** `matchedCount` counts only the visible ones and the sample holds only visible
    products; a selection that matches only hidden products answers `matchedCount: 0` and an empty
    sample, as one that matches nothing (D29, FR-106).
35. **Given** an unrestricted user, or `product_visibility_rules` absent or switched off, **When** a
    user previews a template on any product or a selection, **Then** the behaviour is today's
    (D29, FR-073, FR-106).
36. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:read`, and a
    run that recorded issues for visible products, for hidden products and for no product, **When**
    they list the run's issues (`GET …/:id/runs/:runId/issues`), with or without a severity or
    reason filter, **Then** the answer holds the issues of visible products and the issues that
    name no product, and none whose product or variant is hidden from them; each row is as today
    (D30, FR-107).
37. **Given** the same user with `product_feeds:write`, **When** they export the run's issues
    (`GET …/issues/export`), **Then** the CSV holds exactly the rows the list of scenario 36 would
    hold, and none of a hidden product or variant (D30, FR-107).
38. **Given** the run of scenario 36, **When** an unrestricted user, or any user while
    `product_visibility_rules` is absent or switched off, reads the run (`GET …/:id/runs/:runId`),
    the runs list or the feed, **Then** its recorded counts (`consideredCount`, `emittedCount`,
    `skippedCount`, `warningCount`, `issueOverflow`) and the feed's `publishedItemCount` are as the
    run recorded them; **When** they list or export the issues, **Then** the behaviour is today's
    (D30, D31, FR-073, FR-107, FR-109). *(Amended 2026-12-14 by D31: before, "any user".)*
39. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:read`, and a
    feed with a published file and a finished run, **When** they list the feeds, open the feed, list
    its runs or open the run, **Then** every recorded count is `null` and each such answer carries
    `countsWithheld: true`; the feed's other fields, the run's status and the issue list (narrowed,
    FR-107) are as they are for that user without D31 (D31, FR-109).
40. **Given** the same user with `product_feeds:write`, **When** they rename the feed (`PATCH …/:id`)
    or revoke its token, **Then** the feed in the answer has its counts withheld too; **When** a
    scheduled run of the feed finishes and they read it, **Then** the run's counts are withheld
    (D31, FR-109). *(Amended 2026-12-14 by D32: before, "edit the feed's selection" and "generate it";
    both are refused now, US5-42, US5-43.)*
41. **Given** the same user, **When** the read of their product visibility fails, **Then** the
    feed and run reads answer `5xx` and no count; **Given** the Admin UI, **When** a count is
    withheld, **Then** it shows "—" with an explanation and never `0` (D31, FR-109, TM-22).
42. **Given** a domestic user, or a fail-closed user, whose role holds `product_feeds:write`, **When**
    they generate a feed (`POST /api/v1/admin/product-feeds/:id/generate`), **Then** the server
    answers `403 FORBIDDEN` with `details = { reason: 'product_visibility_restricted', code:
    'product_visibility_restricted_product_feed_generate' }` and that key's sentence; no run is
    created or queued; the answer is the same whether the feed exists, is disabled or has an unbound
    template, and names no category (D32, FR-110).
43. **Given** the same user and an existing feed, **When** they save a change to any of its selection
    fields (`selectionRule`, `salesChannelId`, `priceListId`, `currencyCode`, `pricePresentation`,
    `taxCountry`, `languageCode`, `feedTemplateId`), alone or together with other fields, **Then** the
    server answers `403 FORBIDDEN` with `code:
    'product_visibility_restricted_product_feed_selection_update'` and that key's sentence; nothing of
    the feed is changed, the allowed fields of the same body included, and no audit entry is written
    (D32, FR-110).
44. **Given** the same user, **When** they change only the feed's name, slug, schedule or enabled
    flag, or re-send a selection field with the value the feed already holds, **Then** the edit is
    saved as today and its answer is the feed with the masked link and withheld counts (D32, FR-105,
    FR-109, FR-110).
45. **Given** the same user, **When** they edit a feed that does not exist, or with a malformed id,
    **Then** the answer is today's (`404 NOT_FOUND` / `400`), whatever the body (D32, FR-110).
46. **Given** an unrestricted user, or `product_visibility_rules` absent, disabled or switched off,
    **When** a user generates a feed or edits any field, **Then** the behaviour is today's, byte for
    byte; **Given** a feed's schedule, **When** it fires, **Then** the run goes on in the system scope
    whoever last edited the feed (D32, FR-073, SC-003).
47. **Given** a restricted user on the feed screen, **When** they press *Generate now* (on the feed or
    in the feed list) or save the settings with a changed rule or price book, **Then** no control was
    disabled beforehand and the refusal's sentence is shown in the interface language (D32, FR-110,
    OP-27e).

---

### Edge Cases

- **Restricted replace of a price book's rows** (FR-094): the file a restricted user exported
  holds no hidden product's rows, so replacing with it keeps those rows instead of deleting them.
- **Price 0 versus no price**: a product with a row of amount 0 in the designated book has price 0;
  a product with no row that prices it has no price. They are never treated alike.
- **Designated book in force but silent on a product**: the base book's price stands (OQ-1 b).
- **Designated book not in force** (draft, expired, outside its schedule): no catalogue price in
  that currency, even where the base book has one (OQ-1 d).
- **Designated book deleted, unbound from its channel or moved off *everyone***: allowed in price-book
  administration; the designation counts as not in force (no catalogue price in that currency, no
  fallback to the base book) and the configuration screen flags it (RQ-1). Every restricted user
  whose category relies on that currency loses those products at once, and a governed channel whose
  rule has a price condition on that currency drops them within 5 minutes (FR-061) — a consequence
  the flag makes visible, not a separate rule.
- **Configurable products**: a parent is visible when at least one variant qualifies; on quote and
  order lines, visibility, refusal and the marker are per variant (OQ-5). On the product detail, its
  variant list, every other catalog admin route addressed by the product's id and the price book
  grid, a restricted user sees only qualifying variants; a non-qualifying variant addressed by id is
  absent (RQ-3).
- **Saving a visible product that has non-qualifying variants**: a restricted user's write through
  the parent MUST leave the non-qualifying variants unchanged — never edited, dropped or replaced
  because the user did not see them (RQ-3). Whole-product actions on a visible parent (archive,
  restore, duplicate) act on the product as today (product-owner proposal, owner-approved 2026-11-25).
- **Base book designated**: since a base book holds only product and variant rows (F7), category,
  attribute and "all" rows only ever count when a non-base book is designated.
- **Currency deactivated** while a category or designation uses it: conditions on it are not met
  (no price in an inactive currency); the configuration keeps the condition and shows it as
  inactive.
- **Inactive, archived or deleted products**: the rules only narrow; they never make such a product
  appear anywhere it does not appear today, and never put it on a storefront channel (FR-079).
- **A custom role holding the wildcard `*`**: always unrestricted and not mappable, like every role
  holding a self-lifting permission (OQ-G, FR-026; this replaces the earlier OQ-2 reading that made
  it fail-closed while unmapped).
- **A role gains or loses a self-lifting permission**: role administration does not ask this
  feature. A mapped role that gains one is unrestricted from the next request and its stored
  mapping has no effect (the configuration screen flags it); a role that loses its last one is
  judged again from the next request — by its stored mapping if it has one, otherwise fail-closed
  when it holds `rfqs:handle` (FR-023, FR-026; product-owner reading of "always unrestricted", owner-approved 2026-11-25).
- **First enable**: the feature ships off (OQ-C) and can be configured only while on (I-3). From the
  moment it is first turned on until an administrator maps them, every unmapped role holding
  `rfqs:handle` and no self-lifting permission sees no products anywhere; the configuration screen
  lists those roles as "sees no products" (OQ-10). The administrators who configure the feature
  hold `product_visibility:manage`, so they are unrestricted throughout (OQ-G).
- **Price change versus the admin list**: the admin list and search may show a product for up to
  60 s after a targeted price change (150 s after a catalogue-wide change) that removed its
  qualifying price, or hide it for as long after a change that gave it one; order and quote line
  checks never lag (OQ-A, FR-062).
- **Designation change in progress**: the currency contributes nothing to any category until the new
  designation is in effect (≤ 150 s), so restricted users relying on it briefly see fewer products,
  never more (OQ-A). A website rule's price condition on that currency keeps the previous
  evaluation until the new one is ready, so the storefront does not drop and re-add products
  because of the rebuild (Q-2).
- **Rule-excluded product bought through the sales team**: the storefront never lists it, but an
  accepted quote converts and checks out with it, and an administrator can order, preview, reorder
  or clone it into a quote on that channel (OQ-B, Q-3, FR-090, FR-091; the customer's own checkout of a reordered cart still refuses it, 9b-C2); a product absent for any
  other reason is handled as today.
- **Channel-level re-enable on a governed channel**: the channel status moving to active on that
  channel removes the membership at once; the rule re-admits the product within 5 minutes (OQ-F).
  A write that does not move the channel status to active (for example a connector writing "active"
  again) is not a reactivation, and a per-language status change never is (H2). Clearing a stored
  "inactive" so that the channel inherits an active global status is a reactivation (FR-092, N8).
- **Per-language statuses and the sales-team paths**: a product inactive in some or every language
  on a channel is hidden on the storefront in those languages only; for quote conversion, checkout
  and the admin order paths it is inactive on the channel only when its channel status is (H2).
- **Values written before admission**: per-language and channel-scoped values written for a
  not-yet-admitted product by any writer (admin save, copy, connector, CSV import) are stored; an
  unrestricted admin user can read them; the product appears with them on admission (I-4, N6).
- **Inactive channel status on a rule-excluded product**: a product the rule excludes from a channel
  but whose channel status there is inactive (stored before admission or left over) is not sold
  through quote conversion, checkout or the admin order paths on that channel; per-language
  statuses never have this effect (N1, FR-090, FR-091).
- **Cross-references on a visible product**: links, grouped items and bundle options pointing to a
  hidden product are left out for restricted users (OQ-D).
- **A user changes role mid-session**: the new role's category applies from the next request.
- **Hidden product reached another way**: a bookmarked URL, a saved view, a global-search result
  link or a select-all resolved earlier — each answers by the user's category at the time of the
  request, never from an earlier answer.
- **Counts and pages**: no response tells a restricted user how many products are hidden; no page
  is short because of filtering applied after paging.
- **Hidden product edited from another module**: price-book rows, SEO data and inventory writes
  addressed by product or variant id are not refused (OQ-3, OQ-H, FR-038); the price book grid itself lists only visible
  products and, of a visible configurable product, only its qualifying variants (FR-030, FR-005).
- **Website rule and an inactive product**: a governed channel never gains an inactive, archived or
  deleted product because of the rule.
- **New or reactivated product on a governed channel**: not on the channel until the rule admits it;
  it may appear up to 5 minutes late, never early (FR-059).
- **A product with no channel**: a product whose only channel is governed may have no channel at all
  — until the rule admits it, or after the rule removed it from its only channel. It is never moved
  to a default channel instead. Outside governed channels the "at least one channel" floor holds as
  today (FR-059).
- **URL key held by a hidden product's redirect** (owner ruling 2026-11-26): for a restricted user
  the key is simply taken — `URL_KEY_TAKEN` by key and channel, exactly as a key a hidden product
  holds as its current key; no takeover is offered, and a `confirmTakeover` naming the key is
  refused the same way, without naming the holder (FR-082). Unrestricted users keep the takeover.
- **Accepted row-write oracles** (checkpoint 1): a restricted user's price-book rows write (or its
  dry run) is refused or reported with `PRICE_BOOK_ROW_LIMIT` counting every row of the book, hidden
  ones included, and with `PRICE_BOOK_ROW_OVERLAP` for a row that overlaps a hidden product's row
  (without naming that row, FR-082). Both tell the writer that rows they cannot list exist; they are accepted, like the bare
  SKU / URL-key "already taken" answer (FR-082), because the writes stay accepted on hidden
  products (FR-038) and the alternative would let the book exceed its limit or hold overlapping
  rows.
- **Hidden and archived line on a quote modify** (accepted oracle, 2026-12-03): a line paired with a
  stored line whose product is hidden from the restricted user and archived answers
  `409 PRODUCT_ARCHIVED`. The user already holds that line, so the answer reveals only that its
  product is archived (FR-042, FR-088).
- **A role becomes restricted after the fact**: an API key the user created while unrestricted
  keeps working, with no warning (D5, D7, FR-100). An impersonation session that is running when the
  role becomes restricted runs until it expires or is ended as today (D8): the administrator can
  still act as that customer on the buyer routes for **up to 30 days** from the session's start
  (D13). Neither the role change nor signing out of the Admin UI ends it; it ends sooner when the
  administrator ends it, is deactivated or deleted, has their password changed or reset, has a
  second factor enforced or withdrawn, or when the customer is blocked or deleted. The documented
  remedy is to deactivate the administrator or reset their password. This residual window is
  accepted; starting a new session is refused on the next request (FR-099, FR-100).
- **Impersonating administrator on the port**: a `quoteRequestCommandPort` call made in an
  impersonation session is judged by the real administrator, not by the impersonated customer
  (FR-095); on the buyer routes the same session acts as the customer (FR-097).
- **Quick order on behalf with a hidden line** (D19): a build with any line outside the user's
  category is refused as a whole, before anything is written; the user rebuilds without the refused
  lines. An import never tells a hidden SKU from an unknown one (FR-104).
- **In-process order placement** (D18, amended by issue #2389): `orderCommandPort.place` is judged by
  who acts, and refuses an administrator without an impersonation. It places only what a basket
  holds, and every administrator entry that chooses a basket's lines
  is checked (FR-037, FR-039, FR-104). Documented under FR-088.
- **Feature off**: see FR-073.

## Requirements *(mandatory)*

### Functional Requirements

**Catalogue price**

- **FR-001**: For each currency active on the platform, an administrator MUST be able to designate
  one price book, together with one sales channel, whose resolved prices are that currency's
  **catalogue price**. Only regular books with the *everyone* audience in that currency can be
  designated, and a non-base book only together with a sales channel it is bound to; the server
  MUST refuse any other designation. Until one is designated, the currency's base book is used
  (channel-independent). A designation MUST NOT block price-book administration: deleting the
  designated book, unbinding it from the designated channel or changing its audience from
  *everyone* MUST NOT be refused because of the designation; such a designation counts as **not in
  force** (FR-007).
- **FR-002**: A product's catalogue price in currency C MUST be the price the pricing engine
  resolves from C's designated book, for the sales channel designated with it, for quantity 1, with
  no customer, valid at the moment of evaluation; every row kind the book can hold (product,
  variant, category, attribute, category ∩ attribute, "all") and percentage and amount adjustments
  count. When the designated book is in force but does not price the product, the base book's price
  stands (the engine's own fallback).
- **FR-003**: The system MUST distinguish **price 0** (a catalogue price exists and is 0) from
  **no price** (nothing prices the product in that currency).
- **FR-004**: A product with no catalogue price in a currency MUST NOT meet any condition on that
  currency; a product with no catalogue price in any currency MUST be invisible to every restricted
  category.
- **FR-005**: A configurable (variant) product MUST be treated as visible to a category when at
  least one of its variants meets one of the category's conditions. Each variant's own visibility
  decides the picker, the line refusal and the marker of FR-037, FR-039, FR-040, FR-041 and
  FR-043. For a restricted user, the product detail, its variant list, every other catalog admin
  route addressed by the product's id (FR-033) and the price book grid MUST show only the qualifying
  variants of a visible product; a non-qualifying variant addressed by its id MUST be answered
  exactly as an absent product (FR-033), and no write by the restricted user — including an update
  of the parent — MAY change, drop or replace a non-qualifying variant.
- **FR-006**: The catalogue price evaluated here MUST be the same answer the pricing engine gives
  for the same inputs, never a second pricing implementation.
- **FR-007**: When C's designated book is not in force — draft, expired, outside its schedule, or
  (RQ-1) deleted, no longer bound to the designated channel, or no longer of the *everyone*
  audience — C MUST have no catalogue price for any product; the base book's price MUST NOT be used
  in its place, until the book is in force again or the designation is changed. The configuration
  screen MUST flag such a designation as not in force (owner decision RQ-1 for deleted, unbound and
  re-audienced books; product-owner proposal, owner-approved 2026-11-25, for draft, expired and
  out-of-schedule ones).

**Visibility categories**

- **FR-010**: An administrator MUST be able to create, rename, edit and delete **visibility
  categories**. A category is a name and one or more **conditions**; a condition is a currency and
  a threshold, either "price > 0" or "price ≥ 0".
- **FR-011**: A product MUST be visible to a category when it meets at least one of the category's
  conditions.
- **FR-012**: Conditions MUST be offered for every currency active on the platform, not a fixed
  list.
- **FR-013**: Deleting a category that a role is mapped to MUST be refused, naming the roles.
- **FR-014**: The platform MUST ship no categories; an instance has none until an administrator
  creates them.

**Role mapping**

- **FR-020**: An administrator MUST be able to map each admin role, in the Admin UI, to at most one
  target: one visibility category, or **unrestricted** (I-2). Roles of FR-022 and FR-026 are not
  mappable.
- **FR-021**: A user's visibility MUST be that of their single role (F4).
- **FR-022**: The platform-administrator role MUST always be unrestricted and MUST NOT be mappable.
- **FR-023**: A role with no mapping MUST be **fail-closed** — no product on any surface of FR-030 –
  FR-041 and FR-080 – FR-085, with a message that the role has no product visibility category —
  when it holds `rfqs:handle` and none of the self-lifting permissions of FR-026 (OQ-G, amending
  OQ-2); every other unmapped role MUST be unrestricted. This applies from the moment the feature is
  first enabled, with no grace period (OQ-10). **Restricted** in this spec means a role mapped to a
  category or fail-closed; every other role is unrestricted.
- **FR-024**: The role list, the role editor and the feature's configuration screen MUST show each
  role's mapping (a category, "unrestricted", "unrestricted — cannot be mapped" for the roles of
  FR-022 and FR-026, or "no category — sees no products") so an administrator can see the effect of
  the mapping where roles are managed. Removing a mapping on the configuration screen asks first for
  a role that holds the quote-handling permission, as the configuration overview reports it (owner,
  2026-11-30, C2-04).
- **FR-025**: A role mapped to **unrestricted** MUST see on every surface exactly what an unrestricted
  user sees (FR-035), including products with no catalogue price; no line of its users is refused and
  no marker is shown to them (I-2).
- **FR-026**: A role holding any **self-lifting permission** — the wildcard `*`,
  `product_visibility:manage`, `platform.modules.activate` or `admin_users:manage` — MUST always be
  unrestricted, MUST NOT be fail-closed, and MUST NOT be mappable: the server refuses mapping it to a
  category (OQ-G), and also to unrestricted, which would have no effect (owner-approved 2026-11-25). Because role administration does not consult this feature, a
  mapped role that later gains such a permission MUST be unrestricted from the next request, its
  stored mapping without effect, and the configuration screen MUST flag it (owner-approved
  2026-11-25).

**Admin product reads and writes**

- **FR-030**: For a restricted user, every answer of the admin product list endpoint MUST contain
  only products visible to the user's category, whatever screen or caller asks — including, not
  limited to, the product list, the product browser and picker, order create, the price book grid,
  the price explainer, the product editor, SEO and the other callers of F3; of a visible
  configurable product, only its qualifying variants (FR-005).
- **FR-031**: The list's `total`, its per-status counts and its paging MUST count only visible
  products; filtering MUST happen in the query that pages, not after it. No other catalog admin
  answer MAY count hidden products for a restricted user either: a category's product count, an
  attribute set's product count (including the "still in use" refusal when deleting it), an
  attribute's usage and scope-change preview, and the variant-derived figures on a visible product's
  detail (variant count, option and axis values, stock totals, price ranges, media) MUST be derived
  from visible products and qualifying variants only (analyze M9, threat model TM-6; narrowing chosen
  for every such count, owner-approved 2026-11-25, N7).
- **FR-032**: Select-all (`resolve-ids`) and fetching products by a list of ids (`batch-by-id`)
  MUST return only visible products, and totals counting only those.
- **FR-033**: Every catalog admin route addressed by a product id — the detail, its sub-resources
  (content, scopes, scoped values, scope overview, attribute-set preview, gallery, editor
  preference, variants) and the writes (update, archive, restore, duplicate, bulk update) — MUST
  answer a product outside the user's category exactly as it answers a product that does not exist
  (same status and error code), never as "forbidden", and MUST change nothing. A bulk update naming
  hidden products MUST treat them as absent. The same holds for a non-qualifying variant of a
  visible product addressed by its id (FR-005). **Bulk operations** (analyze M9, threat model
  TM-1): for a restricted user, the list and the detail of bulk operations MUST show only operations
  whose selection holds no product hidden from the user (hidden ids never appear in what is shown);
  undoing an operation that affected a hidden product MUST answer as for an operation that does not
  exist and change nothing; and a queued operation MUST NOT write a product hidden from the user who
  requested it at the moment of the write. (Re-affirmed 2026-12-11 against the batched bulk pre-check:
  the check is per product at write time, as threat model TM-1 requires; one visibility read shared
  by a chunk of products read before their writes does not meet it.)
- **FR-034**: The admin global search MUST return only products visible to the searching user, and
  its "more results" indication MUST not reveal hidden ones.
- **FR-035**: An unrestricted user MUST see on every surface exactly what they see today.
- **FR-036**: The enforcement MUST be on the server for every surface above; hiding on the client
  alone does not satisfy any requirement of this section. The admin product list answers MUST be
  sent as not cacheable (`Cache-Control: private, no-store`) **whatever the feature's state** — on,
  off or absent — so no browser or proxy cache can serve one user's answer to another (threat model
  TM-14); because the header does not depend on the feature, it is not a difference under FR-073 or
  SC-003.
- **FR-037**: Creating an order in the Admin UI with a line whose product (or variant, FR-005) is
  outside the restricted user's category MUST be refused by the server, naming the offending lines,
  with the same refusal as quote lines (FR-041); nothing of the request is saved. Other admin entry
  paths: FR-039, and the quick order on behalf of a customer (FR-104, D19). The "no fixed price" marker of FR-043 is not shown on order create. The API-key
  order intake (`POST /api/v1/external/orders`) is not an admin entry path and is not checked
  (FR-096).
- **FR-038**: Edits addressed by product or variant id outside the catalog admin routes —
  price-book rows, SEO data, inventory writes (stock levels, thresholds, inventory import), and other
  modules' product-id inputs (blog, CMS, CRM, tasks, product feeds and the like) — MUST NOT be
  narrowed or refused by this feature. The exceptions are decided individually in FR-080 – FR-088
  (OQ-D, OQ-E, OQ-H), FR-104 (the quick order on behalf, D19) and, for product feeds, FR-087 (feed
  create, token rotate and file download refused, D27; duplicate and the delivery target update
  refused, owner 2026-12-11) and FR-105 – FR-107 (the feed's link masked, the draft previews and a
  run's issues narrowed, D28 – D30).
- **FR-039**: For a restricted user, the admin order preview MUST answer a line whose product or
  variant is outside the user's category as admin order create does (FR-037: the same refusal,
  naming the lines); admin reorder and admin clone-to-quote MUST refuse such lines, per variant,
  with the same refusal, naming the lines, and create nothing. The admin quick-order build into a
  customer's basket MUST refuse such lines the same way, before anything is written (FR-104, D19).
  The storefront (buyer) reorder, clone and quick-order paths are not affected, also when an
  administrator impersonating the customer uses them (FR-097). Unrestricted users see today's
  behaviour.

**Quote requests** (sequenced after spec 192 — see *Dependencies and sequencing*)

- **FR-040**: The product browser and picker on the quote-request create and edit screens MUST list
  only products visible to the user, and of a visible configurable product only its qualifying
  variants (FR-005; they read the endpoint of FR-030).
- **FR-041**: Creating a quote request, or adding a line or changing a line's product on an existing
  one, with a product or variant outside the user's category MUST be refused by the server, naming
  the offending lines, each named as `items.<i>`; nothing of the request is saved. The check applies
  only when a line is added or its product is changed. Which lines are existing and which are new
  is decided by spec 192's pairing (`pairLines`, 192 FR-011): a line paired with an existing one is
  existing; an unpaired line (including every line of a create) is new. A paired line whose variant
  changes (same product, different variant) is checked like a new line: the new variant must pass the
  check; the line's price and quantity are unaffected (2026-12-02, Q4; FR-005). Sharing the quote
  (`quote_request.share`) changes no line and MUST NOT re-check existing lines (2026-12-02, Q1, Q2).
  Who is checked when the caller uses `quoteRequestCommandPort` rather than the admin route is
  decided by FR-095. A quote request created for a customer by the admin quick-order build is a
  create: every line is checked, and no quote request is created when one is refused (FR-104, D19).
- **FR-042**: Lines already on a quote whose product is no longer in the user's category MUST stay
  on the quote and stay editable: quantity and price can be changed and the line can be removed.
  Such a line's product and variant MUST NOT be changed through FR-042: a variant change goes
  through the FR-041 check, and the product MUST NOT be added in a new line (FR-041). "Lines already on a quote" means lines paired by spec 192's `pairLines`, including after a
  share when a revision re-sends lines without ids; an unpaired line is new (FR-041). Sharing a
  quote does not re-check or alter such lines (2026-12-02, Q1, Q2).
- **FR-043**: For a restricted user, a product or variant visible only because a "≥ 0" condition is
  met at price 0 — no condition of the user's category is met with a price above 0 — MUST carry the
  fixed marker in the offer product search and in the product picker; on a quote line the marker is
  shown only while the line has **no agreed price above 0** and is hidden once the line is priced
  (2026-12-02, Q3). The marker never blocks a share and does not drive `QUOTE_INCOMPLETE`, which
  stays decided only by missing agreed prices (spec 192); its text is visually and verbally
  distinct from 192's unpriced-line state. The text is fixed
  and not editable: English **"no fixed price"**, Polish **"brak ustalonej ceny"** (owner decision:
  a fixed text; the Polish wording is the owner's, confirmed 2026-11-25, N7). Unrestricted users MUST NOT see the
  marker, and it MUST NOT be shown on admin order create, order preview or reorder (RQ-2).
  On the quote Modify screen the stored agreed price decides until the operator edits the price
  field, then the typed price (D23); a failed marker read after a committed write answers without
  the marker and logs the full error (D26).

**Website rule**

- **FR-050**: An administrator MUST be able to define named **product rules**. A rule combines
  conditions on product attribute values and catalogue-price conditions (as in FR-010) with "all
  of" / "any of". Attribute conditions MUST be limited to boolean and choice attributes that are
  neither language- nor channel-scoped.
- **FR-051**: An administrator MUST be able to attach a product rule to a storefront sales channel
  as its **website rule**. A rule MAY govern any number of storefront channels; a channel MUST have
  at most one website rule. Once attached, the rule is the source of truth for that channel's
  product membership: an active, non-archived product is a member exactly when it meets the rule.
- **FR-052**: The platform MUST ship no rule attached to any channel; installing or enabling the
  feature MUST NOT change any channel's membership. A channel with no website rule keeps today's
  behaviour: its membership is whatever administrators, imports and connectors write. An instance
  attaches its own rule (for example "flag A is true") after the preview of FR-053.
- **FR-053**: Before a rule is attached to a channel, or an attached rule is changed, the Admin UI
  MUST show how many products would join and leave each affected channel, and nothing MUST be
  applied until the administrator confirms that preview.
- **FR-054**: On a governed channel, a manual membership change (product editor, channel screen)
  and a bulk update that adds or removes a product MUST be refused by the server with a translated
  message (naming the website rule — owner-approved 2026-11-25); automatic writers — product create's default binding,
  duplicate, import and connectors — MUST skip the governed channel (their other writes proceed as
  today). No writer other than the rule MAY change a governed channel's membership.
- **FR-055**: The platform MUST expose to modules a way to ask whether a channel is governed and
  whether a product meets its rule, so a PIM connector can avoid writing against the rule. The
  mechanism is a design point for the plan. The connector change itself is out of scope.
- **FR-056**: A product rule MUST be a named, reusable definition referenced by its users, so that a
  later feature (for example a per-product sales mode: order only / quote only / both) can
  reference the same rule. This feature delivers no such use beyond the website rule.
- **FR-057**: A condition on an attribute a product has no value for MUST be "not met" for that
  product; it MUST NOT fail the evaluation of other products or of the channel.
- **FR-058**: Detaching a website rule from a channel MUST leave the membership as the rule last
  left it, and return the channel to FR-052 behaviour.
- **FR-059**: A product that a governed channel's rule has not yet admitted — newly created, or
  reactivated by a connector or anyone else — MUST NOT be on that channel (listings, search,
  type-ahead, URL) until the rule admits it; a qualifying product MUST be admitted within the bound
  of FR-061. There MUST be no window in which such a product is exposed on the channel before the
  rule admits it. The channel status moving to active on a governed channel is a reactivation for
  that channel (FR-092, OQ-F, H2); values written before admission are kept (FR-093, I-4).
  **Zero-channel exception**: to keep this, a product MAY be on no sales channel at all — when it
  is not yet admitted to a governed channel that its writer named (for example a new product whose
  default channel is governed), or when the rule removes it from its only channel. This waives the
  platform's "at least one channel per product" floor for those two cases on governed channels
  only; every other membership change keeps the floor, and the product is never moved to another
  channel in its place.

**Timing**

- **FR-060**: A change of a role's mapping, a category, a condition or a user's role, and a
  designated book entering or leaving force (FR-007), MUST apply to admin reads from the affected
  users' next request, without them signing in again. A change of a currency's designation (to
  another book or channel) MUST apply within **150 s**; until it does, that currency MUST contribute
  nothing to any category, so restricted users see no product that qualifies only through it
  (fail-closed, OQ-A).
- **FR-061**: A governed channel's membership MUST follow a change of an attribute value, a
  catalogue price, a price book's schedule starting or ending, or the rule itself, within 5
  minutes, including the storefront search index. While a currency's designation change is being
  applied, a rule's price condition on that currency MUST keep the previous evaluation until the new
  one is ready; the rebuild alone MUST NOT drop and re-add products on a governed channel (Q-2). The
  fail-closed treatment of FR-060 applies to admin reads only. A change is applied when the governed
  channel's membership has committed; the storefront search index, search and type-ahead MUST
  reflect it within the same 5 minutes, measured from the change. A product leaving the channel MUST
  NOT be shown by search or type-ahead at any point after its membership change commits; only facet
  counts MAY include it until the index has caught up (owner, 2026-11-30, Q-S1, Q-S3).
- **FR-062**: A catalogue price change MUST apply to admin read filtering (lists, counts, search,
  by-id answers) within **60 s** when it is a product or variant row on the base or designated book,
  and within **150 s** when it is catalogue-wide (a category, attribute or "all" row, or a category
  membership or attribute value such a row selects by). A designated book's schedule starting or
  ending applies from the next request (FR-060). Order and quote line checks (FR-037, FR-039,
  FR-041) MUST always use the exact catalogue price at the time of the request (OQ-A, amending owner
  decision 7's "next request" for price changes).
- **FR-108** (2026-12-11, product-owner record of the build's pass exclusivity; consequence of
  FR-061): Two website-rule membership passes MUST NOT write a governed channel's membership at the
  same time, across all worker processes of a deployment, however long a pass runs, also when a
  pass runs longer than the database's idle-transaction timeout. A pass that cannot run because
  another is running MUST NOT lose its work: a later pass applies it once the running pass has
  ended. An older pass's result MUST NOT overwrite a newer one's. The mechanism is the architect's;
  the documentation for operators MUST name any database setting the guarantee depends on. A pass
  whose exclusivity is lost mid-pass — the database connection that holds it is ended or dropped —
  is covered too: once another pass has taken over it MUST write nothing further, the newer pass's result stands,
  and the cut pass's unwritten work is applied by a later pass (US4-15). Plan.md § *Review round 1,
  addendum 2* chooses the mechanism (a fencing epoch, the table `website_rule_pass_epochs`,
  data-model §3), so the guarantee depends on no database setting; the operator documentation still
  names the settings and pooler behaviours that can end a holder, because the cut pass's work is
  then repeated (2026-12-11).

**Configuration, audit and presence**

- **FR-070**: Every create, change and delete of a category, a role mapping, a designated book (and
  its channel), a product rule and a rule's attachment to a channel MUST be audited with actor,
  before and after.
- **FR-071**: The feature MUST declare a dedicated permission to manage its configuration and one to
  read it, shown on the admin-roles screen; the configuration screens MUST be reachable from the
  command palette.
- **FR-072**: Membership changes made because of a website rule MUST be attributable to the rule
  (who or what moved a product in or out of a governed channel is answerable).
- **FR-073**: With the feature off, the platform MUST behave as if it were never installed: no
  admin read is narrowed, no catalog write is answered as absent, no order or quote line is refused,
  no marker is shown, no rule is evaluated, no membership write is refused or skipped, and its
  screens and API are absent; channel memberships stay as last computed. Turning it on again
  restores the configuration unchanged. Price books cannot be switched off
  (`price_lists/manifest.ts:197-198`, non-deactivatable), so the catalogue price is always
  available while the feature is on. The feature's screen MUST warn that switching it off lifts
  every product restriction.
- **FR-074**: Every user-facing string — screens, messages, the marker, permission labels, audit
  labels, command-palette entries — MUST exist in Polish and English.
- **FR-075**: The feature MUST be tenant-agnostic configuration of the instance and MUST NOT name
  any deployment's categories, roles, attributes or currencies in code or shipped data.
- **FR-076**: The feature MUST ship **off** (activation default off); deploying a release that
  contains it MUST change nothing for any user or channel until an operator turns it on. The
  activation control MUST say that turning it on applies FR-023 at once (OQ-C).
- **FR-077**: The feature's configuration MUST be available only while the feature is on (FR-073);
  it cannot be prepared before the first enable. The window in which unmapped fail-closed roles see
  no products after the first enable is accepted (I-3, OQ-10).
- **FR-079**: Visibility categories, role mappings and website rules MUST only narrow: they MUST
  NEVER make an inactive, archived or deleted product appear on any admin surface, storefront
  channel, line check or search where it does not appear today, and a website rule MUST NEVER put
  such a product on a channel (*Edge Cases*; FR-051 "active, non-archived").

**Other admin product surfaces** (OQ-D, OQ-E, OQ-H — 2026-11-25)

- **FR-080**: For a restricted user, the links, grouped items and bundle options of a visible
  product MUST leave out targets hidden from the user; a write that names a hidden target (adding or
  changing a link, grouped item or bundle option) MUST answer as for a product that does not exist
  and change nothing (OQ-D).
- **FR-081**: The admin assistant (prompt) tools that read or address products — those of `catalog`
  and the inventory "set stock" tool — MUST narrow their product reads by the invoking user's scope;
  a hidden product MUST be answered as not found and MUST NOT be written (OQ-E, OQ-H).
- **FR-082**: A refusal because a SKU or URL key is already taken MUST NOT name the holder (its id or
  name) to a user who cannot see the holder; the bare "already taken" answer remains and is a
  documented, accepted existence oracle. More generally, no error answer to a restricted user MAY
  name a product hidden from them other than the one they addressed (OQ-E; threat model TM-2).
- **FR-083**: The inventory admin lists (stock list, levels, low stock, the legacy list and
  availability notifications) MUST contain only products visible to a restricted user, with counts
  and paging of what they can see (OQ-H). This includes the warehouse totals (`GET /warehouses`
  and `GET /warehouses/:id`, `products` and `onHand`; checkpoint 1): they sum only the stock levels
  of products the user can see.
- **FR-084**: A restricted user's read of a hidden product's price history MUST answer as for a
  product that does not exist; the lines of a price change MUST leave out products hidden from the
  user. Price-book row writes stay accepted (FR-038); price-book row reads are covered by the price
  book grid narrowing (FR-030) (OQ-H).
- **FR-085**: Products export and products import through `import_export` MUST be refused with `403`
  for a restricted user. This is a refusal of the operation for the user's scope, not a per-product
  answer, so FR-033's "absent, never forbidden" does not apply to it (OQ-H). The stock CSV export
  and import (`stock` entity: product SKU, variant, on hand) are refused the same way (owner ruling
  2026-11-26, checkpoint 1): a whole-catalogue file of product-keyed rows. A user with no category
  (FR-023) is refused too; with the feature off, nobody is.
- **FR-086**: The audit log and admin notifications that name products are accepted as they are (not
  narrowed); the feature's configuration overview MUST warn when a role mapped to a category (or
  fail-closed) holds `audit_log:read` (OQ-H), and, since 2026-12-03, when such a role holds
  `integrations:manage` or `customers:impersonate` (FR-103, D10). These are the only permission
  warnings: the threat model's further warnings for `import_export:*` and `inventory:read` are not
  needed, because the
  products and stock CSV imports and exports are refused (FR-085) and the inventory lists, the
  warehouse totals included, are narrowed (FR-083) for restricted users.
- **FR-087** (amended 2026-12-09, D27; amended 2026-12-11, owner's answers to OP-27a – OP-27e): The product inputs and references of CMS, blog, CRM,
  projects and tasks (for example mentions and opportunity links) are accepted as they are, not
  narrowed (FR-038; OQ-H; client analyze N4). Creating an order or a quote from such a module (for
  example from an opportunity) MUST go through the same order and quote create paths that carry the
  refusals of FR-037 and FR-041, so a restricted user cannot place a hidden product on an order or
  quote that way.

  **Product feeds** (D27): a feed's file holds every product of its selection, prices included,
  whatever the user's category. While `product_visibility_rules` is present and on, a restricted
  user (FR-023: mapped to a category, or fail-closed) MUST be refused with `403 FORBIDDEN` on:
  - **feed create** (`POST /api/v1/admin/product-feeds`): no feed is created, no token and no
    public URL are returned; code `product_visibility_restricted_product_feed_create`;
  - **token rotate** (`POST /api/v1/admin/product-feeds/:id/token/rotate`): the feed keeps its
    current token and URL, no new token or URL is returned; code
    `product_visibility_restricted_product_feed_token_rotate`;
  - **file download** — the published file (`GET /api/v1/admin/product-feeds/:id/artefact`) and a
    run's file (`GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact`): no file content is
    returned; code `product_visibility_restricted_product_feed_download`, whoever created the feed;
  - **feed duplicate** (`POST /api/v1/admin/product-feeds/:id/duplicate`; owner, 2026-12-11,
    OP-27a): no feed is created, no token and no public URL are returned; code
    `product_visibility_restricted_product_feed_duplicate`;
  - **delivery target update** (`PUT /api/v1/admin/product-feeds/:id/delivery`; owner, 2026-12-11,
    OP-27b): no delivery target is created or changed, the stored target and its credentials stay
    as they were; code `product_visibility_restricted_product_feed_delivery_update`. The connection
    test (`POST /api/v1/admin/product-feeds/:id/delivery/test`) is **not** refused: it only checks a
    connection and delivers no product data (owner).
  - **feed generate** and **a feed edit that changes what the file selects or prices** (owner,
    2026-12-14, D32): FR-110 states them; the comparison of the edit with the stored feed is the one
    exception to "before the feed is looked up" below.

  These refusals follow FR-100 in every respect but their keys and sentences: they are judged from
  the user's role at the time of the request (FR-060); they do not apply to unrestricted users (the
  platform administrator, a self-lifting permission, a role mapped to unrestricted, an unmapped role
  that is not fail-closed); with the module absent, disabled or switched off (FR-073) nothing is
  refused and the behaviour is today's; they come after the route's permission check and before the
  feed or the run is looked up, so the answer is the same whether either exists (P2); the answer's
  `details` are exactly `{ reason: 'product_visibility_restricted', code: <key> }`, and the key
  selects a translated sentence that names no category, condition or product and does not say
  whether the role is mapped or fail-closed. The placement after the permission check and before the
  lookup, and that nothing changes with the module off or absent or for unrestricted users, are
  confirmed by the owner (2026-12-11). The texts (product-owner wording on P1's template, to be
  confirmed with D27's code keys; the duplicate and delivery update texts added 2026-12-11 on the
  same template, with the feed screens' words "Duplicate" / "Duplikuj" and "Save delivery
  settings" / "Zapisz ustawienia dostarczania"):
  - Create, en: "Your role has limited product visibility, so it cannot create product feeds. Ask an
    administrator with full product visibility."
  - Create, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może tworzyć feedów
    produktowych. Poproś administratora z pełną widocznością produktów."
  - Token rotate, en: "Your role has limited product visibility, so it cannot replace a product
    feed's link. Ask an administrator with full product visibility."
  - Token rotate, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może zastąpić linku
    feedu produktowego. Poproś administratora z pełną widocznością produktów."
  - Download, en: "Your role has limited product visibility, so it cannot download product feed
    files. Ask an administrator with full product visibility."
  - Download, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może pobierać plików
    feedów produktowych. Poproś administratora z pełną widocznością produktów."
  - Duplicate, en: "Your role has limited product visibility, so it cannot duplicate product feeds.
    Ask an administrator with full product visibility."
  - Duplicate, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może duplikować feedów
    produktowych. Poproś administratora z pełną widocznością produktów."
  - Delivery update, en: "Your role has limited product visibility, so it cannot save a product
    feed's delivery settings. Ask an administrator with full product visibility."
  - Delivery update, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może zapisywać
    ustawień dostarczania feedu produktowego. Poproś administratora z pełną widocznością produktów."

  **Nothing that exists is withdrawn**, as for API keys (FR-100, D7): feeds and tokens created
  before the user's role was restricted are not revoked or flagged; their public URLs keep serving
  the outside channels that fetch them (the public route checks no administrator), and their
  scheduled runs and deliveries go on. The refusal covers the restricted user's own admin actions
  only. A restricted user who obtained an earlier feed's URL before their role was restricted can
  still read it there; that residual is accepted and documented, as D7 does for API keys (owner,
  2026-12-11, OP-27d; FR-088). It covers only a link obtained before the restriction: no admin
  response gives a restricted user a working link (2026-12-11, D28, FR-105).
  Likewise a delivery target set before the user's role was restricted keeps receiving each run's
  file.

  Every other product feed action — list, detail, edit (except FR-110's selection fields), delete,
  token revoke, runs and run issues, the selection preview, templates, and of delivery the read, the attempts list, the
  target's removal (`DELETE …/:id/delivery`) and the connection test — is not refused. Since
  2026-12-11 several of them answer a restricted user differently: list, detail, edit and token revoke
  give the feed's masked link, not the working one (FR-105, D28); the template and selection
  previews are narrowed (FR-106, D29); and a run's issue list and export are narrowed (FR-107, D30).
  The rest is unchanged. Edit and
  generate stayed allowed because neither hands the file to the restricted user (owner, 2026-12-11,
  OP-27c); since 2026-12-14 generate and a selection-changing edit are refused (D32, FR-110), going
  beyond the ruling for the reason D32 records. No Admin UI control is disabled and no overview
  warning is added for these refusals in this round; FR-086's "only permission warnings" stays true
  (owner, 2026-12-11, OP-27e).

  **Webhooks** are unchanged: they carry ids and SKUs only, and the configuration overview's
  `integrations:manage` warning (FR-103) covers them (maintainer, D27). The documentation of FR-088
  says so.
- **FR-088**: The feature's documentation MUST list every admin surface that returns product data
  with its treatment — narrowed, refused or accepted — and the reason, including the accepted
  oracles of FR-082 and FR-086 – FR-087 (OQ-E, OQ-H). It MUST also list (2026-12-03): the accepted
  oracle that, on a quote modify, a paired stored line whose product is hidden and archived answers
  `409 PRODUCT_ARCHIVED`; the callers that act with the system scope (FR-096); what an
  impersonating administrator does on the buyer routes (FR-097); the refusals of FR-095 and
  FR-098 – FR-100, the accepted residual window of D8; and the disabled actions and overview
  warnings of FR-102 and FR-103. It MUST also list (2026-12-04): the quick order on behalf of a
  customer, its import as **narrowed** (a hidden SKU answers as an unknown one) and its build as
  **refused** per line (FR-104, D19); and the in-process order placement port
  (`orderCommandPort.place`) as **judged by who acts; the caller is the gate**: a customer acts as
  the buyer, an administrator impersonating a customer as that customer (FR-097), an API key, a
  worker or the system with the system scope (FR-096), and an administrator without an impersonation
  is refused by the port itself (D18 as amended by issue #2389); and the basket write port
  (`cartWritePort`), whose caller owes an administrator's line check. It MUST also list
  (2026-12-09, D27; extended 2026-12-11, owner): product feed create, token rotate, file download,
  duplicate and delivery target update as **refused** for a restricted user, in the surface table
  and in the table of refusals for a restricted administrator with their routes, codes and messages
  (FR-087); that existing feeds, tokens and delivery targets keep working and that a public URL a
  restricted user already holds stays readable, accepted as D7 does for API keys (OP-27d); the
  delivery connection test as **accepted** because it only checks a connection and delivers no
  product data (OP-27b); edit and generate as **accepted** because neither hands the file to the
  restricted user (OP-27c; superseded 2026-12-14 by D32: generate and an edit of a selection field
  are **refused**, FR-110, and the rest of the edit stays **accepted**); the other product feed actions as **accepted**; and webhooks as **accepted** with the reason that they carry ids and SKUs only
  and that the configuration overview's `integrations:manage` warning covers them. It MUST also list
  (2026-12-11, D28 – D30): the feed's link in the list, detail, edit and token revoke answers as
  **narrowed** (masked) for a restricted user (FR-105), that the public URL keeps serving, and that
  the feed screen then shows the masked-link copy written for early tokens (accepted residual, D28);
  OP-27d's held links as only those obtained before the restriction; the template preview and the
  selection preview as **narrowed** (FR-106; a hidden product answers as an unknown one); a run's
  issue list and export as **narrowed** (FR-107). It MUST also list (2026-12-14, D31): a run's
  recorded counts, its artefact's item count and size and a feed's `publishedItemCount` as
  **withheld** for a restricted user on every admin read that carries them (FR-109), and the values
  that follow from the counts and are not withheld (a run's status, whether it published) as an
  open point for the owner. *(Amended 2026-12-14: before D31 the counts were listed as accepted
  oracles.)* It MUST also list (2026-12-14, D32): feed generate and a feed edit that changes a
  selection field as **refused** (FR-110), with the list of selection fields and that a re-sent
  stored value passes; that scheduled runs go on in the system scope; and, as an open point for the
  owner, the template edit and the schedule change. D31's open point on the run's status is closed
  by D32 for selections the user writes.

**Product feeds — what a restricted user reads** (owner direction 2026-12-11, D28 – D30)

These requirements apply while `product_visibility_rules` is present and on and the acting user is
restricted (FR-023: mapped to a category, or fail-closed), judged from the user's role at the time
of the request (FR-060). For unrestricted users (the platform administrator, a self-lifting
permission, a role mapped to unrestricted, an unmapped role that is not fail-closed), and for
everyone while the module is absent, disabled or switched off (FR-073), the behaviour is today's.
Nothing here is a refusal: no `403` is added, and no route's permission changes.

- **FR-105** (D28): Every admin response that carries a product feed's token view — at least the
  feed list (`GET /api/v1/admin/product-feeds`), the detail (`GET …/:id`), the edit
  (`PATCH …/:id`) and the token revoke (`POST …/:id/token/revoke`) — MUST give a restricted user
  the **masked** form: `url` is the feed's public URL built from the token's prefix followed by `…`
  (a form that serves nothing), and `urlIsLive` is `false`, the same shape as for a token issued
  before the token became recoverable. `prefix`, `rotatedAt` and `revokedAt` are as stored; a
  revoked or absent token answers `url: null` and `urlIsLive: false`, as today. No admin response
  MAY carry the token's plaintext or a working link to a restricted user. The masking withdraws
  nothing: the token stays live, the public URL keeps serving, and scheduled runs and deliveries go
  on (FR-087). The Admin UI is not changed (OP-27e): the feed screen shows the masked link with the
  copy written for early tokens, which tells the user to replace the link; that copy is inaccurate
  for a restricted user and *Replace* is refused (FR-087). This is an accepted residual of this
  round; a restricted-specific hint is left to the owner.
- **FR-106** (D29): The draft previews MUST be narrowed by the user's visibility:
  - the template preview (`POST /api/v1/admin/feed-previews/template`) MUST answer a product hidden
    from the user exactly as a product id that does not exist (same status, error code and
    message), and a hidden variant of a visible product named by id exactly as a variant id that
    does not exist (FR-005); with no variant named, it MUST NOT pick a hidden variant, and a product
    with no visible variant answers as a product that does not exist. Nothing of a hidden product
    is rendered, so the answer tells a hidden product from no product in no way (FR-033);
  - the selection preview (`POST /api/v1/admin/feed-previews/selection`) MUST count in
    `matchedCount`, and show in the sample, only products visible to the user.
  The previews stay side-effect free; a feed's runs and file are unaffected (FR-087).
- **FR-107** (D30): A run's issue list (`GET /api/v1/admin/product-feeds/:id/runs/:runId/issues`)
  and its CSV export (`GET …/issues/export`) MUST hold, for a restricted user, only issues whose
  product (and variant, when the issue names one) is visible to the user, and the issues that name
  no product. An issue whose product or variant cannot be shown to be visible to the user — hidden,
  or no longer existing — is left out. Filters and the page limit apply to the rows the user may
  see, and anything the response counts matches the rows it holds. Each row that is kept is as
  today. A run's recorded counts and a feed's `publishedItemCount` are withheld from a restricted user
  (FR-109, D31; amended 2026-12-14: before, they stayed as recorded for every user, as an accepted
  oracle).
- **FR-109** (D31, 2026-12-14): Every admin read that carries a product feed's or a feed run's
  recorded counts MUST give a restricted user those counts as `null` and mark the answer with
  `countsWithheld: true`; the field is absent for everyone else. The counts are a run's
  `consideredCount`, `emittedCount`, `skippedCount`, `warningCount` and `issueOverflow`, its
  artefact's `itemCount` and `byteSize`, a feed's `publishedItemCount`, and a run's `failureDetail`
  when its failure code is `skip_threshold_exceeded`. The reads are at least the feed list
  (`GET /api/v1/admin/product-feeds`), the feed detail (`GET …/:id`, with its `lastRun`), the feed
  edit (`PATCH …/:id`) and token revoke (`POST …/:id/token/revoke`) answers, the runs list
  (`GET …/:id/runs`) and the run detail (`GET …/:id/runs/:runId`). Nothing is refused and nothing
  else in those answers changes. The user's visibility is read per request, before any read or
  write of the route; a failure is not caught (a `5xx`). For unrestricted users, for everyone while
  the module is absent, disabled or off, and in the system scope, the answers are byte-identical to
  today's (SC-003). The Admin UI MUST show a withheld count as "—" with an explanation (en, pl),
  never as `0`. The contract's count fields become nullable; FR-101's upgrade note and a changeset
  record that.
- **FR-110** (D32, 2026-12-14; amends OP-27c, FR-087 and FR-088): While `product_visibility_rules` is
  present and on, a restricted user (FR-023) MUST be refused with `403 FORBIDDEN` and `details`
  exactly `{ reason: 'product_visibility_restricted', code: <key> }` on:
  - **feed generate** (`POST /api/v1/admin/product-feeds/:id/generate`): no run is created or
    queued; code `product_visibility_restricted_product_feed_generate`; refused after the route's
    permission check and before the feed is looked up, so the answer is the same whether the feed
    exists, is disabled or has an unbound template (P2);
  - **a feed edit that changes a selection field** (`PATCH /api/v1/admin/product-feeds/:id`): the
    selection fields are `selectionRule`, `salesChannelId`, `priceListId`, `currencyCode`,
    `pricePresentation`, `taxCountry`, `languageCode` and `feedTemplateId` — every field of the update
    body that decides which products the file holds or which prices it carries (D32 gives the reason
    per field). A field changes when the body carries it with a value other than the stored one,
    after the normalisation the write applies; a value that cannot be parsed counts as a change. One
    changed field refuses the whole request and nothing is written. The name, the slug, the schedule
    and enabled are not selection fields and stay allowed. The refusal reads the user's restriction
    first and, only for a restricted user whose body carries a selection field, the feed's stored
    selection fields; a feed that does not exist (or a malformed id) gets today's answer. The write
    MUST make the same comparison again against the row it loads under a row lock, inside its
    transaction (maintainer ruling 2026-12-15): a value unchanged against the earlier read but
    changed against the stored row — another user's edit committed in between — is refused the same
    way, and nothing is written. Code `product_visibility_restricted_product_feed_selection_update`.

  Both follow FR-087's refusals in everything else: judged per request (FR-060); a failed read of the
  restriction (or of the stored feed) is not caught and answers a `5xx`, never a pass (TM-22); one
  `warn` log line names the administrator, the action and the reason and nothing about the feed;
  nothing is written or audited. Scheduled runs are not refused: they run in the system scope.
  Unrestricted users, everyone while the module is absent, disabled or off, and the system scope get
  today's behaviour byte for byte (SC-003). D31's withheld counts (FR-109) are unchanged. No Admin UI
  control is disabled (OP-27e); the Admin UI MUST show the refusal's sentence where the action's
  error is shown, and the settings form MUST send a selection field only when the user changed it.
  The texts (architect's wording on FR-087's template, with the feed screen's "Generate now" /
  "Generuj teraz"):
  - Generate, en: "Your role has limited product visibility, so it cannot generate product feeds. Ask
    an administrator with full product visibility."
  - Generate, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może generować feedów
    produktowych. Poproś administratora z pełną widocznością produktów."
  - Selection update, en: "Your role has limited product visibility, so it cannot change which
    products or prices a product feed holds. Ask an administrator with full product visibility."
  - Selection update, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może zmieniać
    produktów ani cen, które zawiera feed produktowy. Poproś administratora z pełną widocznością
    produktów."

  FR-101's upgrade note and the `product_feeds` and `product_visibility_rules` pages list both:
  seven refusal codes on eight routes.

**Website rule — sales-team purchase paths and channel-level status** (OQ-B, OQ-F, I-4 — 2026-11-25)

- **FR-090**: When an accepted quote is converted into a cart, a line whose product (or variant) is
  absent from the request's channel **only** because that channel's website rule excludes it MUST be
  kept, as if the product were on that channel; a line absent for any other reason (inactive,
  archived, deleted, inactive on that channel by its **channel status**, or not a member of an
  ungoverned channel, **outside its publication window, or restricted to another audience**) MUST be
  dropped as today: only the website rule is bypassed (9b-C1). Per-language statuses on that channel MUST NOT make
  a line "absent for another reason" (H2); the channel status MUST, whenever it was stored (N1,
  FR-093). Checking out such a cart MUST keep the line through
  order placement: no step from conversion to the placed order MAY drop or refuse it for the same
  reason (Q-3 b). The storefront listings, search,
  type-ahead and product URL still do not show the product (FR-051). In the buyer's cart such a line
  reads as available and is judged on its minimums, and it carries no link to the product page
  (D21). With the feature off (FR-073)
  or after the rule is detached (FR-058), the channel is not governed and conversion behaves as
  today (OQ-B).
  "Converting an accepted quote into a cart" means the paths that seed the cart from the approved
  quote: the buyer's convert-to-order and the administrator's prepare-customer-basket (9b-C3). The
  buyer's `POST /cart/from-quote-request/:id` is not one of them and drops rule-excluded lines as
  today; a customer's checkout of a cart an operator reordered does not keep such a line either
  (9b-C2).
- **FR-091**: Admin order create, admin order preview, admin reorder and admin clone-to-quote MUST
  accept a line whose product (or variant) is absent from the order's channel only because that
  channel's website rule excludes it, and keep refusing a product absent for any other reason as
  today (OQ-B, Q-3 a). As in FR-090, only the channel status — not a per-language status — decides
  whether the product is inactive on the channel (H2). The publication window and the audience
  still apply to the accepted line (9b-C1). Admin reorder seeds such a line into the customer's
  cart, but the customer's own later checkout of that cart refuses it as today (9b-C2). The
  visibility-category check of FR-037
  and FR-039 still applies to restricted users. With the feature off (FR-073) or after a rule is
  detached (FR-058), that channel is not governed and today's channel check applies unchanged.
  The list of paths above is closed (D20): operator quote create keeps today's behaviour for such a
  line, including its advisory availability warning (`PRODUCT_UNAVAILABLE_IN_SCOPE`), which refuses
  nothing; the admin quick-order build (FR-104) treats such a line as today.
- **FR-092**: A product's **channel status** moving to active on a governed channel MUST count as a
  reactivation for that channel (FR-059): its membership of that channel is removed in the same
  transaction and the rule re-admits it within 5 minutes. A write that does not move the channel
  status to active is not a reactivation (OQ-F), and a per-language status change MUST NEVER be one
  (H2). The **effective** channel status is what moves: a channel status that stops being a stored
  "inactive" and becomes **inherited** (no stored value, so the product's global status applies)
  moves to active when the global status is active, and so is a reactivation; it is not one when the
  global status is inactive (product-owner clarification consistent with N1 and OQ-F — a connector
  releases its own "inactive" by writing "inherit"). The only exception is FR-093: the first
  channel-status write after admission (Q-1).
- **FR-093**: Per-language and channel-scoped values (status included) written for a governed
  channel by any writer — the admin product save, copy to channels, a connector or the scoped-values
  CSV import — MUST be stored for a product that is not on that channel only because the rule has
  not admitted it yet, and MUST NOT put it on the channel; on admission the product appears with
  those values. An unrestricted admin user MUST be able to read such pending values (N6). The first channel-status write on that channel after the product's
  admission MUST NOT count as a reactivation, even when it changes the channel status from inactive
  to active: the product shows on the channel at once, since the rule has already admitted it
  (I-4, Q-1). For FR-090 and FR-091, per-language statuses never count, and the **channel status
  always counts, whenever it was stored** — including a value stored pending admission and a value
  left over on a channel whose rule excludes the product: a product inactive on that channel by its
  channel status is not sold through the sales-team paths (H2, N1).

- **FR-094** (owner ruling 2026-11-26): A restricted user's price-book row export
  (`GET /price-books/:id/rows`) MUST list only rows of products and variants visible to their
  category (of a visible configurable product, its qualifying variants only — FR-005). In a rows
  write with `mode: 'replace'` from a restricted user, "rows not in the file are deleted" MUST apply
  only to rows of visible products; rows of hidden products are kept unchanged. Merge, upsert by id
  and explicit `delete` stay unrestricted (FR-038). Neither the export's counts nor a dry-run's
  answer MAY reveal how many rows were kept hidden. The same holds for every other number a book
  publishes (owner ruling 2026-11-26, checkpoint 1): the book header's and the book list's
  `rowCount` and `tierStarts`, and a price-history entry's `lineCount`, are recomputed over the
  rows (lines) the restricted user can list — the same rule as the export, so a header never counts
  more rows than the export lists, a tier only hidden rows start is not published, and an entry's
  `lineCount` equals what its lines read lists to them. A book a restricted user duplicates is
  copied with all its rows (FR-038), and its counts follow the same rule. Unrestricted users, and
  every user while the feature is off, behave exactly as today.

**Line-check callers and the ways around the checks** (owner decisions 2026-12-03, D1 – D6)

- **FR-095** (D2, D3): Every method of `quoteRequestCommandPort` MUST decide its caller as follows,
  before it reads or writes anything:
  - an administrator, including an administrator impersonating a customer, is checked as that real
    administrator (their own scope, never the impersonated customer's);
  - an API key, a worker or another system context acts with the explicit system scope: no
    visibility-category check, nothing refused by this feature;
  - a customer context that is not an impersonating administrator MUST be refused with
    `403 FORBIDDEN` (an existing code; no new error code) for every method — creating on behalf,
    modifying lines, approving, cancelling, assigning, sending a document, writing custom fields
    and any other — and nothing is read or written for it;
  - an administrator context with no administrator id fails, as today (it is never read as the
    system).
  The customer refusal applies whatever the state of `product_visibility_rules` (P3).
- **FR-096** (D2): The external order intake `POST /api/v1/external/orders` (API key,
  `orders:write`) and every API-key, worker or system call of the order and quote paths MUST stay
  unchecked by the visibility categories. The documentation MUST say that these callers act with
  the system scope, and that a restricted user cannot reach this path by creating an API key
  (FR-098).
- **FR-097** (D4): An administrator impersonating a customer MUST act as that customer on the buyer
  routes: the buyer reorder and clone run no visibility-category check, and their lines come only
  from that customer's stored order. The documentation MUST say so, and that a restricted user
  cannot start an impersonation (FR-099).
- **FR-098** (D5 a): A restricted user (FR-023: mapped to a category, or fail-closed) MUST be refused
  with `403 FORBIDDEN` when creating an API key (`api_keys`, the routes guarded by
  `integrations:manage`). No key is created and no token is returned. Listing and revoking keys are
  unchanged.
- **FR-099** (D5 b): A restricted user MUST be refused with `403 FORBIDDEN` when starting the
  impersonation of a customer, through every entry that starts one — today
  `POST /api/v1/admin/organizations/:id/impersonate` and
  `POST /api/v1/admin/customers/:id/impersonate`. No impersonation starts, and the user's own
  administrator session is left as it was.
- **FR-100** (D5, D7, D8, D11, D13, P1, P2): The refusals of FR-098 and FR-099:
  - are judged from the user's role at the time of the request; a mapping change applies on the
    next request (FR-060);
  - do not apply to unrestricted users: the platform administrator (FR-022), a role holding a
    self-lifting permission (FR-026), a role mapped to unrestricted, and an unmapped role that is
    not fail-closed (FR-023);
  - do not apply while `product_visibility_rules` is absent, disabled or switched off (FR-073): the
    behaviour is then today's, as for every consumer that degrades without the module;
  - come after the permission check of the route and before the target is looked up, so the answer
    is the same whether the customer, organisation or binding exists (P2);
  - carry the stable reason `product_visibility_restricted` beside the code `FORBIDDEN` (decided
    2026-12-03 under D5), so that a client and an operator can tell them from a missing
    permission. The answer's `details` are exactly `{ reason: 'product_visibility_restricted',
    code: <key> }`, and the key selects the translated sentence:
    `product_visibility_restricted_api_key_create` for FR-098 and
    `product_visibility_restricted_impersonation_start` for FR-099, in English and Polish (D11). The
    sentence names no category, no condition and no product, and does not say whether the role is
    mapped or fail-closed. The texts (P1):
    - API key, en: "Your role has limited product visibility, so it cannot create API keys. Ask an
      administrator with full product visibility."
    - API key, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może tworzyć kluczy
      API. Poproś administratora z pełną widocznością produktów."
    - Impersonation, en: "Your role has limited product visibility, so it cannot log in as a
      customer. Ask an administrator with full product visibility."
    - Impersonation, pl: "Twoja rola ma ograniczoną widoczność produktów, więc nie może logować się
      jako klient. Poproś administratora z pełną widocznością produktów."
  - do not revoke, flag or warn about API keys created earlier (D5, D7);
  - do not end an impersonation session already running when the role becomes restricted: it runs
    until it expires or is ended as today. The residual window is accepted (D8, D13): **at most 30
    days** from the session's start. Neither the role change nor the administrator signing out of the
    Admin UI ends it; deactivating the administrator or resetting their password does, and is the
    documented remedy.
- **FR-101** (D1, P4): The changesets of this feature stay at **minor** (0.x). The upgrade note of
  the next version (`docs/docs/upgrading-an-instance/`, English and Polish) MUST list every
  composer-facing breaking change — at least those of D1, and any the build of FR-095 – FR-103 adds —
  and, as behaviour changes, the customer refusal of FR-095
  and the refusals of FR-098 – FR-100 (P4). The documentation of FR-088 and the module pages of
  `api_keys`, `admin_users` and `customers` MUST describe FR-095 – FR-100 as shipped. The upgrade
  note MUST also list, as a behaviour change, the quick order on behalf of FR-104 (the build's
  refusal and the import's narrowing for restricted users) and that `quick_order` now degrades
  without `product_visibility_rules` (D19); the `quick_order` module page MUST describe FR-104 as
  shipped. Likewise (2026-12-09, D27; product-owner consistency with P4): the upgrade note MUST list,
  as a behaviour change, the product feed refusals of FR-087, and the `product_feeds` module page MUST
  describe them as shipped. These are all five (2026-12-11, owner's answers to OP-27a and OP-27b):
  create, token rotate, file download, duplicate and the delivery target update; the module page
  also states that the delivery connection test, edit and generate are not refused and that earlier
  links and delivery targets keep working. Likewise (2026-12-11, D28 – D30): the upgrade note MUST
  list, as behaviour changes, that a restricted user's feed answers carry the masked link
  (FR-105) and that the draft previews and a run's issue list and export are narrowed for them
  (FR-106, FR-107); the `product_feeds` module page MUST describe them as shipped. Likewise
  (2026-12-14, D31): the upgrade note MUST list the withheld counts of FR-109 as a behaviour change
  for API clients and the nullable count fields as a contract change for module and overlay authors,
  and the module page MUST describe them as shipped (before D31 it described the counts as staying
  global). Likewise (2026-12-14, D32): the upgrade note MUST list the generate and selection-update
  refusals of FR-110 as behaviour changes (seven refusal codes on eight routes in all), and the
  `product_feeds` and `product_visibility_rules` pages MUST describe them as shipped, with the list
  of selection fields.
- **FR-102** (D9, D12, D16): For a restricted user (mapped to a category, or fail-closed), the
  Admin UI MUST show **disabled**, each with a reason that says why, in English and Polish: the
  "Create API key" action (on the API keys screen), and the action that starts an impersonation —
  today only "Impersonate" (pl "Zaloguj jako klient") on the customer detail screen, and any Admin UI
  entry added later that starts one. No organisation screen has such an action (D12). The reason is
  a short hint (at most about 80 characters), **always visible beside the control**, never hover-only
  text, and linked to it by `aria-describedby`, so it is reachable by keyboard, touch and screen
  reader (D16): `core` `apiKeys.create.restricted.hint` and `customers`
  `detail.impersonate.restricted.hint`, with the texts of D16. FR-100's full sentence stays the
  server refusal's message only. While the role is restricted, the API key create form, when opened
  directly, shows its fields and submit disabled with the same hint, and an empty API-key list
  offers no create action. A screen opened before the role was mapped may still show an action
  enabled; the server then refuses it and the screen shows the refusal's FR-100 sentence instead of
  the generic permission message (product-owner clarification). No hint names a category, condition
  or product. The actions are still refused by the
  server (FR-098, FR-099); the disabled state is a courtesy, not the control. Unrestricted users, and
  every user while `product_visibility_rules` is absent, disabled or switched off (FR-073), see the
  actions as today. Other actions on those screens (listing and revoking API keys, for example) are
  unchanged.
- **FR-103** (D10, D17): The configuration overview MUST warn, per role, when a role mapped to a category
  or fail-closed holds `integrations:manage` or `customers:impersonate`, as it does for
  `audit_log:read` (FR-086): the warning sits on the role's row, describes the permission in words
  (not by its code, D17) and says that the role's users cannot create API keys or log in as a
  customer while restricted (FR-098, FR-099). It is shown
  only while the feature is on; with the module absent, disabled or switched off there is no
  overview and no warning (FR-073).

**Admin quick order on behalf** (owner decision 2026-12-04, D19)

- **FR-104** (D19): The quick order on behalf of a customer (the "Quick order on behalf" screen;
  `POST /api/v1/admin/quick-order/import` and `POST /api/v1/admin/quick-order/build`) MUST, for a
  restricted user (FR-023: mapped to a category, or fail-closed):
  - **build**: check every line, each product or variant on its own (FR-005), for both targets —
    the customer's basket and a new quote request for the customer — before anything is written.
    When any line is outside the user's category, the whole build is refused with the refusal of
    FR-037 and FR-041: `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, each refused line named `items.<i>`
    by its index in the request. The customer's basket is then unchanged, and no quote request is
    created or numbered. A line naming a product or variant that does not exist is outside the
    category too and is refused the same way, so the answer never tells a hidden product from a
    missing one (product-owner clarification, consistent with D1's order of answers and FR-033;
    confirmed by the owner 2026-12-07, D22);
  - **import**: answer a row whose SKU names a hidden product, or a hidden variant, exactly as a row
    whose SKU is unknown: rejected as product not found, with the same fields, and counted in the
    summary as an unknown SKU is. Attribute columns are matched against the variants visible to the
    user only: a row whose attribute columns fit only a hidden variant is answered exactly as a row
    whose combination no variant has (rejected as variant not resolved, with the same fields), a
    hidden variant never makes a row ambiguous, and a product whose variants are all hidden answers
    every row as variant not resolved. No part of the answer tells a hidden product or variant from
    an unknown one (clarification of D19, 2026-12-04, from the checkpoint 3e security review);
  - judge the administrator who makes the request, named explicitly; the check is never inferred
    from the kind of call, and never falls back to the system scope.

  The "Quick order on behalf" screen shows the refusal in the user's interface language (English,
  Polish) and identifies the refused lines; an import row answered as unknown reads as any unknown
  SKU's row. Unrestricted users, and every user while `product_visibility_rules` is absent, disabled
  or switched off (FR-073), see today's behaviour. The buyer's own quick order (import and build),
  also when an administrator impersonating the customer uses it, runs no visibility-category check
  (FR-097). A line whose product the website rule alone excludes is treated by the build as today
  (FR-091).

### Key Entities

- **Catalogue price designation**: per active currency, a regular *everyone* price book of that
  currency and a sales channel the book is bound to, for which it is resolved; default the
  currency's base book (channel-independent). It is *in force* or *not in force* (FR-007).
- **Visibility category**: a name and one or more conditions (currency, "> 0" or "≥ 0"); a product
  qualifies when it meets any condition.
- **Role mapping**: admin role → at most one target, a visibility category or **unrestricted**
  (I-2). The platform-administrator role and every role holding a self-lifting permission (FR-026)
  are never mapped and always unrestricted.
- **Self-lifting permission**: `*`, `product_visibility:manage`, `platform.modules.activate`,
  `admin_users:manage` — a permission with which a role could undo its own restriction (OQ-G).
- **Channel status** and **per-language status**: a product's general status on one sales channel
  (the channel row), and its status on one channel in one language. Only the channel status decides
  "inactive on the channel" for FR-090 / FR-091 and reactivation for FR-092; a per-language status
  decides only storefront visibility in that language (H2).
- **Restricted user**: a user whose role is mapped to a category or is fail-closed (FR-023); every
  other user is unrestricted. Glossary note: in this spec "restricted" **includes** fail-closed
  (no category). The plan's scope type names the two cases separately — `restricted` (mapped to a
  category) and `no_category` (fail-closed) — and every requirement that says "restricted user"
  applies to both.
- **Product rule**: a named, reusable condition tree over boolean and choice attribute values and
  catalogue price conditions; result "meets" / "does not meet".
- **Website rule attachment**: a product rule attached to a storefront sales channel (at most one
  per channel; a rule may be attached to several channels), which makes the rule the source of
  truth for that channel's product membership.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For a matrix of 4 categories × 5 price states (A > 0 only, B > 0 only, both > 0, A = 0
  only, no price) plus one configurable product with one qualifying and one non-qualifying variant,
  every enforced read (FR-030 – FR-034, including variant lists and variants by id), the
  order-line checks (FR-037, FR-039) and the quote-line check (FR-041) returns exactly the expected products and variants: zero leaked, zero missing.
- **SC-002**: For a restricted user, the list total equals the number of products they can open,
  and every page but the last is full.
- **SC-003**: The platform administrator's and every unrestricted user's answers have response
  bodies (and status codes) byte-identical to today's for the same data; the not-cacheable header of
  FR-036 is sent in every state and so is not a difference.
- **SC-004**: Deploying the feature (shipped off, FR-076) changes nothing for any user or channel;
  enabling it with no website rule attached changes no channel membership; attaching a rule moves
  exactly the products the preview of FR-053 announced.
- **SC-005**: A website-governed channel reflects an attribute, price, schedule or rule change on
  the storefront and in its search index within 5 minutes, measured from the change (FR-061); a
  product that left the channel is not shown by search or type-ahead at any point after its
  membership change commits; every manual or bulk membership write on
  it is refused, a PIM synchronisation never changes its membership, and a new or reactivated
  product never appears on it before the rule admits it.
- **SC-006**: An administrator configures a category, its role mapping and a website rule in the
  Admin UI in under 5 minutes, with no deployment.
- **SC-007**: A restricted user's admin product list keeps the list's current response-time budget
  on a catalogue of 50 000 products (the plan states the budget it measures against). *Owner
  rulings*: the restricted counts delta (+33 / +51 ms, 2026-11-30) and the restricted search delta
  (+46 / +35 / +52 ms, 2026-12-01) against the +50 ms budget are accepted as within it (research
  R-16).
- **SC-008**: On a catalogue of 50 000 products, a restricted user's admin reads reflect a targeted
  catalogue-price change within 60 s and a catalogue-wide or designation change within 150 s; while
  a designation change is applied, no product qualifying only through that currency is shown; and
  every order or quote line check made at any moment uses the exact current catalogue price
  (OQ-A).
- **SC-009**: For a restricted user, every surface of FR-080 – FR-085 returns or acts on zero hidden
  products, and no error answer names a hidden product (FR-082).
- **SC-010**: With the feature on, 100 % of a restricted user's attempts to create an API key or to
  start an impersonation are refused, and 100 % of an unrestricted user's attempts behave as today;
  with the feature off, both behave as today. 100 % of `quoteRequestCommandPort` calls from a
  customer context that is not an impersonating administrator are refused (FR-095, FR-098 –
  FR-100). With the feature on, a restricted user sees 100 % of the "Create API key" and "Log in as
  customer" actions disabled, and the overview warns for 100 % of restricted roles holding
  `integrations:manage` or `customers:impersonate` (FR-102, FR-103).

## Assumptions

- "Sales representative", "management" and similar are admin users of the Admin UI; customers on
  the storefront are governed only by the website rule (and today's audience and channel rules).
- One role per admin user (F4); a person who needs two categories gets a role mapped to a combined
  category.
- Catalogue prices are whatever the designated price books hold; how they get there (manual, import,
  ERP) is unchanged.
- The offer's own currency is a separate matter; this feature filters by the user's category, not by
  the quote's currency.
- The "no fixed price" marker is a fixed, translated text (owner decision 5).
- Restricted roles are not expected to edit products. If a restricted role holds `catalog:write`,
  its users still cannot see or edit non-qualifying variants (RQ-3, FR-005).
- A restricted role may hold `integrations:manage` or `customers:impersonate`; it keeps every other
  use of them (listing and revoking API keys, for example). Only creating an API key and starting
  an impersonation are refused (FR-098, FR-099).
- A role meant to be restricted does not hold a self-lifting permission; an instance that gives one
  to such a role makes it unrestricted (OQ-G, FR-026). The audit log is an investigation surface
  and is not narrowed; giving `audit_log:read` to a restricted role is the instance's choice, which
  the overview warns about (FR-086).
- Two plan-stage answers were given with mild uncertainty ("probably"): OQ-B (FR-090, FR-091) and the
  OQ-H table (FR-083 – FR-087). They are recorded as decided; acceptance should confirm them with
  the owner.
- **Formerly product-owner proposals, approved by the owner on 2026-11-25** (analyze stage, N7):
  refusing
  to delete a mapped category (FR-013); shipping no categories (FR-014); the platform-administrator
  role not being mappable (FR-022); showing the mapping on the role screens (FR-024); "all of" /
  "any of" combination in rules (FR-050); detaching a rule leaves membership as it was (FR-058);
  attributing membership changes to the rule (FR-072); conditions on a deactivated currency not
  being met; flagging a draft, expired or out-of-schedule designation as not in force (FR-007 —
  the flag for deleted, unbound and re-audienced books is an owner decision, RQ-1); naming the rule
  in the refusal of FR-054; the order-line refusal being per variant (FR-037, read from "same
  refusal as offer lines"); whole-product actions (archive, restore, duplicate) on a visible parent
  with non-qualifying variants acting on the product as today (*Edge Cases*); the figures in SC-006 (5 minutes) and SC-007 (50 000 products);
  a mapped role that gains a self-lifting permission keeping its stored mapping without effect and
  being flagged, and a role that loses one being judged by its stored mapping again (FR-026,
  *Edge Cases*); the
  general rule that no error answer names another hidden product (FR-082, from threat model TM-2);
  the overview warning applying to fail-closed roles as well as mapped ones (FR-086); refusing to map
  a self-lifting role to unrestricted (FR-026).

## Dependencies and sequencing

- **Spec 192** (`specs/192-quote-request-draft-share/`, issue #1901) is rewriting the quote-request
  screens, `rfq-admin-service` and the admin-kit product browser and picker. FR-040 – FR-043 and any
  admin-kit change of this feature **MUST NOT start until spec 192 has merged to `master`**; their
  tasks are sequenced after it. **State of spec 192 on 2026-11-25** (analyze): issue #1901 open, no
  pull request; its branch `feat/192-quote-request-draft-share` exists only on a fork, at
  `53db5236f` (analyze round 3; near done — the last commit since `3c740f2c0` is docs-only,
  touching `docs/docs/upgrading-an-instance.md` in English and Polish). At that commit it touches no file under
  `packages/modules/orders/` or `packages/admin-kit/`; it does touch the quote → cart conversion in
  `carts` (`cart-conversion-service.ts`, `carts/docs/carts.md`), the shared error codes in
  `packages/contracts/src/errors.ts` and `packages/contracts/src/index.ts`,
  `error-code-routing/reference-ledgers.ts`, the shared `_i18n/i18n/{en,pl}.json`, the OpenAPI
  baseline and the migrations registry — so FR-090 and this feature's contract, error-code,
  translation, OpenAPI and migration changes may conflict with it. Everything else (FR-001 – FR-039, FR-050 – FR-093) can
  start at once, except where the plan gates it: the plan gates the admin order create / preview /
  reorder / clone-to-quote checks (FR-037, FR-039) on spec 192 too (plan Phase 9a). FR-037 is a
  server check in the orders module and does not depend on spec 192's screens. Spec 192 (PR #2009)
  merged to `master` on 2026-11-30, so the gate is released and the question of an early release is moot;
  the plan's Phase 9b shared the gate because the quote → cart conversion is in a file spec 192 changes.
  What 192 changed for these phases is in the *Gate met* note at the head of Phase 9a in tasks.md.
  FR-040 is satisfied by FR-030 alone if 192 leaves the browser reading the same endpoint. FR-039's admin clone-to-quote lives in the
  orders module (`orders/backend/services/order-clone-to-quote-service.ts`, route
  `POST /api/v1/admin/orders/:id/clone-to-quote`); whether its refusal shares the quote-request
  create path that spec 192 is changing, and so follows FR-041's sequencing, is for the architect.
- **PIM connectors**: making a connector respect a governed channel is a separate spec per
  connector; this feature only provides FR-054 (skip) and FR-055 (the port). Because the channel
  status always counts for the sales-team paths (N1), a connector that writes an inactive channel
  status merely because a product is hidden in every language would stop such a product being sold
  through the sales team; a connector setting to stop that is expected in a separate connector
  spec.
- **API keys and impersonation** (FR-098 – FR-100): the refusals sit in `api_keys` and
  `admin_users`, which read the user's visibility scope and keep working when
  `product_visibility_rules` is absent (FR-100). `customers` reads no scope: its impersonate route
  asks `admin_users` before it looks the customer up (D15, P2). The disabled actions of FR-102 are on
  the `api_keys` and customer-detail Admin UI screens, and the warning of FR-103 on this feature's
  configuration overview.
- **Product feeds** (FR-087, D27): the refusals sit in `product_feeds`, which reads the user's
  visibility restriction the same way `api_keys` and `admin_users` do and keeps working when
  `product_visibility_rules` is absent (FR-073); the code keys and their en / pl sentences join the
  shared `FORBIDDEN` translations beside those of FR-100. Where exactly is for the architect. The
  delivery target update refusal (2026-12-11) sits on the delivery route, which is in a file of its
  own beside the feed routes. The masking and narrowing of FR-105 – FR-107 (D28 – D30) also sit in
  `product_feeds` and read the same restriction; the narrowing of the previews and the issues needs
  the user's visibility scope, not only "restricted or not". Where exactly is for the architect.
- **Quick order on behalf** (FR-104, D19): the check sits in `quick_order`, which reads the
  administrator's visibility scope and keeps working when `product_visibility_rules` is absent
  (FR-073). It touches no file of the sales-team allowance (FR-090, FR-091), so it can be built
  beside it.
- **Module ownership** (a new module, or extending `catalog`, `price_lists` and `admin_roles`) is an
  architect decision (OQ-9); the product owner recommends a new module consuming the others through
  ports, detachable as a whole.
- **Plan constraint — later manual override** (OQ-8): manual writes on a governed channel are
  refused now, but the owner expects a per-product manual change may be needed later. The design
  MUST NOT preclude adding a per-product manual override of a website rule later (for example, it
  keeps room for an owner or source marker on a membership). This is a constraint on the plan, not
  a feature of this spec.

## Out of Scope

- Changes to any PIM connector (separate spec per connector) beyond what FR-054 and FR-055 provide.
- The "sales mode" feature (order only / quote only / both) beyond the reusable rule of FR-056.
- Per-user (rather than per-role) visibility and more than one role per user.
- Per-product manual exceptions to a website rule (the design keeps room for them — see the plan
  constraint under *Dependencies and sequencing*).
- Customer-specific prices as a visibility input (the catalogue price has no customer).
- Narrowing or refusing other modules' product-id inputs (FR-038): price-book row edits, SEO, price
  explainer resolve, inventory writes, blog, CMS, CRM, tasks, product feeds, the audit log and admin
  notifications. Product feeds' product inputs stay out of scope, but a restricted user's feed create,
  token rotate, file download, duplicate and delivery target update are refused (FR-087, D27; owner
  2026-12-11). Feed edit and generate are not refused (OP-27c), and neither disabled feed actions nor
  an overview warning are in this round (OP-27e); a restricted user's feed link is masked and the
  draft previews and a run's issues are narrowed (FR-105 – FR-107, D28 – D30), with no Admin UI
  change. In scope instead: admin order create, order preview, reorder and clone-to-quote
  (FR-037, FR-039); the quick order on behalf of a customer (FR-104); cross-references, assistant
  tools, inventory lists, price history, and the products export and import (FR-080 – FR-085).
- The storefront (buyer) reorder, clone-to-quote and quick-order paths: governed by today's storefront rules and
  the website rule, not by visibility categories, also when an administrator impersonates the
  customer (FR-097). The one buyer-side exception is converting an
  accepted quote into a cart (not the buyer's from-quote-request copy, 9b-C3), which keeps rule-excluded lines (FR-090, OQ-B).
- Visibility of quotes, orders or organizations per role (the existing sales-rep scoping is
  unchanged).
- Which customers an administrator holding `customers:impersonate` may impersonate: a pre-existing
  concern of the core `admin_users` and `customers` modules, unchanged by this spec and handled
  separately (D6). This spec only refuses the start of an impersonation to restricted users
  (FR-099).
- Caller rules for the in-process order placement port (`orderCommandPort.place`) and the basket
  write port (`cartWritePort`) on the pattern of FR-095: a follow-up outside this spec (D18), built
  by issue #2389. This
  spec documents the port's treatment (FR-088) and checks every administrator entry that chooses a
  basket's lines (FR-037, FR-039, FR-104).
