---
'@endora-commerce/contracts': minor
---

The URL redirects bulk deletion and its undo, additive to the rule shapes.

- `urlRedirectBulkResponseSchema`: `POST /rules/bulk` answers `{ affected, operationId }`, where `operationId` is the bulk deletion a delete recorded and `null` for enable, disable and a delete of nothing.
- `urlRedirectOperationSchema`, `urlRedirectOperationListQuerySchema` and `urlRedirectOperationListResponseSchema` for `GET /operations`; `urlRedirectOperationUndoResponseSchema` for `POST /operations/:id/undo`; `urlRedirectUndoStatusSchema`.
- `urlRedirectUndoConflictSchema`, one variant per reason of `URL_REDIRECT_UNDO_CONFLICT_REASONS` (`source_taken`, `changed_since_operation`, `loop`, `chain`, `no_longer_valid`), each naming the rule by its id and its source as typed.
- `URL_REDIRECT_OPERATION_NOT_FOUND` (404) and `URL_REDIRECT_OPERATION_ALREADY_UNDONE` (409) join `URL_REDIRECT_ERROR_CODES` and `ERROR_CODES`.
