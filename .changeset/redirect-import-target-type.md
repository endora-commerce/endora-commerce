---
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/mod-import-export': patch
'@endora-commerce/contracts': minor
---

A URL redirects file no longer needs a `target_type` column: without it, a target beginning with `/` is read as a path and one beginning with `http://` or `https://` as a full address, with the checks a row that names the type meets. Any other target is refused for its row with `TARGET_TYPE_REQUIRED` and a sentence that names the column and its values; before, every such row was refused for its `target`. `urlRedirectCsvRowSchema` accepts a row without `target_type`, and `importRules` reads the type. An explicit `target_type` is read as before.
