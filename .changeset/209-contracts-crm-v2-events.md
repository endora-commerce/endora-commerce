---
"@endora-commerce/contracts": minor
---

Two CRM webhook events gain `.v2` successors, offered beside v1 (`specs/209-quote-led-crm/`,
owner answer AQ-1 = A). v1 is unchanged and keeps its three kinds and causes.

- `CRM_EVENTS.STATUS_CHANGED_V2` = `crm.opportunity.status_changed.v2`,
  `OpportunityStatusChangedEventV2Schema`: v1's fields with `fromKind`/`toKind` as
  `OpportunityStageKind`, `cause` as `OpportunityStageTransitionCause`, and optional
  `causeQuoteRequestId`, `causeTrigger` and `reasonKind`
  (`customer_rejection | operator_cancellation | trigger`: a customer-caused move carries
  `reason: null` and this code instead of the customer's text).
- `CRM_EVENTS.CLOSED_V2` = `crm.opportunity.closed.v2`, `OpportunityClosedEventV2Schema`:
  `outcome` is `won | lost | closed`.
- Both are added to `CRM_WEBHOOK_EVENT_TYPES` and `CRM_WEBHOOK_EVENT_SCHEMAS`. Strict, ids and
  codes only.
