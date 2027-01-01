---
'@endora-commerce/mod-quote-requests': minor
---

`POST /api/v1/admin/quote-requests/bulk/assign` assigns up to 200 quotes to one person in one request, under `rfqs:handle` as a single assignment is. Each quote is its own `quote_request.assign` entry carrying the action's `operationId`, and still sends `rfq.assigned.v1`, so a paired opportunity follows. A quote that person already holds is answered `unchanged` and writes nothing; one held by somebody other than the person shown is `skipped` as `no_longer_held`; a hidden, deleted or unknown id is `not_available`. A recipient who is inactive, removed or without `rfqs:handle` is refused with `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` before anything is written. The recipient and each person replaced get one bell entry for the whole action, none while `admin_notifications` is off. The single assign route is unchanged.

A quote's admin history shows its assignments: who held it, who holds it now, who made the change, and whether it was part of a bulk change. They are read from the audit log and are not quote events, so they move neither the expiry nor anything the customer reads.

After upgrading: assignments now appear in a quote's history, earlier ones included — every `quote_request.assign` entry already in the audit log is shown as an entry, also for quotes assigned one by one before this release.
