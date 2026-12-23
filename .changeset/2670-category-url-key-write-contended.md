---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

Issue #2670 — a category URL-key write that waits too long for another save of the same category or key says so, and a smaller categories file that cannot start is refused as a whole.

- **`@endora-commerce/mod-catalog`**: a category key write waits at most 5 s for the category's row and for each URL key it writes, while another save holds them. A write whose wait runs out is now refused `409 CATEGORY_URL_KEY_WRITE_CONTENDED`, with nothing written, where it answered `500 INTERNAL`: the admin create, update and delete (`POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id`, `DELETE …/categories/:id`) and `catalogCategoryCommandPort.setUrlKeys`. Sending it again in a moment succeeds. The sentence is in English and Polish.
- **`@endora-commerce/mod-catalog`**: a categories file with at most 64 keys whose wait for a larger file runs out is now refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing, like a larger file, where it reported `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` as the row error of the row that waited. A categories file whose row or key wait runs out is refused as a whole with `409 CATEGORY_URL_KEY_WRITE_CONTENDED` and imports nothing. The admin and port writes keep `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`.
- **`@endora-commerce/contracts`**: `ERROR_CODES` gains `CATEGORY_URL_KEY_WRITE_CONTENDED`.
