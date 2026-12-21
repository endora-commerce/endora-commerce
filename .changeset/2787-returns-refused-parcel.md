---
'@endora-commerce/mod-returns': minor
---

Issue #2787: an operator can mark a return case *Parcel refused — never delivered* before settling it.

- The case page's *Case* card has a switch for it, saved at once, with a *Parcel refused* badge in the header while it is on. It is offered on a return of a platform order only, to an operator with `returns:write`, and is shown read-only once the case is settled or closed. The write goes through the Command Bus as `return_case.delivery_refused.set`, recording the mark before and after.
- `PUT /api/v1/admin/returns/:id/delivery-refused` sets or clears it. A settled case is refused with `409 INVALID_TRANSITION`, `details.code` `delivery_refused_frozen`; a case in a terminal status with `details.code` `delivery_refused_closed`; a complaint with `422 VALIDATION_FAILED`, `details.code` `delivery_refused_not_a_return`.
- Settled before the order's first VAT invoice, a refused case needs no correction: the settlement answers `correctiveInvoiceRequired: false`, its outcome is a final `not_due`, its refund is not held back for a correction, and *Issue corrective invoice* is not offered. The invoice leaves its goods off instead.
- Settled after the invoice, it is corrected like a return, and the correction names the refusal.
- A refused parcel is refunded in full: nothing may be withheld on it as a fee. Marking a case whose line is approved below its default, and settling a marked case with a refund or a credit below a line's default, answer `422 VALIDATION_FAILED`, `details.code` `delivery_refused_withheld`, with `details.returnCaseItemId`, before any money moves. The case page says how to go on: refund every line in full, or do not mark the parcel refused.
- Migration `20261221T093810_returns_case_delivery_refused` adds `return_cases.delivery_refused`, `false` for every existing case.
