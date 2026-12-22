---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-payment-methods': patch
'@endora-commerce/mod-delivery-methods': patch
---

Issue #2600 — the catalogue, payment and delivery name editors offer one field per language the sales channels offer, instead of exactly English and Polish.

- **Catalogue**: an attribute's label, a new attribute set's name, a new attachment type's name and a new bundle slot's name. A bundle slot used to be English only. The attachment type list shows one *Name* column in the admin's language instead of the `en-US` / `pl-PL` pair. A new attachment type's Polish name no longer copies the English one when it is left empty; the storefront's own fallback covers it. The category name fields are the kit's `LocalizedTextFields` now.
- **Payment and delivery methods**: the method name.
- An update keeps every stored language the form does not change, a language no channel offers included. It used to rebuild the map from the two fields and drop the rest.
- Catalogue bundle keys replaced: `attributes.field.labelEn` / `labelPl` → `attributes.field.labelIn`, `attachmentTypes.column.nameEn` / `namePl` → `attachmentTypes.column.name`, `productEditor.bundle.field.slotName` → `slotNameIn`. Removed: `attributeSets.field.nameEn` / `namePl`, `attachmentTypes.field.nameEn` / `namePl` / `namePlPlaceholder`, `productEditor.bundle.field.slotNamePlaceholder`, `contentLanguages.loading` / `outside.badge` / `outside.hint` (now `core`'s `localizedTextFields.*`).
