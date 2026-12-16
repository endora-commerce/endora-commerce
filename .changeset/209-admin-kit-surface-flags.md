---
"@endora-commerce/admin-kit": minor
---

Surfaces conditioned on a setting, and record-tab `available` and `forward`
(`specs/209-quote-led-crm/` R-11; record-tab hosts RT16, RT17). Additive.

- `GatedSurface.whenSetting` is judged by `isSurfaceVisible` / `useSurfaceVisibility` after
  permission and presence; a flag the session lacks — no `surfaceFlags` in the payload, presence
  loading or failed — reads as its declared default, `false`, so a surface asking `equals: false`
  is shown and one asking `equals: true` is hidden. New `satisfiesSurfaceSetting`, which delegates
  to the contracts' `surfaceConditionHolds`. `ModulePresenceContextValue` gains `surfaceFlags` and `surfaceFlag(code)`;
  new `useModulePresenceRefresh()` (a no-op outside the provider).
- `zoneComponent` / `recordTabComponent` take `whenSetting`; `recordTabComponent` takes `available`.
  New `recordTabForward(zone, { from, resolve, … })` and the types `RecordTabAvailability`,
  `RecordTabForwardResolver`, `RecordTabForwardOptions`, `OwnedForwardContribution`.
- `useRecordTabZone` draws a tab only after its `available` answers `true`, and draws a forward's
  source tabs with the resolved props; `useAdminZone` never returns a forward.
