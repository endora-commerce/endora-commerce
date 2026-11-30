---
'@endora-commerce/mod-projects': minor
---

**The Project page's *Overview* facts render through the declared form `project.edit`** (`specs/193-admin-form-extensions/` T143; FR-016, FR-080; D-300.59, D-300.64, D-300.67).

- The manifest lists `adminForms: [project.create, project.edit]`.
- The description, the start date and who sees the Project are laid out by the admin kit's `DeclaredFormSection`, so a deployment's overrides apply: a relabelled, explained, moved, hidden or locked fact. Each fact still saves on its own. An override's help sits behind a help tip beside the fact and describes its *Edit* button and its control. With no override and no slot the tab is unchanged.
- A module may add a slot field to the *Overview*. Each slot field is edited like a fact (the kit's inline mode): its own *Save* sends that one value as the `PATCH`'s `extensions` under the body's `version`, with `?extensions=` for the rendered modules, and the answer is put on screen. The Project page reads the Project with `?extensions=` for exactly the modules whose slots it renders. While that read fails, the slots say so, offer no *Edit*, and the page's error banner offers *Retry*.
- **Behaviour change — a conflict no longer needs a page reload.** On `409 PROJECT_CHANGED` from a fact's or a slot's save, the page reads the Project again (with `?extensions=`), puts the newer read and its `version` on screen, and keeps the draft with a sentence saying the current version is shown. A second *Save* then goes through against the newer version. Before, every later save on the page was refused until the page was reloaded. If the re-read fails too, the server's own sentence is shown as before.
- An answer of a write that carries no `extensions` (a Stage move, a custom field) keeps the slot values on screen until the next read.
