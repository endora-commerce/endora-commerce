import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { insertOrderItemRow } from '../../helpers/order-rows.js';

/**
 * Issue #2538 — `return_case_comments`, `return_case_items`, `return_shipments`
 * and `refunds` reference `return_cases(id)` by `return_case_id`, all
 * `on update cascade`; the first three `on delete cascade`, `refunds`
 * `on delete restrict`, so a case that carries a refund cannot be deleted.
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
  '../../../../packages/modules/returns/src/migrations/20261217T180428_returns_child_foreign_keys.js';
const MIGRATION_CLASS = 'Migration20261217T180428ReturnsChildForeignKeys';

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

type Inserter = (em: EntityManager, returnCaseId: string) => Promise<string>;

const insertComment: Inserter = async (em, returnCaseId) => {
  const id = randomUUID();
  await em.execute(
    `insert into "return_case_comments" ("id", "return_case_id", "body", "created_at") values (?, ?, 'note', now())`,
    [id, returnCaseId],
  );
  return id;
};

const insertItem: Inserter = async (em, returnCaseId) => {
  const id = randomUUID();
  // `return_case_items.order_item_id` references `order_items(id)` (#2702): a line needs a real order line.
  const orderItemId = await insertOrderItemRow(em);
  await em.execute(
    `insert into "return_case_items"
       ("id", "return_case_id", "order_item_id", "product_id", "product_name", "quantity", "default_refund_amount")
     values (?, ?, ?, ?, 'Item', 1, 0)`,
    [id, returnCaseId, orderItemId, randomUUID()],
  );
  return id;
};

const insertShipment: Inserter = async (em, returnCaseId) => {
  const id = randomUUID();
  await em.execute(
    `insert into "return_shipments" ("id", "return_case_id", "direction", "created_at", "updated_at")
     values (?, ?, 'inbound', now(), now())`,
    [id, returnCaseId],
  );
  return id;
};

const insertRefund: Inserter = async (em, returnCaseId) => {
  const id = randomUUID();
  await em.execute(
    `insert into "refunds"
       ("id", "return_case_id", "resolution_type", "amount", "currency", "settlement_state", "created_at", "updated_at")
     values (?, ?, 'refund', 1, 'PLN', 'pending', now(), now())`,
    [id, returnCaseId],
  );
  return id;
};

const CHILDREN = [
  { table: 'return_case_comments', constraint: 'return_case_comments_return_case_id_foreign', onDelete: 'c', insert: insertComment },
  { table: 'return_case_items', constraint: 'return_case_items_return_case_id_foreign', onDelete: 'c', insert: insertItem },
  { table: 'return_shipments', constraint: 'return_shipments_return_case_id_foreign', onDelete: 'c', insert: insertShipment },
  { table: 'refunds', constraint: 'refunds_return_case_id_foreign', onDelete: 'r', insert: insertRefund },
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

async function insertReturnCase(em: EntityManager): Promise<string> {
  return insertReturnCaseWithId(em, randomUUID());
}

/** Issue #2695 — `return_cases.order_id` references `orders(id)`, so a case needs a real order. */
async function insertOrder(em: EntityManager): Promise<string> {
  const id = randomUUID();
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

async function insertReturnCaseWithId(em: EntityManager, id: string): Promise<string> {
  const orderId = await insertOrder(em);
  await em.execute(
    `insert into "return_cases"
       ("id", "kind", "order_id", "organization_id", "customer_account_id", "sales_channel_id",
        "status_code", "currency", "submitted_at", "created_at", "updated_at")
     values (?, 'return', ?, ?, ?, ?, 'new', 'PLN', now(), now(), now())`,
    [id, orderId, randomUUID(), randomUUID(), randomUUID()],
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

describe('#2538 — returns child tables reference return_cases(id)', () => {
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

  it('the migrated schema holds a validated reference with the chosen delete rule on every table', async () => {
    for (const { table, constraint, onDelete } of CHILDREN) {
      expect(await foreignKeys(db.em(), table)).toContainEqual({
        conname: constraint,
        convalidated: true,
        condeferrable: true,
        condeferred: true,
        confdeltype: onDelete,
        confupdtype: 'c',
        referenced: 'return_cases',
        columns: 'return_case_id',
      });
    }
  });

  it('with no orphaned rows: up() adds each reference validated', async () => {
    await dropConstraints();
    await run('up');
    for (const { table, constraint, onDelete } of CHILDREN) {
      const fk = (await foreignKeys(db.em(), table)).find((row) => row.conname === constraint);
      expect(fk).toMatchObject({
        convalidated: true,
        condeferrable: true,
        condeferred: true,
        confdeltype: onDelete,
        confupdtype: 'c',
        referenced: 'return_cases',
      });
    }
  });

  it('with orphaned rows: up() succeeds, keeps them, adds the reference not valid and checks new rows', async () => {
    await dropConstraints();
    const orphans: Array<{ table: string; id: string }> = [];
    for (const { table, insert } of CHILDREN) {
      orphans.push({ table, id: await insert(db.em(), randomUUID()) });
    }

    await run('up');

    for (const { table, id } of orphans) {
      expect(await exists(db.em(), table, id), table).toBe(true);
    }
    for (const { table, constraint, onDelete, insert } of CHILDREN) {
      const fk = (await foreignKeys(db.em(), table)).find((row) => row.conname === constraint);
      expect(fk, table).toMatchObject({
        convalidated: false,
        condeferrable: true,
        condeferred: true,
        confdeltype: onDelete,
        confupdtype: 'c',
        referenced: 'return_cases',
      });
      await expectRefusedAtCommit(db.em(), () => insert(db.em(), randomUUID()), constraint);
    }
  });

  it('up() is a no-op when the references already exist', async () => {
    await run('up');
    for (const { table, constraint } of CHILDREN) {
      const named = (await foreignKeys(db.em(), table)).filter((row) => row.conname === constraint);
      expect(named, table).toHaveLength(1);
      expect(named[0]!.convalidated).toBe(true);
    }
  });

  it('down() drops every reference', async () => {
    await run('down');
    for (const { table, constraint } of CHILDREN) {
      expect((await foreignKeys(db.em(), table)).map((row) => row.conname)).not.toContain(constraint);
    }
  });

  it('refuses a new row naming no return case', async () => {
    for (const { constraint, insert } of CHILDREN) {
      await expectRefusedAtCommit(db.em(), () => insert(db.em(), randomUUID()), constraint);
    }
  });

  it('accepts rows written before their case in the same transaction, as filing a case does', async () => {
    const caseId = randomUUID();
    for (const { insert } of CHILDREN) await insert(db.em(), caseId);
    await insertReturnCaseWithId(db.em(), caseId);
    for (const { constraint } of CHILDREN) {
      await expect(db.em().execute(`set constraints "${constraint}" immediate`)).resolves.toBeDefined();
      await db.em().execute(`set constraints "${constraint}" deferred`);
    }
  });

  it('deleting a case without a refund deletes its comments, items and shipments', async () => {
    const caseId = await insertReturnCase(db.em());
    const comment = await insertComment(db.em(), caseId);
    const item = await insertItem(db.em(), caseId);
    const shipment = await insertShipment(db.em(), caseId);

    await db.em().execute(`delete from "return_cases" where "id" = ?`, [caseId]);

    expect(await exists(db.em(), 'return_case_comments', comment)).toBe(false);
    expect(await exists(db.em(), 'return_case_items', item)).toBe(false);
    expect(await exists(db.em(), 'return_shipments', shipment)).toBe(false);
  });

  it('refuses to delete a case that carries a refund, and keeps the case and its rows', async () => {
    const caseId = await insertReturnCase(db.em());
    const comment = await insertComment(db.em(), caseId);
    const refund = await insertRefund(db.em(), caseId);

    await expectRejected(
      db.em(),
      () => db.em().execute(`delete from "return_cases" where "id" = ?`, [caseId]),
      /refunds_return_case_id_foreign/,
    );

    expect(await exists(db.em(), 'return_cases', caseId)).toBe(true);
    expect(await exists(db.em(), 'return_case_comments', comment)).toBe(true);
    expect(await exists(db.em(), 'refunds', refund)).toBe(true);
  });
});
