---
"@endora-commerce/contracts": minor
---

**Breaking.** Issue #3976, owner's ruling D-307 — see *`OrderStatusRegistry` is removed; `OrderReadPort` lists the statuses* in the 0.119.0 upgrade notes.

- `OrderStatusRegistry` is removed, with the `paymentOrderStatusRegistry` and `shippingOrderStatusRegistry` container names. Resolve `orderReadPort` and call `listStatusDefinitions()` instead.
- `OrderReadPort.listStatusDefinitions(): Promise<OrderStatusDefinitionRecord[]>` is a new required method: the configured order statuses in lifecycle order. An implementation or a full test double of `OrderReadPort` must add it, and every `OrderStatusDefinitionRecord` it builds gains `isTerminal: boolean`.
- `OrderStatusOption` (and `orderStatusOptionSchema`) loses `label`; it is `{ code, name, defaultName, isTerminal }`, and `adminOrderStatusListResponseSchema` describes the `GET /api/v1/admin/order-statuses` answer.
- `orderStatusName(status, language, code?)` and `OrderStatusNames` moved here from the orders admin. A blank name is now skipped like an empty one.
- `OrderCommentSystemNote` is a union on `kind`: `orderCommentCarrySkipNoteSchema` (`custom_field_carry_skipped`) or the new `orderCommentAutomaticStatusNoteSchema` (`automatic_status_not_applied`), so `OrderCommandPort.addComment` can return either. Narrow on `kind` before reading `source` or `skipped`.
- `orderStatusReferenceRefusal(references, known)`, with `OrderStatusReference`, `KnownOrderStatuses` and `OrderStatusReferenceRefusal`: the rules for which order statuses a payment or delivery method save may store, shared by both method modules.
- New error code `ORDER_STATUSES_UNAVAILABLE`.
