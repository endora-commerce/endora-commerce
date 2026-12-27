---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-payments': minor
---

A return's settlement that failed half-way is finished with what it decided, and never pays twice (issue #2903).

- `returns` stores what a refund or credit settlement decided on the case right before its money moves. A retry repeats it: the same amounts, documents and day. Other choices are refused with `409 RETURN_SETTLEMENT_DECIDED`. Until it is finished, the order's other cases, the case's own changes and the workflow step it needs are refused with `409 RETURN_SETTLEMENT_UNFINISHED`. A stored decision that cannot be read is refused with `409 RETURN_SETTLEMENT_DECISION_UNREADABLE`.
- A case an earlier version left behind is finished with the amounts of the corrective invoice it issued, or as the refund or credit it recorded.
- While a module that would know of such an attempt is switched off, a case filed before the upgrade is settled only on the operator's statement that nothing was done (`nothingDoneEarlier`, else `409 RETURN_EARLIER_ATTEMPT_UNKNOWN`), which the audit log records.
- The case page shows a started settlement read-only, says whether the refund may already have gone out, and offers *Finish the settlement*. The settlement read carries it as `decision`.
- `invoices` refuses an order's first VAT invoice while a return of it is being settled, with `409 INVOICE_RETURN_UNFINISHED`. An automatic invoice waits and is issued by itself once the return is finished; the order page and `GET /api/v1/admin/orders/:orderId/deferred-invoice` show the wait, and why it is still not issued once the return is finished. Its sale date is the day it was due.
- `contracts` adds the five error codes, `unfinishedSettlementReadPort`, `settlementDecisionViewSchema` and `deferredInvoiceSchema`.
- `payments` records a gateway refund also when the order has no paid payment row, so a retry with the same key is recognised. It is still not capped.
