---
'@endora-commerce/contracts': minor
---

**Breaking.** `QuoteRequestCommandPort` gains the required method `reassign(…)`. A class that implements the port itself has to add it.

New `record-handovers` exports, the shared terms of a change of the responsible person: `HandoverReason` and `ReassignmentOutcome` (both `@extensible`: an unknown reason reads as "could not be changed, try again", an unknown outcome counts as skipped), `HandoverMoveResult`, `HandoverJournal<EM>` with `HandoverJournalEntry`, the selection requests `recordSelectionAssignRequestSchema` and `recordSelectionReplaceRequestSchema` (1 to `RECORD_SELECTION_MAX` = 200 records, each named once; the recipient is never among the people replaced; every id is read lower-case before those checks), the answer `reassignmentResultSchema` with `reassignmentResult()`, and `planReassignmentDigest()`, which turns the records an action moved into at most one bell entry for the recipient and one per person replaced.

`QuoteRequestCommandPort` gains `reassign<EM>(id, { toAdminUserId, operationId, expectedAdminUserId, orUnassigned?, requireOpen?, journal?: HandoverJournal<EM> }, options?)`, answering `HandoverMoveResult` per quote instead of refusing, under the calling actor's sight; the caller checks `rfqs:handle` itself.

`quoteRequestHistoryEntryKindSchema` gains `assigned`, and a history entry the optional `assignment: { from, to, operationId }`: who held the quote, who holds it now (`null` = nobody), and the bulk change it was part of.
