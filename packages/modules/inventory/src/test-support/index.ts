/**
 * `inventory`'s test support (`@endora-commerce/test-kit/support`): the tables
 * of this module whose rows must not survive from one test file into the next.
 *
 * **Why the stock synchronisations are here (`specs/219-erp-stock-sync/`).**
 * `stock_syncs` hangs off `warehouses`, which the harness does not truncate, so
 * a session one file left behind would stand for every later file on the same
 * worker database: a completed one refuses a later start on the same warehouse
 * whose snapshot is not later (FR-008), and an open one is superseded by it. A
 * test that needs a synchronisation starts its own.
 *
 * `stock_sync_items` is named beside it although it cascades from
 * `stock_syncs`: a cascade is a property of today's foreign keys, not a
 * guarantee, and the reset should not depend on it.
 *
 * `stock_sync_sources` (issue #3841) hangs off `warehouses` too: a source one file registered
 * would leave the allocations of a later file's synced orders to a run that file never starts.
 */
export const volatileTables: readonly string[] = ['stock_sync_items', 'stock_syncs', 'stock_sync_sources'];
