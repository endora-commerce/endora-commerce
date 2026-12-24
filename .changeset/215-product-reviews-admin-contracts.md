---
"@endora-commerce/contracts": minor
---

Adds the admin API shapes of the `product_reviews` module: `productReviewAdminListQuerySchema` (the pending queue refuses a rating filter and a rating sort, and lists the oldest first), `productReviewAdminRowSchema` (with `verificationLost`: the purchase was confirmed once and is not any more), `productReviewAdminListResponseSchema`, `productReviewAdminReportSchema`, `productReviewAdminDetailSchema`, `productReviewAdminSummariesQuerySchema` and `productReviewAdminSummariesResponseSchema` for reading; `productReviewApproveInputSchema`, `productReviewRejectInputSchema`, `productReviewBulkModerateInputSchema` (1–200 distinct reviews, each `{ id, expectedVersion }`, `PRODUCT_REVIEW_BULK_MAX_IDS`), `productReviewBulkModerateResponseSchema`, `productReviewRedactInputSchema` and `productReviewReplyInputSchema` for writing. Also adds `PRODUCT_REVIEWS_PERMISSIONS`, `PRODUCT_REVIEW_ADMIN_SORTS`, the setting code `product_reviews.notify_pending`, and the error codes `PRODUCT_REVIEW_INVALID_TRANSITION` and `PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`.

`productReviewEligibilitySchema.defaultDisplayName` is now nullable: an account without a name is proposed none.
