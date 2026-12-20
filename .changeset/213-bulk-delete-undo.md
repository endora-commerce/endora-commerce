---
'@endora-commerce/mod-url-redirects': minor
---

The undo of a bulk delete, for 180 days, on the rule list and the new **Bulk deletions** screen.

- A bulk delete writes one row of the new `url_redirect_operations` table in the same Command, holding each deleted rule's values, hit count, last hit and creation time; its audit entry is recorded under that row's id, and `POST /rules/bulk` answers it as `operationId`.
- `GET /operations` (`url_redirects:read`) lists the deletions still undoable; `POST /operations/:id/undo` (`url_redirects:write`) runs the new `url_redirect.operation.undo` Command. It restores each rule with its id and creation time and a recomputed natural key, and leaves out, per rule, one another rule holds now (exactly, or in other capital letters on a channel that ignores case), one a save would refuse today, one in a loop or a chain, and the newest beyond the channel's limit. A partial undo can be run again and tries only the rules not yet restored.
- After a bulk delete the rule list offers **Undo** in its status region until the next bulk action or until the list is left; the confirmation says the deletion can be undone for 180 days.
- The daily maintenance deletes bulk deletions past their 180 days and clears the undo state of imports older than 180 days, in batches of 500.
- Bulk enable refuses a rule a save would refuse today — a reserved storefront area, a host no longer allowed, a page that no longer exists, a language the channel no longer offers — naming the rule.
- New error codes `URL_REDIRECT_OPERATION_NOT_FOUND` and `URL_REDIRECT_OPERATION_ALREADY_UNDONE`, with their sentences in English and Polish. The unused placeholder page is removed.
