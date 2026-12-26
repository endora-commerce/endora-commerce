---
'@endora-commerce/mod-cms': patch
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-returns': patch
---

The server and the worker can start at the same moment also when a predefined CMS block or the default return statuses and reasons are missing: the later one waits for the first and finds them written, where it could stop or write them twice. When both store the default channel's invoice numbering pattern, the later one no longer warns that it could not.
