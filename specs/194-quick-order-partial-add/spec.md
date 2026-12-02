# Feature Specification: Quick order adds the lines it can and reports the rest

**Feature Branch**: `feat/438-quick-order-partial-add`
**Created**: 2026-12-02
**Status**: Ready to build. The owner answered OQ-1 to OQ-4 on 2026-12-02, each with the
recommended answer (A); see *Owner decisions*. The rest of this document is written to those answers.
**Input**: Issue #438. When a buyer sends several lines to the basket at once, one line that cannot be
resolved refuses the whole batch. The request answers with that line's not-found error and the
basket is left as it was. Proposal: add every line that resolves and report the others per line.
A line whose product is unavailable at the request's channel and language reports the same reason
as an unknown SKU. The storefront shows which lines were not added, keeps them on the quick-order
page for correction, and shows what was added. The API intake of orders is out of scope.

## Context

Measured on `origin/master` `3225518d4` (2026-12-02, release line 0.113.x). Module paths are
relative to `packages/modules/quick_order/` unless they start with `packages/` or another root.

- **The build sends one batch to `carts` in `'throw'` mode.**
  `src/backend/services/quick-order-build-service.ts` `buildCart` calls
  `CartWritePort.addItems(…, { onLineError: 'throw' })`. The port is documented in
  `packages/contracts/src/carts.ts:1141-1206` and implemented in
  `packages/modules/carts/src/backend/services/cart-service.ts:607-755`. In this mode the first
  line that fails resolution is thrown before anything is written. That failure is usually
  `404 PRODUCT_NOT_FOUND`: the product is unknown, not visible to the buyer, not in the channel's
  assortment, or switched off in the request's language. Every one of these answers the same 404
  on purpose (`cart-service.ts:1039-1062`).
- **There is a second, quieter defect in `'throw'` mode.** A line can resolve and then fail in the
  write step: quote-only, no price, the 200-line basket cap, or a merged quantity past the line
  bound. That failure is thrown *after* the earlier lines were written (`cart-service.ts:715-747`).
  The buyer reads an error while their basket has already changed.
- **The same endpoint already answers 200 with lines left out.** A line that would leave its
  product below a minimum is not added and is returned in `rejected[]`
  (`packages/contracts/src/quick-order.ts:221-248`, feature 155 FR-011 (b)). The storefront already
  handles "none of the lines were added" (`storefront/lib/batchReport.ts:83-90`,
  `quickOrder.build.noneAdded`).
- **The seam's `'report'` mode is already used by three callers.** Each of them answers 200 and a
  per-line list, including when nothing was added:
  - shopping list to cart: `packages/modules/shopping_lists/src/backend/services/shopping-list-service.ts:377-430`.
    A 404 becomes `product_not_found`; any other failure is rethrown.
  - quote request to cart: `packages/modules/carts/src/backend/services/cart-conversion-service.ts:182-310`.
    A 404 becomes `not_purchasable`; any other failure becomes `no_price_in_customer_list`. When
    every line is dropped it still answers a `cartId`.
  - restoring a rejected basket: `cart-service.ts:335-370`.
- **The import asks a different question from the build.** The import pipeline checks availability
  at the channel's default language (`src/backend/services/catalog-lookup.ts:66-74`). The build
  checks it at the request's scope language (issue #1293). A line can therefore pass the preview and
  fail the build. Issue #385 (per-channel and per-language availability) makes this more common.
- **The storefront keeps the lines a build did not take.** After a partial build,
  `storefront/app/(account)/quick-order/page.tsx:670-721` (`linesNotTaken`) rewrites the buyer's
  preview so it holds only the lines the build did not take, each with why. The URL carries counts
  only (`sent`, `rejected`). Lines are matched by `productId:variantId`.
- **One-click buy is a different shape.** `src/backend/services/one-click-service.ts` `place` adds
  **one** line to a *working* basket and places an order from it. `carts` refuses `'report'` mode
  together with `workingBasket` (`cart-service.ts:624-628`), because the order would be placed from
  part of the request. The reorder of a past order is a different endpoint again
  (`POST /api/v1/orders/:id/reorder`, owned by `orders`). It already reports `unavailableItems`
  instead of refusing (`storefront/lib/api/orders.ts:279-294`).
- **Feature 163 recorded the batch seam's single not-found.** Row 13 of
  `specs/163-product-data-scopes/contracts/consumers.md` says the seam gives one not-found answer.
  Its executable forms are `backend/test/contract/catalog/scoped-availability-all-consumers.test.ts:368-382`
  and `backend/test/integration/carts/scoped-availability.test.ts:125-149`. This feature keeps the
  property ("one answer for every unavailable cause") but changes its form for the quick-order build:
  that answer becomes one identical report entry instead of a `404`.
- **The operator's on-behalf build** (`POST /api/v1/admin/quick-order/build`,
  `src/backend/routes.admin.ts:97-145`) calls the same `QuickOrderBuildService.build`.

## Owner decisions

All four are **closed** (owner, 2026-12-02). Each was answered with (A):

- **OQ-1 = A.** A basket build in which no line is added answers `200` with `addedCount: 0` and
  every line in the report.
- **OQ-2 = A.** An in-place change of `/api/v1/quick-order/build`, with no compatibility window.
  The changesets are `minor` and marked **Breaking**. The upgrade note goes on the 0.114.0
  upgrading page, in English and Polish, in this feature's pull request, with the translation
  re-pinned.
- **OQ-3 = A.** One-click buy stays whole-or-nothing. The order-history reorder is unchanged.
- **OQ-4 = A.** The consumers (storefront and admin) translate the per-line reasons with keys they
  have. There is no backend message now. Wiring a backend message for all four 200-body line
  reports is a follow-up, filed by the owner as issue #2143 (`tasks.md`, *Follow-ups*).

The questions are kept below as they were asked. The reasoning is in `research.md`, under the
R-number given.

- **OQ-1: When *no* line of a basket build can be added, is that a success or an error?**
  (R-3)
  - **(A, recommended)** `200` with `addedCount: 0` and every line in the report, like a partial
    build. This is what the endpoint already does when every line is below a minimum. It is also
    what shopping list to cart and quote request to cart do. One response shape covers every case.
  - (B) `422` with a new code `QUICK_ORDER_NOTHING_ADDED` and the same report in `error.details.lines`.
- **OQ-2: Is this shipped as an in-place break of `/api/v1/quick-order/build`, with no
  compatibility window?** (R-6)
  - **(A, recommended)** Yes. The same path, the response shape widened, a `minor` changeset in the
    0.x series marked **Breaking**, and an upgrade note that names the old and new behaviour. This
    follows the owner's OR-4 precedent (`specs/170-organization-roles/research.md` R-8).
  - (B) Add an opt-in request field (`onUnavailable: 'report' | 'refuse'`, default `'refuse'`) and
    move the default in a later release.
  - (C) A new path, `/api/v2/quick-order/build`.
- **OQ-3: Does one-click buy stay whole-or-nothing?** (R-7)
  - **(A, recommended)** Yes, it is out of scope. One-click places an order from exactly one line.
    "Add what resolves" can only mean "place nothing", which is the current refusal. The reorder of
    a past order already reports unavailable lines. So the part of the issue that names "one-click
    reorder" needs no change.
  - (B) Change one-click as well. This has no meaning for a single line, and it would need `carts`
    to allow `'report'` together with `workingBasket`, which that module refuses on purpose.
- **OQ-4: Who translates the reason for each line?** (R-5)
  - **(A, recommended)** The consumer, for now. The response carries machine tokens and an API
    error code. The storefront and the admin translate them with keys they already have. This is
    how all three existing batch reports on this seam work, and the `rejected[]` this endpoint
    already returns works the same way. Wiring backend translation for 200-body line reports is a
    follow-up issue that covers all four reports together.
  - (B) Add a backend-translated `message` to each report entry in this feature. That is the
    module-i18n "the backend can resolve the reader's language" case, but nothing in the tree can
    translate a module message into a 200 body yet.

## User Scenarios & Testing *(mandatory)*

### User Story 1: A buyer's pasted list goes into the basket even when some lines cannot (Priority: P1)

A buyer pastes 40 SKUs into quick order, checks the preview and chooses *Add to basket*. Two of
the products have stopped being sold in this channel or language since the list was saved. The 38
that can be added are added. The page says that 38 of 40 lines were added. It lists the two that
were not, each with the SKU the buyer typed, the quantity and the reason. Both lines stay on the
page, so the buyer can remove or replace them and build again.

**Why this priority**: This is the defect in the issue. One bad line costs the buyer the whole
paste, and the error does not always say which line it was.

**Independent Test**: Seed a channel with products D (available) and H (not available in the
request's channel). Build the basket with `[D × 1, H × 5]`. Expect `200`, D in the basket, and one
report entry `{ index: 1, reason: 'product_not_found' }`. On the storefront, expect H's SKU listed
under *Not added to the cart* and kept on the page.

**Acceptance Scenarios**:

1. **Given** a buyer's build to the basket with lines D × 1 and U × 5, where U's id names no
   product, **When** the build runs, **Then** D is added, the response is `200` with
   `addedCount: 1`, and `rejected` holds one entry for index 1 with reason `product_not_found`.
2. **Given** the same build where the second line is H × 5 and H exists but is not sold in the
   request's channel, **Then** the response is identical to scenario 1 apart from H's `productId`,
   which is echoed from the request. The reason, the shape and the absence of any product name or
   minimum are the same, and the response body does not contain H's name.
3. **Given** a product P that the channel sells in its default language but has switched off in
   the language the request asks for (`Accept-Language`), **When** the buyer builds P × 2 with D × 1,
   **Then** D is added and P is reported `product_not_found`, as an unknown id is.
4. **Given** a build whose lines include one below its product's minimum and one unknown product,
   **Then** both are in `rejected`, in request order. The first has `reason: 'below_minimum'` and
   its `kind`, `minimum` and `productName`, as today. The second has `reason: 'product_not_found'`
   and nothing else. Every other line is added.
5. **Given** a build where a line resolves but the basket refuses to write it (the product is sold
   on request only, has no price, the basket is at its 200-line cap, or the merged quantity would
   pass the line bound), **Then** that line is reported with `reason: 'refused'` and the refusal's
   API error `code`. The lines before and after it are added, and the response is `200`.
6. **Given** the storefront quick-order page after scenario 1, **Then** the buyer sees that 1 of 2
   lines was added and a link to the basket. Under *Not added to the cart*, the line shows U's SKU
   as the buyer typed it, the quantity 5 and the same wording an unknown SKU gets at import. The
   line is still on the page, and the line that was added is not.
7. **Given** the storefront after scenario 4, **Then** the below-minimum line stays a recognised
   line whose quantity the buyer can correct, as today. The unknown line is shown with the rows the
   import could not recognise, with reason *Product not found*.
8. **Given** the buyer corrects the kept lines and builds again, **Then** only the kept lines are
   sent. The lines added the first time are not sent twice.

---

### User Story 2: A build where nothing can be added (Priority: P1)

A buyer rebuilds an old list, and every product on it has left the channel.

**Why this priority**: This edge case decides the HTTP contract (OQ-1). It has to be settled
before the response shape is published.

**Independent Test**: Build `[H × 5, U × 1]`. Expect the answer that OQ-1 chooses.

**Acceptance Scenarios** (OQ-1 = A, owner 2026-12-02):

1. **Given** a build where every line is reported, **When** it runs, **Then** the response is
   `200` with `addedCount: 0`, a `cartId`, and one `rejected` entry per line. The basket holds
   exactly what it held before the build. If the buyer had no basket on this channel, an empty one
   exists afterwards, as it does after a quote request to cart conversion that drops every line.
2. **Given** the storefront after that build, **Then** the page says that no lines were added
   (`quickOrder.build.noneAdded`, the sentence that already exists). It offers no checkout link and
   keeps every line on the page.
3. **Given** a build where every line is below a minimum (today's behaviour), **Then** the answer
   is the same as in scenario 1. The two cases must not answer with different statuses.

---

### User Story 3: The operator's on-behalf build reports the same way (Priority: P2)

A sales representative builds a basket for a customer from the Admin UI
(`QuickOrderOnBehalfPage`). One line names a product that is not sold in the customer's channel.

**Why this priority**: The operator route calls the same service, so it changes whether or not
this story is written. It is written so the Admin UI shows the change instead of rendering nothing
for the new reasons.

**Independent Test**: An admin build on behalf of a customer, `[D × 1, H × 5]`. Expect `200` and
the same report as US1 #2. The Admin UI shows H's line under the existing *not added* alert,
reading *Product not found*.

**Acceptance Scenarios**:

1. **Given** an operator build to `cart`, **Then** the report is the same as a buyer build of the
   same lines on the same channel, apart from the operator-only flags feature 155 already defines.
2. **Given** the on-behalf page after that build, **Then** the alert lists every reported line, in
   request order. A `below_minimum` line keeps its sentence. A `product_not_found` line reads with
   the same label the import uses for an unknown SKU. A `refused` line reads with the label for its
   code, or a generic *Could not be added* when the code has no label.
3. **Given** an operator build to `quote_request`, **Then** nothing changes.

---

### User Story 4: A switched-off dependency still refuses the whole request (Priority: P2)

**Why this priority**: Principle XVII says that a module that is off behaves as if it were never
installed. A per-line report must not turn "carts is off" or "pricing is off" into 40 lines that
read *Could not be added*.

**Acceptance Scenarios**:

1. **Given** `quick_order` is off, **Then** both build routes answer as they do today: not
   registered, as in `backend/test/integration/quick_order/off-state.test.ts`.
2. **Given** `carts`, `catalog` or the pricing engine is off, **When** a basket build runs, **Then**
   the whole request answers `503 MODULE_DISABLED`, on the buyer's route and the operator's alike.
   No line is reported, and no line is added.

### Edge Cases

- **A request whose items list is empty, or longer than 200 items.** Refused as today, before
  anything is resolved: `422 VALIDATION_FAILED` and `422 VALIDATION_FAILED` `too_many_items`
  (feature 155 FR-038).
- **A buyer without `carts.create`.** Refused as today, `403 ORGANIZATION_PERMISSION_REQUIRED`,
  before any line is looked at (`specs/170-organization-roles/` FR-030).
- **The same product on two lines.** The basket merges them as today, and each line has its own
  outcome. If the second line's merge would pass the line bound, only the second line is reported
  (`refused`, `LINE_QUANTITY_EXCEEDED`).
- **A failure that is not an API refusal** (an unexpected exception in the write step). It
  propagates as a `500`, as it does today in `'report'` mode. The lines written before it stay
  written. This feature does not change it (see `research.md` R-8).
- **A client retries a build after a network failure.** The lines are added again, which is today's
  behaviour for a successful build. The storefront avoids it because the kept preview holds only
  the lines that were not taken. Idempotency keys for the build are out of scope.
- **A preview saved before this release** and still inside its one-hour TTL. It must still load:
  its kept lines carry the below-minimum verdict shape without a `reason` (`data-model.md` §2).
- **An existing client reads `rejected[]` and expects only `below_minimum` entries.** It would read
  `productName` as missing. This is the break that OQ-2 rules on and the upgrade note names.

## Requirements *(mandatory)*

### Functional Requirements

**Behaviour of a basket build** (`target: 'cart'`, buyer and operator routes):

- **FR-001**: A basket build MUST add every line that resolves and passes the basket's checks. It
  MUST NOT refuse the batch because another line could not be resolved or written.
- **FR-002**: Every line that is not added MUST appear once in the response's report, keyed by its
  zero-based position in the request's `items` (`index`). Entries MUST be in request order. A line
  that is added MUST NOT appear in the report.
- **FR-003**: A line whose product is unknown, not visible to the buyer's audience, not in the
  request channel's assortment, outside its publication window, or not available in the request's
  scope language MUST be reported with the single reason `product_not_found`. That entry MUST carry
  only the caller's own input (`index`, `productId`, `variantId`, `quantity`) and the reason. It
  MUST NOT carry a product name, a minimum, a SKU from the catalogue or anything else that differs
  between these causes (Constitution XII; feature 155 FR-035 and threat F1).
- **FR-004**: A line below its product's minimum MUST be reported as today (`below_minimum`, with
  `kind`, `minimum`, `productName`, and `packagingUnitName` when one applies). Its entry MUST also
  carry `index`.
- **FR-005**: A line that resolved but that the basket refused to write MUST be reported with
  reason `refused` and the refusal's API error `code` (for example `CART_PRODUCT_QUOTE_ONLY`,
  `CART_PRODUCT_UNPRICED`, `CART_LINE_CAP_EXCEEDED`, `LINE_QUANTITY_EXCEEDED`). Any refusal with
  HTTP status 404 MUST be reported as `product_not_found` instead (FR-003).
- **FR-006**: The response MUST carry `addedCount`, the number of request lines that were added.
- **FR-007**: A basket build in which no line is added MUST answer `200` with `addedCount: 0` and
  every line in the report (OQ-1 = A). It MUST
  answer the same way whatever the reasons are, including the case where every line is below a
  minimum.
- **FR-008**: A module that is off or unavailable (`carts`, `catalog`, pricing) MUST still refuse
  the whole request with `503 MODULE_DISABLED`. It MUST NOT be reported per line, and no line may be
  added (Principle XVII; module-composition item 7). The target's owning module (`carts` for a
  basket build, `quote_requests` for a quote request) is decided first, before the buyer's create
  permission: that permission belongs to the owning module and does not exist while it is off, so
  judging it first would answer a switched-off module as `403 ORGANIZATION_PERMISSION_REQUIRED`.
- **FR-009**: The checks that run before any line (permission, the 200-item limit, an empty list)
  MUST answer as they do today.
- **FR-010**: Only basket builds change. A build to `quote_request` MUST behave as today: one
  request, refused as a whole. One-click buy and the order API intake MUST stay whole-or-nothing
  (OQ-3).

**Contract** (Constitution II):

- **FR-011**: The response shape MUST be defined first in `packages/contracts/src/quick-order.ts`
  as a discriminated union on `reason`. Both routes and both frontends MUST use it.
- **FR-012**: The change MUST ship as an in-place break of `/api/v1`, with no compatibility window:
  0.x `minor` changesets marked **Breaking**, and an upgrade note on the 0.114.0 upgrading page in
  English and Polish, with the translation re-pinned (OQ-2 = A).

**Storefront** (`storefront/app/(account)/quick-order/`):

- **FR-013**: After a basket build with any report entry, the page MUST say how many of the sent
  lines were added and link to the basket when at least one was. It MUST list every line that was
  not added with the SKU as the buyer typed it, the quantity and a translated reason.
- **FR-014**: A `product_not_found` line MUST read exactly as an unknown SKU reads in the import
  preview, with the same key (`quickOrder.reason.product_not_found`). After the build it MUST be
  kept with the preview's unrecognised rows, not as a buildable line.
- **FR-015**: A `below_minimum` or `refused` line MUST be kept as a recognised line with its verdict,
  so the buyer can correct the quantity, remove the line or switch the target to a quote request,
  then build again.
- **FR-016**: Lines that were added MUST NOT be kept on the page after the build, so a rebuild never
  sends them twice.
- **FR-017**: The storefront MUST match report entries to preview lines by `index`, not by product
  and variant.
- **FR-018**: Every new user-facing string MUST ship in `en` and `pl`. A `refused` code MUST be read
  through the storefront's existing API error key table (`storefront/lib/commerce-errors.ts`), with
  a generic fallback for a code the table does not know. No sentence may travel in the URL; the URL
  carries counts only (module-i18n, *A URL-borne error carries a code, never a sentence*).
- **FR-019**: A preview saved by the previous release MUST still load and render.

**Admin** (`src/admin/`):

- **FR-020**: The on-behalf page MUST list every reported line with a translated label for each
  reason, in `en` and `pl` in the module bundle `i18n/{en,pl}.json`. The admin client's local
  response types MUST follow the contract.

**Documentation**:

- **FR-021**: The module page (`docs/quick_order.md`) and its Polish counterpart MUST describe the
  new build behaviour. The changesets MUST name the old and new response and status.

### Key Entities

- **Build report entry**: one request line that was not added. It holds the line's position, the
  caller's own product, variant and quantity, a reason, and data specific to that reason. It is not
  persisted.
- **Kept preview line**: the storefront's existing record of a line a build did not take. Its
  verdict widens from "below a minimum" to the three reasons above. It is held in the buyer's
  preview for its existing TTL and is not persisted elsewhere.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a basket build of N lines where K lines cannot be resolved, N − K lines are added
  and K entries are reported. Today 0 lines are added. This is measured by a contract test with
  N = 40 and K = 2.
- **SC-002**: The report entries for a hidden product and for an unknown id are byte-identical apart
  from the echoed `productId`. This is measured for channel, audience, language and archived
  unavailability.
- **SC-003**: No basket build answers an error after it has written a line. Today a write-step
  failure in `'throw'` mode does. This is measured by a contract test whose second line is
  quote-only.
- **SC-004**: A buyer can correct and rebuild the lines that were not added without retyping the
  lines that were. This is measured by a storefront test.
- **SC-005**: There is no new runtime dependency, table, migration, setting or permission.

## Assumptions

- The operator's on-behalf basket build follows the buyer's build (US3), because both call one
  service and feature 155 already judges an operator's basket like a buyer's (its US4 #1d).
- "The SKU as the buyer typed it" is satisfied by the client. The build request carries product
  ids, not SKUs. The storefront holds the typed SKU in the preview line that `index` points to.
  Echoing a client-supplied SKU through the API was considered and rejected (`research.md` R-4).
- The time a build takes is not a concern at the 200-item limit. The `'report'` mode does the
  same reads as `'throw'` mode, without stopping early.
- The quote-request target's whole-or-nothing behaviour is unchanged. A partial quote request is a
  separate product question and is not decided here.

## Out of scope

- `POST /api/v1/quick-order/one-click` (OQ-3) and the order API intake
  (`packages/modules/orders/src/backend/services/order-api-intake-service.ts`): an order is placed or
  refused as a whole.
- `POST /api/v1/orders/:id/reorder`, which already reports unavailable lines.
- The `quote_request` target of the build.
- Any change to `CartWritePort` or `carts`. This feature only switches a caller's mode.
- The import preview's own reasons, including the separate `product_archived` reason.
