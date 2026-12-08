---
"@endora-commerce/mod-crm": minor
---

Groundwork for quote-led mode (`specs/203-quote-led-crm/`):

- A workflow stage of kind `closed` is refused with `CRM_WORKFLOW_INVALID`
  (`closed_kind_not_offered`) while quote-led mode is off; an existing one keeps working.
- The guard event carries `fromStageKind`, `toStageKind` and `stageCause` beside the legacy fields.
- New ungated contribution seam `quoteTriggerRegistry` (`QuoteTriggerRegistryPort`): the seven
  built-in quote triggers, and `register` for a module's own; a trigger whose owner is absent is
  not listed.
- `CRM_WORKFLOW_INVALID` declares four more tokens with sentences in English and Polish.
