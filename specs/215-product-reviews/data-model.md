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
| `init` | A | `product_reviews`, `product_review_reports`, `product_review_rating_summaries` |
| `requests` | E | `product_review_requests`, `product_review_request_opt_outs` |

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
| `internal_note` | text | yes | Operator-only, `≤ 1000`. |
| `verified` | boolean | no | default `false`; computed (research R-5) or from the import column. |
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
| `created_at` | timestamptz | no | default `now()`; the **original** date for imports. |
| `updated_at` | timestamptz | no | |
| `version` | integer | no | default 1; optimistic concurrency for author edits and operator decisions (`VERSION_CONFLICT`). |

Indexes:

- `product_reviews_public_idx` on `(product_id, status, sales_channel_id, language, created_at desc)` —
  the PDP page read.
- `product_reviews_queue_idx` on `(status, status_changed_at)` — the moderation queue.
- `product_reviews_author_product_uq` **unique** on `(customer_account_id, product_id) where
  customer_account_id is not null` — FR-014.
- `product_reviews_author_idx` on `(customer_account_id, created_at)` — own list, rate limit.
- `product_reviews_organization_idx` on `(organization_id)` — scoped admins, merge.
- `product_reviews_external_uq` **unique** on `(external_source, external_id) where external_id is
  not null` — FR-053.
- `product_reviews_reported_idx` on `(open_report_count) where open_report_count > 0`.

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

- An author edit of `approved` or `rejected` → `pending` under `manual`; re-evaluated (FR-017) under
  automatic modes. A `pending` edit stays `pending` (or is approved by an automatic mode).
- Operator: `pending → approved | rejected`, `approved → rejected`, `rejected → approved`.
- Delete (author or operator) removes the row and cascades its reports.
- Erasure: nulls `customer_account_id`, `organization_id`, `display_name`; status unchanged.

Audit (`PRODUCT_REVIEW_AUDIT_KEYS`, `specs/conventions/audit-state.md` list 1): `id`, `productId`,
`salesChannelId`, `language`, `status`, `previousStatus`, `rejectionReason`, `verified`, `source`,
`version`, `openReportCount`, `changedFields`, and counts for batch Commands. Never `rating` (named in
`changedFields`), `title`, `body`, `displayName`, `internalNote`, `replyBody`, `customerAccountId`,
`organizationId`, `externalId`.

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

Unique `(product_review_id, customer_account_id)`. Index `(product_review_id, status)`.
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
| `updated_at` | timestamptz | no | |

Derived only (research R-10); recomputed for one product inside every Command that changes its
approved set, under `pg_advisory_xact_lock(hashtext('product_reviews:summary:' || product_id))`;
reconciled daily. Read for a channel: sum the rows whose `sales_channel_id` is in the channel's pool
(and whose `language` matches under `page_language`). Index `(sales_channel_id, product_id)` for the
listing batch read.

## 4. `product_review_requests` — `ProductReviewRequest` (`@CustomerScoped()`, with `organizationId`) — PR E

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK; also the e-mail `messageId`. |
| `order_id` | uuid | no | **unique** — one request per order (FR-060). |
| `customer_account_id` | uuid | no | The order's placing customer. |
| `organization_id` | uuid | no | The order's organisation. |
| `sales_channel_id` | uuid | no | The order's channel. |
| `status` | varchar(16) | no | `check (status in ('scheduled','sent','skipped','cancelled'))` |
| `skip_reason` | varchar(32) | yes | `check (skip_reason in ('opted_out','order_cancelled','late','nothing_to_review','disabled','no_recipient'))`; set iff `status in ('skipped','cancelled')` |
| `due_at` | timestamptz | no | |
| `sent_at` | timestamptz | yes | |
| `opt_out_token_hash` | char(64) | no | SHA-256 hex of a random 32-byte token; **unique**. |
| `created_at`, `updated_at` | timestamptz | no | |

Index `(status, due_at) where status = 'scheduled'`. The sweep claims rows with
`select … for update skip locked` (Principle X). Audit: ids, `status`, `skipReason`, counts. Merge:
`organizationId` → `re_point`. Erasure deletes the account's rows.

## 5. `product_review_request_opt_outs` — `ProductReviewRequestOptOut` (`@CustomerScoped()`) — PR E

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `customer_account_id` | uuid | no | PK |
| `source` | varchar(16) | no | `check (source in ('email_link','account'))` |
| `created_at` | timestamptz | no | |

Opting back in (account switch) deletes the row. Erasure deletes it. No organisation column, so no
merge participation.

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
| `product_reviews.blocked_terms` | string_list | `[]` | platform | Research R-6. |
| `product_reviews.notify_pending` | boolean | `true` | platform | FR-025. |
| `product_reviews.requests_enabled` | boolean | `false` | per channel (order's) | PR E, OQ-3. |
| `product_reviews.request_trigger_status` | string | `completed` | platform | An order status code. |
| `product_reviews.request_delay_days` | number | `7` | platform | Clamped 0–90. |

Each ships `settingLabels.<code>.name` and `.description` (≤ 120 characters) in both bundles
(`module-i18n.md`). The settings are introduced in the PR that first reads them (A: activation; B:
moderation and display; C: listing stars; E: requests).

## 7. Validation summary (API-level, Zod in `packages/contracts/src/product-reviews.ts`)

| Field | Rule |
| --- | --- |
| `rating` | integer 1–5 |
| `title` | string ≤ 120 after trim, optional |
| `body` | string ≤ 5 000 after trim, optional |
| `displayName` | string 1–60 after trim, optional on create (defaulted), no `@` (e-mail guard) |
| `productId` | uuid |
| reject `reason` | closed set (§1) |
| `internalNote` | ≤ 1 000 |
| `reply` | 1–2 000 after trim |
| report `reason` | closed set (§2) |
| bulk `ids` | 1–200 uuids, distinct |
| summaries `productIds` | 1–60 uuids |
| page | integer ≥ 1; size from the channel setting |

Request bodies are `.strict()`; no body carries `customerAccountId`, `organizationId`, `verified`,
`status`, `salesChannelId` or `language` — all are server-derived.
