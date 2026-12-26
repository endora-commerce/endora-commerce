---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-orders': minor
---

The confirmation e-mail of an order paid by bank transfer says how to pay, under the payment method: the ready proforma, or else the account from the *Seller company data* setting of the order's sales channel with the order's number as the title of the transfer, or else that the shop sends the details. An edited template needs no change as long as it shows the payment method. `invoices` publishes `orderTransferDetailsPort` for it, and `@endora-commerce/contracts` has `orderAwaitsTransfer`.
