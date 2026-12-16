---
"@endora-commerce/contracts": patch
---

`@endora-commerce/contracts` declares `product.update`, `product.scoped_values.save` and `product.scoped_values.import` once, in `PRODUCT_HOOKABLE_ACTIONS`. `CATALOG_HOOKABLE_ACTIONS.productUpdate`, `.productScopedValuesSave` and `.productScopedValuesImport` are now the same objects as `PRODUCT_HOOKABLE_ACTIONS.update`, `.scopedValuesSave` and `.scopedValuesImport`, so the contract surface publishes one hook-data type per action id. That type is the one the write already delivers: `PRODUCT_HOOKABLE_ACTIONS.update`'s hook data is now typed `ProductStatusHookData & ProductUpdateHookData`, and `.scopedValuesSave` / `.scopedValuesImport`'s `ProductStatusHookData & ProductScopedValuesHookData` — the `products` key is added beside the existing keys. A hook written against either ref compiles unchanged.
