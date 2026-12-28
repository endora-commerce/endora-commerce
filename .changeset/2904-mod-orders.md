---
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-i18n": patch
---

An order marked *refunded* by mistake can be put right. The order page has *Withdraw the refunded mark* for whoever may set it (`orders:write`): the order is paid again, the audit log records who did it (`order.refund_mark_withdraw`), and `order.payment_status_changed.v1` is announced with `from: refunded`, `to: paid`. A handler of that event that assumed nothing follows `refunded` should allow for it. An order whose payment was refunded in full through the gateway is refused.

Before the mark is set, the dialog shows what was received, what was refunded, what a return kept as damages or a fee, and what the mark adds. It warns when something was kept or the goods were not all returned. The mark itself means what it did: the whole amount received was given back.

New routes: `GET` and `DELETE /api/v1/admin/orders/:id/refund-mark` (#2904).
