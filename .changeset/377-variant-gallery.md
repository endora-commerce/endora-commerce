---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-product-feeds': minor
---

A variant can have its own images. The Variants tab of the product editor has a section "Variant images": choose the variants an image shows, or all of them at once. The product page, a link preview of a variant's address and a feed with one item per variant show the images chosen for the variant; a variant without any shows all images of the product, as before.

- `PUT /api/v1/admin/catalog/products/:productId/gallery/:itemId/variants` writes the variants of an image. The variants of a product, in the admin and in the shop's product detail, answer `galleryItemIds`.
- In a feed with one item per variant the `link` is now the address of the variant, `…?variant=<sku>`.

Part of #377.
