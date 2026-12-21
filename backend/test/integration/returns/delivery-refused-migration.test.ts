import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2787 (PR 2) — `return_cases.delivery_refused`, `boolean not null
 * default false`: a case filed before the column existed was a delivered
 * parcel, so every existing row reads `false`, and `down()` drops the column.
 *
 * The migration has already run against this database, so its statements are
 * executed by hand inside the fixture's transaction; every change is rolled
 * back after each case.
 */

const MIGRATION_DIR = '../../../../packages/modules/returns/src/migrations/';

type MigrationClass = new (driver: never, config: never) => Migration;

async function migrationClass(): Promise<MigrationClass> {
  const barrel = (await import(new URL(`${MIGRATION_DIR}index.js`, import.meta.url).href)) as {
    migrations: Array<MigrationClass & { name: string }>;
  };
  const found = barrel.migrations.filter((m) => /ReturnsCaseDeliveryRefused$/.test(m.name));
  expect(found, 'one returns migration adds `delivery_refused`').toHaveLength(1);
  return found[0]!;
}

async function statements(direction: 'up' | 'down'): Promise<string[]> {
  const Ctor = await migrationClass();
  // The base class only assigns these; nothing in `up()`/`down()` reaches the driver.
  const migration = new Ctor(undefined as never, undefined as never);
  await migration[direction]();
  return migration.getQueries().map((query) => String(query));
}

interface ColumnRow {
  data_type: string;
  is_nullable: string;
  column_default: string | null;
}

async function column(em: EntityManager): Promise<ColumnRow | undefined> {
  const rows = (await em.execute(
    `select "data_type", "is_nullable", "column_default"
       from information_schema.columns
      where table_name = 'return_cases' and column_name = 'delivery_refused'`,
  )) as ColumnRow[];
  return rows[0];
}

async function insertCase(em: EntityManager): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_cases"
       ("id", "kind", "order_id", "purchase_date", "organization_id", "customer_account_id", "sales_channel_id",
        "status_code", "currency", "submitted_at", "created_at", "updated_at")
     values (?, 'complaint', null, current_date, ?, ?, ?, 'new', 'PLN', now(), now(), now())`,
    [id, randomUUID(), randomUUID(), randomUUID()],
  );
  return id;
}

describe('#2787 — return_cases.delivery_refused', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(() => db.beginTx());
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  const run = async (direction: 'up' | 'down'): Promise<void> => {
    for (const sql of await statements(direction)) await db.em().execute(sql);
  };

  it('the migrated schema holds the column: boolean, not null, false by default', async () => {
    expect(await column(db.em())).toEqual({ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' });
  });

  it('down() drops it, and up() adds it back with every existing case not refused', async () => {
    await run('down');
    expect(await column(db.em())).toBeUndefined();
    const existing = await insertCase(db.em());

    await run('up');
    expect(await column(db.em())).toEqual({ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' });
    const rows = (await db.em().execute(`select "delivery_refused" from "return_cases" where "id" = ?`, [existing])) as Array<{
      delivery_refused: boolean;
    }>;
    expect(rows).toEqual([{ delivery_refused: false }]);
  });
});
