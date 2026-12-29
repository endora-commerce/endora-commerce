---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-returns': minor
---

A consumer's withdrawal is refunded the way they paid, and waits only for goods that were sent (issue #905).

- A refund by another payment method than the order was paid with needs the consumer's consent, given in the shop or recorded by an operator with its date and source. Without it the settlement answers `422 RETURN_REFUND_METHOD_CONSENT_REQUIRED`; an id that names no payment method answers `422 RETURN_REFUND_METHOD_UNKNOWN`. The settlement form says what is missing and records the consent. When the order's own method cannot carry money back, the form says that choosing it means cash handed back in person. A settlement already started can be finished.
- The refund deadline waits for the goods unless nothing had left the shop: nobody had worked on the order and it had no shipment. Before, it did not wait on any order that was not completed yet, also when its parcel was on the way.
- *No goods are coming back* on the case, with a reason, and *Goods are coming back* correct it. New: `PUT /api/v1/admin/returns/:id/goods-not-expected`, `reimbursement.goodsStatement` of the admin's return detail, and the action `return_case.goods_not_expected.set` in the audit log.
- Two days before the deadline the bell asks once whether goods are coming back, while nobody has said and none are recorded as received.
- The customer sees on the page of the case that they have nothing to send back (`nothingToSendBack`), and the e-mail about its approval follows the same fact.
- The order's return context answers `notStartedByShop`.
