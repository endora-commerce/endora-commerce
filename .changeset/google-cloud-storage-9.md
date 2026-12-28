---
'@endora-commerce/mod-assets-library': minor
---

**Breaking.** The peer dependency `@google-cloud/storage` moves from `^7` to `^9`: an application that installs `@endora-commerce/mod-assets-library` must resolve version 9. Version 9 no longer exports `ApiError`; its errors are `GaxiosError`s, which `@google-cloud/storage` re-exports. An overlay that imports or catches `ApiError` imports `GaxiosError` instead and reads the HTTP status from `status` or `response.status`. On an error the library rejects with, the status is also still copied onto `code`, as in version 7.

What a shop or an operator with a GCS-backed assets library notices:

- **Retries.** The GCS adapter now hands the library its own retry decision with a limit of three retries. Without it, version 9 retries a bucket check or a file read that keeps failing with 408, 429, a 5xx answer or a network error without end, a few milliseconds apart. With it, such a request gives up after three retries spread over about two seconds and fails as it did before. A delete, a copy, an upload and a change of visibility are not retried automatically. Version 7 retried a delete and the removal of public access up to three times over about fifteen seconds. A failure of any of them is reported as before: the storage-unavailable error, and a failed delete stays queued for the cleanup sweep.
- **Objects that are already gone.** `isObjectNotFound` also reads a 404 from `status` and `response.status`. The cleanup pass and the purge jobs therefore keep treating a missing object as done, whichever shape the error has. The version 7 shape, `code: 404`, still counts.
- **Uploads.** The upload mode is unchanged: one simple, non-resumable request, with the CRC32C checksum checked. Version 9 reads the whole file into memory before it sends it, where version 7 streamed it. With `assets.max_file_size_mb` at `0` (no cap), a large upload holds its full size in the API process's memory while it is sent.
- **Downloads.** Unchanged. A read of a missing object still fails with a 404 before the first byte. The CRC32C check is unchanged too.
- **Signed links.** Private V4 signed URLs are unchanged: same host, same path, same query parameters, including the response content type and disposition overrides.
- **Error messages.** The adapter's own messages are unchanged. For an HTTP failure, the underlying error's message is still the API's message. For a network failure, it is now worded by gaxios, for example `request to … failed, reason: connect ECONNREFUSED`.
- **Log line.** With a service-account JSON configured, the API process logs ``The `credentials` option is deprecated`` each time it sets up the GCS adapter: at first use and after the storage settings change. The line comes from google-auth-library 11, which version 9 uses. It changes nothing.
- **Project id.** Version 9 needs a project id before its first request. With a service-account JSON, the id is read from that JSON. With application default credentials outside Google Cloud, set `GOOGLE_CLOUD_PROJECT`.
- **Emulators.** Version 9 authenticates every request, including against `STORAGE_EMULATOR_HOST`, which version 7 did not.

None of this was run against a real GCS bucket. The retry limits, error shapes and not-found handling were checked with the version 9 client against a local server that answers like the GCS JSON API. Upload, existence check, read, copy, delete, the read of a missing object and V4 signing were checked against the `fake-gcs-server` emulator, with the same result as on version 7.19.0. Real-bucket behaviour of credentials, project-id discovery, signed links opened in a browser, ACLs and large uploads was not checked.
