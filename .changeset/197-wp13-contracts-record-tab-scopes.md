---
"@endora-commerce/contracts": minor
---

A tab another module adds to a scoped host can say which editor scopes it supports
(`specs/197-universal-record-tabs/`, WP-13, layer 2b). Additive; a tab that declares no scopes
renders at every scope, as before.

- `RecordTabHostDeclaration` gains `scopeLevels?: readonly ScopeRef['level'][]`: the editor scope
  levels the host edits at. In `RECORD_TAB_HOSTS` only `product.editor.tabs` declares them
  (`global`, `channel`, `channel_language`).
- `RecordTabDeclarationSchema` gains optional `scopes`: the levels the tab's panel supports. It must
  include `'global'` and must not repeat a level.
- `AdminZoneContributionSchema` refuses `tab.scopes` on a zone whose host declares no
  `scopeLevels`, and a level the host does not declare.
