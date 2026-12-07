---
"@endora-commerce/mod-catalog": minor
---

`@endora-commerce/mod-catalog`'s attribute option delete refused because products still carry the option (`409 ATTRIBUTE_OPTION_IN_USE`) no longer gives a restricted administrator a product count (`specs/202-product-visibility-rules/` FR-031): the guard counts every product, hidden ones included, so the number would disclose them. Such a caller gets the token-less refusal — `details: { attributeKey, value }` and the count-free sentence the custom-fields probe's refusal already uses; the platform administrator, unrestricted roles, the attribute command port and everyone while `product_visibility_rules` is off keep `{ code: 'products', attributeKey, value, productCount }`. `CatalogAdminService.removeAttributeOption` takes the admin product scope as its first parameter (`removeAttributeOption(scope, optionId, caller?)`).
