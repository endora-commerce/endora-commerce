---
"@endora-commerce/mod-catalog": patch
---

A variant create, update or delete — through the admin variant routes or through `catalogProductCommandPort.createVariant`, `updateVariant` and `deleteVariant` — announces `product.updated.v1` with `changedFields: ['variants']` as part of the write: once the variant is saved, and before the write answers, so a subscriber always finds the saved variant and has finished when the caller gets its answer. A write that fails announces nothing. The event's payload and the write's audit entry are unchanged.
