# Contract: storefront (public and customer) API

Zod schemas live in `packages/contracts/src/product-reviews.ts` (Principle II) and are exported from
the package barrel before any route uses them. Every route is registered through `ctx.routes`
(Principle XVII: 503 `MODULE_DISABLED` while the module is off), with **no exception** (owner ruling
S4): withdrawing a review-request consent while the module is off is served by the communication-consent
register of `customer_accounts` (`contracts/communication-consents.md` §3), which is not this module. Every route resolves the request
channel with `getResolvedChannel(request)` and the content language with
`requestScopeLanguage(channel, accept-language)`; none takes a channel, language, customer or
organisation from the body or query. JSON field names camelCase, paths kebab-case (Principle VI).

## 1. Public reads (anonymous allowed; cacheable)

### `GET /api/v1/product-reviews/products/:productId?page=1`

Approved reviews of one product on the request channel's pool (research R-7), language rule applied
(R-8). An unknown product, or one unavailable to this audience on this channel, answers
`404 PRODUCT_NOT_FOUND` (catalogue's code — the domain noun is the product; the two are
indistinguishable). An available product on a channel with `channel_enabled = false` answers `200`
with `offered: false`, an empty summary and no reviews.

```ts
export const productReviewPublicSchema = z.object({
  id: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  title: z.string().nullable(),
  body: z.string().nullable(),
  displayName: z.string().nullable(),          // null → render "Anonymous customer"
  language: z.string(),
  verification: z.enum(['order', 'source', 'none']), // FR-092: order → "Verified purchase",
                                                      // source → "Verified purchase (previous shop)"
  imported: z.boolean(),                              // none + imported → "Imported, not verified";
                                                      // none + not imported → "Not verified" (review B1)
  editedByShop: z.boolean(),                          // FR-027 redaction marker
  createdAt: z.string().datetime(),
  reply: z.object({ body: z.string(), repliedAt: z.string().datetime() }).nullable(),
}).strict();

export const productReviewSummarySchema = z.object({
  reviewCount: z.number().int().nonnegative(),       // ratingCount in JSON-LD
  textReviewCount: z.number().int().nonnegative(),   // reviewCount in JSON-LD
  averageRating: z.number().min(0).max(5).nullable(),// one decimal; null when reviewCount = 0
  distribution: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]), // 1..5
  verifiedCount: z.number().int().nonnegative(),
}).strict();
// unverified_storefront_count (research R-10) is read by the backend to compute statementPolicy and
// is not exposed.

export const productReviewsPageSchema = z.object({
  productId: z.string().uuid(),
  offered: z.boolean(),                               // channel_enabled
  statementPolicy: z.enum(['signed_in', 'verified_buyers']), // the weakest policy the visible reviews
                                                      // were collected under (FR-090, research R-27):
                                                      // verified_buyers only if every pool channel is
                                                      // and no visible storefront review is unverified
  moderationMode: z.enum(['manual', 'auto_approve_verified', 'auto_approve_all']), // statement clause (FR-091)
  verificationStatement: z.string().nullable(),       // operator text for the page language; null → built-in default (FR-090)
  languageDisplay: z.enum(['all', 'page_language']),
  summary: productReviewSummarySchema,
  reviews: z.array(productReviewPublicSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(50),
  pageCount: z.number().int().min(0),
}).strict();
```

`offered: false` answers `verificationStatement: null` and renders nothing. Order: newest first;
under `all`, reviews in the page language first. No account or organisation id
is ever present (FR-034). Cache tags: `product_reviews:product:<productId>` and
`product_reviews:all` (dropped on a change of any of the module's channel settings, research R-19).

### `GET /api/v1/product-reviews/summaries?productIds=<uuid>,<uuid>,…`

1–60 ids. Answers only ids available to the audience on the channel **and** with `reviewCount > 0`;
others are absent (never a per-id refusal that would disclose availability). Empty object when the
channel has `channel_enabled = false` or `listing_stars = false`.

```ts
export const productReviewSummariesResponseSchema = z.object({
  summaries: z.record(z.string().uuid(), z.object({
    reviewCount: z.number().int().positive(),
    averageRating: z.number().min(1).max(5),
  }).strict()),
}).strict();
```

Cache tags: `product_reviews:summaries`, `product_reviews:all`.

### `GET /api/v1/product-reviews/listing` *(issue #2973)*

Whether lists of products on the request channel show averages: `listingStars` is
`channel_enabled && listing_stars`, the condition under which `/summaries` answers nothing. The storefront
reads it before `/summaries` and asks for no summaries on `false`; a failed read asks for them as before.
Both reads together stay within the listing's one 500 ms limit. HTTP caching is that of the other public
reads (below).

```ts
export const productReviewsListingSchema = z.object({ listingStars: z.boolean() }).strict();
export const productReviewsListingResponseSchema = z.object({ data: productReviewsListingSchema }).strict();
```

Cache tags (storefront, per channel, `revalidate: 300`): `product_reviews:all`, `channel:<code>`.

### HTTP caching of the two public reads *(PR B3a)*

Both answers depend on the resolved channel (the `X-Sales-Channel` header or the host), the content
language (`Accept-Language`) and the reader's audience (signed in or not, and the organisation): a
product another audience may not see is absent, and the counts are those of the products this audience
sees. So nothing is shared across them:

- an **anonymous** reader's answer is `Cache-Control: public, max-age=60` with
  `Vary: X-Sales-Channel, Host, Accept-Language, Cookie, Authorization`, added to the `Origin` CORS writes — one answer per channel and language, the
  anonymous audience being one audience;
- an **identified** reader's answer (a customer session, or a bound API key) is
  `Cache-Control: private, no-store`, as the catalogue's audience-dependent answers are
  (`markPersonalisedPricing`, `@endora-commerce/platform/http`), so it never enters a shared cache;
- a refusal carries neither.

The backend sends no tag header: the cache tags above are the storefront's, set on its own fetches
(`PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS`) and dropped through the storefront's revalidation endpoint
(research R-19).

## 2. Customer reads and writes (signed-in customer session; `no-store`)

All refuse an anonymous request with `401`. The customer and organisation come from
`request.actor` (`kind: 'customer'`); the organisation is re-resolved through
`customerAccountReadPort.findById` when the actor's is empty (the forms precedent,
`specs/170-forms-module/tasks.md` T001(c)).

A session an administrator opened on the customer's behalf (`request.actor.impersonatorAdminUserId`)
may read. `POST`, `PATCH` and `DELETE` of a review answer it `403 PRODUCT_REVIEW_ON_BEHALF_REFUSED`
before anything is validated or written, and nothing is written or counted (FR-010a, ruling of
2026-12-22).

**A bound on write attempts** *(PR B3a)*. `POST /api/v1/product-reviews`, `PATCH` and `DELETE
/api/v1/me/product-reviews/:id` share one bucket per customer account: **60 requests per hour**,
refused or not, counted after the session check and before validation, answered
`429 RATE_LIMITED` with `Retry-After` past it. It is the platform's own limiter (`@fastify/rate-limit`,
registered by the host; `config.rateLimit` on the route, the `quote_requests` draft-edit precedent),
kept in each process's memory, so the effective limit is 60 times the number of API processes. It is separate from FR-016's `PRODUCT_REVIEW_RATE_LIMITED` cap (30
accepted writes per 24 hours, counted in the write's own transaction), which stays as it is: a
refused write rolls its transaction back, so only a bound outside it can count a refusal.

### `GET /api/v1/product-reviews/products/:productId/eligibility`

```ts
export const productReviewEligibilitySchema = z.object({
  canReview: z.boolean(),
  // 'on_behalf': opened by an administrator on the customer's behalf (FR-010a); answered before the
  // existing review and the purchase are looked at
  reason: z.enum(['ok', 'already_reviewed', 'purchase_required', 'not_offered', 'on_behalf']),
  existingReviewId: z.string().uuid().nullable(),
  wouldBeVerified: z.boolean().nullable(), // the R-5 evaluation with cut-off = now — computed only
                                  // on a verified_buyers channel; null elsewhere (review S13,
                                  // SC-005's budget)
  defaultDisplayName: z.string().nullable(), // "First L."; null for an account without a name (PR B3a):
                                  // the review is then stored without one and shown as "Anonymous
                                  // customer" in the reader's language
  canReport: z.boolean(),   // a signed-in shopper may report reviews on this page (US5)
}).strict();
```

### `POST /api/v1/product-reviews`

```ts
export const productReviewCreateInputSchema = z.object({
  productId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(120).optional(),
  body: z.string().trim().max(5000).optional(),
  displayName: z.string().trim().max(60).refine((v) => !v.includes('@')).optional(),
}).strict();
```

An omitted `displayName` is defaulted from the account; an **empty** one stores none, so the review is
shown as *Anonymous customer*, which is what the form says beside an emptied field (FR-011). The same
holds on `PATCH`, where omitting it keeps the stored name.

`201` → `productReviewOwnSchema` (below). Refusals: `404 PRODUCT_NOT_FOUND` (unknown / unavailable,
FR-015), `404 PRODUCT_REVIEWS_NOT_OFFERED`, `409 PRODUCT_REVIEW_ALREADY_EXISTS` (`details.reviewId`),
`422 PRODUCT_REVIEW_PURCHASE_REQUIRED`, `429 PRODUCT_REVIEW_RATE_LIMITED` (+ `Retry-After`),
`400 VALIDATION_FAILED`. The rate limit (FR-016) counts every author write — this create, the
`PATCH` and the `DELETE` below — 30 per account per 24 hours; the edit and delete routes answer the
same `429` (review S12).

### `GET /api/v1/me/product-reviews?page=1`

The author's reviews, newest first, on every channel:

```ts
export const productReviewOwnSchema = productReviewPublicSchema.extend({
  productId: z.string().uuid(),
  productName: z.string().nullable(),      // effective text at the request channel/language, null if unavailable
  productPath: z.string().nullable(),
  status: z.enum(['pending', 'approved', 'rejected']),
  rejectionReason: z.enum(['spam','offensive','off_topic','personal_data','not_a_product_review','other']).nullable(),
  salesChannelId: z.string().uuid(),
  version: z.number().int(),
}).strict();
```

(`internalNote` is never returned to the author.)

### `PATCH /api/v1/me/product-reviews/:id`

Body: `productReviewUpdateInputSchema` = `{ rating?, title?, body?, displayName?, expectedVersion }`
(strict, at least one field). Re-applies verification with cut-off = now (FR-012) and moderation
(FR-018); clears the redaction marker. `404` when not the caller's (indistinguishable from missing),
`409 VERSION_CONFLICT`.

### `DELETE /api/v1/me/product-reviews/:id`

`204`; `404` when not the caller's.

### `POST /api/v1/product-reviews/:id/reports` (PR C)

Body `{ reason: 'spam' | 'offensive' | 'off_topic' | 'personal_data' | 'other' }`. `204` (also when
already reported by this shopper — idempotent, nothing written the second time). `404` unless the
review is approved and visible on the request channel. `422 PRODUCT_REVIEW_OWN_REVIEW` for the author.
`403 PRODUCT_REVIEW_ON_BEHALF_REFUSED` from a session an administrator opened on the customer's behalf,
before the body is validated, as for the review writes (*coordinator ruling of 2026-12-23*: a report is
the customer's own statement, as a review is; FR-010a). Eligibility answers `canReport: false` there, and
the storefront does not show the report action. At most 60 requests an hour per customer account,
whatever each answers (`429 RATE_LIMITED`), in a bucket of its own beside the author writes'.

### Review-request consent (PR E) — over the register's port

These routes are this module's (presence-gated); each delegates storage to
`communicationConsentPort` with purpose `product_reviews.review_requests` (research R-31). Withdrawal by
e-mail link and the account consent list are the register's own routes.

- `GET /api/v1/me/product-reviews/request-consent` →

  ```ts
  export const productReviewRequestConsentStateSchema = z.object({
    offered: z.boolean(),            // requests_enabled and channel_enabled on the request channel, and its sender stated
    active: z.boolean(),             // an active consent exists
    grantedAt: z.string().datetime().nullable(),
    source: z.enum(['checkout', 'account']).nullable(),
    wording: communicationConsentWordingSchema.nullable(), // { text, notice, privacyPolicyUrl, textHash }: all
                                     // the client renders, in the request language and override-resolved
                                     // (spec 206), and the hash it sends back (research R-28); null while nothing
                                     // can be agreed to (communication-consents.md §1a); `offered` is then false.
                                     // All but `offered` are the register's `state(...)`
  }).strict();
  ```

  The checkout renders the checkbox only when `offered && !active`; the account page renders the
  toggle when `offered || active` (a customer can always withdraw).
- `POST /api/v1/me/product-reviews/request-consent` body `{ source: 'checkout' | 'account', orderId?:
  uuid, textHash: string }` (strict; `orderId` only with `checkout`, and it must be an order the caller
  may read — `orderReadPort.findByIdForCustomer` — else `404 ORDER_NOT_FOUND`) → the state. Then calls
  `communicationConsentPort.grant({ …, provenance: orderId ? { kind: 'order', id: orderId } : undefined })`,
  which re-resolves the text; when its hash differs from `textHash` the register refuses
  `409 COMMUNICATION_CONSENT_TEXT_CHANGED` (raised, not declared here), nothing is stored and this
  route logs the refusal (ids and code only); otherwise the register stores that resolved text and its
  hash (never a text from the body; review S5). A grant while one is active writes nothing and answers
  the state. `422 PRODUCT_REVIEW_REQUESTS_NOT_OFFERED` when requests are off on
  the channel.
- `DELETE /api/v1/me/product-reviews/request-consent` → `communicationConsentPort.withdraw(…, 'account')`
  → the state; nothing to withdraw → the state, nothing written.
- **No anonymous withdrawal route here.** The e-mail's link points at the register's
  `/consent/withdraw/link?token=…`, which moves the token into a cookie and redirects to the clean
  `/consent/withdraw`, whose button posts to `POST /api/v1/communication-consents/withdraw`
  (`customer_accounts`; works whether this module is on or off). An unusable link lands on the
  register's *This link no longer works* page (`contracts/communication-consents.md` §9, amendment
  WL-1), also while this module is off.

## 3. Error codes (declared in `packages/contracts/src/errors.ts`, the manifest `errorCodes`, and `errors.<CODE>` in both bundles, each in the PR adding its first raise site)

`PRODUCT_REVIEW_NOT_FOUND`, `PRODUCT_REVIEW_ALREADY_EXISTS`, `PRODUCT_REVIEW_PURCHASE_REQUIRED`,
`PRODUCT_REVIEW_RATE_LIMITED`, `PRODUCT_REVIEWS_NOT_OFFERED`, `PRODUCT_REVIEW_ON_BEHALF_REFUSED`, `PRODUCT_REVIEW_OWN_REVIEW`,
`PRODUCT_REVIEW_INVALID_TRANSITION`, `PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`,
`PRODUCT_REVIEW_REQUESTS_NOT_OFFERED`, `PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY` (admin import,
contracts/import-csv.md). `ORDER_NOT_FOUND` is `orders`' and `COMMUNICATION_CONSENT_TEXT_CHANGED` /
`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` are `customer_accounts`'; they are raised, not declared. `PRODUCT_NOT_FOUND`, `VERSION_CONFLICT` and
`VALIDATION_FAILED` are existing codes of `catalog` and the platform and are raised, not declared
(D-95.2).
