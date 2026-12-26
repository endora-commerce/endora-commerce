---
'@endora-commerce/contracts': minor
---

A sales channel has a time zone (issue #2991): the setting `sales_channels.time_zone`, read with
`salesChannelTimeZoneFor`. `formatMoment` writes a moment in a language and a zone,
`PublicSalesChannel` carries `timeZone`, and `DocumentRenderContext.timeZone` is the zone a document
type prints dates in. `QuoteRequestDocumentData.quote` has a required `issuedAt` (issue #3423).
