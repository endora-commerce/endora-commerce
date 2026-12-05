---
'@endora-commerce/platform': patch
---

**The merge freeze also refuses moving a record out of the frozen loser** (issue #2294, `specs/192-organization-merge/` FR-004, `research-2294.md`). While an Organization or Project merge runs, an ORM update that changes a reference declared in `merge.participates` (not `kept`) **off** the loser — to the survivor, to any other record, or to `null` — is now refused `409 RECORD_MERGE_IN_PROGRESS` with `details.mergeId`, the same answer a write that names the loser already gets. Before, only the value a write set was checked, so a row moved off the loser mid-merge escaped its participant's disposition (role map, union, sum), its audit entry with the merge id and the finalize sweep; #2239 was one consequence.

The merge's own steps (`record-merge:<mergeId>` scope) are unaffected. Not refused: a move off an **archived** loser after completion (a hand repair of a deferred step), a delete, a create or upsert, and an update of a loaded row whose declared reference does not change. The refusal reads the change set's pre-write snapshot, so it adds no query; with no merge running it costs one in-memory size check per update.

The write paths in this repository that start answering `409 RECORD_MERGE_IN_PROGRESS`, **only while a merge of their Organization runs** and retryable once it completes:

- `customer_accounts`: moving a customer account out of the loser — `customer_account.organization.change` in the modes `move` and `detach_to_personal` (#2239's path);
- `customer_accounts`: the operator assign path of the customer-account ports, which moves an account to another Organization;
- `quote_requests`: moving a quote request to another branch (the party command);
- `invoices`: an ERP-imported invoice re-assigned to another Organization by its source system;
- `pwa`: saving push-notification preferences, which re-binds them to the buyer's current Organization. **This is the one buyer-visible case:** a buyer whose account the merge has already moved to the survivor may get the 409 when saving them, until the merge reaches its records phase. It can be retried, and it happens only during a merge;
- `webhooks`: changing a webhook's Organization.

A move of a task, a project member or another declared reference off a Project that is being merged away is refused the same way.

No signature, export or error code changes. A module or overlay that sets a declared reference in SQL or a native call should also ask `assertMergeWritable(host, currentIds)` about the value it replaces; no check enforces that.
