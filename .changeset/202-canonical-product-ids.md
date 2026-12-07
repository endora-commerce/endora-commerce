---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-inventory": patch
"@endora-commerce/mod-price-lists": patch
---

`@endora-commerce/contracts` adds `canonicalUuidSchema` — a UUID lower-cased at parse, still refusing any form other than hyphenated 8-4-4-4-12 — and the catalog's write requests take product ids through it: `bulkUpdateProductsRequestSchema.productIds`, the assistant's product tools (`catalog.set_product_status`, `catalog.set_products_visibility`, `catalog.archive_product`, `catalog.restore_product`, `catalog.assign_products_to_category`, `catalog.remove_products_from_category`), and a link's target, a grouped child and a bundle option on create (`specs/202-product-visibility-rules/`). A product named in upper case is now stored, audited, announced and undone under its lower-case id, so a queued bulk edit named that way can be undone; a selection naming one product in two spellings writes it once. The generated JSON Schema of these requests is unchanged. `inventory` and `price_lists` no longer read a visible product named in upper case as hidden.
