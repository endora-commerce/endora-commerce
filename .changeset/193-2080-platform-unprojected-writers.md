---
'@endora-commerce/platform': minor
---

**A slot projection lists the writers it does not hold** (`specs/193-admin-form-extensions/` issue #2080, owner ruling D-300.80). Additive.

- `fieldSlotHook`'s `projects` gains an optional `unprojected: [{ action, reason }]`: every other writer of a projected core key outside the hook's `on`, hookable or rule-check-only, with the deployment's reason. `fieldSlotHook` refuses an empty reason when the module registers.
- The form registry seal refuses a projection that leaves such a writer unlisted (`projection-unlisted-writer`), and an `unprojected` entry that is no writer of a projected key, is in `on`, or is listed twice (`projection-unprojected-unknown`).
- Nothing is refused at run time: those writers write the core field as before. A deployment that declares `projects` and has another writer of the core key must add `unprojected` before it boots on this release.
