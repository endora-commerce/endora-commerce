---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-import-export": patch
"@endora-commerce/mod-i18n": patch
---

The import centre accepts a CSV file whose cells are separated by semicolons, for every entity it imports: products, categories, URL redirects and the SEO metadata sheet. That is how Excel saves "CSV UTF-8 (Comma delimited)" on a Windows set to Polish, and to other languages that write a decimal comma. The header row decides: a header with semicolons and no comma is read as semicolon-separated, anything else as comma-separated, exactly as before. A leading byte order mark is skipped. In a semicolon file a comma inside a cell is plain text. The row named when a file is not UTF-8 is counted by the same separator, so a quoted line break after a semicolon no longer moves it. Exports stay comma-separated.

`@endora-commerce/contracts` exports `delimiterOf(csv)`, beside `parseCsv`: `';'` when the file's header row holds a semicolon and no comma, else `','`. It does not read quotes, so a semicolon header holding a quoted comma answers `','`. The translations import and the URL redirect tester read the separator through it; what they accept is unchanged.
