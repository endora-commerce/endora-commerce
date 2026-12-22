import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2695 — the two references #2538 left out:
 *
 * - `return_case_attachments.return_case_id` → `return_cases(id)`,
 *   `on update cascade on delete restrict deferrable initially deferred`;
 * - `return_cases.order_id` → `orders(id)`, `on update cascade on delete restrict`,
 *   checked at once.
 *
 * Both columns are nullable, and a null is legitimate: a pending upload has no
 * case yet, an off-platform complaint has no order. Only a non-null value naming
 * a missing parent is an orphan. A table with no orphan gets a validated
 * reference; a table with orphans gets it `not valid`, keeps the rows and
 * checks every new one.
 *
 * The migration has already run against this database, so its statements are
 * executed by hand inside the fixture's transaction, after dropping the
 * constraints it adds; every change is rolled back after each case.
 */

const MIGRATION_FILE =
  '../../../../packages/modules/returns/src/migrations/20261217T193830_returns_case_attachment_and_order_foreign_keys.js';
const MIGRATION_CLASS = 'Migration20261217T193830ReturnsCaseAttachmentAndOrderForeignKeys';

const ATTACHMENT_FK = 'return_case_attachments_return_case_id_foreign';
const ORDER_FK = 'return_cases_order_id_foreign';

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
  [ATTACHMENT_FK]: {
    table: 'return_case_attachments',
    shape: {
      conname: ATTACHMENT_FK,
      confdeltype: 'r',
      confupdtype: 'c',
      condeferrable: true,
      condeferred: true,
      referenced: 'return_cases',
      columns: 'return_case_id',
    },
  },
  [ORDER_FK]: {
    table: 'return_cases',
    shape: {
      conname: ORDER_FK,
      confdeltype: 'r',
      confupdtype: 'c',
      condeferrable: false,
      condeferred: false,
      referenced: 'orders',
      columns: 'order_id',
    },
  },
} as const;

async function constraintOf(em: EntityManager, constraint: keyof typeof EXPECTED): Promise<ForeignKeyRow | undefined> {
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
    [id, randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), `T2695-${id}`],
  );
  return id;
}

/** A case against a platform order; `orderId` may name no order once the reference is gone. */
async function insertReturnCase(em: EntityManager, orderId: string, id: string = randomUUID()): Promise<string> {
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

/** An attachment linked to a case; `returnCaseId` may name no case once the reference is gone. */
async function insertAttachment(em: EntityManager, returnCaseId: string): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_case_attachments"
       ("id", "return_case_id", "organization_id", "customer_account_id", "storage_locator", "created_at")
     values (?, ?, ?, ?, ?, now())`,
    [id, returnCaseId, randomUUID(), randomUUID(), `t2695/${id}`],
  );
  return id;
}

/** An upload not yet linked to a case: no case id, an expiry for the sweep. */
async function insertPendingUpload(em: EntityManager): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_case_attachments"
       ("id", "return_case_id", "organization_id", "customer_account_id", "storage_locator", "expires_at", "created_at")
     values (?, null, ?, ?, ?, now() + interval '1 day', now())`,
    [id, randomUUID(), randomUUID(), `t2695/${id}`],
  );
  return id;
}

/**
 * `return_case_attachments_return_case_item_id_foreign` (#2702) is checked at
 * commit, so every attachment insert queues a check, and Postgres refuses
 * `alter table "return_case_attachments"` while one is pending. Run them now.
 */
async function settleAttachmentLineChecks(em: EntityManager): Promise<void> {
  await em.execute('set constraints "return_case_attachments_return_case_item_id_foreign" immediate');
  await em.execute('set constraints "return_case_attachments_return_case_item_id_foreign" deferred');
}

async function exists(em: EntityManager, table: string, id: string): Promise<boolean> {
  const rows = (await em.execute(`select 1 from "${table}" where "id" = ?`, [id])) as unknown[];
  return rows.length === 1;
}

async function expectRejected(
  em: EntityManager,
  run: () => Promise<unknown>,
  constraint: string,
): Promise<void> {
  await em.execute('savepoint t2695');
  const error = await run().then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  await em.execute('rollback to savepoint t2695');
  expect(error, `expected ${constraint} to refuse`).toBeInstanceOf(Error);
  expect((error as { code?: string }).code).toBe('23503');
  expect((error as Error).message).toMatch(new RegExp(constraint));
}

/** The attachment reference is checked at commit; `set constraints … immediate` runs that check now. */
async function expectAttachmentRefusedAtCommit(em: EntityManager, insert: () => Promise<unknown>): Promise<void> {
  await expectRejected(
    em,
    async () => {
      await insert();
      await em.execute(`set constraints "${ATTACHMENT_FK}" immediate`);
    },
    ATTACHMENT_FK,
  );
  await em.execute(`set constraints "${ATTACHMENT_FK}" deferred`);
}

describe('#2695 — return case attachments reference return_cases(id), return cases reference orders(id)', () => {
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
    expect(await constraintOf(db.em(), ATTACHMENT_FK)).toEqual({ ...EXPECTED[ATTACHMENT_FK].shape, convalidated: true });
    expect(await constraintOf(db.em(), ORDER_FK)).toEqual({ ...EXPECTED[ORDER_FK].shape, convalidated: true });
  });

  it('with orphaned rows: up() succeeds, keeps them, adds the references not valid and checks new rows', async () => {
    await dropConstraints();
    const orphanCase = await insertReturnCase(db.em(), randomUUID());
    const orphanAttachment = await insertAttachment(db.em(), randomUUID());
    await settleAttachmentLineChecks(db.em());

    await run('up');

    expect(await exists(db.em(), 'return_cases', orphanCase)).toBe(true);
    expect(await exists(db.em(), 'return_case_attachments', orphanAttachment)).toBe(true);
    expect(await constraintOf(db.em(), ATTACHMENT_FK)).toEqual({ ...EXPECTED[ATTACHMENT_FK].shape, convalidated: false });
    expect(await constraintOf(db.em(), ORDER_FK)).toEqual({ ...EXPECTED[ORDER_FK].shape, convalidated: false });

    await expectAttachmentRefusedAtCommit(db.em(), () => insertAttachment(db.em(), randomUUID()));
    await expectRejected(db.em(), () => insertReturnCase(db.em(), randomUUID()), ORDER_FK);
  });

  it('a pending upload and a case without an order are not orphans: up() validates both references', async () => {
    await dropConstraints();
    const pending = await insertPendingUpload(db.em());
    const offPlatform = await insertOffPlatformCase(db.em());
    await settleAttachmentLineChecks(db.em());

    await run('up');

    expect(await exists(db.em(), 'return_case_attachments', pending)).toBe(true);
    expect(await exists(db.em(), 'return_cases', offPlatform)).toBe(true);
    expect(await constraintOf(db.em(), ATTACHMENT_FK)).toMatchObject({ convalidated: true });
    expect(await constraintOf(db.em(), ORDER_FK)).toMatchObject({ convalidated: true });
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

  it('refuses to delete a case that has an attachment, and keeps both', async () => {
    const caseId = await insertReturnCase(db.em(), await insertOrder(db.em()));
    const attachment = await insertAttachment(db.em(), caseId);

    await expectRejected(
      db.em(),
      () => db.em().execute(`delete from "return_cases" where "id" = ?`, [caseId]),
      ATTACHMENT_FK,
    );

    expect(await exists(db.em(), 'return_cases', caseId)).toBe(true);
    expect(await exists(db.em(), 'return_case_attachments', attachment)).toBe(true);
  });

  it('refuses to delete an order that has a return case, and keeps both', async () => {
    const orderId = await insertOrder(db.em());
    const caseId = await insertReturnCase(db.em(), orderId);

    await expectRejected(db.em(), () => db.em().execute(`delete from "orders" where "id" = ?`, [orderId]), ORDER_FK);

    expect(await exists(db.em(), 'orders', orderId)).toBe(true);
    expect(await exists(db.em(), 'return_cases', caseId)).toBe(true);
  });

  it('accepts an upload claimed before its case is inserted in the same transaction, as filing a case does', async () => {
    const orderId = await insertOrder(db.em());
    const upload = await insertPendingUpload(db.em());
    const caseId = randomUUID();

    await db.em().execute(
      `update "return_case_attachments" set "return_case_id" = ?, "expires_at" = null where "id" = ?`,
      [caseId, upload],
    );
    await insertReturnCase(db.em(), orderId, caseId);

    await expect(db.em().execute(`set constraints "${ATTACHMENT_FK}" immediate`)).resolves.toBeDefined();
    await db.em().execute(`set constraints "${ATTACHMENT_FK}" deferred`);
  });

  it('refuses a new attachment naming no case, and a new case naming no order', async () => {
    await expectAttachmentRefusedAtCommit(db.em(), () => insertAttachment(db.em(), randomUUID()));
    await expectRejected(db.em(), () => insertReturnCase(db.em(), randomUUID()), ORDER_FK);
  });
});
