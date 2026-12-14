---
"@endora-commerce/mod-assets-library": patch
---

An upload or a replace whose source stream fails after the first 4100 bytes (the MIME sniff
head) now rejects instead of never settling. This covers the admin upload and replace routes and
`assetsLibraryPort.upload` / `assetsLibraryPort.replace`. The rejection is the source's own error,
the same one a failure within the first 4100 bytes already rejected with, and it is no longer
raised as an uncaught stream error. Nothing is written, and a replace clears its staging and
previous-version cleanup entries as it does for any other refused file. A storage failure still
answers `503 ASSET_STORAGE_UNAVAILABLE`, and the size cap still answers `413 ASSET_UPLOAD_TOO_LARGE`.
