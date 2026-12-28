---
'@endora-commerce/mod-payments': minor
---

New setting `payments.status_email_recipients`: up to 10 addresses of the shop that get a copy of every payment e-mail, also when the customer has no address. Empty by default, so an upgrade sends nothing new. These people see the customer's data. A deployment's own `paymentEmailSender` is called for the copies too, with `meta.copy` set to `true`; leave links that work without signing in out of them.
