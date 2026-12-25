---
"@endora-commerce/contracts": minor
---

`automationSendStepSchema` and `automationWaitStepSchema` gain an optional `id` (UUID), always present in an answer of the newsletter automation endpoints. `createAutomationRequestSchema` and `updateAutomationRequestSchema` refuse two steps with the same `id`.
