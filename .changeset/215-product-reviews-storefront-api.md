---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` serves its storefront API (still **off** by default, and still without an admin screen or a storefront page):

- Anyone: `GET /api/v1/product-reviews/products/:productId` (a product's approved reviews with their counts, on the request channel's pool and language rule) and `GET /api/v1/product-reviews/summaries?productIds=` (count and average for product lists). An unavailable product answers as an unknown one, and no answer names an account or organisation.
- Signed-in customer: eligibility, `POST /api/v1/product-reviews`, and `GET`/`PATCH`/`DELETE /api/v1/me/product-reviews[/:id]`. One review per product across channels; 30 writes per account in 24 hours, submits, edits and deletes together, held under concurrency by a per-account lock; a *Verified purchase* marker from the author's paid or deferred-payment orders, not cancelled, refunded or fully returned (a complaint settled with money, in part or in full, keeps it, whichever way the money went back), re-checked at every edit. Reads `returns` when it is present and degrades without it.
- A session an administrator opened on a customer's behalf reads reviews but cannot write, edit or delete one: `403 PRODUCT_REVIEW_ON_BEHALF_REFUSED`.
- New per-channel settings: `channel_enabled`, `submission_policy`, `moderation_mode` (default: every review waits for the shop), `channel_pool`, `language_display`, `page_size`, `listing_stars`, and the platform-wide `blocked_terms`. A link or a blocked term holds a review for the shop; the rating decides nothing.
- The internal note the retention job clears on an old rejected review now moves the review's `version`, so a stale edit cannot write it back.

Every route answers `503 MODULE_DISABLED` while the module is off.
