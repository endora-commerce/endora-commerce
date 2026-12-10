---
"@endora-commerce/contracts": minor
---

Admin surfaces can be conditioned on a setting, and a record-tab zone can borrow another zone's
tabs (`specs/209-quote-led-crm/` R-11). Additive; nothing is renamed or removed.

- `SettingManifestEntrySchema` gains `surfaceFlag?: boolean` (boolean settings only): the setting's
  global value is published to every admin session. `AdminModulePresenceResponse` gains
  `surfaceFlags?: Record<code, boolean>` (`SurfaceFlagsSchema`), the declared flags of present
  modules. New `SurfaceSettingConditionSchema` (`{ code, equals }`), `declaredSurfaceFlags()` and
  `refuseUndeclaredWhenSettings()` (`whenSetting-undeclared`).
- Optional `whenSetting` on `AdminNavDeclarationSchema`, `ModuleActionSchema` and
  `AdminZoneContributionSchema`.
- `AdminZoneContribution` gains `available?` (a record tab's availability probe, RT16) and
  `resolve?`; the schema gains `forward?: { from }` (RT17), refused on a stack zone, from the zone
  itself, or together with a `tab`.
