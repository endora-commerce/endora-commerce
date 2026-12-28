---
'@endora-commerce/mod-shipments': minor
---

New setting `shipments.created_email_recipients`: up to 10 addresses of the shop that get a copy of every shipment e-mail, also when the customer has no address. Empty by default, so an upgrade sends nothing new. These people see the customer's data. A deployment's own `shipmentEmailSender` is called for the copies too, with `meta.copy` set to `true`; leave links that work without signing in out of them.
