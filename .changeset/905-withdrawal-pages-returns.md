---
'@endora-commerce/mod-returns': minor
---

The storefront has the consumer's withdrawal from a contract (#905): a button on the page of the order, the link of the order confirmation e-mail, and `/withdraw` from the footer. The form, its summary and the receipt work without JavaScript. An account that moved to another organization still opens, answers and cancels the withdrawal it sent.

**A CMS page with the address `/withdraw` is no longer shown;** give it another one. **A URL redirect rule whose old address starts with `/withdraw` no longer redirects,** and the list of rules does not say so: give it another old address or delete it. A shop with its own storefront builds the function on `GET` and `POST /api/v1/orders/:orderId/withdrawal`: the e-mail's link leads to `/orders/<id>/withdraw`.
