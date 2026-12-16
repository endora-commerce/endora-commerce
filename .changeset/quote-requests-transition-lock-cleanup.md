---
"@endora-commerce/mod-quote-requests": patch
---

Removes two unused internal helpers, `underRowLock` and `inTransaction`, from the quote request
row-lock module. Every quote request transition already runs as a Command that takes the row with
`lockUnchangedRow` inside the Command's own transaction, so nothing called them. No entry point
of the package exported them, and no behaviour changes.
