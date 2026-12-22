import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Migration20261217T194428CoreAuditCallerSource } from '@endora-commerce/platform/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2672 — the code a port caller names itself with has its own nullable
 * column on the audit entry, `caller_source varchar(64)`, with no backfill and
 * no index: entries recorded before it keep `null`.
 *
 * `down()` runs on the real schema inside a transaction that is rolled back.
 */
describe('audit log migration — caller source column', () => {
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
       where table_schema = 'public' and table_name = 'audit_log_entries' and column_name = 'caller_source'`,
    )) as unknown[];

  it('is registered: the harness database, built from the registry, applied it', async () => {
    const applied = await db.orm.em
      .getConnection()
      .execute<Array<{ name: string }>>(`select name from mikro_orm_migrations where name = ?`, [
        Migration20261217T194428CoreAuditCallerSource.name,
      ]);
    expect(applied.map((r) => r.name)).toEqual(['Migration20261217T194428CoreAuditCallerSource']);
  });

  it('after up(), the column exists as a nullable varchar(64)', async () => {
    const conn = db.orm.em.getConnection();
    expect(await columns((sql) => conn.execute(sql))).toEqual([
      { column_name: 'caller_source', data_type: 'character varying', character_maximum_length: 64, is_nullable: 'YES' },
    ]);
  });

  it('down() drops the column and keeps every row; up() again restores it', async () => {
    const em = await db.beginTx();
    try {
      const count = async (): Promise<string> =>
        ((await em.execute(`select count(*)::text as n from audit_log_entries`)) as Array<{ n: string }>)[0]!.n;
      const before = await count();
      const down = new Migration20261217T194428CoreAuditCallerSource(em.getDriver(), em.config);
      await down.down();
      for (const query of down.getQueries()) await em.execute(query as string);
      expect(await columns((sql) => em.execute(sql))).toEqual([]);
      expect(await count()).toBe(before);

      const up = new Migration20261217T194428CoreAuditCallerSource(em.getDriver(), em.config);
      await up.up();
      for (const query of up.getQueries()) await em.execute(query as string);
      expect(await columns((sql) => em.execute(sql))).toHaveLength(1);
    } finally {
      await db.rollbackTx();
    }
  });
});
