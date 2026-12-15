---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-assets-library": minor
---

`ERROR_CODES` gains `ASSET_UPLOAD_INCOMPLETE`: an upload whose file did not arrive completely.

The admin upload and replace routes (`POST /api/v1/admin/assets` and
`POST /api/v1/admin/assets/:id/replace`) answer a request body that breaks off inside the file part
— a dropped connection, a request cut short — with `400 ASSET_UPLOAD_INCOMPLETE` and the sentence
"The file did not arrive completely. Try uploading it again." (also in Polish). Nothing is stored,
a replace keeps the current file, and no server fault is logged. Such a body used to answer
`500 INTERNAL` when it broke off within the first 4100 bytes of the file (the MIME sniff head), and
to leave the request pending forever when it broke off later.

`assetsLibraryPort.upload` and `assetsLibraryPort.replace` no longer hang either when the caller's
byte source fails after those 4100 bytes. They reject with the source's own error, unchanged, as
they already did for a failure within the first 4100 bytes, and the error is no longer raised as
an uncaught stream error. Nothing is written, and a replace clears its staging and previous-version
cleanup entries as it does for any other refused file. A storage failure still answers
`503 ASSET_STORAGE_UNAVAILABLE`, and the size cap still answers `413 ASSET_UPLOAD_TOO_LARGE`.
