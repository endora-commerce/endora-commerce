---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

Issue #2670 — a category URL-key write that runs out of time waiting for a categories file says so.

- **`@endora-commerce/mod-catalog`**: while a categories file with more than 64 keys imports, it holds the category URL-key namespace, and every other category key write that changes a key waits for it for at most 30 s: the admin create, update and delete (`POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id` with a changed `slug` or `channelUrlKeys`, `DELETE …/categories/:id`), `catalogCategoryCommandPort.setUrlKeys`, and a smaller categories file. A write whose wait runs out is now refused `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, with nothing written, where it answered `500 INTERNAL`; sending it again once the file has finished succeeds. A smaller categories file whose wait runs out is refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing. The category panel shows the refusal's sentence, in English and Polish, and keeps the unsaved edits.
- **`@endora-commerce/contracts`**: `ERROR_CODES` gains `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`.
