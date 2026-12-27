---
"@endora-commerce/contracts": minor
---

Stalled CRM opportunities (#381). New, all optional so earlier answers still parse:

- `CreateOpportunityStatusRequestSchema` / `UpdateOpportunityStatusRequestSchema` take `stallThresholdDays` (an integer from 1 to 365, or `null` to clear it) and `winProbability` (an integer from 0 to 100, or `null`). Both are accepted only on an open status.
- `OpportunityWorkflowStatusSchema` carries `stallThresholdDays`, `stallThresholdSetAt` and `winProbability`.
- `OpportunitySummarySchema` carries `stall` (`OpportunityStallMarkSchema`: `enteredAt`, `thresholdDays`, `stalledSince`) while an opportunity is stalled, and `overdue: true` while its expected close date has passed.
- `OpportunityListQuerySchema` and `OpportunityBoardQuerySchema` take `stalled` and `overdue` (`'true'` / `'false'`, parsed to booleans). Their `createdFrom` / `createdTo` now name days of the reporting time zone.
- `OpportunityBoardColumnSchema` carries `stalledCount` for a status with an idle threshold.
- `KnownIconNameSchema` accepts `Hourglass`.
