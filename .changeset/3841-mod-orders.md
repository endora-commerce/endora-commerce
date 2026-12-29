---
"@endora-commerce/mod-orders": minor
---

**Breaking.** `orderReadPort` implements the new `sumSentQuantities`, which counts the lines of orders in *Shipment Sent* or *Completed*. An overlay that replaces `orderReadPort` must implement it too. The refunded mark reads the same two statuses as before (#3841).
