---
'@endora-commerce/contracts': patch
'@endora-commerce/platform': patch
'@endora-commerce/mod-blog': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-cms': patch
---

A blog address, a tag, a content block or a content hook looked up with a control character in it is
answered as not found. Any other request with a character the database does not store is answered
with `400 VALIDATION_FAILED` and logged as a warning.
