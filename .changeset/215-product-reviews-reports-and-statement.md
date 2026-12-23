---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` (still **off** by default, and still without a storefront page):

- Signed-in customers can report a published review: `POST /api/v1/product-reviews/:id/reports` with a reason (`spam`, `offensive`, `off_topic`, `personal_data`, `other`) answers `204`. One report per customer and review; a repeat answers `204` and writes nothing. A review the customer cannot see on the request channel answers `404 PRODUCT_REVIEW_NOT_FOUND`, the author `422 PRODUCT_REVIEW_OWN_REVIEW`, a session opened on the customer's behalf `403 PRODUCT_REVIEW_ON_BEHALF_REFUSED`. A report hides nothing; it raises the review's open report count, and the review screens never show who reported (the audit log records the acting customer, as for every customer write). An account can send 60 reports an hour. Eligibility now answers `canReport: true` for a signed-in customer on a channel that offers reviews.
- New per-channel setting `product_reviews.verification_statement`: the shop's own review verification statement, a JSON object of language code → text of up to 1,000 characters, checked when saved. The public product read answers it as `verificationStatement` for the page language (exact language first, then the main language), or `null` to show the built-in statement. A stored value that is not this shape reads as no statement and is logged. A change of it drops the storefront's cached reviews.
