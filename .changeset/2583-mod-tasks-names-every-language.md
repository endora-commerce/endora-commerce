---
'@endora-commerce/mod-tasks': minor
---

Issue #2583: the task status and priority editors offer a name field for every language enabled on the Languages screen, not only English and Polish.

- English comes first and is the only required name. It is still the record's default name, and a new code is still made from it. Polish is no longer required.
- A name stored in a language that is no longer enabled is still shown in the editor, and a save keeps it. Clearing a field removes the name in that language.
- A save sends every language the editor holds, and the update replaces the stored names with them, as the returns editors do.
- Bundle keys: `workflow.field.name.en` and `workflow.field.name.pl` are removed. Each field is now labelled by the shared `localizedTextFields.nameIn` key. `workflow.field.nameHint` is added. `workflow.error.name` now asks for the English name.
