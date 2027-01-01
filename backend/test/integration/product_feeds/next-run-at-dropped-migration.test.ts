import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Migration20270101T132707ProductFeedsNextRunAtDropped } from '@endora-commerce/mod-product-feeds/migrations';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/** Issue #3489 — the unused `product_feeds.next_run_at` is dropped; `down()` puts it back empty. */
describe('product_feeds — the migration that drops next_run_at', () => {
  let h: BackendServerHandle;

  async function run(direction: 'up' | 'down'): Promise<void> {
    const em = h.em();
    const migration = new Migration20270101T132707ProductFeedsNextRunAtDropped(em.getDriver(), em.config);
    await migration[direction]();
    for (const query of migration.getQueries()) await em.execute(query as string);
  }

  async function column(): Promise<Array<{ data_type: string; is_nullable: string }>> {
    return h.em().execute(
      `select "data_type", "is_nullable" from "information_schema"."columns"
        where "table_schema" = current_schema() and "table_name" = 'product_feeds' and "column_name" = 'next_run_at'`,
    );
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await run('up');
    await teardownBackendServer(h);
  });

  it('a migrated database has no such column', async () => {
    expect(await column()).toEqual([]);
  });

  it('goes down to the column as it was, and up again', async () => {
    await run('down');
    expect(await column()).toEqual([{ data_type: 'timestamp with time zone', is_nullable: 'YES' }]);
    await run('up');
    expect(await column()).toEqual([]);
  });
});
