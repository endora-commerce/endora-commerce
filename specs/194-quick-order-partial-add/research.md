# Research: Quick order adds the lines it can and reports the rest

Every decision below gives the decision, its rationale, and the alternatives rejected. Line numbers
are measured on `origin/master` `3225518d4`. A decision marked **owner** is one of the questions
OQ-1 to OQ-4 in `spec.md`. Its recommended answer is the one written here, and the owner chose it
for all four (2026-12-02).

## R-1: Switch the caller's mode, do not change the seam

**Decision.** `QuickOrderBuildService.buildCart` calls `CartWritePort.addItems` with
`onLineError: 'report'` instead of `'throw'`. `quick_order` maps every outcome itself. `carts`,
`CartWritePort` and `CartBatchLineOutcome` (`packages/contracts/src/carts.ts:1089-1106`) do not
change.

**Rationale.** The seam already has exactly the mode the issue asks for, and three callers use it
(spec *Context*). In `'report'` mode:

- step 1 turns every resolution failure into a `failed` outcome;
- step 3 turns every write failure into a `failed` outcome, so the "error after a partial write"
  of `'throw'` mode cannot happen (SC-003);
- `rethrowIfModuleDisabled` still turns a presence failure into a refusal of the whole request
  (`cart-service.ts:644`, `:722`), which satisfies FR-008 with no new code.

Principle I is met: `quick_order` changes only its own use of a published port.

**Alternatives rejected.**

- *Pre-filter the lines in `quick_order` with `CatalogProductAvailabilityPort.filterAvailable` and
  keep `'throw'`.* This repeats `#resolveLine`'s questions (audience, channel, scope language,
  packaging unit) in a second place. Feature 155 R8 merged those questions into one resolver so that
  no two paths could drift apart. It would also leave the write-step defect in place.
- *Add a `'skip'` mode to `carts`.* This is a new port option with one caller, and `'report'`
  already returns everything `'skip'` would.

## R-2: The reason vocabulary: three reasons, with the API code for one of them

**Decision.** Each report entry has `reason: 'below_minimum' | 'product_not_found' | 'refused'`.
The outcomes map as follows:

| `CartBatchLineOutcome` | Report entry |
| --- | --- |
| `added` | not reported; counted in `addedCount` |
| `below_minimum` | `reason: 'below_minimum'` with `kind`, `minimum`, `productName`, `packagingUnitName?` (unchanged fields) |
| `failed`, `error.status === 404` (`PRODUCT_NOT_FOUND`, `PACKAGING_UNIT_NOT_FOUND`, any other 404) | `reason: 'product_not_found'` with nothing else |
| `failed`, any other status | `reason: 'refused'`, `code: error.code` |

**Rationale.**

- `product_not_found` is the reason the import preview already gives an unknown SKU
  (`quickOrderRejectionReasonSchema`, `quick-order.ts:38-49`). The storefront key already exists
  (`quickOrder.reason.product_not_found`). So an unavailable line in the build reads exactly like a
  SKU nobody sells at import, which is what the issue asks for and what FR-003 holds. Mapping on
  the *status* rather than on a list of codes follows the shopping-list and quote-conversion
  precedents. It also keeps the collapse total: a future 404 from `carts` cannot become a new,
  distinguishable reason.
- `refused` + `code` instead of one reason per write failure:
  - The refusals in the write step (`CART_PRODUCT_QUOTE_ONLY`, `CART_PRODUCT_UNPRICED`,
    `CART_LINE_CAP_EXCEEDED`, `LINE_QUANTITY_EXCEEDED`, and the `CART_QUANTITY_INVALID` floor that
    the schema makes unreachable) are already API error codes.
  - Every client already holds a translation table for those codes (storefront
    `COMMERCE_API_ERROR_KEYS`, `storefront/lib/commerce-errors.ts:19-27`, `en` and `pl` in
    `storefront/lib/i18n/messages/commerce.ts`).
  - A parallel enum would be a second name for each code. It would need a mapping that drifts the
    moment `carts` adds a refusal. Today that new refusal reaches the client as a known `code`.
  - These lines resolved, so the product is one the buyer may see. Naming the refusal leaks
    nothing.
- No `details` are copied. A `failed` outcome may carry `details` (`LINE_QUANTITY_EXCEEDED` carries
  `quantity`, `maximum`). They are left out so that the entry's shape is closed and nothing in a
  future refusal's details can widen what a line discloses. The existing code sentences already
  state the bound.

**Alternatives rejected.**

- *Rethrow non-404 failures, as shopping lists do.* After a partial write, that is exactly the
  "error after write" defect (SC-003).
- *Collapse every non-404 failure into one token, as quote conversion's `no_price_in_customer_list`
  does.* This is wrong for quote-only and cap refusals, and the buyer cannot act on it. In
  particular, a quote-only line should send the buyer to *Build as quote request*.
- *Echo the whole `error` object (`status`, `code`, `message`, `details`).* `message` is untranslated
  English inside a 200 body, and `details` is open-ended (see above).

## R-3 (owner, OQ-1): A build where nothing is added answers 200

**Decision (recommended).** `200`, `addedCount: 0`, `cartId` and `checkoutUrl` present as for any
basket build, and every line in `rejected`.

**Rationale.**

1. **The endpoint already does this.** Today a basket build in which every line is below a minimum
   answers `200` with every line in `rejected[]` (`quick-order-build-service.ts:131-155`).
   Answering `422` for "every line unavailable" would make the status depend on *why* the lines
   were left out. A client would then have to read the same report from two places (the body and
   `error.details`).
2. **The seam's precedents agree.** Shopping list to cart answers `added: 0` and its `skipped`
   list. Quote request to cart answers a `cartId` with `appendedLineCount: 0` and still creates the
   basket (`cart-conversion-service.ts:298-302`). Basket restore records `restoredLineCount: 0`.
3. **HTTP semantics allow both answers.** The request is well-formed and authorised, and the server
   processed every line. `422` says "the content cannot be processed". Here each line was
   processed, and the outcome of each is the answer. `207 Multi-Status` is WebDAV's XML multistatus,
   and no endpoint in the tree uses it. Rejected.
4. **Clients.** The storefront already renders "no lines were added"
   (`quickOrder.build.noneAdded`, `storefront/lib/batchReport.ts:86`). The admin page renders
   `rejected[]` on a 200. With (A) one code path covers partial and empty, so no client needs a
   second one.
5. **A side effect, stated.** In `'report'` mode `carts` gets or creates the buyer's basket on the
   channel before it writes lines (`cart-service.ts:666-670`). A build that adds nothing therefore
   leaves an empty basket if none existed. Quote conversion has the same effect. The basket is
   empty, scoped to the buyer and channel, and is the one the next add would create anyway.

**Alternative (B), for the owner.** `422 QUICK_ORDER_NOTHING_ADDED` (a new code in `quick_order`'s
manifest `errorCodes`, with `en` and `pl` sentences), the report in `error.details.lines`, and the
basket untouched. It is safer for a client that ignores the body and follows `checkoutUrl`: today's
`404` already stops such a client, and under (B) it is still stopped when *nothing* was added. But
such a client is broken by the partial case either way (OQ-2). (B) also needs the below-minimum
case moved to `422` for consistency, which is a second behaviour break. If the owner chooses (B),
the changes are confined to `buildCart`, a new error code and the two frontends' error paths. The
shape in `contracts/quick-order-build-api.md` §3 is reused as `details.lines`.

## R-4: Key the report by `index`; do not echo a SKU

**Decision.** Each entry carries `index` (the zero-based position in the request's `items`) and
echoes the caller's own `productId`, `variantId` and `quantity`. The build request does not gain a
SKU field.

**Rationale.**

- The build request names lines by product id (`quickOrderBuildLineSchema`,
  `quick-order.ts:199-203`). The SKU the buyer typed lives in the storefront's preview line
  (`recognizedQuickOrderItemSchema.sku`), and `index` points straight at it. The storefront sends
  `preview.recognized` in order (`page.tsx:649-657`).
- `index` fixes a latent mismatch. Today `linesNotTaken` matches report entries to preview lines by
  `productId:variantId` (`page.tsx:703-714`). Two preview lines that resolve to the same product
  and variant from different SKUs (a variant SKU and its parent, for example) collapse into one key.
- Echoing the caller's own ids discloses nothing. The caller sent them.

**Alternatives rejected.**

- *Add an optional `sku` (or `clientRef`) to each build line and echo it back.* This puts an
  untrusted string, which the backend neither checks nor needs, into the request and the response.
  `index` already gives every client the join (Principle IV).
- *Echo the catalogue's SKU for a resolved line.* This is not possible for `product_not_found`
  without leaking, and so it would differ between reasons.

## R-5 (owner, OQ-4): Reasons are tokens; the consumer translates for now

**Decision (recommended).** Report entries carry machine tokens (`reason`, `kind`, `code`) and
typed values, and no sentence. The storefront translates with
`quickOrder.reason.product_not_found`, the existing below-minimum text (`batchReport.ts:37-57`) and
the commerce error-code keys. The admin translates with its module bundle.

**Rationale.** All four 200-body line reports on this seam ship tokens today. Those are this
endpoint's `rejected[]`, shopping list `skipped`, quote conversion `droppedLines` and order reorder
`unavailableItems`. No backend facility translates a module message into a 200 body: the platform
translates only the error envelope (`packages/platform/src/http/error-envelope.ts:454-520`).
Adding one for a single report would make it the odd one of four.

**The convention, stated honestly.** `specs/conventions/module-i18n.md` (*Where the translation
happens*) puts an HTTP response in the case where the backend can resolve the reader's language, so
"the backend translates, and ships the code too". It also says the cost of reaching that state is
"translation steps that were never wired rather than designs that were wrong". This report is in
the same position as the other three. The recommended follow-up is one issue that wires a module
message translator for 200-body reports and adds `message` beside every token in all four reports
at once. Adding `message` later is additive and does not break this contract.

**Alternative (B).** Add `message` to each entry now. This needs a translator that `quick_order`
can reach from a route (none exists for 200 bodies), plus `en` and `pl` bundle keys for every reason
and every code a `refused` entry can carry. It would be the only one of four reports to do so.

## R-6 (owner, OQ-2): An in-place break, versioned as a 0.x minor

**Decision (recommended).** Keep `POST /api/v1/quick-order/build` and
`POST /api/v1/admin/quick-order/build`. Widen `rejected[]` to the union in
`contracts/quick-order-build-api.md` and add `addedCount`. Ship `minor` changesets marked
**Breaking** for `@endora-commerce/contracts` and `@endora-commerce/mod-quick-order`. The release's
upgrade notes page gets the text in `contracts/release-intent.md`.

**Rationale.**

- Constitution II ("Breaking API changes MUST be versioned") is met in this repository by the
  package version. In the 0.x lockstep series a `minor` is the breaking level, and `major` is
  refused (D-225; `specs/conventions/release-intent.md`).
- The owner chose this shape for a larger break in OR-4 (`specs/170-organization-roles/research.md`
  R-8): no compatibility window, still `/api/v1`, a `minor` naming old and new, and an upgrade note.
  Features 163, 168 and 177 shipped their breaks the same way.
- The field keeps its name `rejected`. The alternative, a new field such as `notAdded` beside a
  frozen `rejected`, is worse for an old client. That client would see an empty `rejected`, conclude
  that every line was added, and say nothing about the lines it lost. With the field kept, it at
  least sees that a line was not added, even if it cannot name why.
- The HTTP status for a request with an unavailable line moves from `404` to `200`. That is the
  behaviour break the issue is labelled for.
- The request schema does not change, so no client has to send anything new.
- The OpenAPI baseline (`backend/test/fixtures/openapi-baseline.json:10430`) records this route with
  a bare `200 OK` and no response schema, so it does not move. The plan says so, so that nobody
  re-records it.

**Alternatives.**

- (B) *An opt-in request field*, `onUnavailable: 'report' | 'refuse'`, with `'refuse'` as the
  default. It is non-breaking now, but it ships a mode that the owner would then have to remove in
  a later release (a second break). It also keeps the write-step defect for clients that do not
  opt in. It is worth it only if the owner knows of a third-party storefront that depends on the
  `404`.
- (C) *`/api/v2/quick-order/build`*. No endpoint in the tree has a `v2`. The owner rejected path
  versioning in OR-4, and keeping v1 alive keeps `'throw'` mode alive.

## R-7 (owner, OQ-3): One-click stays whole-or-nothing; reorder is already partial

**Decision (recommended).** `OneClickService.place` is unchanged.

**Rationale.**

- One-click sends exactly one line (`quickOrderOneClickRequestSchema`, `quick-order.ts:343-348`) into
  a working basket and places an order from it. "Add what resolves and report the rest" can only
  mean "place nothing and report the line", and that is the current refusal.
- `carts` refuses `'report'` together with `workingBasket` on purpose
  (`cart-service.ts:624-628`): a reported failure would place an order from part of the request.
  This is the same principle the issue states for the order API intake.
- The "one-click reorder" in the issue reads most naturally as the order-history reorder
  (`POST /api/v1/orders/:id/reorder`, owned by `orders`). It already reports `unavailableItems`
  instead of refusing (`storefront/lib/api/orders.ts:279-283`;
  `packages/modules/orders/src/backend/services/order-reorder-service.ts:52`). It needs no change.

## R-8: Out-of-band failures and atomicity are unchanged

**Decision.** No new transaction around the batch. A non-`HttpError` thrown in the write step still
propagates as a `500`, with the lines before it written (`cart-service.ts:723-747`).

**Rationale.** The basket is a buyer-editable draft, not an order. Each line write is a single
flush with its own `line_added` audit row, so a partial basket is visible and correctable. Making
the batch transactional is a `carts` change with its own risks (the recompute cache, audit rows)
and is not what the issue asks for. The feature removes the only *expected* "error after write"
path (SC-003). The unexpected one stays as it is in every `'report'` caller today.

## R-9: Storefront: where each kept line goes

**Decision.** After a basket build, `linesNotTaken` (renamed `previewAfterBuild`) keeps the
preview's lines by report `index`:

- a `below_minimum` or `refused` line stays in `recognized`, with `notAdded` set to its verdict
  (`data-model.md` §2). The buyer can change its quantity, remove it, or build it as a quote request.
- a `product_not_found` line moves to `rejected`, as
  `{ line, raw: '<sku>,<quantity>', reason: 'product_not_found' }`. It then appears in the same
  table, with the same wording, as a SKU the import did not recognise (FR-014). It is not sent by
  the next build.

The report section at the top lists both kinds, in request order, and reuses
`quickOrderBuildRejectionText`, extended per reason. The URL keeps carrying `sent` and `rejected`
counts only.

**Rationale.** This puts each line where the buyer can act on it. A product the buyer cannot buy
here cannot be fixed by changing the quantity, and keeping it buildable would make every rebuild
report it again. Moving it to the unrecognised rows is also the strongest form of "the same reason
as an unknown SKU". After the build the line is indistinguishable from one the import refused.

**Alternatives rejected.**

- *Re-seed the paste field with the not-added lines as CSV.* Issue #1253 deliberately forgets the
  paste after a build. It would also lose the verdicts.
- *Keep every not-added line in `recognized`.* A `product_not_found` line would be rebuilt and
  reported forever.

## R-10: Cross-cutting concerns: what does not apply, and why

| Concern | Outcome |
| --- | --- |
| Admin permission manifest | No new code. `orders:write` already gates the operator route (`routes.admin.ts:99`). |
| Command palette | No new admin surface, so nothing to add (Principle XVI). |
| Settings | No new configuration. A switch between partial and whole-or-nothing was considered and rejected: it is a second behaviour to test and document, and neither the issue nor any customer asks for it (Principle IV). |
| Command Bus / audit (XIII) | No new sensitive write. Lines are written by `carts`' existing `#writeLine`, and each one records its `line_added` audit row as today (`cart-service.ts:985-1003`). `quick_order` writes nothing. |
| Tenancy (XI) | Unchanged. The basket is the buyer's own (`customerAccountId`, `organizationId`), resolved as today. |
| Channel scoping (XII) | Unchanged path, stronger guarantee. Availability is still judged only in `carts`' `#resolveLine` through `CatalogProductAvailabilityPort`. The report's collapse to one reason is FR-003. |
| Redis cache | `carts` invalidates the basket's recompute cache when it added at least one line (`cart-service.ts:744-746`). There is no new cache. |
| Activation (XVII) | `quick_order` off: routes are absent, as today. A dependency that is off: whole-request `503` (FR-008). The storefront already hides the page when the module is absent. |
| Migrations | None. |
| Dependencies | None. |
