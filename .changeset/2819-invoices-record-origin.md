---
'@endora-commerce/mod-invoices': patch
'@endora-commerce/contracts': minor
---

Issue #2819: `InvoiceRecord`, the shape `invoiceReadPort` returns, carries `origin` (`platform` or `erp_import`), so a module reading an order's invoices can tell a VAT invoice the platform issued from one imported from an ERP. An implementation of `invoiceReadPort` outside this repository has to set it; one that only reads the records needs no change.
