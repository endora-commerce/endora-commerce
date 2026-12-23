---
"@endora-commerce/contracts": minor
---

Adds the storefront API shapes of the `product_reviews` module, every one `.strict()`: `productReviewPublicSchema`, `productReviewSummarySchema`, `productReviewsPageSchema` and `productReviewsPageQuerySchema` for a product's public reviews; `productReviewSummariesQuerySchema` (1–60 ids, `PRODUCT_REVIEW_SUMMARIES_MAX_IDS`) and `productReviewSummariesResponseSchema` for product lists; `productReviewEligibilitySchema`, `productReviewCreateInputSchema`, `productReviewUpdateInputSchema`, `productReviewOwnSchema` and `productReviewOwnPageSchema` for the signed-in customer. No input schema accepts the author, organisation, sales channel, language, status or verification.

Also adds the per-channel setting codes to `PRODUCT_REVIEWS_SETTING_CODES` with their enums (`PRODUCT_REVIEW_SUBMISSION_POLICIES`, `PRODUCT_REVIEW_MODERATION_MODES`, `PRODUCT_REVIEW_CHANNEL_POOLS`, `PRODUCT_REVIEW_LANGUAGE_DISPLAYS`), the frozen `PRODUCT_REVIEW_VERIFICATION_RULE` (what removes and what keeps a verified-purchase marker), and the error codes `PRODUCT_REVIEW_NOT_FOUND`, `PRODUCT_REVIEW_ALREADY_EXISTS`, `PRODUCT_REVIEW_PURCHASE_REQUIRED`, `PRODUCT_REVIEW_RATE_LIMITED`, `PRODUCT_REVIEWS_NOT_OFFERED` and `PRODUCT_REVIEW_ON_BEHALF_REFUSED`.
