---
"@endora-commerce/contracts": minor
---

Adds the vocabulary of the new `product_reviews` module: the closed lists of review statuses, sources, rejection, report and redaction reasons and verification bases with their Zod enums and types; `PRODUCT_REVIEW_EVENTS` with a strict payload schema per event (`PRODUCT_REVIEW_EVENT_SCHEMAS`), which carries ids and codes and refuses a review's text; `PRODUCT_REVIEWS_SETTING_CODES`; and `PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS` beside the other modules' storefront cache tags. No module emits the events yet.
