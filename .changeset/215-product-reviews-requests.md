---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` (still **off** by default) can ask customers by e-mail to review what they ordered. The setting *Ask for reviews by e-mail* (`product_reviews.requests_enabled`) is **off** on every sales channel, and an e-mail goes only to a customer who agreed to it beforehand, on the same channel.

- A signed-in customer agrees with an optional, unticked box at the checkout or in **My reviews**, and withdraws there, on the *E-mail consents* page or with the link in each e-mail. The consent is stored in the register of `customer_accounts`; giving one from a session opened on the customer's behalf is refused.
- When an order reaches `product_reviews.request_trigger_status` (`completed`), one request is scheduled for `product_reviews.request_delay_days` (7) days later. Just before sending, the consent, the settings, the order, the products (only those whose purchase would count as verified) and the account are checked again; an order that is not paid by then, such as one paid on delivery and not marked as paid, gets no request, also when it is paid later; a request more than 14 days overdue is closed. The sweep runs every 15 minutes on the queue `product-reviews-requests`.
- The e-mail is the new transactional e-mail `product_review_request` (English and Polish), editable per channel and language.
- New routes: `GET`, `POST` and `DELETE /api/v1/me/product-reviews/request-consent`.
- A review request is deleted 180 days after it was sent or closed and with the customer's anonymisation, and moves with its organization in a merge.

Writing, editing and deleting a review now share one limit of 60 requests an hour per account in each API process. Before, each of the three routes had its own 60.

**Upgrade note.** The migration creates one empty table, `product_review_requests`. Before switching the requests on, state the sender's legal name and the privacy policy address of each channel in **Settings → E-mail consents**; without both nobody is asked and nothing is sent, and the settings screen says so beside the switch. The e-mail's links need the storefront's address, `sales_channels.storefront_url` or `STOREFRONT_BASE_URL`; without one the requests wait, as they do while the e-mail is deactivated or no mail server is configured. With `MAIL_DRIVER=console` a request is written to the log and closed as `logged`, not as sent. `product_reviews.request_delay_days` takes whole numbers from 0 to 90 and refuses others. A storefront of your own shows no box until you copy the field and its call after the placement.
