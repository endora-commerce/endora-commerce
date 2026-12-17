# Data model: Product reviews (`specs/215-product-reviews/`)

All tables are owned by `product_reviews` and created by its own migrations, scaffolded with
`pnpm --filter backend run migration:new -- --module product_reviews --name <slug>` (no number is
chosen by hand — `specs/conventions/module-migrations.md`). No foreign key crosses a module boundary:
product, channel, order, customer and organisation ids are held **by value** (the `form_entries`
precedent), so the module stays removable and catalogue or order maintenance never cascades into it.
Column names are snake_case, entity properties camelCase (Principle VI).

Migrations, in dependency order (all in this module, one per merge request that needs it):

| Migration slug | PR | Creates |
| --- | --- | --- |
| `init` | A | `product_reviews`, `product_review_reports`, `product_review_rating_summaries`, `product_review_author_writes` |
| `requests` | E | `product_review_requests`, `product_review_request_consents` |

(PR D adds no table: the import's idempotency index on `product_reviews` is created by `init`.)

---

## 1. `product_reviews` — `ProductReview` (`@CustomerScoped()`, with `organizationId`)

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `product_id` | uuid | no | The product (never a variant, research R-9). |
| `sales_channel_id` | uuid | no | The resolved request channel at writing; for imports, the row's channel. |
| `language` | varchar(16) | no | BCP-47 tag in the channel's spelling. |
| `rating` | smallint | no | `check (rating between 1 and 5)` |
| `title` | varchar(120) | yes | Plain text, trimmed; empty → null. |
| `body` | text | yes | Plain text, `check (char_length(body) <= 5000)`; empty → null. |
| `display_name` | varchar(60) | yes | Null only for anonymised or nameless imported reviews (rendered *Anonymous customer*). |
| `status` | varchar(16) | no | `check (status in ('pending','approved','rejected'))` |
| `rejection_reason` | varchar(32) | yes | `check (rejection_reason in ('spam','offensive','off_topic','personal_data','not_a_product_review','other'))`; `check (rejection_reason is null or status = 'rejected')` |
| `internal_note` | text | yes | Operator-only, `≤ 1000`. Cleared by the maintenance run 365 days after a rejection (research R-30, review N8); the reason code stays. An imported `rejected` row gets the system note *"Rejected in the source system; imported."* (review N6). |
| `verified` | boolean | no | default `false`; computed (research R-5) or from the import column `verified_at_source`. `check (verified = (verification_basis is not null))` |
| `verification_basis` | varchar(16) | yes | `check (verification_basis in ('order','source'))`; `check (verification_basis <> 'source' or source = 'import')`; `check (verification_basis <> 'order' or source = 'storefront')` |
| `verified_order_id` | uuid | yes | The order that qualified (R-5); by value, no FK. Set only with basis `order`; cleared on erasure (then the basis stays `order` and the review is no longer re-evaluated). `check (verified_order_id is null or verification_basis = 'order')` |
| `verified_checked_at` | timestamptz | yes | Last evaluation (R-5a); null for imported reviews. |
| `verified_returns_checked` | boolean | no | default `true`; `false` when the last evaluation could not read `returns` (absent) — the maintenance run re-checks those. |
| `authored_at` | timestamptz | no | The author's last write (submit or edit); the cut-off of FR-012 (a). For imports, `created_at`. |
| `redacted_at` | timestamptz | yes | Set by `product_review.redact`; cleared by an author edit. |
| `redacted_by_admin_user_id` | uuid | yes | `check ((redacted_at is null) = (redacted_by_admin_user_id is null))` |
| `redaction_reason` | varchar(32) | yes | `check (redaction_reason in ('personal_data','offensive','other'))`; `check ((redacted_at is null) = (redaction_reason is null))`. The redacted original is kept **nowhere** (research R-15). |
| `source` | varchar(16) | no | `check (source in ('storefront','import'))` |
| `external_source` | varchar(64) | yes | Import provenance, e.g. `magento2`. |
| `external_id` | varchar(128) | yes | `check ((external_source is null) = (external_id is null))` |
| `customer_account_id` | uuid | yes | Author. |
| `organization_id` | uuid | yes | Author's organisation at writing. `check ((customer_account_id is null) = (organization_id is null))` — the attribution equivalence. |
| `reply_body` | text | yes | Shop reply, `≤ 2000`. |
| `reply_admin_user_id` | uuid | yes | `check ((reply_body is null) = (replied_at is null))` |
| `replied_at` | timestamptz | yes | |
| `reply_updated_at` | timestamptz | yes | |
| `open_report_count` | integer | no | default 0, `check (open_report_count >= 0)` |
| `moderated_by_admin_user_id` | uuid | yes | Last operator decision. |
| `status_changed_at` | timestamptz | no | default `now()` |
| `pending_notified_at` | timestamptz | yes | Last pending-review notification for this review; a new one is sent only when null or older than 24 hours (FR-025, review S12). |
| `created_at` | timestamptz | no | default `now()`; the **original** date for imports. |
| `updated_at` | timestamptz | no | |
| `version` | integer | no | default 1; optimistic concurrency for author edits and operator decisions (`VERSION_CONFLICT`). |

Indexes:

- `product_reviews_public_idx` on `(product_id, status, sales_channel_id, language, created_at desc)` —
  the PDP page read.
- `product_reviews_queue_idx` on `(status, status_changed_at)` — the moderation queue.
- `product_reviews_author_product_uq` **unique** on `(customer_account_id, product_id) where
  customer_account_id is not null` — FR-014.
- `product_reviews_author_idx` on `(customer_account_id, created_at)` — own list.
- `product_reviews_organization_idx` on `(organization_id)` — scoped admins, merge.
- `product_reviews_external_uq` **unique** on `(external_source, external_id) where external_id is
  not null` — FR-053.
- `product_reviews_reported_idx` on `(open_report_count) where open_report_count > 0`.
- `product_reviews_verified_order_idx` on `(verified_order_id) where verified_order_id is not null` —
  the re-verification subscribers' lookup (research R-5a).
- `product_reviews_recheck_idx` on `(verified_checked_at) where verification_basis = 'order'` — the
  maintenance run's bounded re-check.

State transitions:

| From | Event | To |
| --- | --- | --- |
| — | author submits; `manual`, or held by a blocked term / URL, or `auto_approve_verified` and not verified | `pending` |
| — | author submits; `auto_approve_all`, or `auto_approve_verified` and verified; not held | `approved` |
| — | import row | the row's `status` (default `approved`) |
| `pending` | operator approves / rejects | `approved` / `rejected` |
| `approved` | operator rejects | `rejected` |
| `rejected` | operator approves | `approved` |
| any | author edits | re-evaluated as on submit (so `pending` under `manual`) |
| any | author or operator deletes | row removed (reports cascade) |
| any | operator redacts | unchanged (content replaced, `redacted_*` set) |
| any | verifying order cancelled / payment failed / refunded / returned; an order of the author's reach paid; maintenance re-check | unchanged (only `verified*` columns move, in either direction — research R-5a) |

- An author edit of `approved` or `rejected` → `pending` under `manual`; re-evaluated (FR-017) under
  automatic modes. A `pending` edit stays `pending` (or is approved by an automatic mode).
- Operator: `pending → approved | rejected`, `approved → rejected`, `rejected → approved`.
- Delete (author or operator) removes the row and cascades its reports.
- Erasure: nulls `customer_account_id`, `organization_id`, `display_name`, `verified_order_id`; status
  and verification marker unchanged. The erasure Command's audit `objectId` is a fresh erasure-run id
  (review N7).
- No transition takes the rating as input (FR-094).

Audit (`PRODUCT_REVIEW_AUDIT_KEYS`, `specs/conventions/audit-state.md` list 1): `id`, `productId`,
`salesChannelId`, `language`, `status`, `previousStatus`, `rejectionReason`, `verified`,
`verificationBasis`, `redactionReason`, `redactedAt`, `source`, `version`, `openReportCount`, `changedFields`, and
counts for batch Commands. Never `rating` (named in `changedFields`), `title`, `body`, `displayName`
(before or after a redaction), `internalNote`, `replyBody`, `customerAccountId`, `organizationId`,
`externalId`. `verifiedOrderId` is an id of another record (list 1) but is left out too: nothing reads
it from the audit log.

Merge (organisation host): `organizationId` → `re_point`.

## 2. `product_review_reports` — `ProductReviewReport` (`@CustomerScoped()`, with `organizationId`)

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `product_review_id` | uuid | no | FK → `product_reviews(id)` **on delete cascade** (own table). |
| `customer_account_id` | uuid | no | Reporter. |
| `organization_id` | uuid | no | Reporter's organisation. |
| `reason` | varchar(32) | no | `check (reason in ('spam','offensive','off_topic','personal_data','other'))` |
| `status` | varchar(16) | no | `check (status in ('open','dismissed','closed'))`, default `open` |
| `resolved_by_admin_user_id` | uuid | yes | |
| `resolved_at` | timestamptz | yes | `check ((status = 'open') = (resolved_at is null))` |
| `created_at` | timestamptz | no | |

Unique `(product_review_id, customer_account_id)`. Index `(product_review_id, status)`. Reports not
`open` are deleted by the maintenance run 180 days after `resolved_at` (research R-30, review N8).
`product_reviews.open_report_count` equals the review's `open` reports and is maintained by the
report, dismiss, reject and erase Commands. Audit: ids, `reason` (code), `status`, counts. Merge:
`organizationId` → `re_point`.

## 3. `product_review_rating_summaries` — `ProductReviewRatingSummary` (`@GlobalEntity()`)

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `product_id` | uuid | no | PK part |
| `sales_channel_id` | uuid | no | PK part |
| `language` | varchar(16) | no | PK part |
| `review_count` | integer | no | Approved reviews (= Google `ratingCount`). `> 0` (a zero row is deleted). |
| `text_review_count` | integer | no | Approved reviews with a title or body (= Google `reviewCount`). |
| `rating_sum` | integer | no | |
| `count_1` … `count_5` | integer | no | Distribution; `count_1 + … + count_5 = review_count`. |
| `verified_count` | integer | no | |
| `unverified_storefront_count` | integer | no | Approved `storefront` reviews with no verification basis — read to compute the statement's effective policy (research R-27, review B1); never exposed. |
| `updated_at` | timestamptz | no | |

Derived only (research R-10); recomputed for one product inside every Command that changes its
approved set **or an approved review's verification**, under
`pg_advisory_xact_lock(hashtext('product_reviews:summary:' || product_id))`, several products' locks
always taken in ascending `product_id` order (review N2); reconciled daily. Read for a channel: sum the rows whose `sales_channel_id` is in the channel's pool
(and whose `language` matches under `page_language`). Index `(sales_channel_id, product_id)` for the
listing batch read.

## 3a. `product_review_author_writes` — `ProductReviewAuthorWrite` (`@CustomerScoped()`) *(review S12)*

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `customer_account_id` | uuid | no | The author. |
| `action` | varchar(8) | no | `check (action in ('submit','edit','delete'))` |
| `at` | timestamptz | no | default `now()` |

One row per author write, inserted inside the write's Command; FR-016's cap is `count(*) where
customer_account_id = ? and at > now() - interval '24 hours'` (index `(customer_account_id, at)`).
Rows older than 24 hours are deleted by the maintenance run; erasure deletes the account's rows. Not
audited separately (it is part of the write's own Command); no organisation column, no merge.

## 4. `product_review_requests` — `ProductReviewRequest` (`@CustomerScoped()`, with `organizationId`) — PR E

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK; also the e-mail `messageId`. |
| `order_id` | uuid | no | **unique** — one request per order (FR-060). |
| `customer_account_id` | uuid | no | The order's placing customer. |
| `organization_id` | uuid | no | The order's organisation. |
| `sales_channel_id` | uuid | no | The order's channel. |
| `status` | varchar(16) | no | `check (status in ('scheduled','sent','skipped','cancelled'))` |
| `skip_reason` | varchar(32) | yes | `check (skip_reason in ('no_consent','order_cancelled','late','nothing_to_review','disabled','no_recipient'))`; set iff `status in ('skipped','cancelled')` |
| `due_at` | timestamptz | no | |
| `sent_at` | timestamptz | yes | |
| `withdrawal_token_hash` | char(64) | no | SHA-256 hex of a random 32-byte token carried by the e-mail's withdrawal link; **unique**. |
| `created_at`, `updated_at` | timestamptz | no | |

Index `(status, due_at) where status = 'scheduled'`. Rows `sent`, `skipped` or `cancelled` are deleted
by the maintenance run 180 days after `sent_at` / `updated_at` (research R-30, review N8); the
consent rows are not. The sweep claims rows with
`select … for update skip locked` (Principle X). Audit: ids, `status`, `skipReason`, counts. Merge:
`organizationId` → `re_point`. Erasure deletes the account's rows.

## 5. `product_review_request_consents` — `ProductReviewRequestConsent` (`@CustomerScoped()`) — PR E

The model of `newsletter_subscriber_consents` (`specs/196-newsletter-consents/` data-model §3), owned
here (research R-28).

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `customer_account_id` | uuid | no | The person who consented. |
| `granted_at` | timestamptz | no | |
| `source` | varchar(16) | no | `check (source in ('checkout','account'))` |
| `sales_channel_id` | uuid | no | The request channel the consent was given on. |
| `order_id` | uuid | yes | The order being placed, for `checkout`; by value. `check (order_id is null or source = 'checkout')` |
| `language` | varchar(16) | no | The language the text was shown in. |
| `text` | text | no | The consent text exactly as shown — the module's bundle copy in `language`, **override-resolved** (spec 206), ≤ 1 000 (research R-28). |
| `text_hash` | char(64) | no | SHA-256 hex of `text`; equal to the `textHash` the client displayed and sent, else no row is written (review S5). |
| `withdrawn_at` | timestamptz | yes | |
| `withdrawal_source` | varchar(16) | yes | `check (withdrawal_source in ('email_link','account'))`; `check ((withdrawn_at is null) = (withdrawal_source is null))` |
| `created_at` | timestamptz | no | |

Partial unique index `(customer_account_id) where withdrawn_at is null` — at most one active consent;
a grant while one is active writes nothing. Index `(customer_account_id, granted_at desc)`. Never
updated except the two withdrawal columns. Audit: ids, `source`, `withdrawalSource`, `language`,
`textHash` — never `text`. Kept while the account exists (they are the proof; research R-30). The
withdrawal columns are also written by the one ungated route while the module is off (ruling S4). Erasure deletes the account's rows (as `newsletter` does with a
subscriber's consents). No organisation column, so no merge participation.

## 6. Settings (`defineModuleSettingsManifest`, group `product_reviews`)

| Code | Type | Default | Scope | Notes |
| --- | --- | --- | --- | --- |
| `product_reviews.enabled` | boolean | `false` | platform | Activation control (OQ-5). |
| `product_reviews.channel_enabled` | boolean | `true` | per channel | FR-003. |
| `product_reviews.submission_policy` | string, enum `signed_in`, `verified_buyers` | `signed_in` | per channel | |
| `product_reviews.moderation_mode` | string, enum `manual`, `auto_approve_verified`, `auto_approve_all` | `manual` | per channel | |
| `product_reviews.channel_pool` | string, enum `own`, `shared` | `own` | per channel | Research R-7. |
| `product_reviews.language_display` | string, enum `all`, `page_language` | `all` | per channel | Research R-8. |
| `product_reviews.page_size` | number | `10` | per channel | Clamped 1–50 at read. |
| `product_reviews.listing_stars` | boolean | `true` | per channel | FR-037. |
| `product_reviews.verification_statement` | json `{ [language]: string ≤ 1000 }` | `{}` | per channel | FR-090, research R-27; a language not named shows the built-in default for the **effective** policy (the weakest the visible reviews were collected under). Validated at write through `settingWriteValidatorRegistry`, registered from a contribution boot hook. |
| `product_reviews.blocked_terms` | string_list | `[]` | platform | Research R-6. |
| `product_reviews.notify_pending` | boolean | `true` | platform | FR-025. |
| `product_reviews.requests_enabled` | boolean | `false` | per channel (order's) | PR E; consent required (OQ-3 ruling). |
| `product_reviews.request_trigger_status` | string | `completed` | platform | An order status code. |
| `product_reviews.request_delay_days` | number | `7` | platform | Clamped 0–90. |

Each ships `settingLabels.<code>.name` and `.description` (≤ 120 characters) in both bundles
(`module-i18n.md`). The settings are introduced in the PR that first reads them (A: activation; B:
moderation and display; C: listing stars, verification statement; E: requests). No setting refers to
the rating (FR-094; asserted by the manifest test). A change to any per-channel setting above drops
the storefront tag `product_reviews:all` (`settings.value_changed`, research R-19, review S6).

## 7. Validation summary (API-level, Zod in `packages/contracts/src/product-reviews.ts`)

| Field | Rule |
| --- | --- |
| `rating` | integer 1–5 |
| `title` | string ≤ 120 after trim, optional |
| `body` | string ≤ 5 000 after trim, optional |
| `displayName` | string 1–60 after trim, optional on create (defaulted), no `@` (e-mail guard) |
| `productId` | uuid |
| reject `reason` | required, closed set (§1); `other` requires `internalNote` |
| `internalNote` | ≤ 1 000 |
| redact | `reason` ∈ `personal_data`, `offensive`, `other` (+ `internalNote`); at least one of `title`, `body`, `displayName`; no `rating` key (`.strict()`) |
| consent grant | `source` ∈ `checkout`, `account`; `orderId` uuid only with `checkout`; `textHash` 64 lowercase hex, required |
| withdrawal `token` | 43 characters, base64url |
| `reply` | 1–2 000 after trim |
| report `reason` | closed set (§2) |
| bulk `ids` | 1–200 uuids, distinct |
| summaries `productIds` | 1–60 uuids |
| page | integer ≥ 1; size from the channel setting |

Request bodies are `.strict()`; no body carries `customerAccountId`, `organizationId`, `verified`,
`verificationBasis`, `status`, `salesChannelId`, `language` or a consent `text` — all are
server-derived.
