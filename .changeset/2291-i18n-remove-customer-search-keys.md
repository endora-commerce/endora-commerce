---
'@endora-commerce/mod-i18n': minor
---

**Removed two core keys of the old quote-request customer search** (follow-up to #2291, `specs/199-quote-request-parties/`).

`rfqCreate.empty.customers` and `rfqCreate.placeholder.customer` are removed from `@endora-commerce/mod-i18n` (en, pl). The *Create quote request* screen replaced its customer search with the branch search, which reads the `quote_requests` module's own `parties.branch.*` keys, so nothing has read these two since. Any deployment override of them is now inert and can be deleted.
