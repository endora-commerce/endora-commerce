---
"@endora-commerce/mod-crm": minor
---

Quote-led mode (`specs/209-quote-led-crm/`), off by default — setting `crm.quote_led_mode`.

- In the mode every quote created after the switch gets its own Opportunity, created by the
  system (owner: the quote's assignee, else its creating operator, else the Organization's default
  rule), paired with the
  quote and joined to the quote's Project. A sweep retries a pairing a failure left behind.
- The quote's progress moves its Opportunity: seven built-in triggers (`shared`, `accepted`,
  `converted`, `rejected`, `canceled`, `draft_discarded`, `expired`) and any a module registers,
  through a trigger mapping. `GET`/`PUT /api/v1/admin/crm/quote-trigger-mappings` (`crm:configure`)
  read and set it; outside the mode, or without Quote Requests, both answer 409
  `CRM_QUOTE_LED_OFF`. Switching the mode on seeds the missing stages and mappings once. Every
  trigger leaves one outcome row; a closed Opportunity is never reopened by a trigger.
  `opportunityCommandPort.applyQuoteTrigger` applies a trigger another module registered and
  answers its outcome; the seven built-ins fire only from the quote's own events (422 otherwise).
- A customer's rejection text is kept in the Opportunity's history and sent in no event.
- In the mode an operator cannot create or link an Opportunity, nor change the owner, value,
  quote-managed fields or closing stage of a quote's Opportunity, nor delete it: 409
  `CRM_QUOTE_LED_MANAGED` with the refused act in `details.code`. A classic Opportunity stays
  workable. With the mode off, deleting a quote's Opportunity detaches its pairing.
- Deleting a stage a trigger maps to answers 409 `CRM_STATUS_IN_TRIGGER_MAPPING`.
- A `PUT` of the trigger mapping that races the delete of a stage it names is refused 422
  `CRM_WORKFLOW_INVALID` (`trigger_mapping_unknown_status`), as one sent after the delete is,
  instead of a bare 500.
- A stage of kind `closed` may be created in the mode; moving into it closes the Opportunity with
  `closedKind: 'closed'`.
- Every transition emits `crm.opportunity.status_changed.v2` beside v1, and a closing one
  `crm.opportunity.closed.v2` beside v1. v1 keeps the legacy projection.
- New manifest dependencies `languages` and `_i18n` (both non-deactivatable) and
  `projects.projectCommandPort` (degrades without); the Organization merge participation is
  `freeze: 'guarded'`.
