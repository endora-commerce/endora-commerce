---
"@endora-commerce/mod-catalog": minor
---

`@endora-commerce/mod-catalog`'s attribute delete refused because products still use the attribute (`409 ATTRIBUTE_IN_USE`) no longer gives a restricted administrator a product count (`specs/202-product-visibility-rules/` FR-031): the guard still counts every product, hidden ones included, so the number would disclose them. Such a caller gets `details: { code: 'products_uncounted', attributeKey }` and its own translated sentence; the platform administrator, unrestricted roles, the attribute command port and everyone while `product_visibility_rules` is off keep `{ code: 'products', attributeKey, productCount }`. `CatalogAdminService.deleteAttribute` takes the admin product scope as its first parameter (`deleteAttribute(scope, idOrKey, caller?)`).
