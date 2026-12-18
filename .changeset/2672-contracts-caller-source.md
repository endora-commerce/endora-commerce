---
'@endora-commerce/contracts': minor
---

Issue #2672 — `auditLogEntrySchema` gains `callerSource: string | null` (optional): the code of the integration that wrote through an aggregate port. The JSDoc on `AggregateCommandOptions.source` and on each aggregate port says the code is recorded there, never as `stateAfter.source`; from 0.116.0 a `source` key in a state is a field of the record, except on `product.scoped_values.import`, whose states keep the import's code beside the cells as before.
