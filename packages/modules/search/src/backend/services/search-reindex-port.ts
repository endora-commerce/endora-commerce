import type { EntityManager } from '@mikro-orm/postgresql';
import type { SearchReindexPort } from '@endora-commerce/contracts';
import type { SearchEventSubscriber } from './search-event-subscriber.js';
import type { SearchIndexer } from './search-indexer.js';
import type { SearchIndexSync } from './search-index-sync.js';

/**
 * How long `reindexAll` (catalog's `search_reindex` bulk operation) waits for a running index-sync
 * pass before it throws `SearchIndexBusy`. The bulk operation catches it and marks the operation
 * failed with that message (the operation's own handling of any reindex failure); an operator
 * runs it again, and the periodic sweep covers it meanwhile.
 */
export const SEARCH_REINDEX_PORT_WAIT_MS = 5 * 60_000;

/**
 * `searchReindexPort` over the module's one indexer and subscriber (T143a): a full reindex runs
 * at once, as the `search:reindex` CLI and the admin "Reindex products" button run it; a list of
 * products is **marked** for the index-sync drain like any per-product update (spec 202, research
 * R-22 item 1 — one writer to the index), and is written at once only where the composition has no
 * queue connection.
 */
export function createSearchReindexPort(deps: {
  readonly emFactory: () => EntityManager;
  readonly indexer: Pick<SearchIndexer, 'reindexAllChannels'>;
  readonly subscriber: Pick<SearchEventSubscriber, 'markProducts'>;
  /** The index-sync lease the full reindex runs under (spec 202, review checkpoint 4, W3). */
  readonly exclusive: SearchIndexSync['exclusive'];
}): SearchReindexPort {
  return {
    async reindexAll(): Promise<{ documentCount: number }> {
      return deps.exclusive(
        'search: full reindex (searchReindexPort)',
        async (guard) => {
          const results = await deps.indexer.reindexAllChannels(deps.emFactory(), guard);
          return { documentCount: results.reduce((sum, r) => sum + r.documentCount, 0) };
        },
        { waitMs: SEARCH_REINDEX_PORT_WAIT_MS },
      );
    },
    async reindexProducts(productIds: readonly string[]): Promise<void> {
      await deps.subscriber.markProducts(productIds, 'organization.merge');
    },
  };
}
