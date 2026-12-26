---
'@endora-commerce/mod-catalog': minor
---

Page Builder blocks and e-mail templates that name a product by its Global key keep the product after the key changes. The catalog records the earlier key with every change — in the editor, through the API, by an import or an integration. `GET /api/v1/catalog/products/:idOrSlug?formerSlug=accept` finds a product by it, and `GET /api/v1/admin/catalog/products?slugs=a,b` lists the products of up to 50 stored slugs, with `formerSlugs`. A key that a product has now always wins, and deleting a product removes its earlier keys. The earlier key is not an address, and without the parameters nothing changes. Adds the table `product_former_slugs`, filled once from the audit log, together with `category_former_slugs`. A new product drops the storefront's cached reads of its key. `product.deleted.v1` also names the earlier keys in `formerUrlKeys`.
