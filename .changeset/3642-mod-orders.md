---
"@endora-commerce/mod-orders": minor
---

New customer routes `GET`, `PUT` and `DELETE /api/v1/checkout/draft` (#3642). A signed-in buyer's session keeps one checkout draft (`checkoutDraftSchema`: methods, pickup point and carrier details, addresses, invoice data, payer) for one hour after it was written: a read does not extend or consume it, and it is scoped to the buyer's Organization and session. A body over 32 KiB is refused with `413`. The storefront writes it when an order is refused and clears it when one is placed.
