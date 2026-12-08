---
"@endora-commerce/contracts": minor
---

`ProjectReadPort.findLinkByRecord(kind, id)` answers the link holding a record —
`{ projectId, linkId }` — if the caller may see its Project, else `null`
(`specs/203-quote-led-crm/` research R-08). A port implementation or test double of
`ProjectReadPort` adds the method.
