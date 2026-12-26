---
'@endora-commerce/mod-catalog': minor
---

A product is no longer added to a sales channel where another product has its URL key, or where the key is another product's former address: a channel has one product per address. The product editor refuses it with `409 URL_KEY_TAKEN`, names the key and the other product, and lets the administrator set a key on that channel and add the product in one step. A bulk edit adds the others and reports each product it left off (`url_key_taken`). A URL key can now be set on a channel the product is not on. Products already sharing an address stay as they are; the page *URL keys and redirects* has a read-only query that lists them.
