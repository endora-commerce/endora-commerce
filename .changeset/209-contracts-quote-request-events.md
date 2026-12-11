---
"@endora-commerce/contracts": minor
---

Four in-process Quote Request events and two record fields for quote-led CRM
(`specs/209-quote-led-crm/`, contracts/events-and-ports.md §1, §1a, §2). None is offered to
webhooks.

- `RFQ_SHARED_EVENT` (`rfq.shared.v1`) / `RfqSharedEventV1Schema`,
  `RFQ_PARTIES_CHANGED_EVENT` (`rfq.parties_changed.v1`) / `RfqPartiesChangedEventV1Schema`,
  `RFQ_ASSIGNED_EVENT` (`rfq.assigned.v1`) / `RfqAssignedEventV1Schema`,
  `RFQ_RESUBMITTED_EVENT` (`rfq.resubmitted.v1`) / `RfqResubmittedEventV1Schema`: strict, ids and
  dates only.
- `QuoteRequestRecord` gains optional `sharedAt` (when an operator shared it) and `canceledBy`
  (`customer | admin | null`).
