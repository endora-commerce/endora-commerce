import type { EntityManager } from '@mikro-orm/postgresql';
import type { SearchIndexer } from './search-indexer.js';
import type { SearchIndexSync } from './search-index-sync.js';

/**
 * How long the admin "Reindex products" button waits for the index-sync drain to finish its pass
 * before answering that the index is busy (spec 202, review checkpoint 4, W3).
 */
export const SEARCH_REINDEX_ADMIN_WAIT_MS = 30_000;

/**
 * SearchReindexWorker — periodic full Meilisearch reindex.
 *
 * Wraps {@link SearchIndexer.reindexAllChannels} so the catalogue stays in
 * sync even when an incremental event was missed (e.g. a bulk import that
 * bypassed the catalog event bus, or a Meilisearch restart). The sweep runs
 * every `search.reindex_interval_minutes` minutes (Settings, default 10); the
 * same `reindex()` entry point also backs the admin "Reindex now" button.
 *
 * Public `reindex()` is a plain async function so tests can drive it directly
 * without Redis/BullMQ and so the admin route can call it synchronously.
 */
export interface SearchReindexWorkerDeps {
  emFactory: () => EntityManager;
  indexer: SearchIndexer;
  /**
   * Spec 202 (review checkpoint 4, W3) — the reindex runs under the index-sync drain's lease, so
   * no drain pass writes beside it and what changes meanwhile drains after it.
   */
  exclusive: SearchIndexSync['exclusive'];
}

export class SearchReindexWorker {
  constructor(private readonly deps: SearchReindexWorkerDeps) {}

  /**
   * `waitMs` — how long to wait for a running drain pass ({@link SEARCH_REINDEX_ADMIN_WAIT_MS} by
   * default); past it `SearchIndexBusy` is thrown and nothing is written.
   */
  async reindex(options: { readonly waitMs?: number } = {}): Promise<{ channelsReindexed: number; documentCount: number }> {
    return this.deps.exclusive(
      'search: full reindex',
      async (guard) => {
        const em = this.deps.emFactory();
        const results = await this.deps.indexer.reindexAllChannels(em, guard);
        const documentCount = results.reduce((sum, r) => sum + r.documentCount, 0);
        return { channelsReindexed: results.length, documentCount };
      },
      { waitMs: options.waitMs ?? SEARCH_REINDEX_ADMIN_WAIT_MS },
    );
  }
}
