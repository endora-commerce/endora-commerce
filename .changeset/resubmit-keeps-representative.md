---
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/contracts": patch
---

A quote request a customer submits again keeps the representative of the quote it is submitted from, instead of arriving unassigned, and in quote-led mode its opportunity belongs to the same person. When the Organization has representatives of its own who handle quotes and that person is not one of them, the request stays unassigned as before, for them or a routing module to take. A representative who is no longer active, may no longer handle quotes or no longer reaches the Organization is not kept. A `beforeCommit` hook on `quote_request.resubmit` still decides through `assign`; it may now find `assignedAdminUserId` already set.
