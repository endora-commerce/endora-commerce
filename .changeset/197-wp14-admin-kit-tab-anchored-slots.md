---
"@endora-commerce/admin-kit": minor
---

A module's slot fields can sit on its own contributed record tab (`specs/197-universal-record-tabs/`,
WP-14, layer 2b). Additive; a host or panel that uses none of it behaves as before.

- `ContributedTabFields` (`@endora-commerce/admin-kit/components`), rendered inside a contributed
  record tab's panel, renders that module's slot fields anchored `{ tab: '<this tab>' }`, in layout
  order, through the same field rendering as `DeclaredFormSection`: read-only from the served
  `slotPermissions`, absent when the host read did not serve the module's `extensions` key, and
  inline on a host whose form saves slots inline. It renders nothing, with a development warning,
  outside the host's `DeclaredFormProvider` or under a form the zone's host does not list in
  `RECORD_TAB_HOSTS[…].slotForms`.
- `useDeclaredForm(…)` returns `tabOfKey(key)`: the contributed tab a slot lives on, by its wire key
  or a refusal detail's path (`extensions.<moduleId>.<key>`), or `null`. A host selects it before
  focusing a refused field.
- `refusedFieldPath(error)` (`@endora-commerce/admin-kit/lib`) is the first refused field's path of
  a `FIELD_RULE_VIOLATION`, `FIELD_SLOT_INPUT_INVALID` or `FIELD_WRITE_FORBIDDEN` refusal, or
  `null`: what a host hands `tabOfKey`.
- A slot value staged on a tab is submitted with the host's request whether or not the tab is open.
  An operator position on a tab-anchored slot is ignored: positions apply within the tab only.
- `declaredFormTabs` (`@endora-commerce/admin-kit/lib`) lays out every contributed tab's slot
  fields, as `declaredFormLayout` lays out the sections.
