---
"@endora-commerce/admin-kit": minor
---

`getBlob(path, init?)` in `@endora-commerce/admin-kit/lib`: a `GET` whose body is a file, such as a CSV export a screen hands to the browser as a download (`specs/216-seo-metadata-import-export/`). It answers `{ blob, response }` (`BlobResponse`). It sends the session cookies and goes through the same 401 handling as `apiClient`, so a `401` notifies the `onUnauthorized` listeners. A non-2xx answer rejects with the same `ApiError` the JSON client throws: the error envelope when the body is one, else `INTERNAL` naming the status. Nothing existing changes.
