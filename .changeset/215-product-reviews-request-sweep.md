---
"@endora-commerce/mod-product-reviews": patch
---

Review requests: while no e-mail can be sent, a run stops at the first due request instead of reading the order and the consent of every one. Without the `returns` module, the request of an order refunded in full is closed instead of asking for a review of everything in it.
