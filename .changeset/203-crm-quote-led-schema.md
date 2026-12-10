---
"@endora-commerce/mod-crm": minor
---

Quote-led mode schema (`specs/203-quote-led-crm/`), one migration:

- `crm_quote_led_mode`: `crm_opportunities.payer_organization_id` (on delete restrict); the
  stage kind and closing kind take `closed` and the history cause takes `quote_trigger`, with
  `cause_quote_request_id` and `cause_trigger` on the history row — the widened checks are
  re-added validated under a 3 s `lock_timeout`; new tables `crm_quote_opportunities`,
  `crm_quote_trigger_mappings`, `crm_quote_trigger_outcomes` and `crm_seed_marks`, with the partial
  index `crm_quote_opportunities_last_error_updated_at_index` (the purge of a skipped or abandoned
  pairing's error). Its `down()`
  refuses, naming the counts and changing nothing, while a `closed` stage or Opportunity, a
  `quote_trigger` history row or a pairing exists.
- An Organization merge also re-points the loser as an Opportunity's payer and its quote-led
  pairings (`crm.opportunity.merge_reassign`; preview counts
  `CrmOpportunity.payerOrganizationId` and `CrmQuoteOpportunity.organizationId`).
- The record and hook data keep the legacy `statusKind` (`closed` reads as `lost`); the guard
  event's legacy `fromKind`, `toKind` and `cause` are projected the same way.
