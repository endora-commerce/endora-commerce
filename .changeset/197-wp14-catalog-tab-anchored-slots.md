---
"@endora-commerce/mod-catalog": patch
---

The product editor renders a contributed record tab inside the product's declared form, so a
module's slot fields anchored to its own tab render there with `ContributedTabFields`
(`specs/197-universal-record-tabs/` WP-14, FR-050 – FR-052), and a refusal of such a field, or
Show on the host part, opens that tab and focuses the field.
