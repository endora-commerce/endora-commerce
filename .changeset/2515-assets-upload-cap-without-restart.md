---
"@endora-commerce/mod-assets-library": patch
---

The admin upload and replace routes (`POST /api/v1/admin/assets` and
`POST /api/v1/admin/assets/:id/replace`) limit a file by `assets.max_file_size_mb` as it is set when
the request arrives. A cap raised, lowered or switched to `0` (no cap) after the backend started
applies to the next upload without a restart. Before, the multipart parser kept the cap read at
boot: a file over it was cut short there, the upload route stored the first part of the file as a
new asset and then answered `413 VALIDATION_FAILED` ("request file too large"), and the replace
route refused a file under a raised cap.

A file over the cap now answers `413 ASSET_UPLOAD_TOO_LARGE` with `details.maxFileSizeMb` and
stores nothing: no asset row and no stored object, and a replace keeps the asset's file and its
content version. The upload pipeline also refuses a multipart file part that its parser ended
early at the parser's own limit, rather than storing the part's bytes as the whole file.
