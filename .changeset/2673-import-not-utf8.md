---
"@endora-commerce/mod-import-export": minor
"@endora-commerce/admin-kit": minor
---

Every import refuses a file that is not UTF-8 (`specs/216-seo-metadata-import-export/`, FR-027 and FR-045). This is a change of behaviour for every entity's import, products, categories, stock and URL redirects alike, and for API callers as well as the admin. It is not part of the SEO columns.

- `@endora-commerce/mod-import-export`: `POST /api/v1/admin/import/:entity` with a `text/csv` body decodes it as strict UTF-8. A body holding a byte that is not valid UTF-8 is refused as a whole with `400 VALIDATION_FAILED` and one detail, `{ path: 'body', issue: 'row N: not valid UTF-8', code: 'not_utf8', row: N }`. `row` is the first CSV row holding such a byte; the header is row 1, and a line break inside a quoted cell does not start a new row. The message says to save the file as "CSV UTF-8" and upload it again. Before, a Windows-1250 file was imported with its non-ASCII letters replaced. A byte order mark is still accepted. The character U+FFFD inside a cell is valid UTF-8 and is accepted, so an export of data that an earlier import left holding it imports again unchanged. A body sent as a JSON string is read as text, as before. A JSON body that is not a string is now `400 VALIDATION_FAILED`, `details: [{ path: 'body', issue: 'expected the CSV file itself as a text/csv body' }]`; before, it was a `500`.
- `@endora-commerce/mod-import-export`: the admin import screens send the chosen file as its bytes with `Content-Type: text/csv` instead of reading it as text in the browser, and word a `not_utf8` refusal in the operator's language with its row and the remedy: save the file in Excel as "CSV UTF-8 (Comma delimited)" and upload it again.
- `@endora-commerce/admin-kit`: `apiClient` sends a `Blob` body, a `File` included, as it is, under the content type the caller sets, instead of JSON-encoding it. Every other body is still sent as JSON.
