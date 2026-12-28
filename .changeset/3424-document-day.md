---
'@endora-commerce/mod-invoices': minor
---

**Breaking.** Invoices, proformas, corrections and debit notes are dated the day it is in their sales channel's time zone (`sales_channels.time_zone`), no longer the day in UTC. Code or SQL that takes the date out of `issuedAt` or the column `issued_at` reads `issuedOn`, `documentDayOf(document)` or the column `issued_on` instead.

- The printed issue date, the default sale date, the year and month in the number and the year of the counter are that one day, stored with the document. Before, the number took the server's day. Documents already issued keep their dates and numbers.
- The invoice list and the invoice page show this day, and the list's date filter compares it. A plain day in `filter[issuedFrom]` and `filter[issuedTo]` is included; a value that is no date answers `400`.
- A document is not issued while the zone cannot be read.
