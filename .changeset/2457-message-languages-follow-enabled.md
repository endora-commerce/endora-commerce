---
"@endora-commerce/mod-pwa": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-transactional-emails": patch
---

Messages composed outside a request follow every enabled language, not only English and Polish:
the order status push (`pwa`) and the quote request push (`quote_requests`), the order
confirmation written in code (`orders`), the contact-form e-mail (`cms`), the shop and submitter
e-mails of a form (`forms`) and the sample values of the transactional e-mail preview
(`transactional_emails`) are worded in the primary language of the reader's language when that is
enabled, and in English otherwise. An order status in a push is named in the operator-text order:
the push's language, the same primary language, the status's default name, English, then the
code; the contact-form e-mail names the channel the same way. The invoice PDF labels take any
enabled language too (`invoices`); invoices are still printed in Polish.
