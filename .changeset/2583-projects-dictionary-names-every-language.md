---
'@endora-commerce/mod-projects': patch
---

Issue #2583: project roles and loss reasons are named in every language enabled on the Languages screen, not only English and Polish.

- The add and rename dialog has one field per enabled language, English first, plus any other language the row already stores. The English name is still required and is the row's default name.
- A save sends every stored name back, so a name in a language that has since been switched off is kept. Clearing a field removes that language's name.
- The Roles and Loss reasons lists have a name column per enabled language.
- Everywhere a role or a loss reason is named (the lists, a project's members and loss reason, the loss analytics, a stage task's note), the reader sees the name in their language, then a name stored for the same primary language, then the default name, then the English name. A reader whose language has no name now sees the default name before the English one.
- Bundle keys: `dictionary.language.en` and `dictionary.language.pl` are removed. `dictionary.field.required` no longer takes `{language}`.
