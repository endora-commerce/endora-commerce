import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { secondWhileFirstIsOpen } from '../../helpers/boot-race.js';
import { CmsBlockSeedService } from '../../../../packages/modules/cms/src/backend/services/cms-block-seed-port.js';

/**
 * Issue #3200 — the server and the worker seed the same predefined block at boot. `cms_blocks.code`
 * has no unique key, so without the lock the later process wrote a second block, or stopped on the
 * channel binding.
 */
describe('cms — concurrent boot block seed', () => {
  let db: FirstBootTestDb;
  const channelId = randomUUID();

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'cms_block_concurrent_boot' });
    await db.orm.em.fork().execute(
      `insert into "sales_channels"
         ("id","code","name","default_language","default_currency","languages","currencies",
          "system_default","created_at","updated_at")
       values (?, 'default', '{"en-US":"Default"}'::jsonb, 'en-US', 'EUR',
               '["en-US"]'::jsonb, '["EUR"]'::jsonb, true, now(), now())`,
      [channelId],
    );
  });
  afterAll(async () => {
    await db.close();
  });

  it('writes the block and its binding once, and neither process stops', async () => {
    const code = 'seeded-twice';
    const seed = (em: EntityManager) =>
      new CmsBlockSeedService(() => em).ensureSeededBlock({ name: 'Seeded', code, content: { languages: { 'en-US': {} } }, languages: ['en-US'] });
    await secondWhileFirstIsOpen(db.orm.em, seed);

    const [row] = await db.orm.em.fork().execute<Array<{ blocks: number; bindings: number }>>(
      `select (select count(*)::int from "cms_blocks" where "code" = ?) as "blocks",
              (select count(*)::int from "cms_block_sales_channels" where "code" = ?) as "bindings"`,
      [code, code],
    );
    expect(row).toEqual({ blocks: 1, bindings: 1 });
  });
});
