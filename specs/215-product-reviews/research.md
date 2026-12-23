# Research: Product reviews (`specs/215-product-reviews/`)

Every decision is written as **decision → rationale → alternatives rejected**. File paths are the
tree at `origin/master` d7693f88d0 (2026-12-17). Revision 2 (same day) folds in the rulings of
`spec.md` § *Rulings dated 2026-12-17* and the Omnibus requirement; the questions it raised are
OQ-7 and OQ-8, ruled in revision 3 on the owner's behalf (owner informed, no override). A decision
that rests on a ruling names it. New in revision 2: R-5a, R-27, R-28, R-29; rewritten: R-5, R-14,
R-15. Revision 3: the rule/statement single source (R-27), the fail-safe consent call (R-29, #2681),
the redaction audit entry's contents (R-15). Revision 4 answers the PR #2677 review: rulings S2 (paid
or deferred orders only) and S4 — since superseded by the **owner's S4 ruling**: consent lives in a
core communication-consent register in `customer_accounts` (R-31; R-29a withdrawn) — and fixes B1, S1, S3, S5–S16 and
N1–N11; new R-30 (retention, review nits); the review item each change answers is named inline as
*(review Xn)*. Amendment of 2026-12-17 (owner ruling WL-1, after merge): new R-32, the landing page for
an unusable withdrawal link (D3 revised and D3a added after the PR #2714 review).

---

## R-1 — A new module `product_reviews`, not an extension of `catalog`

**Decision.** A new module package `packages/modules/product_reviews/` (`@endora-commerce/mod-product-reviews`,
id `product_reviews`, plural snake_case per Principle VI), owning every table in data-model.md.

**Rationale.** Reviews are a domain of their own — user-generated content with its own moderation,
privacy, abuse and messaging lifecycle — that a B2B-only deployment wants entirely absent (Principle
XVII). `catalog` is non-deactivatable (`packages/modules/catalog/src/manifest.ts`, "Products, variants
and categories are what a commerce platform is for"), so anything placed inside it could never be
switched off. Ownership follows the domain, not code size (Principle I). The closest precedent for a
new storefront-facing module with customer-attributed rows, anonymous rows, a public read, erasure and
a maintenance clock is `forms` (`specs/170-forms-module/`, `packages/modules/forms/`); its structure is
reused throughout.

**Rejected.** (a) Columns or a side table on `products` (`catalog`'s extensible host, Principle I's
side-table clause) — a review is a 1:N child, not a 1:1 extension, and a side table is keyed by the
host's primary key. (b) A generic "comments" module under `cms` — content comments and product reviews
share almost nothing (rating, verified purchase, structured data, product availability, import).
(c) Custom fields (Principle XIV) — "add a field" is not the requirement.

## R-2 — Edges to other modules

**Decision.** `dependencies` (all non-deactivatable, so no operator switch becomes dead — composition
item 4a): `auth`, `catalog`, `customer_accounts`, `orders`, `organizations`, `sales_channels`,
`settings`, `transactional_emails` (`languages` joins only if `check:port-dependencies` finds a
resolution of its port — it is non-deactivatable either way). `nonBindingDependencies`:

| Owner | Name | Kind | Why |
| --- | --- | --- | --- |
| `admin_notifications` | `adminNotificationRecordPort` | `degrades-without` | Pending-review bell (FR-025). Presence is asked before resolving; absent → the review is stored, nobody is belled. `whenAbsent`: "operators are not notified of new reviews awaiting moderation". |
| `product_visibility_rules` | `adminProductVisibilityPort` | `degrades-without` | Narrows the admin review list, detail, summaries and record tabs to the products a restricted administrator may see (spec 202, `packages/contracts/src/product-visibility.ts`): `productPredicate(scope, { productId: '"pr"."product_id"' })` on the list query, `filterVisible` on details. Presence asked first; absent → unrestricted, as the port's own JSDoc prescribes. *(review S8)* |
| `returns` | `returnRefundReadPort` | `degrades-without` | Returned quantities for verified purchase (FR-012 (e), R-5). Presence is asked before resolving; absent → an order counts as if nothing was returned and the review is marked for re-check (R-5a). `whenAbsent`: "a verified-purchase badge does not take returns into account until the returns module is present again". The `invoices` precedent (`packages/modules/invoices/src/manifest.ts`, `createReturnRefundsLookup` in `src/backend/services/cross-module-context.ts`). `returns` depends on `orders` but not on this module, so the edge closes no cycle. |

Events subscribed by name and read defensively (the `related_payers` shape — `orderIdOf(payload)`,
`packages/modules/related_payers/src/backend/index.ts` around line 472), for re-verification
(R-5a): `order.cancelled.v1` and the new `order.payment_status_changed.v1` (`orders`),
`payment.received.v1`, `payment.failed.v1` and `payment.refunded.v1` (`payments`, the settlement
path), and `return.refund.settled.v1` (`returns`); and `settings.value_changed` (`settings`, the
`blog` precedent, `packages/modules/blog/src/backend/index.ts` around line 275) for storefront
revalidation (R-19). An event subscription is not a port edge and declares no dependency; an absent
publisher simply emits nothing, and the daily re-check covers the gap. The statement setting's write
validator is contributed to `settings`' `settingWriteValidatorRegistry` from a contribution-only boot
hook (the `blog` shape).

`transactional_emails` is a plain dependency, so the boot-time push of the
`product_reviews.review_request` template defaults into `emailDefaultsPort`
(`EmailDefaultsRegistryPort`, `packages/contracts/src/transactional-emails.ts`) needs no separate
entry — the `carts` shape (`packages/modules/carts/src/manifest.ts`, issue #651).

Ports read (`lazyPort`, contract types only — composition item 3): `catalogProductReadPort`
(`findById`, `findBySkus`, `findVariantsBySkus`), `catalogProductAvailabilityPort`
(`filterAvailable`, `effectiveTexts` — `packages/contracts/src/product-scopes.ts`),
`customerAccountReadPort` (display-name default, preferred language, anonymised flag),
`communicationConsentPort` and the `communicationConsentPurposeRegistry` contribution (R-31; PR E),
`orderReadPort` (verified purchase — R-5; the order and its lines for review requests),
`templateEmailPort` (requests), `adminNotificationRecordPort`, `salesChannelResolutionPort` (channel
codes on import; a kernel registration). Ports published: `productReviewImportPort` (R-13).

`import_export` gains a `nonBindingDependencies` entry naming `product_reviews` /
`productReviewImportPort` as `degrades-without` — the D-74 shape every entity of that module uses
(`packages/modules/import_export/src/manifest.ts`), so `product_reviews` does **not** depend on
`import_export` and switching either off is honest.

**Rejected.** (a) Subscribing to `order.created.v1` and keeping a local purchase ledger for verified
purchase — a copy of `orders`' data needing a backfill for every historical order, drifting on
cancellations (R-5). (b) Putting `import_export` in our `dependencies` — that makes the import centre's
switch govern reviews, inverting ownership. (c) A `newsletter` edge for request consent — R-28.
(d) `returns` in `dependencies` — it is deactivatable, so binding it would make `returns.enabled`
refuse its flip for as long as reviews are on, for a degrade this module can state.

## R-3 — Tenancy classification (Principle XI)

**Decision.**

| Entity | Classification | Note |
| --- | --- | --- |
| `ProductReview` | `@CustomerScoped()` **with** an `organizationId` property | The `FormEntry` precedent (`packages/modules/forms/src/backend/entities/form-entry.entity.ts`): `customer_account_id` and `organization_id` are null together or set together (CHECK), stamped by the server from the session's customer and the organisation `customerAccountReadPort` resolves — never from the body. |
| `ProductReviewReport` | `@CustomerScoped()` with `organizationId` | Attribution always set (a report needs a signed-in shopper). |
| `ProductReviewRequest` | `@CustomerScoped()` with `organizationId` | Always attributed (the order's placing customer). |
| *(consents)* | — | Not this module's since the owner's S4 ruling: `customer_communication_consents` in `customer_accounts`, `@CustomerScoped()`, no organisation column (R-31). |
| `ProductReviewRatingSummary` | `@GlobalEntity()` | Derived counts per product × channel × language; no personal data, no tenant anchor. |

Reads by path:

- **Author** (`/api/v1/me/product-reviews*`): the customer filter restricts to the account; nothing
  else to write.
- **Operators**: an unrestricted admin reads all; a scoped admin reads reviews of their organisations
  only, never an authorless (imported / anonymised) review, because `organization_id IN (…)` cannot
  match NULL — the same, intended, behaviour as form entries. Out-of-reach answers 404,
  indistinguishable from missing.
- **Public storefront read** (approved reviews of one product): runs under
  `withSystemScope('product_reviews: public read of approved reviews')` with an explicit predicate
  (`status = 'approved'`, channel ∈ pool, product id, language rule) and a projection that has no
  account or organisation id (FR-034). The public read is of *published content*, the deliberate
  cross-tenant read the escape hatch exists for; it is named, greppable and audited by construction.
- **Workers** (erasure, maintenance, request sweep): `enterSystemScope(reason, …)` (D-285).

An authorless review is **not a "no-organisation scoping path"**: there is no customer whose tenant
resolves to null; imported and anonymised reviews have no author at all and are written only by system
Commands (import, erasure).

**Rejected.** (a) `@OrgScoped` with a non-null organisation — imported and anonymised reviews have no
organisation, and inventing a "system organisation" is the null-tenant workaround XI forbids. (b)
`@GlobalEntity` for reviews — the pending, rejected and own-review views and the operator list must be
tenant-guarded; a global classification makes isolation depend on per-query discipline again.

## R-4 — Who may write a review (OQ-1)

**Decision.** Signed-in customers only (FR-010); per-channel `submission_policy` `signed_in` (default)
or `verified_buyers`. A customer whose organisation is not active, or whose account is blocked, cannot
hold a session and so cannot write. Imported reviews keep their source author name without an
account.

**Rationale.** Every author then has an organisation (Principle XI), verified purchase is reliable,
spam is bounded per account (FR-016), and the erasure path is the existing account anonymisation
(R-15). **Ruled 2026-12-17 (OQ-1): as recommended**, with imported reviews allowed to be anonymous
(an empty `author_name`).

**Rejected.** Guest reviews with e-mail verification in v1 — doubles the submission, erasure and abuse
surface for a capability no owner has asked for beyond Magento parity; the data model does not block
adding it later (nullable attribution already exists for imports).

## R-5 — Verified purchase (OQ-4 and OQ-7, ruled)

**Ruling.** An order the author may read, not cancelled, not refunded in full and not one whose lines
for the product were returned in full (OQ-4); a complaint settled with money while the goods are
kept does not count as refunded (OQ-7); and the order must be paid or placed with a deferred payment
method — `awaiting_payment` and `failed` do not count (S2). Spec FR-012.

**Decision.** Two published reads, each answering only its owner's facts, composed in
`product_reviews`:

1. **`orders` — a new read on `OrderReadPort`** (`packages/contracts/src/orders.ts`), owned and
   implemented by `orders`:

   ```ts
   /**
    * The orders this customer may read (the `findByIdForCustomer` rule) that were placed no later
    * than `placedAtOrBefore`, hold a line of `productId` (the product or any of its variants), are
    * not cancelled (this module's own definition) and whose `paymentStatus` is `paid` or
    * `deferred` (so neither `awaiting_payment`, `failed` nor `refunded`). Newest first, at most
    * `limit` (1–20). Each with its lines of that product: order item id and quantity.
    */
   listPurchasesOfProductForCustomer(
     customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
     productId: string,
     options: { placedAtOrBefore: Date; limit: number },
   ): Promise<Array<{ orderId: string; placedAt: Date; lines: Array<{ orderItemId: string; quantity: number }> }>>;
   ```

   Cancellation, the payment status and line quantities are all `orders`' data, so it answers them
   itself; it is told nothing about returns. **The deferred classification (ruling S2)**: payment
   methods carry a `kind` (`bank_transfer | pickup | credit_limit | gateway`, `OrderPaymentMethodSnapshot`
   in `packages/contracts/src/orders.ts`), and `orders` turns the deferred one into the order's own
   payment status `deferred` at placement (`order-service.ts` around line 3136: credit-limit orders —
   trade credit, invoice terms). `PAYMENT_STATUS_TRANSITIONS` (`orders.ts` around line 655) makes
   `awaiting_payment` and `deferred` initial, `refunded` terminal and reachable only from `paid`. So
   "paid or deferred" is one predicate on `orders`' own column, and the classification stays
   `payment_methods`' / `orders`': `product_reviews` reads neither module's internals and spells no
   method kind. If a later change classifies more methods as deferred, `orders` assigns `deferred`
   and this read follows with no change here.

2. **`returns` — the existing `ReturnRefundReadPort.listReturnedQuantities(orderId)`**
   (`packages/contracts/src/returns.ts` around line 1253; issue #435): per order line, the units that
   came back through settled `return`-kind cases resolved with a refund or a credit. `product_reviews`
   reads it for each candidate order, newest first, and takes the first order whose kept units
   (`Σ quantity − Σ returned` over that product's lines) are greater than zero. That order is the
   verifying order, stored on the review (`verified_order_id`).

Read through `lazyPort<ReturnRefundReadPort>(ctx, 'returnRefundReadPort')` after asking
`effectiveState.isPresent('returns')` (a `degrades-without` edge, R-2). With `returns` absent, the
returned quantities are taken as none — the `invoices` degrade — and the review is stored with
`verified_returns_checked = false`, so the daily maintenance run re-checks it once `returns` is
present (R-5a).

A complaint settled with money, in part or in full, does **not** remove the badge — ruling OQ-7 (made
on the owner's behalf; owner informed, no override; confirmed 2026-12-22): that customer bought and
used the product, and taking the marker from exactly those reviews would mislead other buyers. The terms that remove and keep the badge are
one constant, `PRODUCT_REVIEW_VERIFICATION_RULE`, shared with the default statement (R-27).

A whole-order refund through `payments` sets the order's payment status to `refunded`; a partial
refund made in `payments` without a return case cannot be attributed to lines and does not remove the
badge (the order still delivered goods the buyer kept).

**A complaint must not depend on the payment method** *(measured 2026-12-22,
`backend/test/integration/product_reviews/refund-parity.test.ts`)*. A complaint refunded in full
leaves the order `paid` when the money went back by bank transfer, and `refunded` when a gateway
reports the whole payment refunded; the badge followed that difference. So the read asks for refunded
orders too (`includeRefunded`, each marked), and one counts only for a line with complaint money
(`listPriceReductions`) of which a unit was not returned. Refunded with no complaint, or with
`returns` absent, it does not count.

The limit of 20 candidates bounds the work per evaluation (two reads per candidate at most); a B2B
customer with more than 20 fully returned orders of one product, and an older qualifying one, is
reported unverified — accepted.

`verified` is computed at submit and at author edit (cut-off = that write's time), stored, never taken
from the body. The same evaluation answers the `verified_buyers` refusal (FR-013). *(review S13)* The
eligibility read computes `wouldBeVerified` only on a `verified_buyers` channel, where the form
depends on it; on a `signed_in` channel it answers `null` and the page renders with no orders or
returns call — the badge is reported after submission. The cost under `verified_buyers` (one orders
query, at most 20 returns reads) is budgeted in SC-005.

**Rationale.** Each module answers for its own data through a published port, and no module reads
another's tables (Principle I). Asking `orders` to subtract returns itself was considered and
rejected (below): it would give `orders` an edge to a module that already depends on it, for one
consumer's rule. The consumer-side composition of `returnRefundReadPort` has a precedent
(`invoices`' `createReturnRefundsLookup`), including the degrade.

**Rejected.** (a) `orders` composing returns inside its new read — `returns` depends on `orders`
(`packages/modules/returns/src/manifest.ts` `dependencies`), so the reverse edge would have to be a
`nonBindingDependencies` cycle carried by `orders` for a rule that belongs to reviews; (b) a local
purchase ledger built from events — a copy of `orders`' and `returns`' data needing a backfill and
drifting (R-2); (c) `orderListPort.list` with filters — paginated, admin-shaped, and blind to line
quantities; (d) "delivered" as the bar — operator-configured status graphs have no reliable
"delivered" code; (e) treating any refund as disqualifying — a partial goodwill refund would strip the
badge from a buyer who kept and used the goods.

## R-5a — Verification is stored at writing and re-evaluated on events (Omnibus item b)

**Decision.** Evaluate at writing and store — `verified`, `verification_basis` (`order` | `source` |
null), `verified_order_id`, `verified_checked_at`, `verified_returns_checked` — and **re-evaluate** a
stored `order` verification when something happens to the verifying order:

- **revoke direction** — subscribers on `order.cancelled.v1`, `order.payment_status_changed.v1`,
  `payment.failed.v1`, `payment.refunded.v1` and `return.refund.settled.v1` look up the reviews whose
  `verified_order_id` is the event's order (an index on `verified_order_id`) and re-run R-5 with the
  review's own cut-off (the author's last write), inside one system Command `product_review.reverify`
  per review. An unpaid order that *expires* is cancelled by `orders` — there is no `expired` payment
  status — so it arrives as `order.cancelled.v1`;
- **`return.refund.settled.v1` runs both directions.** A gateway's webhook can report the refund before
  the settlement commits: the revoke then sees a refunded order without a complaint and removes the
  badge, and only the settlement's own event can give it back. It restores the badge **only for the
  stored order that had earned it** and never looks for another (*coordinator ruling of 2026-12-22*),
  so `verified_order_id` stays on a storefront review whose badge was removed: unshown, unlogged,
  overwritten by an author's edit and cleared by erasure, which wins. A payment grants as below; when a
  badge would drop, step 2 below may move it to another qualifying order;
- **grant direction (ruling S2)** — on `order.payment_status_changed.v1` and `payment.received.v1`,
  the subscriber reads the order (`orderReadPort.findById`, `listItems`) and re-runs R-5 for the
  **unverified storefront** reviews of that order's organisation (stored `organization_id`) whose
  product is one of the order's products and whose `authored_at` is not before the order was placed —
  a bounded, indexed set (`product_reviews_public_idx` plus the organisation). The stored
  organisation only *selects candidates*; R-5 is asked for the author's current organisation (below), and
  a candidate the selection misses — an author who moved — is reached by the daily run. R-5 itself decides:
  if the order is now `paid` or `deferred`, the badge is granted;
- **`order.payment_status_changed.v1` is new and additive** *(review S3)*: an operator's or a
  settlement's payment-status move announced nothing in `orders` — `OrderService.transitionPaymentStatus`
  (operator, the `order.payment_status_transition` Command) emits nothing, and the settlement write
  (`OrderPaymentStatusApplyService`, on the caller's transaction) is announced only by `payments`'
  events after its commit. `orders` emits `{ orderId, organizationId, salesChannelId, from, to, actor }`
  after the operator Command commits, declared in `packages/contracts/src/orders.ts`; the settlement
  path keeps being announced by `payments`' `payment.received.v1` / `payment.failed.v1` /
  `payment.refunded.v1`, to which this module subscribes too. Every trigger only *asks*: R-5 re-reads
  the order, so a trigger that turns out not to change anything writes nothing. Changeset
  `mod-orders` minor. The verification can move to another qualifying order or be
  removed; the moderation status is never touched. A change recomputes the product's rating summary
  (`verified_count`) and emits `product_review.verification_changed.v1`, which revalidates the
  storefront like the other events;
- `return.refund.settled.v1` carries no order id today
  (`packages/modules/returns/src/backend/services/return-settlement-service.ts`, `emitSettled`).
  **One additive change to `returns`**: the payload gains `orderId` (nullable — a case without a
  platform order, `specs/180-off-platform-complaints/`), and the event's payload type is published in
  `packages/contracts/src/returns.ts` as `ReturnRefundSettledEventV1` so a subscriber reads a declared
  shape. Additive to an in-process event; changesets `contracts` and `mod-returns` minor;
- the daily `product-reviews-maintenance` run re-checks, in bounded batches (≤ 5 000 a run, oldest
  check first), the `order`-verified reviews whose `verified_returns_checked` is false while `returns`
  is present, or whose `verified_checked_at` is older than 30 days, **and** the unverified storefront
  reviews authored in the last 90 days (the orders stuck in `awaiting_payment` that were paid, or
  cancelled, while an event was missed — ruling S2) — the net under missed events (module off at the
  time, a publisher off, a lost in-process event). SC-011 states these windows as the bound for a
  missed event; the event path is the bound otherwise.
- **How re-verification asks** — *coordinator ruling of 2026-12-22 (option D), superseding review S14
  (the stored attribution) and the "current customer context" ruling of the same day.* A module has
  no sanctioned way to run under a customer's `TenantContext` outside that customer's request
  (`runWithTenantContext` is withheld from modules, D-285), and exporting it was refused. So the
  subscribers only enqueue a job on the module's maintenance queue with the order's id, and the worker
  decides under **one** named system scope:
  1. the author's account, `customerAccountReadPort.findById`. Missing, deleted, blocked, anonymised,
     or without an organisation → the purchase is not confirmed;
  2. R-5 for the organisation of **that account row**, never of the review. Under a system scope
     `orders` pins the read to the organisation it is given, so it never answers wider than the
     customer's own request. The stored order is asked about by itself first, so newer orders that
     do not count cannot push it out of the list. Only this step grants or moves a badge;
  3. nothing found, and the stored `verified_order_id` belongs to **another** organisation: that one
     order is read (`orderReadPort.findById`, `listItems`) with the terms of R-5. It may keep the
     badge, drop it, or give it back to a review that had earned it with this very order; it never
     grants a badge that rests on nothing stored and never picks another order.

  The badge says *this person bought the product and has not returned it*, not *this person may open
  the order today*. Accepted consequences: a badge resting on another organisation's order stays after
  a roll-up or `orders.view_organization` is withdrawn, while the order is good; when that order stops
  qualifying, another order of the same organisation is not looked for until the author edits the
  review. A badge resting on an order of the author's own organisation follows access as before.

  **The write.** One review per Command and transaction, locks in the order of the author's own writes:
  the author, the review row (`for update`), the summary. Under the lock the review's version and
  stored order must equal those the decision was based on; otherwise the decision is discarded and
  the next run asks again. A changed badge moves the review's version. **Nothing about the order
  leaves the module**: no order, organisation or reason in an event, a log or a storefront answer;
  the worker logs counts and error codes, never an error's message. When `orders` or `returns` is
  present but fails, nothing is written and the skip is counted. While `returns` is absent nothing is
  granted, and a badge is removed only when the order alone decides it (cancelled, not paid).

Imported verifications (`source`) are an attestation of the previous shop and are never re-evaluated.
An anonymised review's `verified_order_id` is cleared (R-15) and its marker frozen.

**Rationale.** The badge is a statement to consumers ("this reviewer bought it here"); the ruling makes
a full return or refund falsify it, so a stored flag that is never revisited would become a
misleading statement the moment a return settles — exactly what the Directive forbids. Re-evaluating
on every read is the other way to stay true, but it costs two cross-module reads per review per page
render and makes the summary's `verified_count` and the list disagree. Storing plus targeted
re-evaluation keeps reads as cheap as before, keeps counts and list consistent (both are recomputed in
the same Command), and bounds staleness to the event latency, with the daily run as the floor
(SC-011). Only the verifying order's events can revoke, and only an order placed before the author's
last write can grant: verification looks only at those orders, so a later order can never add a
badge; the grant direction exists because such an order can become *paid* after the review (S2).

**Rejected.** (a) Write-time only, never revisited — simple, but the ruling's returns condition would
hold only for returns settled before the review, leaving badges standing on fully returned purchases;
(b) re-evaluation at read time — the per-render cross-module cost above, and summary drift; (c) a
nightly full re-check of every verified review instead of events — two port calls per review per
night at catalogue scale, and up to a day of wrong badges for every return; (d) re-running moderation
when the badge is lost under `auto_approve_verified` — un-publishing a review because the buyer
returned the product would suppress precisely the reviews that explain returns.

## R-6 — Moderation workflow

**Decision.** States `pending → approved | rejected`, and `approved ↔ rejected` by operator decision;
an author edit of an `approved` or `rejected` review re-enters moderation (`pending` under `manual`;
re-evaluated under automatic modes). Per-channel `moderation_mode`: `manual` (default),
`auto_approve_verified`, `auto_approve_all`. Under an automatic mode a review is **held `pending`** when
its title, text or display name matches a blocked term (platform-wide `string_list`, case- and
diacritic-insensitive whole-word match) or contains a URL (`https?://`, `www.`). Nothing is ever
rejected automatically. Rejection carries a reason code (closed set, FR-021) and an optional internal
note (operator-only). One reply per review, stored on the review row (`reply_body`,
`reply_admin_user_id`, `replied_at`, `reply_updated_at`).

**Rationale.** Three states are what Magento, Shopware and every review platform model; holding rather
than rejecting on a blocked term avoids silently suppressing a legitimate negative review — EU
consumer law (the Omnibus directive's review rules) treats suppressing negative reviews as misleading,
which is also why there is no rating-based auto-approval (FR-005). A reply as columns keeps one row per
review (1:1, YAGNI).

**Making "never because of the rating" testable (Omnibus item d).** The rule is enforced by shape,
so each part has a test that fails if it is broken:

- `decideInitialStatus(input)` takes `{ mode, verified, held }` — its type has no rating, and a
  property test runs every mode × verified × held combination with ratings 1–5 and asserts one answer
  per combination (FR-094, SC-010);
- the reject and bulk-reject schemas require `reason` from the closed set, and `other` requires
  `internalNote` (`PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`); a schema test asserts no reason code and
  no request field names a rating;
- bulk actions take explicit `ids` (1–200) only; there is no filter-addressed action, so "reject all
  one-star reviews" cannot be expressed in one request (the rating filter stays for reading);
- a manifest test lists the module's settings exactly, so a rating-threshold setting cannot appear
  without failing it;
- the documentation warns operators (FR-095).

*(review S7)* Shape alone still allows "filter rating = 1, select the page, bulk reject" in two
clicks, so the admin closes that path too: the *Pending* queue offers **no rating filter and no
rating sort** (pending reviews are worked oldest first); on the other tabs a rating filter may be
used for reading, but **no bulk decision is offered while a rating filter or a rating sort is active** —
approving a page of five-star reviews decides by rating as much as rejecting one-star reviews does. The admin
summaries show the **rating distribution of rejected reviews** beside the approved one (FR-028), the
queue shows the **age of its oldest pending review**, and the pending notification carries it too.
Each rejection's audit entry records its reason code, so a pattern of rejecting low ratings with
pretextual reasons is visible; detecting it automatically is not attempted (an operator's judgement
on a reason cannot be machine-checked).

*(review S12)* A pending-review notification is sent at most once per review per day
(`pending_notified_at` on the review), so an author's edit loop cannot flood the bell.

**Rejected.** A `hidden` / `spam` fourth state (reject with reason `spam` covers it); automatic
rejection on profanity; a third-party spam service (new dependency, personal data to a processor —
Principle IV); a reply table (only 1:1 is required).

## R-7 — Sales-channel scoping and review pools (Principle XII)

**Decision.** A review stores the **resolved request channel** it was written on
(`getResolvedChannel(request)`, `@endora-commerce/platform/kernel`). A per-channel setting
`product_reviews.channel_pool` (`own` | `shared`, default `own`) decides which channels a read shows:
`own` → `{requestChannel}`; `shared` → every channel whose value is `shared`. The pool is resolved per
read from settings (`settingsReadPort.get(code, channelId, schema)`, cached by the settings layer) and
always contains the request channel, never "all channels". A null channel never reaches a query —
the routes resolve the channel or answer the platform's channel error, as every storefront route does.
`product_reviews.channel_enabled` (per channel, default `true`) lets a channel offer no reviews at all:
its reads answer an empty summary and its writes `PRODUCT_REVIEWS_NOT_OFFERED` (404-shaped).

Product availability is asked of `catalogProductAvailabilityPort.filterAvailable([id], { channelId,
languageCode, audience })` with the request audience (`productAudienceOf(request)`), exactly as
`comparisons` does (`comparison-service.ts` around line 463): unavailable and unknown answer one
not-found.

**Rationale.** Membership bridges (`sales_channel_*`) are for operator-curated per-record channel
membership; a review's channel is a fact of its creation, not a curated membership, so a plain
`sales_channel_id` column is right, the way `form_entries.sales_channel_id` is "held by value — no
cross-module key". The pool enum answers the issue's "shown where the operator decides" with one
switch per channel that covers the real cases (B2C storefronts sharing; a B2B channel isolated) and
is fail-closed by default.

**Rejected.** (a) A per-review publication-channel bridge — per-review curation nobody will do for
thousands of reviews; (b) a per-channel `string_list` of source channels — an asymmetric matrix that is
easy to misconfigure and has no reference-source picker for channels today; (c) one global pool —
violates XII's "confined to the resolved channel" for a B2B channel that must not show B2C content.

## R-8 — Language

**Decision.** A review's `language` is the storefront request's content language resolved against
the channel (`requestScopeLanguage(channel, acceptLanguage)`, `@endora-commerce/contracts`), stored as
the channel's spelling of the tag. Per-channel `product_reviews.language_display`: `all` (default;
page language first, then the rest newest-first, each labelled) or `page_language` (primary-language
match only). Summaries are stored per language and summed at read time for `all` (R-10). No machine
translation.

**Rationale.** FR-033: the count stated must match what the page can list; storing per language makes
both modes exact without a second table.

**Rejected.** Translating reviews with `prompt_actions` / `llm-client` — changes the author's words,
needs disclosure, and is out of scope.

## R-9 — Variant versus parent

**Decision.** A review belongs to the **product** the product page shows (`products.id`); variants
(`product_variants`, `packages/modules/catalog/src/backend/entities/product-variant.entity.ts`) are
never review subjects. The import resolves a variant SKU to its product. Verified purchase matches
order lines of the product **or any of its variants** (order lines carry `productId` and `variantId`,
`OrderItemRecord`). No variant id is stored in v1.

**Rationale.** The PDP and the catalogue's `Product` JSON-LD are per product; Google aggregates
ratings at the product (group) level. Storing a variant id has no consumer in v1 (YAGNI).

## R-10 — Rating aggregation

**Decision.** Table `product_review_rating_summaries` (`@GlobalEntity`), primary key
`(product_id, sales_channel_id, language)`, columns `review_count`, `text_review_count` (approved
reviews with a title or body — Google's `reviewCount`), `rating_sum`, `count_1` … `count_5`,
`verified_count`, `unverified_storefront_count` (approved storefront reviews without a basis — read
by the statement rule, R-27), `updated_at` *(review N3, B1)*. **Every Command that changes an approved review's
membership or rating recomputes the affected keys inside its own transaction**: it takes
`pg_advisory_xact_lock(hashtext('product_reviews:summary:' || product_id))`, re-aggregates the
approved reviews of that product grouped by channel and language (`count`, `sum`, `filter`), and
upserts the rows (deleting rows that dropped to zero). The read for a channel sums the rows of the
channel pool (and the page language under `page_language`): `average = sum / count`. The daily
`product-reviews-maintenance` run recomputes every product whose summary rows disagree with a fresh
aggregate (bounded batches) — the drift repair. The import recomputes each touched product once at the
end of a batch, taking the per-product locks **in ascending `product_id` order** (and the import
Command recomputes its products in that order), so two batches touching overlapping products cannot
deadlock *(review N2)*.

**Rationale.** A per-product recompute is O(reviews of one product) — hundreds — and exact, so there
is no incremental-arithmetic drift to reason about; the lock serialises two moderators on one product;
the listing read for 48 tiles is one indexed query over ≤ 48 × channels × languages rows. Committing
the summary with the write keeps the list, the count and the JSON-LD consistent (FR-033).

**Rejected.** (a) Aggregating on every read — fine on one PDP, but listing tiles multiply it and the
storefront cache cannot hide a cold listing; (b) a materialised view — refreshes whole, not per
product; (c) a Redis cache — a second store to invalidate, and Next's Data Cache with tags already
serves the storefront (R-19); (d) incremental `+1/-1` counters — drift on concurrent edits and status
flips.

## R-11 — Auditing (Principle XIII) and no undo

**Decision.** Every write is a Command run through `CommandBus.run` (action names in
`contracts/commands-and-events.md`). `ProductReview` is tenant-scoped, so audit state follows
`specs/conventions/audit-state.md` list 1: ids, `productId`, `salesChannelId`, `status` /
`previousStatus`, `rejectionReason` (code), `source`, `language` (code), `verified`, counts and
`changedFields` (`['rating', 'title', 'body', 'displayName', 'reply']`). **Never** the title, text,
display name, reply, internal note, the rating value (recorded as a changed field — conservative,
since it is the author's opinion rather than a platform code) or the review's own
`organizationId` / `customerAccountId`. `PRODUCT_REVIEW_AUDIT_KEYS` is exported beside the snapshot
helper and sentinel tests (`expectNoAuditValues`, `@endora-commerce/test-kit/audit`) cover every
Command. No value-reading history is shown (no value store needed, audit-state §3).

No Command is declared reversible. A wrong moderation decision is corrected by the opposite decision,
itself audited (FR-023). Redaction (`product_review.redact`, R-15) is deliberately irreversible.

**Rationale.** The platform's reversible-operation machinery (`packages/platform/src/commands/reversible.ts`)
is built for bulk edits with operation rows and conflict reports; moderation has a one-click inverse
already, so undo would add an operation table and screen for no new capability (Principle IV).

## R-12 — Structured data and SSR (Principle VII; Google's review-snippet rules)

**Decision.**

1. `catalog` keeps building the product's `structuredDataJsonLd` (`catalog-query.service.ts`, the
   `'@type': 'Product'` object) and is **not changed** — `catalog` must not know `product_reviews`.
2. The storefront PDP (`storefront/app/(catalog)/p/[slug]/page.tsx`), when
   `modules.isPresent('product_reviews')`, fetches the public reviews read for the product and
   **merges** `aggregateRating` and `review` into the same `Product` object before rendering
   `<JsonLd>`, through one pure function `withProductReviewsJsonLd(productJsonLd, reviewsPage)` in
   `storefront/lib/seo/product-reviews-json-ld.ts`. It adds nothing when `summary.reviewCount === 0`.
   `review` holds the reviews rendered on this page **that have a display name** (author `Person`
   with that name, `datePublished`, `reviewRating`, `reviewBody`, `name` = title); an anonymous review
   is counted in `aggregateRating` but not listed, because a `Review` whose author is a generic label
   tells a search engine nothing and Google's guidelines ask for a real author name *(review N10)*.
   No `Organization` or `LocalBusiness` object is ever given a rating — the self-serving case Google
   excludes.
3. The reviews section is part of the server-rendered PDP: summary, distribution and the first page.
   Further pages are links `?reviewsPage=N` rendered by the same server component; the page's
   canonical stays the product path (`canonicalPath(seo.route, …)` is unchanged), so review pages are
   not separate index entries and the JSON-LD on page N lists page N's reviews.
4. The route's SEO declaration (`storefront/app/(catalog)/p/[slug]/seo.ts`, `jsonLd: ['Product',
   'Offer', 'BreadcrumbList']`) is **not widened**: the conformance check asserts declared ⊆ emitted
   (`storefront/test/conformance/assertions.ts` line ~369), and a rating is conditional per product
   and per module state, so declaring it would fail every product without reviews. A dedicated
   storefront test asserts the merged object instead.
5. Review text is rendered as escaped text with line breaks; links are not anchors (spam value nil).

**Rationale.** Google's review-snippet guidelines require the rating to describe the specific item,
to be visible to users on the marked-up page, and the counts to match; merging into the existing
`Product` object (rather than emitting a second `Product`) keeps one entity per page. Keeping the
merge in the storefront keeps `catalog` ignorant of an optional module (Principle I) and makes the
off-state trivially correct (FR-080): no presence, no fetch, no rating.

**Rejected.** (a) A `catalog` contribution point for structured-data contributors — a new kernel-level
registry for one consumer; (b) a second `<script type="application/ld+json">` with its own `Product`
and the same `@id` — catalogue's object has no `@id`, and two `Product` objects invite Google
treating them as two items; (c) client-side fetch of reviews — invisible to crawlers and LLM agents
(Principle VII); (d) a separate indexable `/p/[slug]/reviews` route — duplicate-content risk and a new
`seo.ts` / sitemap obligation for little gain.

## R-13 — Import (and export) through `import_export`

**Decision.** A `product-reviews` adapter in `packages/modules/import_export/src/backend/services/adapters/`
(the D-74 shape: `owners: ['product_reviews', 'catalog']`, `exportPermission: 'product_reviews:read'`,
`importPermission: 'product_reviews:import'`) that parses the CSV vocabulary and hands rows to
`productReviewImportPort.importBatch(rows, { dryRun, source })`, owned by `product_reviews`
(a capability port — composition item 2a.9: a bulk report with per-row refusals). The port resolves
SKUs (`catalogProductReadPort.findBySkus` then `findVariantsBySkus`), channels by code
(`salesChannelResolutionPort`), languages per channel, validates, and — when not a dry run — writes
the batch in **one** `product_review.import` Command per batch of ≤ 500 rows (audit: counts only),
skipping `(source, external_id)` pairs already present (unique partial index), then recomputes the
touched products' summaries. Export reads through `productReviewImportPort.exportRows()` (same port —
the import's mirror, used only by the centre).

CSV columns (FR-051): `sku, rating, title, body, author_name, created_at, language, channel, status,
verified_at_source, source, external_id, reply, reply_at`. `verified_at_source` (default `false`) is
the operator's attestation that the previous shop verified the purchase; it sets
`verification_basis = 'source'` and the marker *Verified purchase (previous shop)*; without it an
imported review is *Imported, not verified* (Omnibus item c, R-27). Imported reviews are never matched
against this shop's orders: they have no author account to match, and the previous shop's customers
are not this shop's. The column was named `verified` in revision 1; the explicit name says what is
attested and keeps an export from this platform (whose `order`-verified reviews export
`verified_at_source = true`) honest when re-imported elsewhere.

**Magento 2 mapping** (documented in the module page, FR-055): `review` (`review_id` → `external_id`,
`created_at`, `entity_pk_value` → `catalog_product_entity.sku`, `status_id` 1 → `approved`, 2 →
`pending`, 3 → `rejected`), `review_detail` (`title`, `detail` → `body`, `nickname` → `author_name`,
`store_id` → the store's locale for `language` and the operator's store → channel map),
`review_store` (multi-store visibility → one row per target channel is **not** produced; pick the
review_detail store, since a review is written on one channel and pools decide sharing),
`rating_option_vote` (`value` 1–5 per rating code, **averaged and rounded** to one rating per review);
`source` = `magento2`. An example SQL query producing the CSV is given in the docs.

**Revision 4 additions** *(review S8–S11, N6)*:

- The adapter declares `refusedToNarrowedProductScopes: true`
  (`packages/modules/import_export/src/backend/services/adapter.ts`, spec 202 FR-085): a whole-catalogue
  review import or export is refused `403` to an administrator whose product visibility is narrowed.
- **Tenant context.** `exportRows()` runs under the caller's tenant context, as the admin list does:
  an organisation-scoped administrator exports the reviews of the organisations they reach and no
  authorless row (R-3). `importBatch` writes authorless rows, which no organisation scope can own, so
  it refuses an organisation-scoped administrator (`403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY`) before
  reading a row. Contract tests cover both.
- `source` and `external_id` are **required**, so idempotency holds for every file (SC-006); a row
  with `source = endora` whose `external_id` is the id of an existing review of this instance is a
  duplicate, which makes an export re-imported into the same instance a no-op.
- `verified_at_source = true` is refused on a row without `source` and `external_id` (they are
  required anyway; the refusal names the attestation); the import Command's audit state counts
  `verifiedAtSource` and `notVerified` rows; FR-095's documentation warns that the column asserts the
  previous shop verified each purchase and that the operator must hold that evidence.
- A row imported as `rejected` gets reason `other` and the system internal note *"Rejected in the
  source system; imported."* (the module's English constant), so FR-021's "`other` needs a note"
  holds for every stored rejection.

**Rationale.** The import centre already owns CSV parsing, upload limits, dry-run reporting, row
numbering and spreadsheet-cell guards; adding a sixth entity is the documented extension path.
One Command per batch matches `catalogBulkImportPort` (bulk audited writes without one audit row per
row) while staying within audit-state list 1 (counts).

**Rejected.** (a) A module-owned upload screen — duplicates the centre; (b) an adapter-contribution
registry so `product_reviews` plugs into `import_export` itself — a new mechanism for one entity,
whereas D-74 deliberately keeps adapters in the centre behind owners' ports; (c) a direct Magento DB
connector — a pull integration with credentials, out of scope.

## R-14 — Review-request e-mails (OQ-3, owner ruling: consent)

**Ruling (owner, 2026-12-17).** Consent, not opt-out: only customers who gave explicit consent
(unticked checkbox at checkout, unticked toggle in the account) receive requests; every e-mail carries
a withdrawal link; off by default; the documentation cites the Polish Electronic Communications Law
(*Prawo komunikacji elektronicznej*, art. 398).

**Decision.** Off by default (`product_reviews.requests_enabled`, per channel). A subscriber on
`order.status_changed.v1` (`ctx.subscribe`; payload `{orderId, organizationId, salesChannelId, from,
to}`, `packages/modules/orders/src/backend/services/order-service.ts` line ~221, read defensively like
`crm`'s `readOrderStatusChange`) creates — when `to` equals `product_reviews.request_trigger_status`,
requests are on for that channel **and the order's placing customer holds an active consent**
(R-28, R-31: asked of the register's `communicationConsentPort`) — one `product_review_requests` row per order (unique `order_id`), `due_at = now + delay`. A
**BullMQ Job Scheduler** `product-reviews-requests` (every 15 minutes, data-less, stable scheduler id)
runs a bounded sweep (≤ 200 due rows, oldest first): each row in its own transaction — check presence,
settings, **an active consent granted before now** (else `skipped/no_consent`), order not cancelled,
≤ 14 days past due (else `skipped/late`), compute the order's products still available on the channel
and not yet reviewed by the customer, send through `templateEmailPort.trySend`
(`code: 'product_reviews.review_request'`, the customer's preferred language, the order's channel,
`messageId` = the request id for idempotency), mark `sent` / `skipped`. Every e-mail carries a
withdrawal link to the **register's** `/consent/withdraw/link?token=…` (a route handler that moves the
token into a cookie and 303s to the clean `/consent/withdraw`, so no token reaches analytics), the
token issued
for the customer's active consent by `communicationConsentPort.withdrawalToken` (derived from the
consent id with the platform's purpose-bound `cursorSeal`, bound to that consent, nothing stored); the page shows one confirm button that posts the token to the register's
`POST /api/v1/communication-consents/withdraw` (a button rather than a withdrawal on page load, so a
mail scanner that follows links does not withdraw). Both belong to `customer_accounts` and so work
while this module is off (owner ruling S4, R-31). The account area has this module's toggle
(`GET` / `POST` / `DELETE /api/v1/me/product-reviews/request-consent`, as in
`contracts/storefront-api.md`) *(review N4)*. Consent capture at checkout: R-29.

**Rationale.** The database row is the claim and the idempotency key (Principle X: atomic claim by
`select … for update skip locked`, idempotent handler), it survives a Redis flush, and it lets the
sweep re-check consent and cancellation at send time; the `rfq-expiry-worker` precedent
(`packages/modules/quote_requests/src/backend/services/rfq-expiry-worker.ts`) supplies the bounded
pass, per-row transaction and "late news is not sent" rule. Templates go through
`transactional_emails` so the operator edits subject and body per channel and language. Checking
consent at scheduling **and** at sending is what makes SC-012 hold when a consent is withdrawn
between the two.

**Rejected.** (a) One delayed BullMQ job per order — invisible to the database, lost on a queue
flush, and the delay cannot follow a changed setting; (b) sending inline in the subscriber — the
subscriber is a producer only (Principle X); (c) the opt-out model of revision 1 — overruled (OQ-3);
(d) scheduling for every order and filtering only at send — it would store a row per order of every
non-consenting customer for nothing.

Co-location (Principle X posture): both schedulers are low volume and run in the worker-capable
process through `ctx.worker` (the separable entrypoint), like `forms-maintenance`.

## R-15 — Erasure (GDPR) and redaction (OQ-2, owner ruling)

**Ruling (owner, 2026-12-17).** As recommended: on anonymisation the review stays, the person is
detached, the rating and text are kept and shown as *Anonymous customer*; plus a moderator action to
edit or redact a review's text, because detached text can still hold personal data.

**Decision — erasure.** The `returns` / `forms` pattern
(`packages/modules/returns/src/backend/services/return-erasure-service.ts`): subscribe to
`customer_account.anonymized.v1` (`CUSTOMER_ACCOUNT_ANONYMIZED_EVENT`,
`packages/contracts/src/customer-accounts.ts`) and run one `product_review.erase_personal_data`
Command per account under `withSystemScope` — its audit `objectId` is a fresh erasure-run id, not the
customer account's id, because whether an entry's object may be a tenant anchor is an open point of
`audit-state.md` (*Open: not ruled*), and a neutral id needs no ruling *(review N7)* — carrying the
kernel erasure grant (manifest
`erasureActions: ['product_review.erase_personal_data']`, `ctx.erasureGrant(…)`,
`specs/189-command-middleware/` D-296.13). It nulls `customer_account_id`, `organization_id`,
`display_name` and `verified_order_id` on the account's reviews (rendered *Anonymous customer*; the
verification marker is kept and no longer re-evaluated), deletes their reports, review requests and
author-write rows (R-24) — the review-request consent rows are the register's and are deleted by
`customer_accounts`' own anonymisation (R-31) — under a transaction advisory lock keyed by the account; audit
`{ reviews, reports, requests, consents }` counts only. The daily `product-reviews-maintenance` run
reconciles accounts anonymised while the module was off (`customerAccountReadPort.findByIds` →
`anonymizedAt`), paginated. Consent records are deleted rather than kept as proof, as
`newsletter` deletes a subscriber's consents with the subscriber (`specs/196-newsletter-consents/`
R-9, R-10): after erasure there is nobody left to e-mail, so nothing remains to prove.

**Decision — redaction.** `product_review.redact` (admin, `product_reviews:moderate`):
`PUT /api/v1/admin/product-reviews/:id/content` with `{ expectedVersion, reason: 'personal_data' |
'offensive' | 'other', internalNote? (required with other), title?, body?, displayName? }` (at least
one field; the rating is not accepted). It overwrites the fields in place, sets `redacted_at`,
`redacted_by_admin_user_id`, `redaction_reason`, re-applies nothing else (status and verification
unchanged), recomputes `text_review_count` if title and body became empty, and emits
`product_review.redacted.v1` (revalidation). Works on authorless reviews. The public shape carries
`editedByShop: true` (FR-092). An author's later edit replaces the text and clears the marker.

**Decision — what the redaction's audit entry holds (revision 3).** *Who*: the entry's
`actorAdminUserId` column, set by the Command Bus from the acting administrator
(`audit-state.md` §7). *When*: the entry's own timestamp, and `redactedAt` in `stateAfter` (a
timestamp, list 1). *Why*: `redactionReason` (code). *What*: `changedFields` (e.g. `['body']`), plus
the review id. The note of an `other` reason stays on the review row, not in the entry (free text).
**The audit state does not keep the redacted original, nor the new text.** Three reasons:
(1) `specs/conventions/audit-state.md` list 2 forbids free text in a tenant-scoped record's state,
and `ProductReview` is `@CustomerScoped`; (2) the audit log is platform-global and read without
organisation reach, so a copy there would publish the personal data more widely than the review
did; (3) §3 allows a module-owned value store for histories, but a value store holding the original
would be exactly the copy the redaction exists to remove. So the module keeps **no** prior version
anywhere: not on the row, not in a history table, not in the audit entry. Consequence, accepted: a
redaction cannot be undone, and nobody can later see what was removed; the admin confirms with that
sentence. Database backups age out under the operator's retention, as for every other erasure.

**Rejected.** (a) Deleting the reviews on anonymisation — overruled (OQ-2); (b) a soft redaction that
hides the original but keeps it for operators — the personal data would still be held, which is what
the action is for removing; (c) recording a hash or length of the original — a length is list 1, but
it serves no reader and narrows a short redacted string (a phone number) to guessable candidates;
(d) letting operators edit the rating — a changed rating is a distorted review (Omnibus), whatever
the reason.

## R-16 — Photos and video: out of v1

**Decision.** Out — ruled 2026-12-17 (OQ-6); tracked in #2678 with the other exclusions (spec
§ *Follow-up issue*). The data model needs no change to add them later (a child table of asset
references on `assets_library`).

## R-17 — Other deferrals

Ruled out of v1 with photos (OQ-6) and tracked in #2678: helpful votes, Q&A, rating sort, the
Merchant ratings feed. The reasons, unchanged:

Helpful votes; Q&A; search sort/facet by rating (needs a `search` document field and reindex on every
summary change); Google Merchant product-ratings feed (`product_feeds` can read the published events
later); review webhooks (the events exist; contributing them to `webhookEventRegistry` is a later
one-line contribution when asked); page-builder product carousels showing stars (only the reference
storefront's listing tiles in v1); multi-criteria ratings. Each is excluded by Principle IV — no user
story requires it.

## R-18 — Off-state (Principle XVII)

**Decision.** Activation `{ settingCode: 'product_reviews.enabled', default: false }` (OQ-5, ruled
off). Gating is structural: routes via `ctx.routes`, the two schedulers via `ctx.worker`, the
subscriptions (`customer_account.anonymized.v1`, `order.status_changed.v1`, `order.cancelled.v1`,
`order.payment_status_changed.v1`, `payment.received.v1`, `payment.failed.v1`, `payment.refunded.v1`,
`return.refund.settled.v1`, `settings.value_changed`, own events for revalidation) via
`ctx.subscribe`, the import port via `ctx.di.providePort`. **No exception**: every route of this module is presence-gated (owner ruling S4). Withdrawal while
the module is off is served by the communication-consent register in the non-deactivatable
`customer_accounts` (R-31), which is not part of this module. The storefront checkout's consent checkbox and the account
consent toggle render only while the module is present (R-29); with the module off the checkout
submits no consent and nothing calls the consent route. Recorded consents are kept while off and
apply again when it is switched on; requests are not scheduled while off (the subscriber does not
run), so switching on never sends for orders completed in between. The boot hooks split (`module-activation.md`
item 3): one contribution-only hook (e-mail defaults), no work hook. The storefront asks
`modules.isPresent('product_reviews')` once per page (`getServerContext()`), and the account pages use
`requireModulePresent('product_reviews')` (`storefront/lib/module-gate`). The admin's contributions
(sidebar, palette, product and customer record tabs, settings group) are filtered by the shell from the
effective enabled-set. `import_export` drops the entity by its `owners` presence filter. Nothing is
deleted while off; summaries are not recomputed while off, and the maintenance run repairs any drift
after re-activation. Review requests due while off are left waiting and closed as late if past the
grace window. While off, an anonymisation is not applied, so the former author's display name stays
stored — shown nowhere — until the maintenance run after re-activation; a hard uninstall drops the
tables. The documentation says so *(review N9)*.

## R-19 — Storefront caching and invalidation

**Decision.** `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS` in `packages/contracts/src/storefront-cache-tags.ts`:
`product: (productId) => 'product_reviews:product:<id>'` (the PDP's public read) and `summaries:
'product_reviews:summaries'` (the listing batch read), `maxLength: 256`. The storefront tags its
fetches; the module subscribes to its own `product_review.*` events and calls a
`productReviewsStorefrontRevalidator` (`StorefrontRevalidator`, `@endora-commerce/platform/http`, built
like `forms`' — `packages/modules/forms/src/backend/index.ts` lines 128–143 and 348–351) with the
product tag and the summaries tag, after commit, best-effort. *(review S6)* Every write that changes
a public answer revalidates: submit, edit, delete, approve, reject, **reply set and removed**,
redaction, re-verification, **erasure** (each product touched) and **import** (each product
touched, once per batch) — for the Commands that emit no domain event, the calling service
revalidates after `commandBus.run` returns, since a Command has no after-commit step of its own
(re-review N-new-1). A third tag, `product_reviews:all`, is on every public read, and a
`settings.value_changed` subscriber drops it (and the summaries tag) when the changed code is one of
the module's channel settings (statement, pool, language display, page size, `channel_enabled`,
listing stars, policy, moderation mode) — a setting changes every product's answer on its channels.
*(re-review N-new-6)* A settings change made while the module is off is never processed (its
subscriber does not run), and no hook may run on activation (`module-composition.md` item 9). So the
daily maintenance run — the first thing of the module that runs after re-activation on a schedule —
computes a fingerprint of the module's channel-setting values, compares it with the one it stored in
Redis on its previous run (`product_reviews:maintenance:settings_fingerprint`), and drops
`product_reviews:all` and the summaries tag when they differ or when no fingerprint is stored. A
change made while off is therefore visible within a day of re-activation (and at once when the
operator next saves any of the settings). Rejected: an activation hook — forbidden; dropping `all`
on every run — would empty the cache daily for nothing.
The session-bound reads (eligibility, own reviews) are `no-store`. No Redis layer, no `InProcessCacheRegistry` entry: the backend reads are
indexed queries and the settings layer already caches the per-channel settings.

**Rejected.** A Redis summary cache invalidated over pub/sub — a second store with its own
invalidation for reads that are already single-index lookups (Principle IV); the lifecycle
pub/sub (`b2b:module:state-changed`) is the kernel's and already makes presence flips reach every
process.

## R-20 — Admin surfaces

**Decision.**

- Permissions (`manifest.permissions`, labels `adminRoles.permission.<code>` in the module's bundles):
  `product_reviews:read` (list, detail, summaries, export), `product_reviews:moderate` (approve,
  reject, reply, redact, dismiss, delete; `requires: ['product_reviews:read']`), `product_reviews:import`
  (`requires: ['product_reviews:read']`).
- Pages: `/product-reviews` (list + detail drawer; status tabs *Pending*, *Approved*, *Rejected*,
  *All*), `/product-reviews/reported` (the same list pre-filtered to open reports, a sidebar
  sub-entry). Sidebar section *Catalog* (`requiredPermission: 'product_reviews:read'`).
- Palette (Principle XVI): `open-product-reviews` → `/product-reviews`, and
  `open-reported-product-reviews` → `/product-reviews/reported`, both `product_reviews:read`, icon
  `Star` / `Flag` (added to `KnownIconNameSchema` and `admin/src/lib/admin-actions/icon-map.ts` if
  absent), `keywordsKey` for Polish search words.
- Record tabs (`specs/197-universal-record-tabs/`): a contributed tab `product_reviews.reviews` on
  `product.editor.tabs` (host `catalog`) and on `customer.detail.tabs` (host `customers`) — the first
  contributions to either; read lists with the same row actions, joining no save session (its writes
  are immediate and say so — admin-surfaces "Zone-panel editors" item 4).
- Settings: one group `product_reviews` on the generic Settings screen; channel-scoped values through
  the existing subset scope.
- Enum labels in `src/admin/lib/labels.ts` (`defineEnumLabels`) for status, rejection reason, report
  reason, source.

**Rejected.** A module-owned settings page (the generic screen handles per-channel values); exposing
reviews inside the catalog product list as a column (not required).

## R-21 — Abuse reports

**Decision.** `product_review_reports` (one per review × reporting account, unique), reason codes
`spam | offensive | off_topic | personal_data | other`, status `open | dismissed | closed`;
`product_reviews.open_report_count` maintained in the same Command. Reports never hide a review
(FR-041) — an automatic threshold would let competitors suppress reviews. Rejecting a review closes
its open reports; dismissing sets them `dismissed`.

## R-22 — i18n boundary (`specs/conventions/module-i18n.md`)

**Decision.** Admin: flat `i18n/en.json` + `pl.json` in the package (permissions, palette, nav,
settings labels, enum labels, screen copy, `errors.<CODE>`). Backend responses translate error
sentences in the request language and ship the code. Admin notifications ship a key + params + an
English fallback sentence (`titleMessage`). E-mail: template defaults in English and Polish contributed
through `emailDefaultsPort`. Storefront: a new `storefront/lib/i18n/messages/reviews.ts` namespace via
`defineMessages` (en-US and pl-PL; a missing Polish key is a `tsc` error). The built-in verification
statements (FR-091) are storefront copy selected by the submission policy; the operator's per-language
override is a setting (R-27). The consent text is **backend** copy (module bundle, both languages),
because the backend stores the exact text shown (FR-065) and must not take it from the request (R-28).

## R-23 — Organisation merge and organisation change

**Decision.** `merge.participates` for host `organization`, key `product_reviews`, phase `records`,
references `ProductReview.organizationId`, `ProductReviewReport.organizationId`,
`ProductReviewRequest.organizationId`, all `re_point`, with a registered participant and one
`product_review.merge_reassign` Command per batch (`module-composition.md` item 2b; precedent
`packages/modules/comparisons/src/backend/merge/organization-merge-participant.ts`). A customer moving
organisation does **not** re-stamp existing reviews: `organization_id` is the attribution at writing,
like an order's.

## R-24 — Rate limit

**Decision.** *(review S12)* FR-016's cap counts **every** author write — submit, edit and delete —
because a submit-edit-delete loop otherwise escapes a creates-only count. A small own table,
`product_review_author_writes` (`customer_account_id`, `action`, `at`; `@CustomerScoped`, pruned
after 24 hours by the maintenance run), takes one row per write inside the write's Command; the cap is
a count over it — no new throttle infrastructure; 30 per 24 hours is a constant, not a setting
(Principle IV). Rejected: counting from `product_reviews` rows (a deleted review leaves no row);
Redis counters (a second store for one constant).

## R-25 — Events

**Decision.** `product_review.submitted.v1`, `product_review.status_changed.v1`,
`product_review.deleted.v1`, `product_review.verification_changed.v1` (R-5a) and
`product_review.redacted.v1` (R-15), ids and codes only (`reviewId`, `productId`, `salesChannelId`,
`status` / `from` / `to`, `verified`), emitted by their Commands (one unit with the write, Principle
XIII), schemas in `packages/contracts/src/product-reviews.ts`. Consumers today: the module's own
revalidation and admin-notification subscribers.

## R-26 — Delivery in merge requests

**Decision.** Five pull requests, each green on its own, each with its changesets and its slice of
documentation (EN + PL):

| PR | Contents | User stories |
| --- | --- | --- |
| **A — Foundation** | Package, manifest (activation off, settings, permissions), contracts, entities, migration, registries, tenancy, merge participant, erasure, maintenance worker, initial docs page | US7, US8 (backend) |
| **B — Write and moderate** | `orderReadPort` addition, `returns` event `orderId`, verification and re-verification, submission and author API, moderation API (reason rules, redaction), summaries, admin screens, record tabs, palette, notifications, revalidation | US1 (API), US2, US9 (backend) |
| **C — Storefront** | PDP section, verification statement and markers, form, account pages, listing stars, JSON-LD, abuse reporting (API + UI) | US1 (UI), US3, US5, US9 |
| **D — Import/export** | `productReviewImportPort` (`verified_at_source`), `import_export` adapter, Magento mapping docs | US4 |
| **R — Communication-consent register** (`customer_accounts`) | Register tables, purpose registry, port, Commands, withdrawal and consent-list routes, storefront withdrawal page and account consent list, `customer_accounts` docs (EN + PL) and changeset (R-31) | US6 (consent storage and withdrawal) |
| **E — Review requests** | Purpose registration, consent routes over the register's port, request rows, subscriber, sweep, template with the register's withdrawal link, account toggle, checkout checkbox | US6 |

A and B are prerequisites of C, D and E; R is independent of A–D and must merge before E; C, D and
E are independent of each other. Since the module is
off by default, merging A or B alone exposes nothing to a shopper.

**Release prerequisite** *(review S15)*: `@endora-commerce/mod-product-reviews` is a new publishable
package, so before the first release that carries it the package owner registers it on npmjs
(*Settings → Trusted publishing*: GitHub Actions, organisation `endora-commerce`, repository
`endora-commerce`, workflow `publish.yml`, environment `npm-publish`), per
`specs/conventions/release-intent.md`; until then `publish.yml` falls back to `ENDORA_NPM_TOKEN` for
it. The package joins at the release's current version (the first-public-version floor). Task T031a.

**Rejected.** One merge request (newsletter-consents' choice) — this feature is several times larger,
touches five packages and the storefront, and its slices are independently useful and testable.

## R-27 — The review verification statement and markers (Omnibus items a, c)

**Requirement.** Directive (EU) 2019/2161 (Omnibus), as implemented in Polish consumer law and enforced
by UOKiK since 2023: a trader giving access to consumer reviews must inform whether and how it ensures
they come from consumers who used or bought the product, and must not present fake or distorted
reviews.

**Decision.**

- **One rule, two readers (revision 3, ruling OQ-7).** `PRODUCT_REVIEW_VERIFICATION_RULE`
  (`packages/contracts/src/product-reviews.ts`) lists the terms that remove or withhold the badge
  (`cancelled`, `refunded_in_full`, `returned_in_full`, and since revision 4 / ruling S2
  `awaiting_payment`, `payment_failed`) and those that keep or grant it (`complaint_money_goods_kept`,
  `partial_return`, and since revision 4 `deferred_payment`, `organisation_order` — review S1). The
  statement additionally has one clause per `moderation_mode` value and a reasons clause composed from
  `PRODUCT_REVIEW_REJECTION_REASONS`, `other` included, so neither can drift from the code either
  (T068a). The verification service's test table is generated from it (one case per term),
  and the built-in statements are composed from one clause key per term, with a storefront test that
  every term has its clause in both languages and both policies. Adding a term without its clause, or
  changing the service so a term's case flips, fails a test. Feasible because both sides are in this
  repository and the terms are a closed list; the residual risk — a clause whose wording misdescribes
  its term — is a translation review, not a test.
- **Statement.** A per-channel setting `product_reviews.verification_statement`, value type `json`:
  `{ "<language code>": "<plain text ≤ 1 000 characters>" }`, default `{}` — the per-language JSON
  shape of `blog.url_prefix_by_language` (`packages/modules/blog/src/manifest.ts`), validated at write
  by a module-registered settings validator (refuses an unknown language code shape, non-string values,
  over-long texts), and read defensively (an invalid stored value is treated as `{}` and logged). The
  public page read answers `verificationStatement: string | null` — the operator's text for the page
  language (primary-language match), or `null`; on `null` the storefront renders the built-in default
  for the **effective policy** the read also answers (`statementPolicy`, below) in the page language (`reviews.statement.signed_in`,
  `reviews.statement.verified_buyers` in `storefront/lib/i18n/messages/reviews.ts`, en-US and pl-PL;
  texts in `contracts/storefront-rendering.md` §6). The statement renders inside the reviews section,
  directly above the list, whenever the section renders — also with zero reviews.
- **Effective policy — the weakest one the pool can show** *(review B1)*. Choosing the default from
  the request channel's own `submission_policy` is false in two reachable configurations: a
  `verified_buyers` channel in a `shared` pool also shows unverified reviews written on `signed_in`
  channels, and a channel switched from `signed_in` to `verified_buyers` keeps its old unverified
  reviews public. So the page read answers `statementPolicy: 'signed_in' | 'verified_buyers'`, computed
  as `verified_buyers` **only if** every channel whose reviews the pool can show has
  `submission_policy = verified_buyers` **and** the visible summary rows hold zero approved storefront
  reviews without a basis (`unverified_storefront_count`, R-10; that count is what carries the
  history of a policy switch without a policy-history table); otherwise `signed_in`. Imported reviews
  are not counted there: the statement's imported-review clause covers them in both policies.
- **Markers.** The public review carries `verification: 'order' | 'source' | 'none'`,
  `imported: boolean` and `editedByShop: boolean`; the storefront maps them to *Verified purchase*
  (`order`), *Verified purchase (previous shop)* (`source`), *Imported, not verified* (`none` and
  imported), and — revision 4, review B1 — *Not verified* (`none`, not imported), plus *Edited by the
  shop*. Every review now carries exactly one verification marker, so no review can be read as
  verified by default whatever statement is shown. JSON-LD is unchanged (schema.org
  `Review` has no verification property Google reads).

**Rationale.** The statement must be accurate for each shop and each language, and the shop is the
party legally answerable for it, so the operator can word it; but a shop that never touches the
setting must still comply, so a correct default per policy ships in both languages. The default is
chosen by the submission policy because that is what changes the truth of the statement (who can
write); the badge rules are the same on every channel. A `json` map is the existing way to hold
per-language operator text in a setting; a per-language entity table is heavier than one paragraph
per channel needs. The markers make the statement checkable on every review: a consumer sees which
reviews were checked and how.

**Rejected (revision 4).** (e) Picking the statement from the request channel's policy — false in
the two configurations above; (f) a policy-history table to know whether a channel was ever
`signed_in` — the summary counter answers the question that matters (is an unverified storefront
review visible now) and becomes true again by itself once those reviews are gone; (g) hiding
unverified reviews on a `verified_buyers` channel — removes honest reviews to make a statement true,
which is the distortion the Directive forbids.

**Rejected.** (a) Statement fixed in code with no override — some shops verify more (e.g. an
external review platform) or must name their own process; (b) a CMS block — the statement would
live in another module that can be off, and would not follow the channel's policy automatically;
(c) one string setting per channel — a multilingual channel would show one language to all;
(d) folding imported reviews into "unverified" with no marker — the consumer could not tell a
migrated review from one written here, which is exactly the information the Directive requires.

## R-28 — Consent storage: on the newsletter model, not newsletter's table (OQ-3)

**Superseded in part by the owner's S4 ruling (R-31).** The *where* below — a table of this module's
own — is replaced: the rows live in the communication-consent register of `customer_accounts`. The
*model* (text exactly as shown, its hash, language, time, source, withdrawal time and source, a new
row per renewal), the S5 hash decision and the reasons for not reusing the newsletter's table all
stand and are what the register implements.

**Decision.** A table of this module's own, `product_review_request_consents`
(`ProductReviewRequestConsent`, `@CustomerScoped()`), modelled on `newsletter_subscriber_consents`
(`packages/modules/newsletter/src/backend/entities/newsletter-subscriber-consent.entity.ts`,
`specs/196-newsletter-consents/` data-model §3): one row per grant with `granted_at`, `source`, the
text **exactly as shown** and its `language`, `withdrawn_at`, plus `withdrawal_source`,
`sales_channel_id`, `order_id` (checkout grants) and `text_hash`. At most one active row per
account (partial unique index `where withdrawn_at is null`); a renewed consent is a new row, so the
history is the proof. The text is the module's own bundle copy (`requestConsent.text`, en and pl).

*(revision 4, review S5)* A spec 206 translation override can change that text while any code-side
version constant stays the same, and the checkout grant is written after placement, so "the backend's
text at grant time" is not proof of what was shown. Therefore: the consent read answers the
**override-resolved** text for the language and its `textHash` (SHA-256 of the exact UTF-8 text, hex);
every client that renders the checkbox or the account toggle sends back the `textHash` it displayed;
the grant resolves the text again, and on a hash mismatch refuses with `409
COMMUNICATION_CONSENT_TEXT_CHANGED`, stores nothing and logs the refusal (ids and code only, as
FR-066's failure log) — the account toggle then offers consent with the new text. On a match the row
stores that resolved text and its hash. The text a client sends is never stored. Rejected: excluding
the key from overrides — an operator legitimately needs to word a consent to their shop's purpose and
legal advice, and the hash makes the override safe. Since the owner's S4 ruling the Commands are the
register's, `communication_consent.grant` / `.withdraw`, names-only audit (`purposeCode`, `source`,
`language`, ids; not the hash, which is on the row — re-review F2) — R-31.

**Rationale for not reusing newsletter's table.** (1) It is keyed by `newsletter_subscribers`, an
e-mail list entry with its own lifecycle (double opt-in, suppression, unsubscribe), not by a customer
account; a review request goes to the order's customer account. (2) `newsletter` publishes no consent
read or write port (the consent rows are its internals, `@TransitivelyScoped` under the subscriber);
using them would mean importing its internals (Principle I) or adding a port for one consumer.
(3) `newsletter` is deactivatable (`activation: { settingCode: 'newsletter.enabled', default: true }`);
a dependency would make its switch govern review requests, and an operator switching the newsletter
off would silently lose the proof of review-request consents. (4) The consent definitions there are
operator-managed marketing consents rendered on newsletter surfaces; mixing a review-request purpose
into them blurs purposes the law requires to be separate (FR-064: never bundled with a newsletter
consent). What is reused is the **model** — snapshot of the text as shown, language, time, source,
withdrawal time — so both consents answer an audit the same way.

**Rejected.** (a) newsletter's table, for the reasons above; (b) a boolean on a customer account —
`customer_accounts`' entity, Principle I, and no history or text; (c) the revision-1 opt-out table —
overruled; (d) operator-editable consent text in v1 — YAGNI; versioned code copy is enough and the
newsletter definitions exist for shops that need marketing consents of their own.

## R-29 — The checkout checkbox: mechanism (OQ-3; OQ-8 ruled)

**Looked for.** The extension points the ruling names, in this tree:

- *Checkout custom fields* — buyer input is declared per surface (`specs/conventions/custom-field-writes.md`
  § *Buyer input*); the only surface today is `organization.register`. Adding a checkout surface means
  changing `custom_fields`' registry and the placement route, and a custom-field value has no text
  snapshot, no withdrawal and can be deleted with its definition — unfit to prove consent.
- *Form extensions* (`specs/193-admin-form-extensions/`) — admin forms only.
- *A storefront slot* — the reference storefront has no slot registry; optional modules appear in
  checkout as presence-gated sections written into the page (`modules.isPresent('related_payers')`,
  `storefront/app/(commerce)/checkout/page.tsx` line ~177; `quote_requests` line ~296).
- *Backend* — the `order.place` hookable action accepts `extensions.<moduleId>` for a `beforeCommit`
  hook (`packages/contracts/src/order-hooks.ts`, `specs/176-command-hooks-outbox/`), but only through
  `OrderCommandPort.place`; the buyer's placement route body (`placeOrderRequestSchema`) has no
  `extensions` field.

**Decision.** No change to `orders` or to the placement. Two pieces:

1. **Storefront** — a module-owned component `storefront/components/reviews/ReviewRequestConsentField.tsx`
   rendered in the checkout form only when `modules.isPresent('product_reviews')` and the customer's
   consent read answers `{ offered: true, active: false }` (requests on for the channel, no active
   consent); an unticked native checkbox with the backend-supplied consent text. The checkout server
   action, **after** a successful placement, calls `POST /api/v1/me/product-reviews/request-consent`
   with `{ source: 'checkout', orderId, textHash }` (the hash of the text the checkbox rendered,
   R-28) when the box was ticked; a failure is logged (ids and the
   error code only) and swallowed — the order confirmation is shown regardless, no consent row exists,
   so the sweep sends nothing (it checks consent at scheduling and at sending), and the account toggle
   still offers consent (FR-066). This is the mount pattern the checkout
   already uses for optional modules, and the separate-write pattern the storefront registration
   uses for a newsletter consent (`source: 'registration'`, `specs/196-newsletter-consents/` R-7).
2. **Backend** — `product_reviews`' own consent route and Command (R-28); the route checks that
   `orderId`, when given, is an order the caller may read (`orderReadPort.findByIdForCustomer`) and
   stores it as provenance.

**Rationale.** The consent is a separate legal act from buying; recording it in its own write keeps
`orders` ignorant of reviews (Principle I) and makes the failure direction safe — a lost consent means
no e-mail, never an e-mail without consent. Putting it inside the placement transaction would let a
consent failure roll back an order, or force the hook to swallow errors inside a Command.

**Rejected.** (a) `order.place` hook with `extensions` — needs an `extensions` field on the buyer
placement route (a public contract change in `orders` for one consumer) and couples a marketing
consent to the order's transaction; (b) a checkout custom-field surface — see above; (c) a new
generic storefront checkout slot inside this feature — a new mechanism for one consumer (Principle
IV); it is tracked as its own feature, #2681, which lists this section as one of its three migration
targets, and the section moves into the slot unchanged; (d) asking for consent
only in the account area — the ruling requires the checkout checkbox, and checkout is where a buyer
decides.

## R-29a — Consent withdrawal while the module is off — withdrawn

Revision 4 put an anonymous withdrawal route of this module outside its presence gate through
`ctx.ungatedRoutes` (on-behalf rulings S4 and S4a) and planned a widening of D-36b's documentation.
The re-review found that this conflicts with Constitution XVII (NN), and the **owner's S4 ruling**
supersedes it: nothing of this module is ungated, D-36b is not widened, and withdrawal while the
module is off is the communication-consent register's (R-31).

## R-30 — Retention, and the remaining review nits (revision 4)

**Decision (review N8).** The daily maintenance run deletes closed review reports 180 days after
they were resolved, review-request rows 180 days after they were sent or closed, and the moderation
internal note of a rejected review 365 days after the rejection (the review row and its reason code
stay, so the rejected-rating distribution of FR-028 stays true). Consent rows are kept — they are the
proof — until the account's erasure deletes them (R-15). Constants, not settings (Principle IV);
the module documentation states them.

**Decision (review N9).** While the module is off its subscribers do not run, so an account
anonymised in that time keeps its display name stored on its reviews — shown nowhere, since nothing
of the module renders — until the maintenance run after re-activation re-applies every anonymisation
it missed (`customerAccountReadPort.findByIds` → `anonymizedAt`, R-15). A hard uninstall
drops the tables. The module documentation says both.

**Decision (review N11).** The submission form shows, beside the display-name field, *"Shown publicly
as: …"* with the name that will be printed, or the *Anonymous customer* label when the field is
empty (FR-011).

## R-31 — The communication-consent register (owner ruling S4)

**Ruling (owner, 2026-12-17).** Review-request consent is stored and withdrawn in a small, generic
communication-consent register in a non-deactivatable core module, not in `product_reviews`. The
reviews module declares its purpose by registration and uses the register's port only; the withdrawal
link and page belong to the core module; while reviews is off its consents stay valid and unused; the
register is designed for later purposes; the newsletter consents are not migrated (#2690).

**Decision — the owner: `customer_accounts`.** Checked against the tree:

- *Non-deactivatable*: `packages/modules/customer_accounts/src/manifest.ts` declares
  `activation: { nonDeactivatable: true, reason: 'The identity a buyer signs in as; …' }`.
- *Dependency direction*: `customer_accounts` depends on `audit_logs`, `auth`, `organizations` only;
  `product_reviews` already depends on it (it resolves `customerAccountReadPort`, R-2). The register's
  port therefore adds no edge and no cycle, and the purpose registration is a contribution into a
  registry `customer_accounts` owns — it never names `product_reviews`.
- *Fit*: a consent is a fact about the customer account (it is deleted with the account's
  anonymisation, which `customer_accounts` already runs in `customer-account-anonymize.command.ts`),
  and the module already holds the account's communication preference that exists today, the
  preferred language (`CustomerAccountPreferencePort`). The FK to `customer_accounts(id)` stays inside
  the module.
- *Routes*: the module serves no storefront route today (`organizations` serves login); the register
  adds three (`contracts/communication-consents.md` §3). Being non-deactivatable, they are never 503.

Rejected owners: `transactional_emails` (non-deactivatable, but it owns templates and sending, not the
customer; its FK to the account would cross a module and it does not depend on `customer_accounts`);
`customer_notifications` and `newsletter` (both deactivatable — the problem the ruling solves);
`customers` (deactivatable); a new core module (a module for one table and a port, with the account
as the anchor anyway — Principle I asks for ownership by domain, and the domain is the account's).

**Decision — the shape.** `contracts/communication-consents.md`:

- **Purposes by registration.** `communicationConsentPurposeRegistry.register({ code, contributorModuleId,
  resolveText, labelMessage })` from a contribution `ctx.onBoot` hook without a presence probe
  (module-composition item 4a; the `settingWriteValidatorRegistry` shape). The code is
  `<moduleId>.<snake>` and must carry the contributor's prefix, so no list is kept by hand anywhere.
  `resolveText` is the contributor's, so the text stays its own bundle copy, override-resolved (S5).
- **Grant through the port, from the purpose's own route.** Reviews' `POST
  /api/v1/me/product-reviews/request-consent` keeps what only reviews can check — requests on for the
  channel, the `orderId` is the caller's (`orderReadPort.findByIdForCustomer`) — and then calls
  `communicationConsentPort.grant(…)`, which checks the hash, refuses an absent contributor, and writes
  the row in its own Command. The register needs no `orders` dependency.
- **Withdraw anywhere, always.** The token route, the account consent list and the port's `withdraw`
  work for any stored purpose, registered or not, contributor present or not.
- **Senders ask the register.** Reviews' scheduler and sweep call `activeAmong(...)` (batch) and
  `withdrawalToken(...)` per e-mail — the same token for every e-mail about one consent, bound to that
  consent's id (re-review N-d1, N-d2). The request row holds no token any more.
- **The link token** (re-review K1–K3, and the correction at `0b4ef53d62`): sealed with the
  platform's `cursorSeal` (HKDF from the session key; purpose `customer_accounts.consent-withdrawal.v1`),
  the `returns` guest-link precedent — no stored key, so no boot ensure, no race between concurrent
  boots and no `settings` dependency. The stored-key design was dropped because `expectedVersion:
  null` skips the version check on master (`settings.commands.ts`, `assertVersion`), which made it
  last-write-wins. A token that does not open answers `422 COMMUNICATION_CONSENT_LINK_INVALID`; the
  token never appears in the URL of a rendered page; the cookie carrying it is `Path=/` and the redirect
  and e-mail link carry the channel's language prefix. Contract §3, §4, §7.
- **Never read an absent contributor** (re-review F1). The registration is a contribution the host must
  filter at every read, or it is the fail-open "captured cross-module registration" of
  module-composition item 4a: `state` and `grant` refuse `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE`
  without calling `resolveText`, and the account list answers `label: null` with the stored text.
  Withdrawal, the token route and `activeAmong` read only the register's rows and stay unconditional.
- **Off.** While reviews is off its sweep does not run, so nothing is sent; consents are untouched and
  apply again on re-activation. The register's routes and pages never depend on reviews' presence, so
  this module's gate has no exception and Constitution XVII is untouched.
- **Later purposes.** Any module that sends a consent-based e-mail registers a purpose and gets the
  same storage, proof, withdrawal link and account listing; both source enums carry the D-302
  `@extensible unknown values: …` marker from PR R's first release (re-review F3), so a new member is
  not a contract break.
- **Not migrated.** `newsletter_subscriber_consents` stays where it is: keyed by an e-mail-list
  subscriber, not an account, with its own double opt-in lifecycle (R-28). Its move is #2690.

**Decision — where it lives in the documents.** Inside this feature, as its own task group and pull
request **PR R**, a `customer_accounts` PR merged before PR E — not a separate spec. Rationale: it has
exactly one consumer today, its requirements are this feature's FR-062 – FR-066, and its acceptance is
this feature's off-state test; a separate spec would duplicate those requirements and split their
traceability. It is still a separate pull request because it changes a different, non-deactivatable
package with its own changeset (`@endora-commerce/mod-customer-accounts` minor) and its own
documentation (EN + PL, the module's docs page). Rejected: folding it into PR E (one PR touching a
core module and an optional one, harder to review and to revert); a separate spec (above).

**Test (the off-state test of the ruling).** With `product_reviews` off and a granted review-request
consent: `POST /api/v1/communication-consents/withdraw` with the e-mail's token withdraws it (`204`,
`withdrawn_at` set, one `communication_consent.withdraw` audit entry), the account consent list shows
and withdraws it, and every `product_reviews` route answers `503 MODULE_DISABLED` — none exempt.
After switching reviews on, a consent not withdrawn meanwhile is active again and the sweep sends on it.

**Rejected designs.** (a) The ungated route of revision 4 — conflicts with XVII (NN); (b) suspending
pre-deactivation consents until re-confirmed — compliant, but costs every consenting customer a
re-confirmation for an operator's switch, and is unnecessary once withdrawal never goes away.

## R-32 — The landing page for an unusable withdrawal link (owner ruling WL-1, amendment)

Amendment of 2026-12-17, after the feature merged at `d3620be869`; PR R was not yet built, so the
amendment changes PR R's tasks rather than shipped code. The owner's condition is quoted verbatim in
spec § *Rulings*, WL-1. Requirements: FR-068, FR-069, SC-013. Contract:
`contracts/communication-consents.md` §3, §4, §7 and §9.

**D1 — One page, answered `200`, not `410`.** Decision: every failure class lands, by a `303`, on
`/consent/withdraw/invalid`, which answers `200` with `robots: noindex, nofollow` and
`Cache-Control: private, no-store`. Rationale: (a) a Next.js App Router page can answer only `200`,
`404` (`notFound()`) or a redirect; a `410` would have to come from a route handler, and a route handler
renders no layout — no header, no language switcher, no session-aware action — which is exactly the
bare error the owner ruled out; (b) the resource the visitor lands on is not gone: it is a stable
explanatory page, and what failed is the token, which never reaches a rendered URL (re-review K3); (c)
the only consumer that would read the status is a crawler, which `noindex` and the e-mail-only entry
already keep away; (d) one status for every class is part of FR-068's "same answer". Precedent: the
guest complaint link's invalid state, `storefront/app/returns/guest/verify/page.tsx` (`?state=invalid`,
`200`, `noindex`). Rejected: `410` from a route handler rendering a hand-built HTML document (loses the
layout and i18n plumbing, duplicates chrome, and a status nobody reads); `404` via `notFound()` (says
"no such page", which is false and shows the generic not-found page instead of the fix); rendering the
explanation inside `/consent/withdraw` by a query flag (a `?state=` value is a class channel the page
would have to promise never to extend).

**D2 — Detect the failure on arrival, through a read-only check.** Decision: the link route handler
calls a new anonymous `POST /api/v1/communication-consents/withdraw/check` (same verification as
`withdraw`, no write) before it sets the hand-off cookie, and lands an unusable link on the page at
once; the server action of `/consent/withdraw` still handles `422` and a missing or expired cookie on
confirmation. Rationale: the owner's words are "lands on a page", and asking a customer to confirm an
action that cannot succeed and only then telling them is the error the ux-laws Peak-End rule warns
against. The storefront cannot open the seal itself: the key is derived from the backend's session
key, which the storefront does not hold and must not. The check adds no oracle — it answers exactly
what `withdraw` answers — and is a `POST` so the token stays out of URLs and logs. Rejected: verifying
only on confirm (the customer presses a button to learn the link is dead); verifying in the storefront
(would spread the session key); withdrawing on `GET` (a mail scanner following links would withdraw —
the reason the button exists, re-review K2).

**D3 — The token binds one grant; a superseded grant's link fails, a gone row confirms** (revised
after the PR #2714 review, S-2 and S-3). Decision: the token's payload is the consent row's id, and a
renewed consent is a new row (contract §4), so a token names exactly the grant whose e-mail carried it.
After the seal opens: an **active** row is withdrawn (`204`); a **withdrawn** row answers `204` with no
write **only when no consent of the same account and purpose is active**; when a later grant is active
it answers `422` (*superseded*) — confirming "withdrawn" while a new consent is live would be false, and
the old link must not withdraw the new grant (re-review N-d1); a **gone** row (erasure or account
deletion, contract §6) answers `204` with no write, as merged — no consent exists and nothing will be
sent, so the confirmation is true. Rejected: the first WL-1 revision's `422` for a gone row (review S-3)
— it sent exactly the person who asked to be erased to "Sign in…" for an account that no longer
exists, a dead end, and K2's rule is "never a *false* confirmation", which this one is not; withdrawing
the active grant through the old link (N-d1: a forwarded old link would revoke a consent its holder
never received a link for). The superseded check is one indexed read (the partial unique index on
`(customer_account_id, purpose_code) where withdrawn_at is null`) and runs only after a genuine seal
opened, so it is no oracle for a forger.

**D3a — Throttled per visitor, not per storefront** (review S-1). Both anonymous routes are called
server-side, so without more the backend would see the storefront's address and one flood would put
every customer into `429` — denying withdrawal to everyone, which a consent must never be. Decision: the
storefront forwards the visitor's address as `x-forwarded-for` on the check and on the withdrawal, as
`storefront/lib/api/returns-guest.ts` (line 31, line 50) does for the guest complaint routes, and the
backend's trusted-proxy configuration (`TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES`,
`packages/platform/src/http/trusted-proxy.ts`) turns it into the client address the limit keys on. The
documentation states the dependency (T120). Rejected: no limit on these routes (the check is an
unauthenticated decrypt on demand); a global limit (the denial above).

**D4 — An unreachable backend is not "the link no longer works".** Decision: a `5xx`, `429` or network
failure at the check lets the visitor through to the confirmation page; at confirmation it keeps the
cookie and shows a retry message. Rationale: telling a customer their valid link is dead, during an
outage, sends them through sign-in for nothing and is untrue; FR-068 is about links, not availability.

**D5 — "Expiry" is the hand-off, not a link lifetime** (owner ruling WL-1a, confirmed 2026-12-17). The token is one
deterministic seal per consent by design (re-review K1); it carries no timestamp, so there is no link
lifetime to expire. What expires is the 15-minute `consent_withdraw_token` cookie between following the
link and confirming; a lapsed or missing cookie (a different browser, a mail-client viewer) lands on the
page. Rejected for now: a sealed issue time with a lifetime — it changes the token, every e-mail would
carry a different token, and a consent must stay withdrawable at any time.

**D6 — Language: the link's prefix, then the request.** Decision: no new mechanism. The sender builds
the link under the e-mail language's URL prefix (contract §7), every redirect on the way is built with
`localizePath` / `localeRedirect` for the current URL language, and an unprefixed URL falls to the
middleware's existing order (`?lang=`, the `lang` cookie, `Accept-Language`, the default;
`storefront/lib/i18n/locale-path.ts`, `parseLocalePath`). Rejected: carrying the language in the token
(an unusable token cannot be opened, so it would help exactly the cases that need it least) or in a
query parameter of the landing page (a second, competing language rule).

**D7 — Where the one action leads: the register's *E-mail consents* list** (owner ruling WL-1b,
confirmed 2026-12-17; granting again stays in each purpose module's own surface, e.g. the
review-request toggle of `product_reviews`). Decision: `/account/communication-consents#consents`, focus moved to the list's heading. Rationale:
an unusable token names no consent, so the page cannot pick a purpose's own toggle; the review-request
toggle on the reviews account page is gone while `product_reviews` is off (FR-080), while the register's
list exists always and withdraws any active consent in one click. A signed-in visitor gets a direct
link, not an automatic forward: the explanation is the point of the page, and a shared device's session
may not be the e-mail's recipient. Rejected: the account home (the customer would hunt for the
setting); the reviews toggle when reviews is on (the page would need to know the purpose — a class
leak — and would differ by a module's presence); an automatic redirect for a signed-in visitor (skips
the explanation).

**D8 — The return address is a constant, validated on every hop.** Decision: the page reads no
parameter; `next` is `encodeURIComponent('/account/communication-consents#consents')`; the sign-in,
second-step and forced set-up pages keep validating it with `sanitiseNext`
(`storefront/lib/auth/next-path.ts`, which keeps query and fragment as written and refuses anything off
this origin), and the final `localeRedirect(next)` adds the language prefix. No new validator.
Rejected: a `returnTo` parameter on the landing page (an input that would need its own open-redirect
defence for no benefit).

**D9 — Path correction.** `(account)/communication-consents/page.tsx` in contract §7 and T119 would serve
`/communication-consents` (a route group adds no segment) while every reference links
`/account/communication-consents`; the file moves to `(account)/account/communication-consents/page.tsx`,
beside `(account)/account/notifications/`. `consent` joins `RESERVED_TOP_LEVEL_SEGMENTS` (it is a new
top-level segment that T119 had not reserved), and stays out of `LANGUAGE_NEUTRAL_SEGMENTS`.

**D10 — The same path correction for the reviews account page.** T080 and the plan placed the own-reviews
page, which also carries PR E's *Review requests* toggle (T103), at `app/(account)/reviews/`; that serves
`/reviews`, while T079, T082, T103 and `contracts/storefront-rendering.md` §5 all address
`/account/reviews`. The directory moves to `storefront/app/(account)/account/reviews/`, the D9 fix.
Indexability: at the old path `reviews` would have been a new top-level segment, owed an entry in
`RESERVED_TOP_LEVEL_SEGMENTS` and reserving the slug `reviews` against CMS pages; under `account`
(already reserved) it adds no segment and no reservation. The page keeps declaring
`robots: { index: false }` as every account page does; nothing changes in the sitemap.

**No new dependency, module, setting or permission.** One route in `customer_accounts`, one page and
one pure helper in the storefront, eight message keys per language. No admin surface changes, so no
permission code or palette action; nothing cached, so no invalidation; no tenant-scoped read beyond the
existing consent lookup, which runs under the withdraw route's named system-scope reason.
