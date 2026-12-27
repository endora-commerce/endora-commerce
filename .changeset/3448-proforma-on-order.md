---
'@endora-commerce/mod-invoices': minor
---

A new setting per sales channel, *Proforma for bank transfer orders* (`invoices.proforma.issue_on_order`, off by default), issues the proforma of an order placed with a bank transfer. It is issued after the order is saved, before the confirmation e-mail, and tried again by an `afterCommit` handler of `order.place` if that fails. A failure never fails the order (issue #3448).
