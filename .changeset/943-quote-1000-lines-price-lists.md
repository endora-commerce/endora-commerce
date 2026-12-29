---
"@endora-commerce/mod-price-lists": patch
---

`buyerLinePricePort.resolveForBuyer` and the price explanation now price all the lines of one call together, where they priced each group of 100 lines separately and read the buyer's price lists again for each group (issue #943). The products are still read 100 at a time, and the prices answered are unchanged.
