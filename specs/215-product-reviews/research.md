# Research: Product reviews (`specs/215-product-reviews/`)

Every decision is written as **decision → rationale → alternatives rejected**. File paths are the
tree at `origin/master` d7693f88d0 (2026-12-17). Revision 2 (same day) folds in the rulings of
`spec.md` § *Rulings dated 2026-12-17* and the Omnibus requirement; the questions it raised are
OQ-7 and OQ-8, ruled in revision 3 on the owner's behalf (owner informed, no override). A decision
that rests on a ruling names it. New in revision 2: R-5a, R-27, R-28, R-29; rewritten: R-5, R-14,
R-15. Revision 3: the rule/statement single source (R-27), the fail-safe consent call (R-29, #2681),
the redaction audit entry's contents (R-15).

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
| `returns` | `returnRefundReadPort` | `degrades-without` | Returned quantities for verified purchase (FR-012 (e), R-5). Presence is asked before resolving; absent → an order counts as if nothing was returned and the review is marked for re-check (R-5a). `whenAbsent`: "a verified-purchase badge does not take returns into account until the returns module is present again". The `invoices` precedent (`packages/modules/invoices/src/manifest.ts`, `createReturnRefundsLookup` in `src/backend/services/cross-module-context.ts`). `returns` depends on `orders` but not on this module, so the edge closes no cycle. |

Events subscribed by name and read defensively (the `related_payers` shape — `orderIdOf(payload)`,
`packages/modules/related_payers/src/backend/index.ts` around line 472), for re-verification
(R-5a): `order.cancelled.v1` (`orders`), `payment.refunded.v1` (`payments`), and
`return.refund.settled.v1` (`returns`). An event subscription is not a port edge and declares no
dependency; an absent publisher simply emits nothing, and the daily re-check covers the gap.

`transactional_emails` is a plain dependency, so the boot-time push of the
`product_reviews.review_request` template defaults into `emailDefaultsPort`
(`EmailDefaultsRegistryPort`, `packages/contracts/src/transactional-emails.ts`) needs no separate
entry — the `carts` shape (`packages/modules/carts/src/manifest.ts`, issue #651).

Ports read (`lazyPort`, contract types only — composition item 3): `catalogProductReadPort`
(`findById`, `findBySkus`, `findVariantsBySkus`), `catalogProductAvailabilityPort`
(`filterAvailable`, `effectiveTexts` — `packages/contracts/src/product-scopes.ts`),
`customerAccountReadPort` (display-name default, preferred language, anonymised flag),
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
| `ProductReviewRequestConsent` | `@CustomerScoped()` | Keyed by `customer_account_id`; no organisation column — consent is the person's, not the organisation's, and is never read by a scoped admin (R-28). |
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

**Ruling.** An order the author may read, any status but cancelled, and not one whose lines for the
product were fully returned or refunded (spec FR-012); a complaint settled with money while the goods
are kept does not count as refunded (OQ-7).

**Decision.** Two published reads, each answering only its owner's facts, composed in
`product_reviews`:

1. **`orders` — a new read on `OrderReadPort`** (`packages/contracts/src/orders.ts`), owned and
   implemented by `orders`:

   ```ts
   /**
    * The orders this customer may read (the `findByIdForCustomer` rule) that were placed no later
    * than `placedAtOrBefore`, hold a line of `productId` (the product or any of its variants), are
    * not cancelled (this module's own definition) and are not refunded as a whole
    * (`paymentStatus === 'refunded'`). Newest first, at most `limit` (1–20). Each with its lines of
    * that product: order item id and quantity.
    */
   listPurchasesOfProductForCustomer(
     customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
     productId: string,
     options: { placedAtOrBefore: Date; limit: number },
   ): Promise<Array<{ orderId: string; placedAt: Date; lines: Array<{ orderItemId: string; quantity: number }> }>>;
   ```

   Cancellation, the whole-order refund state (`OrderRecord.paymentStatus`, terminal `refunded`,
   `packages/contracts/src/orders.ts` around line 655) and line quantities are all `orders`' data, so
   it answers them itself; it is told nothing about returns.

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

A complaint settled with money while the buyer keeps the goods (`listPriceReductions`) does **not**
remove the badge — ruling OQ-7 (made on the owner's behalf; owner informed, no override): only a full
return or a full refund of that product's lines does. The terms that remove and keep the badge are
one constant, `PRODUCT_REVIEW_VERIFICATION_RULE`, shared with the default statement (R-27).

A whole-order refund through `payments` sets the order's payment status to `refunded`; a partial
refund made in `payments` without a return case cannot be attributed to lines and does not remove the
badge (the order still delivered goods the buyer kept).

The limit of 20 candidates bounds the work per evaluation (two reads per candidate at most); a B2B
customer with more than 20 fully returned orders of one product, and an older qualifying one, is
reported unverified — accepted.

`verified` is computed at submit and at author edit (cut-off = that write's time), stored, never taken
from the body. The same evaluation answers the eligibility read (`wouldBeVerified`) and the
`verified_buyers` refusal (FR-013).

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

- subscribers on `order.cancelled.v1`, `payment.refunded.v1` and `return.refund.settled.v1` look up
  the reviews whose `verified_order_id` is the event's order (an index on `verified_order_id`) and
  re-run R-5 with the review's own cut-off (the author's last write), inside one system Command
  `product_review.reverify` per review. The verification can move to another qualifying order or be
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
  is present, or whose `verified_checked_at` is older than 30 days — the net under missed events
  (module off at the time, a publisher off, a lost in-process event).

Imported verifications (`source`) are an attestation of the previous shop and are never re-evaluated.
An anonymised review's `verified_order_id` is cleared (R-15) and its marker frozen.

**Rationale.** The badge is a statement to consumers ("this reviewer bought it here"); the ruling makes
a full return or refund falsify it, so a stored flag that is never revisited would become a
misleading statement the moment a return settles — exactly what the Directive forbids. Re-evaluating
on every read is the other way to stay true, but it costs two cross-module reads per review per page
render and makes the summary's `verified_count` and the list disagree. Storing plus targeted
re-evaluation keeps reads as cheap as before, keeps counts and list consistent (both are recomputed in
the same Command), and bounds staleness to the event latency, with the daily run as the floor
(SC-011). Only the verifying order's events can revoke: verification looks only at orders placed
before the author's last write, so a later order can never add a badge, and an event on any other
order cannot remove one.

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

Each rejection's audit entry records its reason code, so a pattern of rejecting low ratings with
pretextual reasons is visible to whoever reviews the audit log; detecting it automatically is not
attempted (an operator's judgement on a reason cannot be machine-checked).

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
`(product_id, sales_channel_id, language)`, columns `review_count`, `rating_sum`, `count_1` …
`count_5`, `verified_count`, `updated_at`. **Every Command that changes an approved review's
membership or rating recomputes the affected keys inside its own transaction**: it takes
`pg_advisory_xact_lock(hashtext('product_reviews:summary:' || product_id))`, re-aggregates the
approved reviews of that product grouped by channel and language (`count`, `sum`, `filter`), and
upserts the rows (deleting rows that dropped to zero). The read for a channel sums the rows of the
channel pool (and the page language under `page_language`): `average = sum / count`. The daily
`product-reviews-maintenance` run recomputes every product whose summary rows disagree with a fresh
aggregate (bounded batches) — the drift repair. The import recomputes each touched product once at the
end of a batch.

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
   `review` holds exactly the reviews rendered on this page (author `Person` with the display name or
   the *Anonymous customer* label, `datePublished`, `reviewRating`, `reviewBody`, `name` = title).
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
(R-28) — one `product_review_requests` row per order (unique `order_id`), `due_at = now + delay`. A
**BullMQ Job Scheduler** `product-reviews-requests` (every 15 minutes, data-less, stable scheduler id)
runs a bounded sweep (≤ 200 due rows, oldest first): each row in its own transaction — check presence,
settings, **an active consent granted before now** (else `skipped/no_consent`), order not cancelled,
≤ 14 days past due (else `skipped/late`), compute the order's products still available on the channel
and not yet reviewed by the customer, send through `templateEmailPort.trySend`
(`code: 'product_reviews.review_request'`, the customer's preferred language, the order's channel,
`messageId` = the request id for idempotency), mark `sent` / `skipped`. Every e-mail carries a
withdrawal link to the storefront page `/reviews/consent/withdraw?token=…` (random 32-byte token
stored hashed on the request row); the page shows one confirm button that posts the token to
`POST /api/v1/product-reviews/requests/withdraw-consent` (a button rather than a withdrawal on page
load, so a mail scanner that follows links does not withdraw). The account area has the toggle
(`GET/PUT /api/v1/me/product-reviews/request-consent`). Consent capture at checkout: R-29.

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
Command per account under `withSystemScope`, carrying the kernel erasure grant (manifest
`erasureActions: ['product_review.erase_personal_data']`, `ctx.erasureGrant(…)`,
`specs/189-command-middleware/` D-296.13). It nulls `customer_account_id`, `organization_id`,
`display_name` and `verified_order_id` on the account's reviews (rendered *Anonymous customer*; the
verification marker is kept and no longer re-evaluated), deletes their reports, review requests and
review-request consent records, under a transaction advisory lock keyed by the account; audit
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
`payment.refunded.v1`, `return.refund.settled.v1`, own events for revalidation) via `ctx.subscribe`,
the import port via `ctx.di.providePort`. The storefront checkout's consent checkbox and the account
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
grace window.

## R-19 — Storefront caching and invalidation

**Decision.** `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS` in `packages/contracts/src/storefront-cache-tags.ts`:
`product: (productId) => 'product_reviews:product:<id>'` (the PDP's public read) and `summaries:
'product_reviews:summaries'` (the listing batch read), `maxLength: 256`. The storefront tags its
fetches; the module subscribes to its own `product_review.*` events and calls a
`productReviewsStorefrontRevalidator` (`StorefrontRevalidator`, `@endora-commerce/platform/http`, built
like `forms`' — `packages/modules/forms/src/backend/index.ts` lines 128–143 and 348–351) with the
product tag and the summaries tag, after commit, best-effort. The session-bound reads (eligibility,
own reviews) are `no-store`. No Redis layer, no `InProcessCacheRegistry` entry: the backend reads are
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

**Decision.** FR-016's cap is a count query (`customer_account_id`, `created_at > now() - 24h`) inside
the submit Command — no new throttle infrastructure; 20 per day is a constant, not a setting
(Principle IV).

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
| **E — Review requests** | Consent table and Commands, request rows, subscriber, sweep, template, withdrawal page, account toggle, checkout checkbox | US6 |

A and B are prerequisites of the rest; C, D and E are independent of each other. Since the module is
off by default, merging A or B alone exposes nothing to a shopper.

**Rejected.** One merge request (newsletter-consents' choice) — this feature is several times larger,
touches five packages and the storefront, and its slices are independently useful and testable.

## R-27 — The review verification statement and markers (Omnibus items a, c)

**Requirement.** Directive (EU) 2019/2161 (Omnibus), as implemented in Polish consumer law and enforced
by UOKiK since 2023: a trader giving access to consumer reviews must inform whether and how it ensures
they come from consumers who used or bought the product, and must not present fake or distorted
reviews.

**Decision.**

- **One rule, two readers (revision 3, ruling OQ-7).** `PRODUCT_REVIEW_VERIFICATION_RULE`
  (`packages/contracts/src/product-reviews.ts`) lists the terms that remove the badge (`cancelled`,
  `refunded_in_full`, `returned_in_full`) and those that keep it (`complaint_money_goods_kept`,
  `partial_return`). The verification service's test table is generated from it (one case per term),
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
  for the channel's `submission_policy` in the page language (`reviews.statement.signed_in`,
  `reviews.statement.verified_buyers` in `storefront/lib/i18n/messages/reviews.ts`, en-US and pl-PL;
  texts in `contracts/storefront-rendering.md` §6). The statement renders inside the reviews section,
  directly above the list, whenever the section renders — also with zero reviews.
- **Markers.** The public review carries `verification: 'order' | 'source' | 'none'`,
  `imported: boolean` and `editedByShop: boolean`; the storefront maps them to *Verified purchase*
  (`order`), *Verified purchase (previous shop)* (`source`), *Imported, not verified* (`none` and
  imported), nothing (`none`, not imported), plus *Edited by the shop*. JSON-LD is unchanged (schema.org
  `Review` has no verification property Google reads).

**Rationale.** The statement must be accurate for each shop and each language, and the shop is the
party legally answerable for it, so the operator can word it; but a shop that never touches the
setting must still comply, so a correct default per policy ships in both languages. The default is
chosen by the submission policy because that is what changes the truth of the statement (who can
write); the badge rules are the same on every channel. A `json` map is the existing way to hold
per-language operator text in a setting; a per-language entity table is heavier than one paragraph
per channel needs. The markers make the statement checkable on every review: a consumer sees which
reviews were checked and how.

**Rejected.** (a) Statement fixed in code with no override — some shops verify more (e.g. an
external review platform) or must name their own process; (b) a CMS block — the statement would
live in another module that can be off, and would not follow the channel's policy automatically;
(c) one string setting per channel — a multilingual channel would show one language to all;
(d) folding imported reviews into "unverified" with no marker — the consumer could not tell a
migrated review from one written here, which is exactly the information the Directive requires.

## R-28 — Consent storage: an own table on the newsletter model, not newsletter's table (OQ-3)

**Decision.** A table of this module's own, `product_review_request_consents`
(`ProductReviewRequestConsent`, `@CustomerScoped()`), modelled on `newsletter_subscriber_consents`
(`packages/modules/newsletter/src/backend/entities/newsletter-subscriber-consent.entity.ts`,
`specs/196-newsletter-consents/` data-model §3): one row per grant with `granted_at`, `source`, the
text **exactly as shown** and its `language`, `withdrawn_at`, plus `withdrawal_source`,
`sales_channel_id`, `order_id` (checkout grants) and `text_version`. At most one active row per
account (partial unique index `where withdrawn_at is null`); a renewed consent is a new row, so the
history is the proof. The text is the module's own bundle copy (`requestConsent.text`, en and pl,
versioned by a constant `PRODUCT_REVIEW_REQUEST_CONSENT_TEXT_VERSION`); the grant stores the text of
the request's language from the backend's own copy, never a text sent by the client. Commands
`product_review_request.consent_grant` / `.consent_withdraw`, names-only audit (`source`, `language`,
`textVersion`, ids).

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
   with `{ source: 'checkout', orderId }` when the box was ticked; a failure is logged (ids and the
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

