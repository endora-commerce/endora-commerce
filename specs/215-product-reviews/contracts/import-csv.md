# Contract: the *Product reviews* CSV and the Magento 2 mapping

Entity slug in the import/export centre: `product-reviews`. Parsing, upload limits, dry run, row
numbering and the spreadsheet-cell guard are the centre's (`packages/modules/import_export/`); the
adapter reads the header, the cells and the row count (at most 20 000 rows, 10 MiB), and
`productReviewImportPort` judges every value.

*Implemented 2026-12-23.* Each refusal is a code of `PRODUCT_REVIEW_IMPORT_REFUSALS`
(`packages/contracts/src/product-reviews.ts`), in the order the checks run, with a sentence of the
module's bundle in the caller's language; the *Refusal* column below says what each means. A refused
row does not stop the others. The report lists the first 5 000 refused rows and counts the rest, as
the URL redirects report does.

## 1. Columns

| Column | Required | Rule | Refusal |
| --- | --- | --- | --- |
| `sku` | yes | A product SKU or a variant SKU (resolved to its product). | `unknown sku: …` |
| `rating` | yes | Integer 1–5 (a decimal is rounded half up, then checked). | `invalid rating: …` |
| `title` | no | ≤ 120 characters after trim. | `title too long` |
| `body` | no | ≤ 5 000 characters after trim. | `body too long` |
| `author_name` | no | ≤ 60; empty → *Anonymous customer*; a value containing `@` is refused. | `invalid author_name` |
| `created_at` | yes | ISO 8601 date or date-time; not in the future. A date alone may be up to today's date in the time zone furthest ahead (UTC+14) and is stored as no later than the import. An offset may be `+01:00`, `+0100` or `+01`. | `invalid created_at: …` |
| `language` | yes | A language the row's channel offers (an exact match first, then the primary language). | `language not offered by channel: …` |
| `channel` | yes | A sales channel **code**. | `unknown channel: …` |
| `status` | no | `approved` (default) \| `pending` \| `rejected`. Rejected rows get reason `other` and the system internal note *"Rejected in the source system; imported."* (FR-021, review N6). | `invalid status: …` |
| `verified_at_source` | no | `true` \| `false` (default `false`). The operator attests that the previous shop verified the purchase and holds the evidence (FR-095); `true` → *Verified purchase (previous shop)*, otherwise *Imported, not verified* (FR-092). Never matched against this shop's orders. Refused on a row without `source` and `external_id` (review S10). | `invalid verified_at_source: …`; `verified_at_source requires source and external_id` |
| `source` | **yes** | ≤ 64, `[a-z0-9_-]` (review S11). | `source required` |
| `external_id` | **yes** | ≤ 128. With `source`, makes every row idempotent (SC-006). A row with `source = endora` whose `external_id` is the id of an existing review of this instance is a duplicate too. | `external_id required`; duplicates are skipped and counted |
| `reply` | no | ≤ 2 000. | `reply too long` |
| `reply_at` | no | ISO 8601, not in the future; defaults to `created_at` when `reply` is set, ignored without one. | `invalid reply_at: …` |

Imported reviews: `source = 'import'`, no author account, `external_source`/`external_id` from
`source`/`external_id`. A product may receive several imported reviews (FR-014's one-per-customer
rule applies only to authored reviews). Batches of ≤ 500 rows, one `product_review.import` Command
each, whose audit state counts `{ imported, duplicates, verifiedAtSource, notVerified }` (review S10);
summaries of touched products recomputed at the end of each batch in ascending `product_id` order
(review N2), then each touched product's storefront tag revalidated (review S6).

**Who may import and export (reviews S8, S9).** The adapter declares
`refusedToNarrowedProductScopes: true` (spec 202): an administrator whose product visibility is
narrowed is refused both directions `403`. Export runs under the caller's tenant context: an
organisation-scoped administrator exports only reviews of the organisations they reach, and no
authorless (imported or anonymised) row. Import writes authorless rows no organisation scope can own,
so an organisation-scoped administrator is refused `403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY` before a
row is read. Contract tests cover the three cases (T091a).

Export writes the same header; `source`/`external_id` export the stored provenance (`storefront`
reviews export `source = endora`, `external_id` = review id), so an export re-imported elsewhere is
idempotent too, and re-imported into the same instance is a no-op (every row a duplicate). `verified_at_source` exports `true` for a review verified by an order here or at its
source, `false` otherwise.

## 2. Magento 2 mapping (for the module documentation)

| Magento 2 | CSV column | Note |
| --- | --- | --- |
| `review.review_id` | `external_id` | with `source = magento2` |
| `review.created_at` | `created_at` | stored UTC |
| `review.entity_pk_value` → `catalog_product_entity.sku` | `sku` | `review.entity_id` must be the *product* review entity (`review_entity.entity_code = 'product'`) |
| `review.status_id` 1 / 2 / 3 | `status` `approved` / `pending` / `rejected` | `review_status` table |
| `review_detail.title` | `title` | |
| `review_detail.detail` | `body` | |
| `review_detail.nickname` | `author_name` | |
| `review_detail.store_id` | `channel`, `language` | via the operator's store → channel code map and the store's locale (`core_config_data` `general/locale/code`) |
| `rating_option_vote.value` (per `rating_id`) | `rating` | **average** of the review's votes, rounded half up |
| `review_store` | — | visibility in several stores is not copied; choose channel pools instead (research R-7) |
| — | `verified_at_source` | Magento core has no verified flag; leave `false` (the reviews show *Imported, not verified*) |

Example query (MySQL 8) given in the docs:

```sql
SELECT p.sku,
       ROUND(AVG(v.value)) AS rating,
       d.title, d.detail AS body, d.nickname AS author_name,
       DATE_FORMAT(r.created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at,
       :language AS language, :channel AS channel,
       CASE r.status_id WHEN 1 THEN 'approved' WHEN 2 THEN 'pending' ELSE 'rejected' END AS status,
       'false' AS verified_at_source, 'magento2' AS source, r.review_id AS external_id,
       '' AS reply, '' AS reply_at
FROM review r
JOIN review_entity e ON e.entity_id = r.entity_id AND e.entity_code = 'product'
JOIN review_detail d ON d.review_id = r.review_id
JOIN catalog_product_entity p ON p.entity_id = r.entity_pk_value
LEFT JOIN rating_option_vote v ON v.review_id = r.review_id
WHERE d.store_id = :store_id
GROUP BY r.review_id, p.sku, d.title, d.detail, d.nickname, r.created_at, r.status_id;
```

(Run once per Magento store view, with that store's language and the target channel code.)
