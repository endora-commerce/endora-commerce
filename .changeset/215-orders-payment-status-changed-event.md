---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': minor
---

New in-process event `order.payment_status_changed.v1` (`ORDER_PAYMENT_STATUS_CHANGED_EVENT`, payload `OrderPaymentStatusChangedEventV1` with its Zod schema): `{ eventId, occurredAt, orderId, organizationId, salesChannelId, from, to, actor }`, where `from` and `to` are `PaymentStatus` and `actor` is `'admin' | 'system'`. `orders` emits it once an operator's payment-status change (the `order.payment_status_transition` Command, reached by `POST /api/v1/admin/orders/:id/payment-status` and `orderCommandPort.applyPaymentStatus`) has committed and moved the status. A no-op request and a refused change emit nothing; payment-gateway settlement stays announced by the `payments` events. Not offered to outbound webhooks.
