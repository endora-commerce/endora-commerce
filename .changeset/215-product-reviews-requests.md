---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` (still **off** by default) can ask customers by e-mail to review what they ordered. The setting *Ask for reviews by e-mail* (`product_reviews.requests_enabled`) is **off** on every sales channel, and an e-mail goes only to a customer who agreed to it beforehand.

- A signed-in customer agrees with an optional, unticked box at the checkout or in **My reviews**, and withdraws there, on the *E-mail consents* page or with the link in each e-mail. The consent is stored in the register of `customer_accounts`; giving one from a session opened on the customer's behalf is refused.
- When an order reaches `product_reviews.request_trigger_status` (`completed`), one request is scheduled for `product_reviews.request_delay_days` (7) days later. Just before sending, the consent, the settings, the order, the products and the account are checked again; a request more than 14 days overdue is closed. The sweep runs every 15 minutes on the queue `product-reviews-requests`.
- The e-mail is the new transactional e-mail `product_review_request` (English and Polish), editable per channel and language.
- New routes: `GET`, `POST` and `DELETE /api/v1/me/product-reviews/request-consent`.
- A review request is deleted 180 days after it was sent or closed and with the customer's anonymisation, and moves with its organization in a merge.

The limit of 60 author writes an hour is now explicitly one limiter for the three write routes; it counts as before.

**Upgrade note.** The migration creates one empty table, `product_review_requests`. The e-mail's links need the storefront's address, `sales_channels.storefront_url` or `STOREFRONT_BASE_URL`; without one the requests wait, as they do while the e-mail is deactivated. A storefront of your own shows no box until you copy the field and its call after the placement.
