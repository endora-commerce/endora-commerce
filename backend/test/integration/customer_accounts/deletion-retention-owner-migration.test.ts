import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Migration } from '@mikro-orm/migrations';
import { CUSTOMER_DELETION_RETENTION_DAYS_SETTING as CODE } from '@endora-commerce/contracts';
import { manifest } from '@endora-commerce/mod-customer-accounts';
import { ManifestReconciler, SettingCodeConflict } from '../../../src/kernel/settings/manifest-reconciler.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3955 — `customers.deletion_retention_days` moves to `customer_accounts` at the upgrade, with every
 * value an operator stored. The migration has already run on this database, so its statements are run by hand
 * over a row as the release before left it; everything is rolled back.
 */
type MigrationClass = new (driver: never, config: never) => Migration;

async function statements(direction: 'up' | 'down'): Promise<string[]> {
  const barrel = (await import(
    new URL('../../../../packages/modules/customer_accounts/src/migrations/index.js', import.meta.url).href
  )) as { migrations: Array<MigrationClass & { name: string }> };
  const [found] = barrel.migrations.filter(({ name }) => name.endsWith('CustomerAccountsOwnsDeletionRetention'));
  const migration = new found!(undefined as never, undefined as never);
  await migration[direction]();
  return migration.getQueries().map(String);
}

describe('#3955 — the deletion retention setting changes its owner', () => {
  let db: TestDb;
  let channelId: string;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    await db.beginTx();
    const em = db.em();
    await em.execute(`delete from "settings" where "code" = ?`, [CODE]);
    await em.execute(
      `insert into "setting_groups" ("id", "code", "name", "owner_module", "created_at", "updated_at")
       values (?, 'customers', 'Customers', 'customers', now(), now()) on conflict ("code") do nothing`,
      [randomUUID()],
    );
    const id = randomUUID();
    await em.execute(
      `insert into "settings" ("id", "code", "name", "group_id", "value_type", "default_value", "owner_module", "global_value", "created_at", "updated_at")
       select ?, ?, 'Customer deletion retention window (days)', "id", 'number', '365', 'customers', '90', now(), now()
         from "setting_groups" where "code" = 'customers'`,
      [id, CODE],
    );
    channelId = randomUUID();
    await em.execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en": "Test"}', 'en', 'PLN', now(), now())`,
      [channelId, `t3955_${channelId.slice(0, 8)}`],
    );
    await em.execute(
      `insert into "setting_values" ("id", "setting_id", "sales_channel_id", "value", "created_at", "updated_at") values (?, ?, ?, '45', now(), now())`,
      [randomUUID(), id, channelId],
    );
  });
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  const run = async (direction: 'up' | 'down'): Promise<void> => {
    for (const sql of await statements(direction)) await db.em().execute(sql);
  };
  const row = async (): Promise<unknown> =>
    (
      await db.em().execute(
        `select s."owner_module" as "owner", g."code" as "group", s."global_value" as "value", v."value" as "channel"
           from "settings" s join "setting_groups" g on g."id" = s."group_id"
           left join "setting_values" v on v."setting_id" = s."id" and v."sales_channel_id" = ? where s."code" = ?`,
        [channelId, CODE],
      )
    )[0];
  const reconcile = () => new ManifestReconciler(db.em()).apply([manifest.settings!]);

  it('keeps the stored values, and the boot then shows it with this module', async () => {
    await run('up');
    await run('up');
    await reconcile();
    db.em().clear();
    expect(await row()).toEqual({ owner: 'customer_accounts', group: 'customer_accounts_deletion', value: 90, channel: 45 });
  });

  it('is what the boot needs: without it the code is another module\'s', async () => {
    await expect(reconcile()).rejects.toBeInstanceOf(SettingCodeConflict);
  });

  it('goes back with the values', async () => {
    await run('up');
    await run('down');
    expect(await row()).toMatchObject({ owner: 'customers', value: 90, channel: 45 });
  });
});
