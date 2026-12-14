---
"@endora-commerce/contracts": minor
---

Admin surfaces can be conditioned on a setting, and a record-tab zone can borrow another zone's
tabs (`specs/209-quote-led-crm/` R-11). Additive; nothing is renamed or removed.

- `SettingManifestEntrySchema` gains `surfaceFlag?: boolean` (boolean settings with
  `defaultValue: false` only): the setting's global value is published to every admin session. `AdminModulePresenceResponse` gains
  `surfaceFlags?: Record<code, boolean>` (`SurfaceFlagsSchema`), the declared flags of present
  modules. New `SurfaceSettingConditionSchema` (`{ code, equals }`), `declaredSurfaceFlags()`,
  `refuseUndeclaredWhenSettings()` (`whenSetting-undeclared`), `SURFACE_FLAG_DEFAULT` and
  `surfaceConditionHolds()` — the one predicate: a flag that is unknown (absent from the record, or
  no record at all) reads as its declared default, `false`.
- Optional `whenSetting` on `AdminNavDeclarationSchema`, `ModuleActionSchema` and
  `AdminZoneContributionSchema`.
- `AdminZoneContribution` gains `available?` (a record tab's availability probe, RT16) and
  `resolve?`; the schema gains `forward?: { from }` (RT17), refused on a stack zone, from the zone
  itself, or together with a `tab`.
