---
"@endora-commerce/mod-quote-requests": minor
---

Two new settings in the *Quote requests* group, both edited with the catalogue's attribute picker and read for all sales channels only: `quote_requests.line_attribute_columns` (the attributes shown as columns on quote lines, in the chosen order; empty by default) and `quote_requests.kind_attribute` (one single-select attribute whose options group quote lines in the per-kind summary; empty by default, which shows no summary). A write that newly adds an attribute key no attribute has, chooses a kind attribute that is not single-select, or targets sales channels is refused with `400 VALIDATION_FAILED`; a stored key whose attribute was deleted is accepted on re-save until it is removed. The plugin options gain the optional readers `resolveLineAttributeColumns` and `resolveKindAttribute`, which read the all-channels value only (a per-channel value is never read).
