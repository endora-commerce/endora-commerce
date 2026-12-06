---
"@endora-commerce/admin-kit": minor
---

Record-tab hosts that edit at several scopes can hide a contributed panel outside the scopes it
supports (`specs/197-universal-record-tabs/`, WP-13, layer 2b). Additive; a host that does not pass
the new option behaves as before.

- `RecordTabZoneOptions` gains `scopeLevel?: ScopeRef['level']`, the host's current editor scope
  level.
- `RecordTabZoneItem` gains `availableAtScope: boolean`. It is `true` without `scopeLevel`, for a
  tab with no `scopes`, and for a tab whose `scopes` include the level. When it is `false`,
  `renderPanel(id)` returns `null` and the panel's chunk is not fetched. The host shows its own
  notice in the tab's body.
- `recordTabComponent`'s `tab` option is now `RecordTabDeclarationFor<Z>`. On a zone whose host
  declares `scopeLevels`, `tab.scopes` accepts those levels only. On any other zone, `tab.scopes` is
  a type error. The new types `RecordTabDeclarationFor` and `RecordTabHostScopeLevel` are exported
  from `@endora-commerce/admin-kit/contributions`.
