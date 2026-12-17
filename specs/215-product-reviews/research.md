# Research: Product reviews (`specs/215-product-reviews/`)

Every decision is written as **decision → rationale → alternatives rejected**. File paths are the
tree at `origin/master` d7693f88d0 (2026-12-17). Owner questions are `spec.md` § *Questions for the
owner*; a decision that rests on one names it.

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
switch govern reviews, inverting ownership. (c) A `newsletter` edge for request consent — OQ-3.

## R-3 — Tenancy classification (Principle XI)

**Decision.**

| Entity | Classification | Note |
| --- | --- | --- |
| `ProductReview` | `@CustomerScoped()` **with** an `organizationId` property | The `FormEntry` precedent (`packages/modules/forms/src/backend/entities/form-entry.entity.ts`): `customer_account_id` and `organization_id` are null together or set together (CHECK), stamped by the server from the session's customer and the organisation `customerAccountReadPort` resolves — never from the body. |
| `ProductReviewReport` | `@CustomerScoped()` with `organizationId` | Attribution always set (a report needs a signed-in shopper). |
| `ProductReviewRequest` | `@CustomerScoped()` with `organizationId` | Always attributed (the order's placing customer). |
| `ProductReviewRequestOptOut` | `@CustomerScoped()` | Keyed by `customer_account_id`; no organisation column (never read by a scoped admin). |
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
(R-15). OQ-1 recommends deferring guests.

**Rejected.** Guest reviews with e-mail verification in v1 — doubles the submission, erasure and abuse
surface for a capability no owner has asked for beyond Magento parity; the data model does not block
adding it later (nullable attribution already exists for imports).

## R-5 — Verified purchase (OQ-4)

**Decision.** Add one read to `OrderReadPort` (`packages/contracts/src/orders.ts`), owned and
implemented by `orders`:

```ts
/**
 * Whether this customer may read (the `findByIdForCustomer` rule) at least one order that is not
 * cancelled and holds a line of `productId` (any of its variants). Answers the most recent such
 * order's id and placing time, or `null`.
 */
findPurchaseOfProductForCustomer(
  customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
  productId: string,
): Promise<{ orderId: string; placedAt: Date } | null>;
```

It is additive to a published read port (a `minor` changeset on `@endora-commerce/contracts` and
`@endora-commerce/mod-orders`; `contract-surface.md` tiers: adding a method is not a break). The
"not cancelled" test uses the order's status against `orders`' own definition of cancelled, never a
string comparison in this module. `verified` is computed at submit and at author edit, stored on the
review, never taken from the body.

**Rationale.** `orders` owns the visibility rule (`findByIdForCustomer` JSDoc, feature 170) and the
status graph; asking it keeps both in one place. One indexed query (`order_items.product_id` +
the customer/organisation constraint) per submission.

**Rejected.** (a) Local purchase ledger from events (R-2). (b) `orderListPort.list` with filters —
paginated and admin-shaped. (c) "Delivered" as the bar — operator-configured status graphs have no
reliable "delivered" code; OQ-4 asks.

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
itself audited (FR-023).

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
verified, source, external_id, reply, reply_at`.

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

## R-14 — Review-request e-mails (OQ-3)

**Decision.** Off by default (`product_reviews.requests_enabled`). A subscriber on
`order.status_changed.v1` (`ctx.subscribe`; payload `{orderId, organizationId, salesChannelId, from,
to}`, `packages/modules/orders/src/backend/services/order-service.ts` line ~221, read defensively like
`crm`'s `readOrderStatusChange`) creates — when `to` equals `product_reviews.request_trigger_status`
and requests are on for that channel — one `product_review_requests` row per order (unique
`order_id`), `due_at = now + delay`, for the order's placing customer. A **BullMQ Job Scheduler**
`product-reviews-requests` (every 15 minutes, data-less, stable scheduler id) runs a bounded sweep
(≤ 200 due rows, oldest first): each row in its own transaction — check presence, settings, opt-out,
order not cancelled, ≤ 14 days past due (else `skipped`), compute the order's products still
available on the channel and not yet reviewed by the customer, send through `templateEmailPort.trySend`
(`code: 'product_reviews.review_request'`, the customer's preferred language, the order's channel,
`messageId` = the request id for idempotency), mark `sent` / `skipped`. The e-mail carries an opt-out
link to the storefront page `/reviews/opt-out?token=…` (random 32-byte token stored hashed on the
request row); the page posts it to `POST /api/v1/product-reviews/requests/opt-out`. The account area
has the same switch (`GET/PUT /api/v1/me/product-reviews/request-preference`).

**Rationale.** The database row is the claim and the idempotency key (Principle X: atomic claim by
`select … for update skip locked`, idempotent handler), it survives a Redis flush, and it lets the
sweep re-check opt-out and cancellation at send time; the `rfq-expiry-worker` precedent
(`packages/modules/quote_requests/src/backend/services/rfq-expiry-worker.ts`) supplies the bounded
pass, per-row transaction and "late news is not sent" rule. Templates go through
`transactional_emails` so the operator edits subject and body per channel and language.

**Rejected.** (a) One delayed BullMQ job per order — invisible to the database, lost on a queue
flush, and the delay cannot follow a changed setting; (b) sending inline in the subscriber — the
subscriber is a producer only (Principle X); (c) coupling to `newsletter` consents — OQ-3.

Co-location (Principle X posture): both schedulers are low volume and run in the worker-capable
process through `ctx.worker` (the separable entrypoint), like `forms-maintenance`.

## R-15 — Erasure (GDPR) (OQ-2)

**Decision.** The `returns` / `forms` pattern
(`packages/modules/returns/src/backend/services/return-erasure-service.ts`): subscribe to
`customer_account.anonymized.v1` (`CUSTOMER_ACCOUNT_ANONYMIZED_EVENT`,
`packages/contracts/src/customer-accounts.ts`) and run one `product_review.erase_personal_data`
Command per account under `withSystemScope`, carrying the kernel erasure grant (manifest
`erasureActions: ['product_review.erase_personal_data']`, `ctx.erasureGrant(…)`,
`specs/189-command-middleware/` D-296.13). It nulls `customer_account_id`, `organization_id` and
`display_name` on the account's reviews (rendered *Anonymous customer*), deletes their reports, review
requests and the opt-out row, under a transaction advisory lock keyed by the account; audit
`{ reviews, reports, requests, optOut }` counts only. The daily `product-reviews-maintenance` run
reconciles accounts anonymised while the module was off (`customerAccountReadPort.findByIds` →
`anonymizedAt`), paginated.

**Rejected.** Deleting the reviews (OQ-2 option b) — recommended against; a per-module retention
period — no requirement.

## R-16 — Photos and video: out of v1

**Decision.** Out (spec Scope, OQ-6). The data model needs no change to add them later (a child table
of asset references on `assets_library`).

## R-17 — Other deferrals

Helpful votes; Q&A; search sort/facet by rating (needs a `search` document field and reindex on every
summary change); Google Merchant product-ratings feed (`product_feeds` can read the published events
later); review webhooks (the events exist; contributing them to `webhookEventRegistry` is a later
one-line contribution when asked); page-builder product carousels showing stars (only the reference
storefront's listing tiles in v1); multi-criteria ratings. Each is excluded by Principle IV — no user
story requires it.

## R-18 — Off-state (Principle XVII)

**Decision.** Activation `{ settingCode: 'product_reviews.enabled', default: false }` (OQ-5). Gating
is structural: routes via `ctx.routes`, the two schedulers via `ctx.worker`, the three subscriptions
(`customer_account.anonymized.v1`, `order.status_changed.v1`, own events for revalidation) via
`ctx.subscribe`, the import port via `ctx.di.providePort`. The boot hooks split (`module-activation.md`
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
  reject, reply, dismiss, delete; `requires: ['product_reviews:read']`), `product_reviews:import`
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
`defineMessages` (en-US and pl-PL; a missing Polish key is a `tsc` error). The verification statement
(FR-036) is storefront copy selected by the submission policy, not a setting — the system knows how
it verifies.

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
`product_review.deleted.v1`, ids and codes only (`reviewId`, `productId`, `salesChannelId`,
`status` / `from` / `to`), emitted by their Commands (one unit with the write, Principle XIII), schemas
in `packages/contracts/src/product-reviews.ts`. Consumers today: the module's own revalidation and
admin-notification subscribers.

## R-26 — Delivery in merge requests

**Decision.** Five pull requests, each green on its own, each with its changesets and its slice of
documentation (EN + PL):

| PR | Contents | User stories |
| --- | --- | --- |
| **A — Foundation** | Package, manifest (activation off, settings, permissions), contracts, entities, migration, registries, tenancy, merge participant, erasure, maintenance worker, initial docs page | US7, US8 (backend) |
| **B — Write and moderate** | `orderReadPort` addition, submission and author API, moderation API, summaries, admin screens, record tabs, palette, notifications, revalidation | US1 (API), US2 |
| **C — Storefront** | PDP section, form, account pages, listing stars, JSON-LD, abuse reporting (API + UI) | US1 (UI), US3, US5 |
| **D — Import/export** | `productReviewImportPort`, `import_export` adapter, Magento mapping docs | US4 |
| **E — Review requests** | Request rows, subscriber, sweep, template, opt-out page and preference | US6 |

A and B are prerequisites of the rest; C, D and E are independent of each other. Since the module is
off by default, merging A or B alone exposes nothing to a shopper.

**Rejected.** One merge request (newsletter-consents' choice) — this feature is several times larger,
touches five packages and the storefront, and its slices are independently useful and testable.
