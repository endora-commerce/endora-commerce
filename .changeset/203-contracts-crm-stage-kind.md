---
"@endora-commerce/contracts": minor
---

CRM gains a fourth stage kind and a fourth transition cause under new names; the published
three-member sets are unchanged and deprecated (`specs/203-quote-led-crm/`, research R-01).

- New `opportunityStageKindSchema` / `OpportunityStageKind` (`open | won | lost | closed`), born
  `@extensible unknown values: treat it as closed, neither won nor lost.` — `closed` closes an
  Opportunity neither won nor lost.
- New `opportunityStageTransitionCauseSchema` / `OpportunityStageTransitionCause`
  (`manual | order_status | system | quote_trigger`), born
  `@extensible unknown values: treat it as system.`
- New `legacyStatusKind(kind)` (`closed` → `lost`) and `legacyTransitionCause(cause)`
  (`quote_trigger` → `system`): the reading every legacy field carries.
- Deprecated since 0.115.0, unchanged: `opportunityStatusKindSchema` / `OpportunityStatusKind` and
  `opportunityClosedKindSchema` / `OpportunityClosedKind` (use `OpportunityStageKind`),
  `OpportunityTransitionCause` (use `OpportunityStageTransitionCause`).
- `OpportunityStatusEvent` (what a guard is handed) gains `fromStageKind`, `toStageKind`,
  `stageCause` and optional `causeQuoteRequestId`, `causeTrigger`; `fromKind`, `toKind` and
  `cause` stay, as the legacy projection.
- `OpportunityRecord` gains optional `stageKind`, `quoteRequestId` and `payerOrganizationId`;
  `statusKind` stays, as the legacy projection.
- Admin HTTP shapes take the stage kind: `OpportunityStatusRefSchema.kind`,
  `OpportunityWorkflowStatusSchema.kind`, `CreateOpportunityStatusRequestSchema.kind` (and the
  update body), the list's `state` filter (`opportunityStateSchema`) and
  `OpportunitySummarySchema.closedKind` (`won | lost | closed`). A client switching over these
  values meets `closed` only after an operator created such a stage in quote-led mode.
