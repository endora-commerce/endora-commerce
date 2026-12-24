---
'@endora-commerce/mod-catalog': patch
---

Two filter options whose values the sort order holds equal, such as `é` written in its two Unicode encodings, now always come in the same order. Before, their order followed the order in which the products were read.
