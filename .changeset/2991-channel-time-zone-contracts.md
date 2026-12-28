---
'@endora-commerce/contracts': minor
---

A sales channel has a time zone (issue #2991): the setting `sales_channels.time_zone`, read with
`salesChannelTimeZoneFor`. `formatMoment` writes a moment in a language and a zone, and
`PublicSalesChannel` carries `timeZone`.

**Breaking.** `DocumentRenderContext` has a new required member, `timeZone`: the zone a document type
prints its dates in. The document engine always gives it. Code that builds such a context itself, for
example a test of a document block, has to add it. `QuoteRequestDocumentData.quote` has a new required
`issuedAt` (issue #3423).
