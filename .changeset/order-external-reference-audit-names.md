---
"@endora-commerce/mod-orders": patch
---

`order.external_reference.set` (the Command `orderCommandPort.setExternalReference` runs) records
the change by name. `stateBefore` is `{ system, state }`, or `null` for a first entry; `stateAfter`
is `{ system, state, changedFields }`, where `changedFields` lists, sorted, what changed among
`system`, `reference`, `state` and `message`. The outside system's reference and the message are
no longer in the entry; they stay on the order and are read through `orderExternalReferencePort`
or the admin order detail. `ORDER_AUDIT_KEYS` gains `system`, `state` and `changedFields`. Entries
recorded before this release are left as they are. A write that changes nothing still records
nothing.
