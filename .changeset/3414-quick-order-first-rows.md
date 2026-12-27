---
'@endora-commerce/mod-quick-order': patch
---

The quick-order import reads a file that starts with blank lines, with Excel's `sep=;` line, or with a byte order mark before a quoted header. When the header row is missing, the first row is listed among the rejected rows too.

The storefront's shopping list names a line's variant by its SKU, not by the start of its record id, and says so when the variant is no longer available.
