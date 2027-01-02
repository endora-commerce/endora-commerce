---
"@endora-commerce/mod-returns": patch
---

The preview of a settlement that withholds damages now lists `seller_data` as missing when the seller's VAT number or company data is not filled in, instead of answering `missing: []` and leaving the refusal (`INVOICE_SELLER_DATA_MISSING`) to the settlement itself. The sum beside the Settle button names it in English and Polish. Nothing is asked while Invoices is absent, when no damages are withheld, or on a repeat whose money has already moved, which the settlement finishes and leaves the note failed; any other refusal of the note is still the settlement's (#4006).
