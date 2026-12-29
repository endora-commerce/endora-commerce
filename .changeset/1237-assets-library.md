---
'@endora-commerce/mod-assets-library': minor
---

A public file can have a QR code to print (#1237). **Make QR code** in the file's panel draws it as SVG or PNG. The code holds an address of the shop, `https://<shop>/q/<code>`, and keeps opening the current file after the file is replaced, renamed, given another permalink or moved to other storage. The panel also shows how many times the file was opened, by its code and by its direct link, in total and day by day for 30 days; only a number per file, day and kind is kept. Before a file with a code is made private or deleted, the panel says that the printed code will stop.

A storefront of your own needs a `/q/<code>` route before anything is printed: the documentation page *Assets library*, section *QR code and openings*, says what it answers. The panel asks the shop before the first download and warns when it does not serve codes. New: `GET` and `POST /api/v1/admin/assets/:id/qr-code`, `GET …/qr-code/image`, `POST …/qr-code/check`, `GET …/access-counts` and `GET /api/v1/storefront/asset-codes/:code`.
