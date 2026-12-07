/**
 * `search reindex` — push every Sales Channel's public product surface into
 * Meilisearch (quickstart §3 / troubleshooting, tasks T067).
 *
 * Idempotent: call after a fresh `seed:dev` or whenever the index drifts from
 * PostgreSQL. Exits non-zero if Meilisearch is unreachable.
 *
 * ## What composing bought here, and what it closed
 *
 * This was `scripts/reindex.ts`, and it hand-built a **second** `SearchIndexer`
 * out of five services belonging to two other modules —
 * `CatalogAttributeReadService`, `CatalogProductReadService`,
 * `CatalogCategoryReadService`, `CustomFieldDefinitionService` and
 * `CustomFieldDefinitionsCache`. Those five imports were the whole of this
 * module's `check:module-boundary` shard, five of the eighteen keys left to
 * drain across the repository, escalated rather than cut on the ground that *"a
 * module-owned CLI entry point has no container and no `ModuleContext`, so
 * there is nothing here to resolve `catalogAttributeReadPort` … from"*.
 *
 * The host composes now, so this resolves `searchHandle` — **this module's own
 * registration** — and reindexes through the one indexer the composition holds,
 * built in `backend.ts` from those same ports. All five keys go and
 * `custom_fields` never becomes a `search` dependency: it leaked in only as a
 * collaborator of the `catalog` service the CLI was constructing, and `catalog`
 * owns that edge.
 *
 * Two defects go with them. The old script handed
 * `CustomFieldDefinitionService` a fake `CommandBus` that **threw on use** — an
 * audit seam disabled by construction, in a file no reviewer of a Command would
 * think to open — and it ran a second `SearchIndexer` and a second Meilisearch
 * client beside the module's own, which is the *"two instances of one service,
 * neither required to agree with the other"* shape `search/backend.ts` records
 * as the reason `searchReindexPort` came home.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, type ModuleContext } from '@endora-commerce/platform/kernel';
import type { SearchModuleHandle } from '../plugin.js';
import { SearchIndexBusy, type SearchIndexSync } from '../services/search-index-sync.js';

/** This module's own handle, plus the EntityManager factory every root supplies. */
interface SearchReindexCradle {
  readonly searchHandle: SearchModuleHandle;
  readonly emFactory: () => EntityManager;
  readonly searchIndexSync: SearchIndexSync;
}

/**
 * How long the CLI waits for a running index-sync pass (spec 202, review checkpoint 4, W3): an
 * operator's command, so it waits rather than refusing at once; past it, it exits non-zero.
 */
const CLI_WAIT_MS = 10 * 60_000;

export async function reindex({
  ctx,
  out,
}: ModuleCliCommandContext<ModuleContext>): Promise<number> {
  // A cradle read and **not** `lazyPort<SearchModuleHandle>(ctx, 'searchHandle')`,
  // which compiles and then fails at runtime with
  // `handle.indexer.reindexAllChannels is not a function`. `lazyPort` returns a
  // proxy that answers *every* property with a function so it can forward a
  // method call — the same property that makes optional methods impossible
  // through a port (D-97.3) — so a nested reach like `handle.indexer` gets a
  // function rather than the indexer. `searchHandle` is this module's own name,
  // so a cradle read crosses no boundary and hides no edge from
  // `check:port-dependencies`; presence for this module was decided by the host
  // before this body ran.
  //
  // `reindexAllChannels` rather than `searchReindexPort.reindexAll` because the
  // per-channel breakdown below is what an operator runs this for, and the port
  // returns one total. Both run over the same indexer.
  //
  // Spec 202 (review checkpoint 4, W3) — under the index-sync drain's lease, as every full
  // reindex is, so no drain pass writes beside it; `searchIndexSync` is this module's own name.
  const cradle = ctx.cradle<SearchReindexCradle>();
  let results: Awaited<ReturnType<SearchModuleHandle['indexer']['reindexAllChannels']>>;
  try {
    results = await cradle.searchIndexSync.exclusive(
      'search: full reindex (CLI)',
      (guard) => cradle.searchHandle.indexer.reindexAllChannels(cradle.emFactory(), guard),
      { waitMs: CLI_WAIT_MS },
    );
  } catch (err) {
    rethrowIfModuleDisabled(err);
    const leaseLost = err instanceof Error && err.name === 'SearchIndexLeaseLost';
    if (!(err instanceof SearchIndexBusy) && !leaseLost) throw err;
    out('');
    out(leaseLost ? `Search reindex failed: ${(err as Error).message} — run it again.` : `Search reindex not run: ${(err as Error).message}`);
    out('');
    return 1;
  }

  out('');
  out('=== Search reindex complete ===');
  if (results.length === 0) {
    out('No Sales Channels found — run seed:dev first.');
  } else {
    for (const r of results) {
      out(
        `  ${r.channelCode.padEnd(16)} → ${r.indexUid.padEnd(28)} ` +
          `(${r.documentCount} document${r.documentCount === 1 ? '' : 's'})`,
      );
    }
  }
  out('');
  return 0;
}
