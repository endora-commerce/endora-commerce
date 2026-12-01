---
'@endora-commerce/contracts': minor
---

**The admin product bodies carry slot values** (`specs/193-admin-form-extensions/` WP-P2, FR-013, FR-127). Additive only.

- `createProductRequestSchema` and `updateProductRequestSchema` accept `extensions: EntityExtensionsInputSchema.optional()` — the slot fields' values per module id, at most eight modules — which the admin routes hand to `product.create` / `product.update`.
- `CatalogProductUpdateInput` is now `Omit<UpdateProductRequest, 'version' | 'extensions'>`, and the new `CatalogProductCreateInput` is `Omit<CreateProductRequest, 'extensions'>`: `catalogProductCommandPort.create` / `.update` and the deprecated `catalogProductWritePort` take their input without the body's `extensions`, which a caller hands as `options.extensions`. A caller that never named `extensions` is unaffected.
