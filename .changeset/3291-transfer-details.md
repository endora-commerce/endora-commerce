---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': minor
---

`GET /api/v1/orders/:id/transfer-details` tells a buyer how to pay an order they placed with a bank transfer: the ready proforma, or else the account from the *Seller company data* setting of the order's sales channel with the order's number as the title of the transfer, or else that the shop sends the details. Only the person who placed the order gets it, and only while the order awaits payment. `@endora-commerce/contracts` holds the reply as `orderTransferDetailsResponseSchema`.
