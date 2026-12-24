---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

Issue #2670 — disabling a category's former spelling can now be undone by an operator.

- **`@endora-commerce/mod-catalog`**: new route `POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo` (`catalog:write`). It runs the Command `category.former_spelling.disable.undo`, after which the old spelling answers its 308 again. It answers 200 with `{ data: { undoStatus, reverted, conflicts } }`, the shape of the catalogue's bulk-operation undo; `404 NOT_FOUND` when there is nothing to undo (never disabled, already undone, or another category's record), and for a malformed category or record id, as for an unknown one; `409 VERSION_CONFLICT` when the record changed after it was disabled, in which case nothing is written. In the category panel, a disabled former spelling stays under *Former spellings (upgrade)*, marked as off with the date it was disabled, and has an *Undo* control. The new labels are in English and Polish.
- **`@endora-commerce/contracts`**: new `categoryFormerSpellingUndoResponseSchema` and its type `CategoryFormerSpellingUndoResponse`. Each `upgradeRenames` entry of `GET …/categories/:id/url-keys` gains the optional `legacyRedirectDisabledAt` (when an operator disabled the redirect, else `null`) and `legacyRedirectUndoable` (the disable can be undone). A response without either field still parses.
