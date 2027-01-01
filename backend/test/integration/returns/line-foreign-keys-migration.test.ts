import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2702 — the two line references #2538 and #2695 left out:
 *
 * - `return_case_items.order_item_id` → `order_items(id)`,
 *   `on update cascade on delete restrict`, checked at once;
 * - `return_case_attachments.return_case_item_id` → `return_case_items(id)`,
 *   `on update cascade on delete set null deferrable initially deferred`.
 *
 * Both columns are nullable, and a null is legitimate: a line of a case without
 * a platform order names no order line, an attachment of the whole case names
 * no line. Only a non-null value naming a missing row is an orphan. A table with
 * no orphan gets a validated reference; a table with orphans gets it
 * `not valid`, keeps the rows and checks every new one.
 *
 * The migration has already run against this database, so its statements are
 * executed by hand inside the fixture's transaction, after dropping the
 * constraints it adds; every change is rolled back after each case.
 */

const MIGRATION_FILE =
  '../../../../packages/modules/returns/src/migrations/20261218T200247_returns_line_foreign_keys.js';
const MIGRATION_CLASS = 'Migration20261218T200247ReturnsLineForeignKeys';

const ORDER_ITEM_FK = 'return_case_items_order_item_id_foreign';
const ATTACHMENT_ITEM_FK = 'return_case_attachments_return_case_item_id_foreign';

/** The deferred references already on the tables this file writes (#2538, #2695). */
const DEFERRED_PARENT_FKS = [
  'return_case_items_return_case_id_foreign',
  'return_case_attachments_return_case_id_foreign',
] as const;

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

const EXPECTED = {
  [ORDER_ITEM_FK]: {
    table: 'return_case_items',
    shape: {
      conname: ORDER_ITEM_FK,
      confdeltype: 'r',
      confupdtype: 'c',
      condeferrable: false,
      condeferred: false,
      referenced: 'order_items',
      columns: 'order_item_id',
    },
  },
  [ATTACHMENT_ITEM_FK]: {
    table: 'return_case_attachments',
    shape: {
      conname: ATTACHMENT_ITEM_FK,
      confdeltype: 'n',
      confupdtype: 'c',
      condeferrable: true,
      condeferred: true,
      referenced: 'return_case_items',
      columns: 'return_case_item_id',
    },
  },
} as const;

async function constraintOf(
  em: EntityManager,
  constraint: keyof typeof EXPECTED,
): Promise<ForeignKeyRow | undefined> {
  return (await foreignKeys(em, EXPECTED[constraint].table)).find((row) => row.conname === constraint);
}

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
    [id, randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), `T2702-${id}`],
  );
  return id;
}

async function insertOrderItem(em: EntityManager, orderId: string): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "order_items"
       ("id", "order_id", "product_id", "product_snapshot", "quantity", "unit_price", "tax_rate", "line_total", "created_at")
     values (?, ?, ?, '{}', 1, 10, 0, 10, now())`,
    [id, orderId, randomUUID()],
  );
  return id;
}

async function insertReturnCase(em: EntityManager, orderId: string): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_cases"
       ("id", "kind", "order_id", "organization_id", "customer_account_id", "sales_channel_id",
        "status_code", "currency", "submitted_at", "created_at", "updated_at")
     values (?, 'return', ?, ?, ?, ?, 'new', 'PLN', now(), now(), now())`,
    [id, orderId, randomUUID(), randomUUID(), randomUUID()],
  );
  return id;
}

/** An off-platform complaint: no order, a purchase date instead. */
async function insertOffPlatformCase(em: EntityManager): Promise<string> {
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

/** A line of `returnCaseId`; `orderItemId` is null on a case without an order, and may name no line once the reference is gone. */
async function insertItem(
  em: EntityManager,
  returnCaseId: string,
  orderItemId: string | null,
  id: string = randomUUID(),
): Promise<string> {
  await em.execute(
    `insert into "return_case_items"
       ("id", "return_case_id", "order_item_id", "product_id", "product_name", "quantity", "default_refund_amount")
     values (?, ?, ?, ?, 'Item', 1, 0)`,
    [id, returnCaseId, orderItemId, orderItemId === null ? null : randomUUID()],
  );
  return id;
}

/** An attachment of `returnCaseId`; `returnCaseItemId` null for the whole case. */
async function insertAttachment(
  em: EntityManager,
  returnCaseId: string,
  returnCaseItemId: string | null,
): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_case_attachments"
       ("id", "return_case_id", "return_case_item_id", "organization_id", "customer_account_id", "storage_locator", "created_at")
     values (?, ?, ?, ?, ?, ?, now())`,
    [id, returnCaseId, returnCaseItemId, randomUUID(), randomUUID(), `t2702/${id}`],
  );
  return id;
}

/** An upload not yet linked to a case: no case or line, an expiry for the sweep. */
async function insertPendingUpload(em: EntityManager): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_case_attachments"
       ("id", "return_case_id", "organization_id", "customer_account_id", "storage_locator", "expires_at", "created_at")
     values (?, null, ?, ?, ?, now() + interval '1 day', now())`,
    [id, randomUUID(), randomUUID(), `t2702/${id}`],
  );
  return id;
}

/** A case against a real order with one line against a real order line. */
async function insertCaseWithLine(em: EntityManager): Promise<{ orderItemId: string; caseId: string; itemId: string }> {
  const orderId = await insertOrder(em);
  const orderItemId = await insertOrderItem(em, orderId);
  const caseId = await insertReturnCase(em, orderId);
  const itemId = await insertItem(em, caseId, orderItemId);
  return { orderItemId, caseId, itemId };
}

async function exists(em: EntityManager, table: string, id: string): Promise<boolean> {
  const rows = (await em.execute(`select 1 from "${table}" where "id" = ?`, [id])) as unknown[];
  return rows.length === 1;
}

async function lineOfAttachment(em: EntityManager, id: string): Promise<{ case: unknown; line: unknown }> {
  const rows = (await em.execute(
    `select "return_case_id" as "case", "return_case_item_id" as "line" from "return_case_attachments" where "id" = ?`,
    [id],
  )) as Array<{ case: unknown; line: unknown }>;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/**
 * Run the checks the deferred parent references (#2538, #2695) have queued for
 * the rows written so far. Postgres refuses `alter table` on a table with
 * pending trigger events, and the migration alters both tables.
 */
async function settleDeferredChecks(em: EntityManager): Promise<void> {
  for (const constraint of DEFERRED_PARENT_FKS) {
    await em.execute(`set constraints "${constraint}" immediate`);
    await em.execute(`set constraints "${constraint}" deferred`);
  }
}

async function expectRejected(em: EntityManager, run: () => Promise<unknown>, constraint: string): Promise<void> {
  await em.execute('savepoint t2702');
  const error = await run().then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  await em.execute('rollback to savepoint t2702');
  expect(error, `expected ${constraint} to refuse`).toBeInstanceOf(Error);
  expect((error as { code?: string }).code).toBe('23503');
  expect((error as Error).message).toMatch(new RegExp(constraint));
}

/** The attachment's line reference is checked at commit; `set constraints … immediate` runs that check now. */
async function expectAttachmentRefusedAtCommit(em: EntityManager, insert: () => Promise<unknown>): Promise<void> {
  await expectRejected(
    em,
    async () => {
      await insert();
      await em.execute(`set constraints "${ATTACHMENT_ITEM_FK}" immediate`);
    },
    ATTACHMENT_ITEM_FK,
  );
  await em.execute(`set constraints "${ATTACHMENT_ITEM_FK}" deferred`);
}

describe('#2702 — return case lines reference order_items(id), attachments reference return_case_items(id)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(() => db.beginTx());
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  const dropConstraints = async (): Promise<void> => {
    for (const [constraint, { table }] of Object.entries(EXPECTED)) {
      await db.em().execute(`alter table "${table}" drop constraint if exists "${constraint}"`);
    }
  };
  const run = async (direction: 'up' | 'down'): Promise<void> => {
    for (const sql of await statements(direction)) await db.em().execute(sql);
  };

  it('the migrated schema holds both references, validated, with the chosen rules', async () => {
    for (const [constraint, { table, shape }] of Object.entries(EXPECTED)) {
      expect(await foreignKeys(db.em(), table)).toContainEqual({ ...shape, convalidated: true });
      expect(constraint).toBe(shape.conname);
    }
  });

  it('with no orphaned rows: up() adds each reference validated', async () => {
    await dropConstraints();
    await run('up');
    expect(await constraintOf(db.em(), ORDER_ITEM_FK)).toEqual({ ...EXPECTED[ORDER_ITEM_FK].shape, convalidated: true });
    expect(await constraintOf(db.em(), ATTACHMENT_ITEM_FK)).toEqual({
      ...EXPECTED[ATTACHMENT_ITEM_FK].shape,
      convalidated: true,
    });
  });

  it('with orphaned rows: up() succeeds, keeps them, adds the references not valid and checks new rows', async () => {
    await dropConstraints();
    const caseId = await insertReturnCase(db.em(), await insertOrder(db.em()));
    const orphanItem = await insertItem(db.em(), caseId, randomUUID());
    const orphanAttachment = await insertAttachment(db.em(), caseId, randomUUID());
    await settleDeferredChecks(db.em());

    await run('up');

    expect(await exists(db.em(), 'return_case_items', orphanItem)).toBe(true);
    expect(await exists(db.em(), 'return_case_attachments', orphanAttachment)).toBe(true);
    expect(await constraintOf(db.em(), ORDER_ITEM_FK)).toEqual({ ...EXPECTED[ORDER_ITEM_FK].shape, convalidated: false });
    expect(await constraintOf(db.em(), ATTACHMENT_ITEM_FK)).toEqual({
      ...EXPECTED[ATTACHMENT_ITEM_FK].shape,
      convalidated: false,
    });

    await expectRejected(db.em(), () => insertItem(db.em(), caseId, randomUUID()), ORDER_ITEM_FK);
    await expectAttachmentRefusedAtCommit(db.em(), () => insertAttachment(db.em(), caseId, randomUUID()));
  });

  it('a line without an order line and an attachment without a line are not orphans: up() validates both', async () => {
    await dropConstraints();
    const offPlatformCase = await insertOffPlatformCase(db.em());
    const offPlatformLine = await insertItem(db.em(), offPlatformCase, null);
    const caseAttachment = await insertAttachment(db.em(), offPlatformCase, null);
    const pending = await insertPendingUpload(db.em());
    await settleDeferredChecks(db.em());

    await run('up');

    expect(await exists(db.em(), 'return_case_items', offPlatformLine)).toBe(true);
    expect(await exists(db.em(), 'return_case_attachments', caseAttachment)).toBe(true);
    expect(await exists(db.em(), 'return_case_attachments', pending)).toBe(true);
    expect(await constraintOf(db.em(), ORDER_ITEM_FK)).toMatchObject({ convalidated: true });
    expect(await constraintOf(db.em(), ATTACHMENT_ITEM_FK)).toMatchObject({ convalidated: true });
  });

  it('up() is a no-op when the references already exist', async () => {
    await run('up');
    for (const [constraint, { table }] of Object.entries(EXPECTED)) {
      const named = (await foreignKeys(db.em(), table)).filter((row) => row.conname === constraint);
      expect(named, table).toHaveLength(1);
      expect(named[0]!.convalidated).toBe(true);
    }
  });

  it('down() drops both references', async () => {
    await run('down');
    for (const [constraint, { table }] of Object.entries(EXPECTED)) {
      expect((await foreignKeys(db.em(), table)).map((row) => row.conname)).not.toContain(constraint);
    }
  });

  it('refuses to delete an order line that a return line names, and keeps both', async () => {
    const { orderItemId, itemId } = await insertCaseWithLine(db.em());

    await expectRejected(
      db.em(),
      () => db.em().execute(`delete from "order_items" where "id" = ?`, [orderItemId]),
      ORDER_ITEM_FK,
    );

    expect(await exists(db.em(), 'order_items', orderItemId)).toBe(true);
    expect(await exists(db.em(), 'return_case_items', itemId)).toBe(true);
  });

  it('deleting a return line keeps its attachment on the case and clears the line it named', async () => {
    const { caseId, itemId } = await insertCaseWithLine(db.em());
    const attachment = await insertAttachment(db.em(), caseId, itemId);

    await db.em().execute(`delete from "return_case_items" where "id" = ?`, [itemId]);

    expect(await lineOfAttachment(db.em(), attachment)).toEqual({ case: caseId, line: null });
  });

  it('accepts an upload claimed for a line before the line is inserted in the same transaction, as filing a case does', async () => {
    const orderId = await insertOrder(db.em());
    const orderItemId = await insertOrderItem(db.em(), orderId);
    const caseId = await insertReturnCase(db.em(), orderId);
    const upload = await insertPendingUpload(db.em());
    const itemId = randomUUID();

    await db.em().execute(
      `update "return_case_attachments" set "return_case_id" = ?, "return_case_item_id" = ?, "expires_at" = null
        where "id" = ?`,
      [caseId, itemId, upload],
    );
    await insertItem(db.em(), caseId, orderItemId, itemId);

    await expect(db.em().execute(`set constraints "${ATTACHMENT_ITEM_FK}" immediate`)).resolves.toBeDefined();
    await db.em().execute(`set constraints "${ATTACHMENT_ITEM_FK}" deferred`);
  });

  it('refuses a new line naming no order line, and a new attachment naming no line', async () => {
    const caseId = await insertReturnCase(db.em(), await insertOrder(db.em()));
    await expectRejected(db.em(), () => insertItem(db.em(), caseId, randomUUID()), ORDER_ITEM_FK);
    await expectAttachmentRefusedAtCommit(db.em(), () => insertAttachment(db.em(), caseId, randomUUID()));
  });
});
