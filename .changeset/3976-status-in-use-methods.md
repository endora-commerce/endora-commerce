---
"@endora-commerce/mod-payment-methods": minor
"@endora-commerce/mod-delivery-methods": minor
---

Each module contributes a source to `orders`' `orderStatusReferenceRegistry` from a boot hook (#3976), answering which of its methods, inactive ones included, name an order status in `statusOnPending`, `statusOnSuccess` or `statusOnFailure` (payment) or `statusOnSuccess` or `statusOnFailure` (delivery), so `orders` refuses to delete that status with `409 ORDER_STATUS_IN_USE`. Both manifests declare the `contributes-to` edge on `orders:orderStatusReferenceRegistry`. While a module is switched off, its methods hold no status.
