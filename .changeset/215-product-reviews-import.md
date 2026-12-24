---
"@endora-commerce/mod-product-reviews": minor
"@endora-commerce/mod-import-export": minor
---

While `product_reviews` is on, the import/export centre offers **Product reviews** (`GET /api/v1/admin/export/product-reviews.csv`, `POST /api/v1/admin/import/product-reviews`, up to 20,000 rows and 10 MiB).

- The import is checked first and applied second. A refused row is reported with its number and reason and does not stop the others. A review with the same `source` and `external_id` is never imported twice.
- An imported `approved` review is shown at once, without the check for links and words that hold a review. Import reviews nobody has moderated as `pending`.
- An imported review keeps its date, has no customer account and is shown as *Verified purchase (previous shop)* or *Imported, not verified*.
- The export needs `product_reviews:read`; the import needs the new permission `product_reviews:import`, which only a role with every permission holds after the upgrade. An administrator limited to some products is refused both, and one limited to some organizations is refused the import with `403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY`.
- `product_reviews` publishes the port `productReviewImportPort`. Each batch of 500 rows is one audited Command `product_review.import`, whose entry holds counts only.
