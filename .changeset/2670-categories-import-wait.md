---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

Issue #2670 — a large categories file that cannot start is refused as a whole, and a write that changes no URL key does not wait for one.

- **`@endora-commerce/mod-catalog`**: a categories file with more than 64 keys waits at most 30 s for the category URL-key namespace, held by another such file or by key writes in flight. A file whose wait runs out is now refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing, where it answered `500 INTERNAL`; the import route answers that refusal, as it answers every other whole-file refusal. The sentence is in English and Polish.
- **`@endora-commerce/mod-catalog`**: a category key write whose keys all equal the stored ones — the category editor's save of a name, which always sends the URL key, a `PATCH …/categories/:id` with the same `slug` and `channelUrlKeys`, or `setUrlKeys` with the stored keys — takes no namespace or key lock. So it no longer waits for a large categories file, and is never refused `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`. A write that changes a key waits as before. The admin create always writes a key, so it always waits.
- **`@endora-commerce/contracts`**: `ERROR_CODES` gains `CATEGORIES_IMPORT_IN_PROGRESS`.
