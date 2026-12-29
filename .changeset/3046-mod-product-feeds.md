---
"@endora-commerce/mod-product-feeds": minor
---

The CSV file of a feed run's issues starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. A program that reads the file finds the mark before the first column's name, and must read it as UTF-8 with a byte order mark (#3046).

The feed files themselves have no mark, as before.
