---
"@endora-commerce/mod-carts": patch
---

A promotion with a usage limit per customer leaves the customer's cart once they have used it up, in the storefront and in the admin panel. The cart now tells the promotion engine whose it is (`CartSnapshot.customerAccountId`).
