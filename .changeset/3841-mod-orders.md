---
"@endora-commerce/mod-orders": minor
---

**Breaking.** `orderReadPort` implements the new `listSentLines`, which answers the lines of orders in *Shipment Sent* or *Completed* of the products asked for, in one statement. An overlay that replaces `orderReadPort` must implement it too. The refunded mark reads the same two statuses as before (#3841).
