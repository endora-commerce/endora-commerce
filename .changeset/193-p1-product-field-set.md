---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

**`catalog` declares the product field set** (`specs/193-admin-form-extensions/` WP-P1, FR-120), the declaration the product editor's sections adopt from the next releases on. Nothing renders differently.

`@endora-commerce/contracts` exports `PRODUCT_FIELD_SET` (field set `product`, owner `catalog`) with the keys `type`, `attributeSetId`, `name`, `urlKey`, `description`, `status`, `audience`, `window`, `categories`, `gallery`, `attachments` and the family `attributeValues.*`, and `PRODUCT_FORMS.edit` (form `product.edit`, sections `identity`, `content`, `availability`, `categories`, `media`, `attributes`). The keys are the existing `product.editor.field.after` zone `fieldPath` strings wherever a zone had one, so a contributor to that zone changes nothing. Every field invites presentation overrides only (`label`, `help`, `position`, `readOnly`, and `hidden` on a field not required on create); the attribute family `attributeValues.*` invites `label`, `help` and `position` alone, because an attribute's definition may require it. A server-enforced kind is added in the release whose editor section adopts the field, once every bus write of it is a registered writer.

`catalog`'s manifest lists the field set in `fieldSets`, and its backend registers the writers with `ctx.fieldSets`: `product.create` (which also projects the URL key it derives), `product.update`, `product.scoped_values.save` and `product.scoped_values.import` (the two scoped ones per saved scope), and `product.bulk_update.item` as a rule-check-only writer. `product.edit` is not listed in `adminForms` yet: a slot field or an override cannot target it until the editor renders it.
