---
'@endora-commerce/mod-custom-fields': minor
---

**The operator form layout screen** (`specs/193-admin-form-extensions/` WP-L2; FR-090 – FR-100, US8; D-300.17, D-300.43).

- New admin routes `/custom-fields/forms` (the declared forms) and `/custom-fields/forms/:formId` (one form), both under `custom_fields:read`; a sidebar entry *Form layout* under *Platform*, after *Custom fields* (weight 310); and the palette action `open-form-layout` (`actions.openFormLayout`), under `custom_fields:read`.
- The editor shows each field's layers — core, each deployment module or package that overrides it, the operator — and the locks with their reasons. Label, help and placeholder take a text in every admin language, and a Save with a language missing is refused before any request. Position moves through the kit's reorder controls or a position choice, and *Hidden* and *Read-only* are offered only where the field accepts them (no *Hidden* on a core-required field). Each kind resets to the deployment's value, or to core.
- One Save session: the changed fields go in one `PUT …/forms/:formId`, and a refusal is put on the field and kind it names. After a Save or a reset the screen offers *Undo* for that operation, and lists the fields a partial undo left alone with their reasons.
- A slot row is listed as *Orphaned* when no present module the reader may see contributes that slot to the form (D-300.17). Rows the form no longer applies are removed at once through `reset`, which can be undone.
- A live preview lays the form out over the unsaved layout with the kit's pure `declaredFormLayout`, as plain read-only inputs; it mounts no declared form, so it is not a host render.
- The read-only view without `custom_fields:forms` offers no write.
- New bundle keys under `formLayout.*`, `nav.formLayout.label` and `actions.openFormLayout.*` (English and Polish). The module page documents the screen.
