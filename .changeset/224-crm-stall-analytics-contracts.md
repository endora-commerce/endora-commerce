---
"@endora-commerce/contracts": minor
---

Stall analytics for CRM opportunities (#382). New, and additive:

- `OpportunityTimeInStatusRowSchema` carries `thresholdDays` (the status's alert threshold now, or `null`) and `overThresholdCount` (how many of the measured stays lasted longer than it, or `null`). Both are optional, so earlier answers still parse.
- `OpportunityStallValueSchema` (`currency`, `total`, `weighted` — `null` when no status in the set has a win probability — and `unweightedCount`), `OpportunityStallBucketSchema`, `OpportunityStallGroupKeySchema` and `stallGroupBySchema` (`status`, `assignee`, `source`, `organization`).
- `OpportunityStalledNowQuerySchema` / `OpportunityStalledNowResponseSchema` — the stalled, overdue and both-at-once opportunities now, per group.
- `OpportunityStallTrendQuerySchema` / `OpportunityStallTrendResponseSchema` — stalls recorded per day or month, crossed apart from silent, with `firstRecordedAt`.
- `OpportunityStallOutcomesQuerySchema` / `OpportunityStallOutcomesResponseSchema` — what became of the opportunities that stalled in a range: won, lost, closed, moved on or still stalled.
