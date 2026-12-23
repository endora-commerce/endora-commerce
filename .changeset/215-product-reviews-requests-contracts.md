---
"@endora-commerce/contracts": minor
---

Adds the shapes of the review requests of `product_reviews`: `productReviewRequestConsentStateSchema`, `productReviewRequestConsentGrantSchema`, `PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE`, `PRODUCT_REVIEW_REQUEST_STATUSES`, `PRODUCT_REVIEW_REQUEST_SKIP_REASONS`, three setting codes in `PRODUCT_REVIEWS_SETTING_CODES` and the error code `PRODUCT_REVIEW_REQUESTS_NOT_OFFERED`.

`CommunicationConsentPurpose.resolveText` and `CommunicationConsentPort.state` take the sales channel beside the language (`CommunicationConsentTextScope`), so a purpose can word its text per channel. Both ports are new in this release.
