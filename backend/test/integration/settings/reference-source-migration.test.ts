import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Migration20261210T155304CoreSettingsReferenceSource } from '@endora-commerce/platform/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Reference settings (`specs/208-quote-line-editing/` Q-11, Q-17) — two
 * nullable columns on `settings`, and no new value type.
 *
 * `down()` runs on the real schema inside a transaction that is rolled back.
 */
describe('settings migration — reference source columns', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  const columns = async (execute: (sql: string) => Promise<unknown>): Promise<unknown[]> =>
    (await execute(
      `select column_name, data_type, character_maximum_length, is_nullable
       from information_schema.columns
       where table_schema = 'public' and table_name = 'settings'
         and column_name in ('reference_source', 'reference_filter')
       order by column_name`,
    )) as unknown[];

  it('is registered: the harness database, built from the registry, applied it', async () => {
    const conn = db.orm.em.getConnection();
    const applied = await conn.execute<Array<{ name: string }>>(
      `select name from mikro_orm_migrations where name = ?`,
      [Migration20261210T155304CoreSettingsReferenceSource.name],
    );
    expect(applied.map((r) => r.name)).toEqual(['Migration20261210T155304CoreSettingsReferenceSource']);
  });

  it('after up(), both columns exist as nullable varchar(64), and the value types are unchanged', async () => {
    const conn = db.orm.em.getConnection();
    expect(await columns((sql) => conn.execute(sql))).toEqual([
      { column_name: 'reference_filter', data_type: 'character varying', character_maximum_length: 64, is_nullable: 'YES' },
      { column_name: 'reference_source', data_type: 'character varying', character_maximum_length: 64, is_nullable: 'YES' },
    ]);
    const labels = await conn.execute<Array<{ enumlabel: string }>>(
      `select e.enumlabel from pg_type t join pg_enum e on e.enumtypid = t.oid
       where t.typname = 'setting_value_type' order by e.enumsortorder`,
    );
    expect(labels.map((r) => r.enumlabel)).toEqual([
      'string',
      'number',
      'boolean',
      'json',
      'string_list',
      'secret',
      'credential_ref',
    ]);
  });

  it('down() drops both columns and keeps every row', async () => {
    const em = await db.beginTx();
    try {
      const count = async (): Promise<string> =>
        ((await em.execute(`select count(*)::text as n from settings`)) as Array<{ n: string }>)[0]!.n;
      const before = await count();
      const migration = new Migration20261210T155304CoreSettingsReferenceSource(em.getDriver(), em.config);
      await migration.down();
      for (const query of migration.getQueries()) await em.execute(query as string);
      expect(await columns((sql) => em.execute(sql))).toEqual([]);
      expect(await count()).toBe(before);
    } finally {
      await db.rollbackTx();
    }
  });
});
