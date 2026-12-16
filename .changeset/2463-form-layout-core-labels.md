---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-custom-fields": patch
---

Add optional `labelKey` to `FieldDeclaration` and `AdminFormSection`. `FormLayoutDetail` now serves that host label as `fields[].core.label` and `sections[].label` (`EffectiveText` with `source: 'code'`). The label is not copied onto `EffectiveField.label` or into a code override layer.

`ORGANIZATION_FIELD_SET` and `ORGANIZATION_FORMS` name the keys the Organization screens already show. The form layout screen translates them for section titles, core field labels, the preview, and position choices. Option values stay the field and section keys.
