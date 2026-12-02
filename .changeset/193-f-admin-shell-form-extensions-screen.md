---
'@endora-commerce/admin-shell': minor
---

**The *Form extensions* platform screen** (`specs/193-admin-form-extensions/` WP-F; FR-072, US7).

- New read-only route `/platform/form-extensions` and a *Form extensions* entry under *Platform*, after *Command hooks* (weight 950), under `platform.modules.read`.
- One section per declared form, with its mode, owner and declaring module, and a *Not rendered* badge naming the module that is switched off. A fields table lists each field's section, type, whether it is required, the kinds it accepts, and the overrides, one per module with its origin, its kinds, *Switched off* when the module is off, and *Granted by the deployment* on a package override.
- A slot-fields table per form, from the bundled admin contributions, with each slot module's presence; a slot module the deployment does not compose is not shown.
- The screen shows no operator-layer rows, and links to *Custom fields → Form layout* for a holder of `custom_fields:read`.
