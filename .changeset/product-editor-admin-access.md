---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-catalog": minor
"@endora-commerce/admin-kit": minor
---

The product editor and the products bulk edit honour a product attribute's admin access level (issue #1336).

- `@endora-commerce/contracts`: `scopedValuesDataSchema`'s attribute entry and `adminProductContentAttributeSchema` gain an optional `adminAccess` (`edit`, `read` or `hidden`; absent means `edit`).
- `@endora-commerce/mod-catalog`: `GET …/products/:id/scoped-values`, `GET …/products/:id/content` and `GET …/attributes/by-flag` answer each attribute's `adminAccess`. In the product editor a read-only attribute shows its value with no input and says "This attribute can only be read in the admin panel.", a read-only Page Builder card offers no Edit content, and a hidden attribute is left out of the Attributes tab, the content cards and the scope map. The product content screen, reached by URL, shows a read-only attribute's summary with that sentence and no editor or Save, and says a hidden attribute's content is neither shown nor edited there. When the only values that no longer apply belong to hidden attributes, the scope map says so instead of saying there are none. A required attribute stays editable whatever its level. Bulk edit offers only editable attributes. A save sends only the fields the operator changed, so read-only and hidden values are kept. Every write path, the product import and the API still accept values for read-only and hidden attributes. Variant axes are unaffected.
- `@endora-commerce/admin-kit`: `ScopedField` takes an optional `readOnlyReason`, said below the control and in its description at every scope.
