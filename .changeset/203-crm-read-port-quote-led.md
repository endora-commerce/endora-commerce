---
"@endora-commerce/mod-crm": minor
---

`specs/203-quote-led-crm/` FR-032a: the published Opportunity read port fills `stageKind` (the
stage's own kind, `closed` included), keeps the legacy `statusKind`, and names the record's
`payerOrganizationId` and, while quote-led mode is on, the `quoteRequestId` it was created for.
With the mode off `quoteRequestId` is always `null`.
