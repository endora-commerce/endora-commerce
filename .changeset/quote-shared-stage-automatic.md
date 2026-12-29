---
"@endora-commerce/mod-crm": minor
"@endora-commerce/contracts": minor
---

In quote-led mode an operator can no longer move a quote's opportunity by hand to the stage the `shared` quote trigger is mapped to: only sharing the quote, or first answering a customer's request, sets it. The move is refused with `409 CRM_QUOTE_LED_MANAGED` and the new token `shared_stage`, also through `opportunityCommandPort.transition`, and the quotes board no longer offers it. Opportunities that are not a quote's are unaffected. `GET /api/v1/admin/crm/workflow` answers the stage as `quoteSharedStatusCode`.
