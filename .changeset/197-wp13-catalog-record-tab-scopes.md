---
"@endora-commerce/mod-catalog": minor
---

A tab other modules add to the product editor can declare the editor scopes it supports
(`specs/197-universal-record-tabs/`, WP-13, layer 2b). A tab that declares none renders at every
scope with the scope in its props, as before.

- Outside a tab's declared `scopes`, the tab stays in the strip and its body is the editor's
  global-only notice: "This tab is not available at {scope}.", in English and Polish. An operator
  who may write also gets **Edit at Global**. The panel is not mounted.
- New translation key `productEditor.contributedTab.notAtScope`.
