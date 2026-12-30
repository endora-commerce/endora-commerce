---
"@endora-commerce/mod-payments": patch
"@endora-commerce/mod-i18n": patch
---

Small faults on the way through the shop (#3820).

- The payment-status e-mail tells the customer of a payment that did not go through in the shop's own words. `payment.failureReason` now holds the text `email.paymentFailureReason` in the e-mail's language, also in a template you saved yourself; the gateway's code stays on the payment, for the operator. If you want another sentence, override that text.
- An organization that may not order is told to contact its account manager, whether it is suspended or not active yet.
- Storefront: the checkout's address and company fields keep a visible name and offer the browser's saved address, and a field that needs an answer is no longer hidden behind the header. The sign-in page links to registration without a company and to the complaint without an account, where the shop has them on. "Add to cart" keeps the keyboard focus.
