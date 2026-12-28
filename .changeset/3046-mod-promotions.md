---
"@endora-commerce/mod-promotions": minor
---

The CSV file of a coupon batch's codes starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. A program that reads the file finds the mark before the first column's name, and must read it as UTF-8 with a byte order mark (#3046).
