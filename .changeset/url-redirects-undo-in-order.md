---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-import-export': patch
'@endora-commerce/mod-url-redirects': patch
---

Two imports of redirects undone one after the other, the newer first, are now undone completely, and so is an import whose redirects a bulk delete removed and its undo put back. A redirect that says exactly what the import wrote no longer counts as changed since. An import applied before this release keeps the old rule. The list of redirects an undo left as they are names each by its old address instead of an id: `POST /api/v1/admin/url-redirects/imports/:id/revert` answers a `sourceDisplay` with each conflict. Once a file of redirects, product reviews or filter landing pages is applied, the counters of the import centre say *Created* and *Changed* instead of *To create* and *To change*.
