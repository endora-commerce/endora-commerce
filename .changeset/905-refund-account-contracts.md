---
'@endora-commerce/contracts': minor
---

The bank account a consumer's refund goes to (#905): `refundDetails` in the withdrawal's availability, an optional `refund` (`accountNumber`, `transferConsent`) in its request, an optional `refundAccount` in a case detail, `recordRefundAccountRequestSchema` and `refundAccountSchema` for `/api/v1/admin/returns/:id/refund-account`, and the port `paymentRefundRouteReadPort`. `normalizeBankAccountNumber` checks an IBAN of any country or a Polish number of 26 digits; `maskBankAccountNumber` keeps the country and the last four characters.
