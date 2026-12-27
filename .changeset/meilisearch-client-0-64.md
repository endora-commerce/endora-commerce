---
"@endora-commerce/mod-search": patch
---

The search module is now built and tested against the Meilisearch JavaScript client ^0.64.2, and the backend application now installs that version. The module's peer range, `^0`, is unchanged.

**A dropped status check no longer fails an indexing wait.** Indexing writes to Meilisearch and then checks the task until it settles. When one of those checks cannot reach the engine, the client now tries again up to three times, 100 ms and then 200 ms apart. Before, the first failed check ended the wait. So a short network interruption during a reindex, an index-sync batch or a settings update no longer reports a failure for a write Meilisearch had already accepted. If the engine stays unreachable, the wait fails as before, about 300 ms later. The wait still stops at `search.index_task_timeout_seconds`. It now stops at that limit even when the limit falls between two checks, and it is still reported as a task that is still running.

Nothing else changes for a shop or an operator. Search queries, their results, the documents and settings written to the index, and the messages shown when the engine is unavailable or refuses a query are the same. The supported server is still Meilisearch 1.x, so an instance running Meilisearch v1.11 needs no change.
