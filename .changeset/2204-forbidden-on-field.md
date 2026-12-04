---
'@endora-commerce/admin-kit': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-i18n': patch
---

A `403 FIELD_WRITE_FORBIDDEN` on a save is shown on the field its `details[].path` names, like the
`422 FIELD_RULE_VIOLATION` (issue #2204). A field the administrator may not write already renders
read-only, so this refusal means the permissions changed while the form was open; the field now says
so and asks for a reload, instead of the server's "You do not have permission to change this field."

- `@endora-commerce/admin-kit`: `DeclaredForm`'s `applyError` puts the `core` sentence
  `declaredForm.error.permissionChanged` on each field a `FIELD_WRITE_FORBIDDEN` entry names, marked
  `aria-invalid` and described by it as before. It returns `false`, as before, when no entry names a
  field of the form, so the host keeps the message above the form. An inline slot save still shows
  the platform sentence (`field-slots.md` §3.1).
- `@endora-commerce/mod-catalog`: the product editor shows the refusal on the product field it names
  (`name`, `attributeValues.<code>`), keeps the change, counts the field in the summary and focuses
  it. A path the editor does not show keeps the server's message above the form.
- `@endora-commerce/mod-i18n`: the `core` bundle gains `declaredForm.error.permissionChanged` in
  English and Polish.

No API, permission, setting or migration changes.
