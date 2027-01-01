---
"@endora-commerce/mod-orders": minor
---

`OrderReadPort.listStatusDefinitions()` answers the configured order statuses in lifecycle order, and a status definition says whether it is terminal (#3976). When a payment or a shipment asks for the status its method names and the order cannot go there — the status no longer exists, or no configured path leads there — the order stays where it is and gets an internal note in its history, once per order, source, target and starting status, and not when the order is already past the target. The note is never shown to the buyer or sent by e-mail; the admin order page reads it in the admin's language. The first status of a new order is checked against the configured statuses, not the seeded list, and `orders` no longer reads `paymentOrderStatusRegistry`.
