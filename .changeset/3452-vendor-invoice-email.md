---
'@endora-commerce/mod-invoices': minor
---

An invoice whose number the accounting system assigns is e-mailed when the number arrives only while `invoices.email.send_on_issue` is on for its sales channel (issue #3452). **Change of behaviour:** it was sent whatever the setting said. A shop that relied on it turns the setting on.
