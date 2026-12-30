---
"@endora-commerce/admin-kit": patch
"@endora-commerce/mod-i18n": patch
---

The rule builder shows the fields of a promotion rule and every operator by name, in English and Polish: "Cart total" and "from" instead of `cartTotal` and `gte`. This covers the promotion editor, the rule library and the criteria of a product feed. Stored rules do not change (#3774).
