import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2538 — `order_comments.order_id` and `order_applied_promotions.order_id`
 * reference `orders(id)`, `on update cascade on delete cascade`.
 *
 * The migration deletes nothing and stops on nothing: a table with no orphaned
 * row gets a validated reference, a table with orphans gets it `not valid` (new
 * rows are checked, the orphans stay) and a `NOTICE` naming the count.
 *
 * The migration has already run against this database, so its statements are
 * executed by hand inside the fixture's transaction, after dropping the
 * constraints it adds; every change is rolled back after each case.
 */

const MIGRATION_FILE =
  '../../../../packages/modules/orders/src/migrations/20261217T180424_orders_child_foreign_keys.js';
const MIGRATION_CLASS = 'Migration20261217T180424OrdersChildForeignKeys';

type MigrationClass = new (driver: never, config: never) => Migration;

async function statements(direction: 'up' | 'down'): Promise<string[]> {
  const mod = (await import(new URL(MIGRATION_FILE, import.meta.url).href)) as Record<string, MigrationClass>;
  const Ctor = mod[MIGRATION_CLASS];
  if (!Ctor) throw new Error(`${MIGRATION_CLASS} is not exported by ${MIGRATION_FILE}`);
  // The base class only assigns these; nothing in `up()`/`down()` reaches the driver.
  const migration = new Ctor(undefined as never, undefined as never);
  await migration[direction]();
  return migration.getQueries().map((query) => String(query));
}

const CHILDREN = [
  { table: 'order_comments', constraint: 'order_comments_order_id_foreign' },
  { table: 'order_applied_promotions', constraint: 'order_applied_promotions_order_id_foreign' },
] as const;

interface ForeignKeyRow {
  conname: string;
  convalidated: boolean;
  confdeltype: string;
  confupdtype: string;
  condeferrable: boolean;
  condeferred: boolean;
  referenced: string;
  columns: string;
}

async function foreignKeys(em: EntityManager, table: string): Promise<ForeignKeyRow[]> {
  return (await em.execute(
    `select con."conname", con."convalidated", con."confdeltype", con."confupdtype",
            con."condeferrable", con."condeferred", ref."relname" as "referenced",
            (select string_agg(att."attname", ',') from "pg_attribute" att
              where att."attrelid" = con."conrelid" and att."attnum" = any (con."conkey")) as "columns"
       from "pg_constraint" con
       join "pg_class" ref on ref."oid" = con."confrelid"
      where con."conrelid" = ?::regclass and con."contype" = 'f'`,
    [`"${table}"`],
  )) as ForeignKeyRow[];
}

async function insertOrder(em: EntityManager): Promise<string> {
  return insertOrderWithId(em, randomUUID());
}

async function insertOrderWithId(em: EntityManager, id: string): Promise<string> {
  await em.execute(
    `insert into "orders"
       ("id", "organization_id", "placed_by_customer_account_id", "sales_channel_id",
        "delivery_address", "billing_address", "delivery_method_id", "delivery_method_snapshot",
        "payment_method_id", "payment_method_snapshot", "subtotal", "tax_total", "delivery_total",
        "total", "currency", "placed_at", "created_at", "updated_at", "business_id")
     values (?, ?, ?, ?, '{}'::jsonb, '{}'::jsonb, ?, '{}'::jsonb, ?, '{}'::jsonb,
             0, 0, 0, 0, 'PLN', now(), now(), now(), ?)`,
    [id, randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), `T2538-${id}`],
  );
  return id;
}

async function insertComment(em: EntityManager, orderId: string): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "order_comments" ("id", "order_id", "body", "created_at") values (?, ?, 'note', now())`,
    [id, orderId],
  );
  return id;
}

async function insertAppliedPromotion(em: EntityManager, orderId: string): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "order_applied_promotions" ("id", "order_id", "promotion_id", "amount", "currency")
     values (?, ?, ?, 1, 'PLN')`,
    [id, orderId, randomUUID()],
  );
  return id;
}

async function exists(em: EntityManager, table: string, id: string): Promise<boolean> {
  const rows = (await em.execute(`select 1 from "${table}" where "id" = ?`, [id])) as unknown[];
  return rows.length === 1;
}

async function expectRejected(em: EntityManager, run: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  await em.execute('savepoint t2538');
  await expect(run()).rejects.toThrow(pattern);
  await em.execute('rollback to savepoint t2538');
}

/**
 * The references are `deferrable initially deferred`: a row naming no parent is
 * refused at commit. `set constraints … immediate` runs that check now, inside
 * the fixture's transaction, and the mode goes back to deferred afterwards.
 */
async function expectRefusedAtCommit(
  em: EntityManager,
  insert: () => Promise<unknown>,
  constraint: string,
): Promise<void> {
  await expectRejected(
    em,
    async () => {
      await insert();
      await em.execute(`set constraints "${constraint}" immediate`);
    },
    new RegExp(constraint),
  );
  await em.execute(`set constraints "${constraint}" deferred`);
}

describe('#2538 — orders child tables reference orders(id)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(() => db.beginTx());
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  const dropConstraints = async (): Promise<void> => {
    for (const { table, constraint } of CHILDREN) {
      await db.em().execute(`alter table "${table}" drop constraint if exists "${constraint}"`);
    }
  };
  const run = async (direction: 'up' | 'down'): Promise<void> => {
    for (const sql of await statements(direction)) await db.em().execute(sql);
  };

  it('the migrated schema holds a validated cascade reference on both tables', async () => {
    for (const { table, constraint } of CHILDREN) {
      expect(await foreignKeys(db.em(), table)).toContainEqual({
        conname: constraint,
        convalidated: true,
        condeferrable: true,
        condeferred: true,
        confdeltype: 'c',
        confupdtype: 'c',
        referenced: 'orders',
        columns: 'order_id',
      });
    }
  });

  it('with no orphaned rows: up() adds each reference validated', async () => {
    await dropConstraints();
    await run('up');
    for (const { table, constraint } of CHILDREN) {
      const fk = (await foreignKeys(db.em(), table)).find((row) => row.conname === constraint);
      expect(fk).toMatchObject({
        convalidated: true,
        condeferrable: true,
        condeferred: true,
        confdeltype: 'c',
        confupdtype: 'c',
        referenced: 'orders',
      });
    }
  });

  it('with orphaned rows: up() succeeds, keeps them, adds the reference not valid and checks new rows', async () => {
    await dropConstraints();
    const orphanComment = await insertComment(db.em(), randomUUID());
    const orphanPromotion = await insertAppliedPromotion(db.em(), randomUUID());

    await run('up');

    expect(await exists(db.em(), 'order_comments', orphanComment)).toBe(true);
    expect(await exists(db.em(), 'order_applied_promotions', orphanPromotion)).toBe(true);
    for (const { table, constraint } of CHILDREN) {
      const fk = (await foreignKeys(db.em(), table)).find((row) => row.conname === constraint);
      expect(fk).toMatchObject({
        convalidated: false,
        condeferrable: true,
        condeferred: true,
        confdeltype: 'c',
        confupdtype: 'c',
        referenced: 'orders',
      });
    }
    await expectRefusedAtCommit(db.em(), () => insertComment(db.em(), randomUUID()), 'order_comments_order_id_foreign');
    await expectRefusedAtCommit(
      db.em(),
      () => insertAppliedPromotion(db.em(), randomUUID()),
      'order_applied_promotions_order_id_foreign',
    );
  });

  it('up() is a no-op when the references already exist', async () => {
    await run('up');
    for (const { table, constraint } of CHILDREN) {
      const named = (await foreignKeys(db.em(), table)).filter((row) => row.conname === constraint);
      expect(named).toHaveLength(1);
      expect(named[0]!.convalidated).toBe(true);
    }
  });

  it('down() drops both references', async () => {
    await run('down');
    for (const { table, constraint } of CHILDREN) {
      expect((await foreignKeys(db.em(), table)).map((row) => row.conname)).not.toContain(constraint);
    }
  });

  it('refuses a new row naming no order', async () => {
    await expectRefusedAtCommit(db.em(), () => insertComment(db.em(), randomUUID()), 'order_comments_order_id_foreign');
    await expectRefusedAtCommit(
      db.em(),
      () => insertAppliedPromotion(db.em(), randomUUID()),
      'order_applied_promotions_order_id_foreign',
    );
  });

  it('accepts a child written before its order in the same transaction', async () => {
    const orderId = randomUUID();
    await insertComment(db.em(), orderId);
    await insertAppliedPromotion(db.em(), orderId);
    await expect(insertOrderWithId(db.em(), orderId)).resolves.toBe(orderId);
    for (const { constraint } of CHILDREN) {
      await expect(db.em().execute(`set constraints "${constraint}" immediate`)).resolves.toBeDefined();
      await db.em().execute(`set constraints "${constraint}" deferred`);
    }
  });

  it('deleting an order deletes its comments and applied promotions', async () => {
    const orderId = await insertOrder(db.em());
    const comment = await insertComment(db.em(), orderId);
    const promotion = await insertAppliedPromotion(db.em(), orderId);

    await db.em().execute(`delete from "orders" where "id" = ?`, [orderId]);

    expect(await exists(db.em(), 'order_comments', comment)).toBe(false);
    expect(await exists(db.em(), 'order_applied_promotions', promotion)).toBe(false);
  });
});
