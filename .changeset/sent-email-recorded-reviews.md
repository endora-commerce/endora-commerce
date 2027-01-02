---
"@endora-commerce/mod-product-reviews": patch
---

A review request whose e-mail was sent is recorded as sent also when a later step fails, so the customer does not get it twice. The update adds the column `sending_since` to `product_review_requests`, filled while an e-mail is being sent.
