---
"@endora-commerce/mod-quote-requests": patch
---

The quote PDF's own words follow the document's language for every language enabled on the
Languages screen: the header, parties, notes and details labels, the quote status, the line and
total column names, yes and no for a boolean attribute, and the template editor's sample quote.
They are read from the `quote_requests` bundle at the quote's sales channel, so the wording set on
the Translations screen applies, and English and Polish stay the fallback. The template editor's
canvas draws the same labels in the edited layout's language. `createQuoteRequestDocumentType`
and `QuoteDocumentDataBuilder` take an optional `translate`, and `displayAttributeValue` an
optional yes and no pair.

The package publishes a new `./document` subpath: the React-free, dependency-free built-in texts
of the quote PDF and the bundle key of each, which the module's own backend and admin both read.
