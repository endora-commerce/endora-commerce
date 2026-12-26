---
'@endora-commerce/mod-invoices': minor
---

Invoices, proformas, corrections and debit notes are dated the day it is in their sales channel's time zone (`sales_channels.time_zone`). The printed issue date, the default sale date, the year and month in the number and the year of the counter are that one day, stored with the document. Documents already issued keep their dates and numbers. The invoice list and the invoice page show this day, and the list's date filter compares it.
