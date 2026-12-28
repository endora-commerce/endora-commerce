---
'@endora-commerce/mod-invoices': minor
---

Invoices, proformas and corrections are issued in two languages: the seller's, from the new setting *Primary language of invoices* (`invoices.primary_language`, Polish by default), and the language of the order beside it when that is another one. Labels, item names, units, the payment method and a correction's reason are printed in both. A line's `name` and `unit`, which an e-invoice and an accounting export read, are the primary language's. A correction takes its names and languages from the invoice it corrects. The labels are stored with the document when it is issued, so a translation changed later does not change it. A new block of the invoice template leaves its labels empty and prints them in the invoice's languages. Documents already issued do not change.
