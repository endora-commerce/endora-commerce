---
"@endora-commerce/mod-catalog": patch
---

`@endora-commerce/mod-catalog`'s attribute set delete refused because products still use the set (`409 ATTRIBUTE_SET_IN_USE`) no longer gives a restricted administrator a product count (`specs/202-product-visibility-rules/` FR-031): the guard counts every product, hidden ones included, so the number in the message ("referenced by N Product(s)") disclosed them, and the `productCount` detail named the caller's visible ones. Such a caller now gets the refusal with a count-free message and no `details`; its translated sentence was already count-free. The platform administrator, unrestricted roles and everyone while `product_visibility_rules` is off keep the message and `details: [{ path: 'productCount', issue: '<n>' }]`, the count of every product using the set.
