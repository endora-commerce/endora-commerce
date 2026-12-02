---
"@endora-commerce/contracts": minor
---

New `ORDER_HOOKABLE_ACTIONS` (issue #1887): the order placement's hookable action,
`ORDER_HOOKABLE_ACTIONS.place` — action `order.place`, object type `order`, phases `beforeCommit`
and `afterCommit`. Register a command hook on it with `orders` among your module's dependencies.

- `OrderPlaceHookData` (the `beforeCommit` data): `origin`, `orderId`, `organizationId`,
  `salesChannelId`, `currency` and `appliedPromotions` (`{ promotionId, couponId }[]`, in
  application order).
- `OrderPlaceOutbox` (the `afterCommit` row): `origin`, `orderId`, `organizationId`,
  `salesChannelId`, `promotionIds` and `couponIds` — ids only; the two arrays are index-aligned.
- `OrderPlaceOrigin`: `'storefront' | 'on_behalf' | 'api_key' | 'integration'` — `integration` is a
  placement with no buyer, impersonating administrator or API key acting (a `system` actor, or an
  administrator's queued job). More origins may be added; a hook must not assume the list is
  complete.
- `OrderPlaceAppliedPromotion`: `{ promotionId, couponId }`.

Additions only; nothing to change in existing code.
