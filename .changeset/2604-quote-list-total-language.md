---
'@endora-commerce/mod-quote-requests': patch
---

Issue #2604: the admin quote request list writes each total in the admin language's number conventions (`useRfqNumberFormat`, the same format as the quote request screens), for example `33.50 PLN` in English and `33,50 PLN` in Polish. It used to write Polish numbers for every admin.
