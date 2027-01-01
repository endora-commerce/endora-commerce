---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-inventory': patch
---

An order below zero goes through with the strategies `lowest_stock_first` and `highest_stock_first` too (issue #3917). When no warehouse has enough, the whole line goes to the one with the most available pieces, ties by warehouse code.
