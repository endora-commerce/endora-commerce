import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Migration20261228T190300AdminNotificationsRequiredPermission as RequiredPermission } from '@endora-commerce/mod-admin-notifications/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2909 — rolling the column back must not leave an entry meant for some
 * administrators where every one with `admin:read` reads it. `down()` runs on the
 * real schema inside a transaction that is rolled back.
 */
describe('admin_notifications migration — required permission', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });

  it('down() deletes the entries that name a permission and keeps the others; up() works again', async () => {
    const em = await db.beginTx();
    const run = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new RequiredPermission(em.getDriver(), em.config);
      await migration[direction]();
      for (const query of migration.getQueries()) await em.execute(query as string);
    };
    const kinds = async (): Promise<string[]> =>
      (
        await em.execute<Array<{ kind: string }>>(
          `select "kind" from "admin_notifications" where "kind" like 'test.rollback.%' order by "kind"`,
        )
      ).map((row) => row.kind);
    try {
      await em.execute(`
        insert into "admin_notifications" ("id", "audience", "kind", "title", "source_module_id", "required_permission") values
          (gen_random_uuid(), 'all_admins', 'test.rollback.all', 'For all', null, null),
          (gen_random_uuid(), 'all_admins', 'test.rollback.some', 'For some', 'returns', 'returns:read')`);
      expect(await kinds()).toEqual(['test.rollback.all', 'test.rollback.some']);
      await run('down');
      expect(await kinds()).toEqual(['test.rollback.all']);
      await run('up');
      expect(await kinds()).toEqual(['test.rollback.all']);
    } finally {
      await db.rollbackTx();
    }
  });
});
