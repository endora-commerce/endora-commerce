---
"@endora-commerce/mod-product-reviews": minor
---

New module `@endora-commerce/mod-product-reviews` (module id `product_reviews`, **off** by default): customers' ratings and reviews of products (`specs/215-product-reviews/`). This release ships its foundation and nothing a shopper or an operator can see: no route, screen, permission or palette action.

- Four tables of its own, created by `module:install product_reviews`: the reviews, the abuse reports about them, the rating summaries per product, sales channel and language, and the log the author's rate limit reads. No foreign key leaves the module.
- Rating summaries are recounted from the approved reviews inside the writing transaction, never adjusted, and a daily job repairs one that drifted.
- The reviews of an anonymised customer account lose the name, the attribution and the order; the rating, the text and the verification marker stay (`product_review.erase_personal_data`, a declared erasure). Accounts anonymised while the module was off are caught up by the daily job.
- The same job deletes resolved reports after 180 days, clears a rejected review's internal note after 365 days and empties the rate-limit log after 24 hours. It runs on the queue `product-reviews-maintenance`.
- In an Organization merge the reviews and reports move to the surviving organization (`product_review.merge_reassign`).

To add it to an instance, install the package and run `module:install product_reviews`.
