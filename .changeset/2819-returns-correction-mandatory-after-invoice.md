---
'@endora-commerce/mod-returns': minor
'@endora-commerce/contracts': minor
---

**BREAKING:** `POST /api/v1/admin/returns/:id/settlement` with `resolutionType` `refund` or `credit` and `createCorrectiveInvoice: false` is now refused with `422 VALIDATION_FAILED`, `details.code` `corrective_invoice_required`, when the order has a VAT invoice the platform issued; nothing is settled and no money moves. Before, the request was accepted and the case recorded its correction as `not_requested`. A client that sent `{ "resolutionType": "refund", "lines": [ … ], "createCorrectiveInvoice": false }` for such an order must now send `"createCorrectiveInvoice": true`, or leave the field out. Ruled under D-307.

Issue #2819: once the platform issued the order's VAT invoice, every settlement that lowers its value issues a corrective invoice.

- This covers a returned-goods refund, partial or full, a complaint settled with a refund or a credit, and a refused parcel. The settlement shows *Create corrective invoice* ticked and disabled, with a hint saying the platform issued the order's VAT invoice. If that invoice is issued while the form is open, the settlement is refused, the page says so, and the option is fixed on.
- Unchanged: when the order's VAT invoice was imported from an ERP, or `invoices` is off, the option stays the operator's and the hint says the corrective invoice is issued where the invoice was issued. A replacement or a repair moves no money and issues no correction. Before the order's first VAT invoice the correction follows that invoice and `createCorrectiveInvoice: false` is still ignored; a refused parcel before it needs none.
- Outcomes already recorded as `not_requested` are not migrated and no correction is issued for them; the 0.117.0 upgrade note asks to review them with an accountant.
- `GET /api/v1/admin/returns/:id/settlement` gains `correctiveInvoiceBasis` on an open case with an order: `platform_invoice`, `awaiting_first_invoice` or `issued_elsewhere`, absent where nothing is corrected. `settlementPrefillSchema` and the new `correctiveInvoiceBasisSchema` in `@endora-commerce/contracts` describe it.
