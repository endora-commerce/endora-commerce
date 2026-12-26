---
'@endora-commerce/mod-sales-channels': minor
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-document-templates': patch
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-comparisons': patch
'@endora-commerce/mod-organizations': patch
---

Customers see dates in the time zone of the sales channel, set on the channel's page: in the store, in
e-mails, and in quote and comparison PDFs (issue #2991). `returns.time_zone` is empty by default and only
overrides the channel's zone. The quote PDF prints the day of the current revision, not of the download
(issue #3423).
