# Contract: the *Product reviews* CSV and the Magento 2 mapping

Entity slug in the import/export centre: `product-reviews`. Parsing, upload limits, dry run, row
numbering and the spreadsheet-cell guard are the centre's (`packages/modules/import_export/`); the
adapter maps columns and `productReviewImportPort` validates against stored data.

## 1. Columns

| Column | Required | Rule | Refusal |
| --- | --- | --- | --- |
| `sku` | yes | A product SKU or a variant SKU (resolved to its product). | `unknown sku: …` |
| `rating` | yes | Integer 1–5 (a decimal is rounded half up, then checked). | `invalid rating: …` |
| `title` | no | ≤ 120 characters after trim. | `title too long` |
| `body` | no | ≤ 5 000 characters after trim. | `body too long` |
| `author_name` | no | ≤ 60; empty → *Anonymous customer*; a value containing `@` is refused. | `invalid author_name` |
| `created_at` | yes | ISO 8601 date or date-time; not in the future. | `invalid created_at: …` |
| `language` | yes | A language the row's channel offers (primary-language match). | `language not offered by channel: …` |
| `channel` | yes | A sales channel **code**. | `unknown channel: …` |
| `status` | no | `approved` (default) \| `pending` \| `rejected`. Rejected rows get reason `other`. | `invalid status: …` |
| `verified_at_source` | no | `true` \| `false` (default `false`). The operator attests that the previous shop verified the purchase; `true` → *Verified purchase (previous shop)*, otherwise *Imported, not verified* (FR-092). Never matched against this shop's orders. | `invalid verified_at_source: …` |
| `source` | no | ≤ 64, `[a-z0-9_-]`; required when `external_id` is set. | `source required with external_id` |
| `external_id` | no | ≤ 128. With `source`, makes the row idempotent. | — (duplicates are skipped and counted) |
| `reply` | no | ≤ 2 000. | `reply too long` |
| `reply_at` | no | ISO 8601; defaults to `created_at` when `reply` is set. | `invalid reply_at: …` |

Imported reviews: `source = 'import'`, no author account, `external_source`/`external_id` from
`source`/`external_id`. A product may receive several imported reviews (FR-014's one-per-customer
rule applies only to authored reviews). Batches of ≤ 500 rows, one `product_review.import` Command
each; summaries of touched products recomputed at the end of each batch.

Export writes the same header; `source`/`external_id` export the stored provenance (`storefront`
reviews export `source = endora`, `external_id` = review id), so an export re-imported elsewhere is
idempotent too. `verified_at_source` exports `true` for a review verified by an order here or at its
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
