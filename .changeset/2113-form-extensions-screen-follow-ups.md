---
'@endora-commerce/admin-shell': patch
'@endora-commerce/platform': patch
---

**The *Form extensions* screen keeps its slot fields when module presence cannot be read** (issue #2113, `specs/193-admin-form-extensions/` FR-072).

- When the module-presence request fails, `/platform/form-extensions` keeps every form's slot-fields table instead of dropping them all, and shows a warning that presence could not be read, so the slot fields' *Switched off* marks may be missing or out of date. The code overrides' marks are the server's and are unaffected. `_lifecycle` ships the note as `platform.formExtensions.presenceUnknown` in `en` and `pl`.
- The screen's sidebar entry, its `open-form-extensions` palette action and its empty state draw `Puzzle` instead of `ClipboardList`, which *Custom fields → Form layout* draws.
