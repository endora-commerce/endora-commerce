import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import {
  SEEDED_HOOKS,
  reconcileSeededHooks,
} from '../../../../packages/modules/cms/src/backend/services/seed-hooks.js';

/**
 * The server and the worker both seed the system CMS hooks at boot. On a
 * database without them both read every hook as missing and both insert it;
 * before the fix the slower process ended its boot on `cms_hooks_code_unique`
 * (Postgres 23505). Same shape as the other seeders' concurrent-boot tests
 * (issue #2130), over a database of this file's own.
 */
describe('cms — concurrent boot hook seed', () => {
  let db: FirstBootTestDb;
  const channelId = randomUUID();

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'cms_concurrent_boot' });
    const em = db.orm.em.fork();
    await em.execute(`delete from "cms_hooks" where "is_system" = true`);
    await em.execute(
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

  async function race(): Promise<number[]> {
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null =>
      method === 'find' && (args[0] as { name?: string }).name === 'CmsHook' ? 'hooks' : null;
    const run = () => {
      const em = gatedEntityManager(db.orm.em.fork(), barrier, keyOf);
      return reconcileSeededHooks(() => em);
    };
    const results = await Promise.allSettled([run(), run()]);
    return results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value.inserted;
    });
  }

  it('two seeds racing both resolve, with each hook and each binding once', async () => {
    const inserted = await race();
    expect(inserted[0]! + inserted[1]!).toBe(SEEDED_HOOKS.length);

    const [row] = (await db.orm.em.fork().execute(
      `select (select count(*)::int from "cms_hooks" where "is_system") as "hooks",
              (select count(*)::int from "cms_hook_sales_channels" where "sales_channel_id" = ?) as "bindings"`,
      [channelId],
    )) as Array<{ hooks: number; bindings: number }>;
    expect(row).toEqual({ hooks: SEEDED_HOOKS.length, bindings: SEEDED_HOOKS.length });
  });

  it('keeps an edited hook as the operator left it', async () => {
    const em = db.orm.em.fork();
    const code = SEEDED_HOOKS[0]!.code;
    await em.execute(`update "cms_hooks" set "name" = 'Edited', "active" = false where "code" = ?`, [code]);
    expect(await race()).toEqual([0, 0]);
    expect(await em.execute(`select "name","active" from "cms_hooks" where "code" = ?`, [code])).toEqual([
      { name: 'Edited', active: false },
    ]);
  });
});
