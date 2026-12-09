---
"@endora-commerce/contracts": minor
---

CRM quote-led mode shapes (`specs/203-quote-led-crm/`, contracts/events-and-ports.md §7–§8,
admin-api.md §2–§3). Additive.

- `OpportunityCommandPort.applyQuoteTrigger(quoteRequestId, trigger, options?)` answering a
  `QuoteTriggerOutcome` (`applied | unmapped | ignored_closed | mode_off | no_pairing | skipped`).
  A port implementation or test double of `OpportunityCommandPort` adds the method. It fires
  only a trigger a module registered: a built-in is refused `422 VALIDATION_FAILED`. A supplied
  `reason` is published, so it must never be text a customer wrote.
- `QuoteTriggerRegistryPort` (container `quoteTriggerRegistry`, a contribution seam) and
  `RegisteredQuoteTrigger`; `BUILT_IN_QUOTE_TRIGGERS`; `quoteTriggerCodeSchema` (a snake_case
  string, not an enum, so a module mints a trigger without a contracts change).
- Admin schemas: `QuoteLedPairingSchema` / `QuoteLedPairingResponseSchema`
  (`quoteLedPairingStateSchema`), `QuoteTriggerSchema`, `QuoteTriggerMappingSchema`,
  `QuoteTriggerMappingsSchema` / `QuoteTriggerMappingsResponseSchema`,
  `SetQuoteTriggerMappingsRequestSchema`.
- `OpportunitySummarySchema` (and so the detail and the board card) gains optional
  `payerOrganization`, `quoteRequest` and `quoteLed`, omitted when empty.
- `CalendarEventSchema.opportunity` gains optional `quoteRequest` (`{ id, businessId }`) for an
  active quote's Opportunity, omitted otherwise.
