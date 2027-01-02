---
"@endora-commerce/mod-orders": minor
---

Deleting an order status that a payment or delivery method moves orders to answers `409 ORDER_STATUS_IN_USE` with the token `methods` (#3976): `details.references` names each method and field, the sentence is in the operator's language, and the admin Order statuses screen lists the methods. Inactive methods count; a module that is switched off contributes nothing. `orders` imports neither method module: both push a source into its `orderStatusReferenceRegistry`.

The status a new order starts in is read again when the order is written, so a status deleted meanwhile, in another process too, is not used and the order starts in `new`; a delete and a placement at the same moment cannot both win. A payment method saved earlier with a final (`isTerminal`) pending status, such as `completed` or `cancelled`, now places its orders in `new` instead of straight into that status, past the transitions that move stock and credit; the method list keeps its warning.
