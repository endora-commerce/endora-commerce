---
"@endora-commerce/contracts": minor
---

`serializeCsv` writes a UTF-8 byte order mark before the first row. A program that reads its text without `parseCsv` finds the mark before the first column's name, and must read it as UTF-8 with a byte order mark. New: `csvDownload`, which puts the mark before a CSV file written another way (#3046).
