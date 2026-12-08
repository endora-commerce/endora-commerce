---
"@endora-commerce/contracts": minor
---

`ERROR_CODES` gains three CRM codes for quote-led mode (`specs/203-quote-led-crm/`
contracts/admin-api.md §4): `CRM_QUOTE_LED_MANAGED` (409, an operator's write refused on a quote's
Opportunity, the act in `details.code`), `CRM_QUOTE_LED_OFF` (409, the trigger mapping outside the
mode, `details.reason`) and `CRM_STATUS_IN_TRIGGER_MAPPING` (409, a stage a trigger maps to).
