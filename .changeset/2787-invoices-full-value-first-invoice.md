---
'@endora-commerce/mod-invoices': minor
---

Issue #2787: the order's first VAT invoice documents the sale as delivered.

- The first VAT invoice carries every line at its ordered quantity, the whole discount, the delivery and the payment surcharge, whatever came back before it. A return settled before it no longer takes its goods off it; the returns module corrects each such return straight after the invoice. Invoices issued before the upgrade are not changed.
- `POST /api/v1/admin/orders/:orderId/invoices` no longer answers `422 INVOICE_ORDER_REFUNDED` with `details.reason` `returned_in_full`: an order returned in full is invoiced and corrected to zero. `refunded_in_full` still refuses an order whose payments were refunded in full outside any return.
- A VAT invoice no longer carries a *Retained on return* line (`line_kind` `retained`); a proforma still does.
- An order whose payment status is `refunded` no longer counts every amount received as refunded when the refunds are documented by corrections: the invoice states paid what it charges.
- A correction line for a return reads *Zwrot towaru (zwrot RMA-… z dnia …)* in Polish and *Returned goods (return RMA-… of …)* in English, from `CorrectiveInvoiceInput.returnedOn`. With `includedComplaints` it reads *Zwrot towaru po reklamacji (reklamacja RMA-… uzgodniona …; zwrot RMA-… z dnia …)*; with `fee` it adds *potrącono `{kwota}` `{waluta}` brutto: opłata związana ze zwrotem towaru*. A withheld amount is never named a price reduction. A correction built without these fields is named as before.
