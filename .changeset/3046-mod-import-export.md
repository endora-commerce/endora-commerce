---
"@endora-commerce/mod-import-export": minor
---

Every CSV export of the import centre starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. Until now only the files with SEO columns had one. A program that reads `GET /api/v1/admin/export/:entity.csv` finds the mark before the first column's name, and must read the file as UTF-8 with a byte order mark. The separator stays a comma, and an exported file still imports unchanged (#3046).
