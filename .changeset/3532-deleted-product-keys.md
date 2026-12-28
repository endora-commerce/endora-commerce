---
'@endora-commerce/mod-catalog': patch
---

Deleting a product deletes its URL keys on sales channels, so another product can have them; before, giving one to another product was refused with `409 URL_KEY_TAKEN` and an empty `conflicts`. A migration deletes the keys that products deleted earlier left behind. An archived product keeps its keys, and a deleted product's Global key stays taken.
