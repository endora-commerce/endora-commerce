---
'@endora-commerce/contracts': minor
---

Issue #2787: a return correction can name why it corrects. Every addition is optional.

- `CorrectiveInvoiceInput.returnedOn` (`YYYY-MM-DD`): the calendar day a return was settled, in the shop's time zone. The issuing module names a returned line *Zwrot towaru (zwrot RMA-… z dnia …)* from it.
- `CorrectiveInvoiceLine.includedComplaints` (`CorrectionIncludedComplaint[]`, each `{ caseReference?, agreedOn }`): the complaints whose money this return line credits with it, when a line came back in full after a complaint on it.
- `CorrectiveInvoiceLine.fee` (`CorrectionLineFee`, `{ amount, reason? }`): the gross amount withheld on the returned line, stated as a fee included in the sale. It only names the line: it is never credited and is not checked against the amounts.
- `ERROR_CODES.RETURN_CORRECTION_MANUAL_REQUIRED` (409): a complaint the platform cannot correct, because the line it reduced is not on the invoice; `details.returnCaseId` and `details.invoiceId` name the case and the invoice.
- `ERROR_CODES.RETURN_CORRECTION_NO_LINES` (422): a case whose correction would credit nothing — a refund but no product line and no charge refunded; `details.returnCaseId` names the case.
- `OrderReturnRefund.awaitingCorrection` is now also `true` for a return's refund waiting for its correction, and `ReturnCaseCommandPort.issuePendingCorrectiveInvoices` issues returns' corrections as well as complaints'. An implementation of either outside this repository should follow that, or a VAT invoice issued through it counts a refund its correction documents.
