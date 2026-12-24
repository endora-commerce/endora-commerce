---
"@endora-commerce/mod-carts": patch
---

The guest basket is merged into the customer's basket at sign-in on every installation. An instance made with `endora new instance` lost it, because only this repository's own composition asked for the merge (#3096).
