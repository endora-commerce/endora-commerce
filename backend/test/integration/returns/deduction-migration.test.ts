import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2787 (PR 3) — what the operator withheld on a return line: its kind
 * (`fee` or `damages`), the gross amount and the operator's reason on
 * `return_case_items`, and the debit note damages are documented on on
 * `return_cases` (`debit_note_outcome`, `debit_note_id`, `debit_note_number`).
 * No backfill: a line settled before the change reads null, a fee (D-3). The
 * note lives in `invoices`, a non-binding edge, so there is no foreign key.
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
  const found = barrel.migrations.filter((m) => /ReturnsDeductionKindAndDebitNote$/.test(m.name));
  expect(found, 'one returns migration adds the deduction kind').toHaveLength(1);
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
  column_name: string;
  data_type: string;
  is_nullable: string;
  character_maximum_length: number | null;
}

async function columns(em: EntityManager, table: string, names: readonly string[]): Promise<ColumnRow[]> {
  return (await em.execute(
    `select "column_name", "data_type", "is_nullable", "character_maximum_length"
       from information_schema.columns
      where table_name = ? and column_name in (${names.map(() => '?').join(', ')})
      order by "column_name"`,
    [table, ...names],
  )) as ColumnRow[];
}

const ITEM_COLUMNS = ['deduction_amount', 'deduction_kind', 'deduction_reason'] as const;
const CASE_COLUMNS = ['debit_note_id', 'debit_note_number', 'debit_note_outcome'] as const;

const EXPECTED_ITEM_COLUMNS: ColumnRow[] = [
  { column_name: 'deduction_amount', data_type: 'numeric', is_nullable: 'YES', character_maximum_length: null },
  { column_name: 'deduction_kind', data_type: 'character varying', is_nullable: 'YES', character_maximum_length: 16 },
  { column_name: 'deduction_reason', data_type: 'character varying', is_nullable: 'YES', character_maximum_length: 200 },
];
const EXPECTED_CASE_COLUMNS: ColumnRow[] = [
  { column_name: 'debit_note_id', data_type: 'uuid', is_nullable: 'YES', character_maximum_length: null },
  { column_name: 'debit_note_number', data_type: 'character varying', is_nullable: 'YES', character_maximum_length: 64 },
  { column_name: 'debit_note_outcome', data_type: 'character varying', is_nullable: 'YES', character_maximum_length: 16 },
];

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

async function insertItem(em: EntityManager, caseId: string): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "return_case_items"
       ("id", "return_case_id", "order_item_id", "product_name", "quantity", "default_refund_amount", "approved_refund_amount")
     values (?, ?, null, 'Bolt', 1, '10.00', '8.00')`,
    [id, caseId],
  );
  return id;
}

describe('#2787 (PR 3) — the deduction kind and the debit note on a return case', () => {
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

  it('the migrated schema holds the columns, all nullable', async () => {
    expect(await columns(db.em(), 'return_case_items', ITEM_COLUMNS)).toEqual(EXPECTED_ITEM_COLUMNS);
    expect(await columns(db.em(), 'return_cases', CASE_COLUMNS)).toEqual(EXPECTED_CASE_COLUMNS);
  });

  it('a kind is fee or damages, an amount is never negative, and one never comes without the other', async () => {
    const item = await insertItem(db.em(), await insertCase(db.em()));
    const set = (sql: string) => db.em().execute(`update "return_case_items" set ${sql} where "id" = ?`, [item]);
    const refused = async (sql: string) => {
      await db.em().execute('savepoint s');
      await expect(set(sql)).rejects.toThrow(/check constraint/i);
      await db.em().execute('rollback to savepoint s');
    };
    await refused(`"deduction_kind" = 'other', "deduction_amount" = 2`);
    await refused(`"deduction_kind" = 'fee', "deduction_amount" = -1`);
    await refused(`"deduction_kind" = 'fee'`);
    await refused(`"deduction_amount" = 2`);
    await set(`"deduction_kind" = 'damages', "deduction_amount" = 2, "deduction_reason" = 'Scratched'`);
    await set(`"deduction_kind" = 'fee', "deduction_amount" = 0`);
  });

  it('an outcome is issued, failed or unavailable', async () => {
    const id = await insertCase(db.em());
    await db.em().execute('savepoint s');
    await expect(db.em().execute(`update "return_cases" set "debit_note_outcome" = 'pending' where "id" = ?`, [id])).rejects.toThrow(
      /check constraint/i,
    );
    await db.em().execute('rollback to savepoint s');
    for (const outcome of ['issued', 'failed', 'unavailable']) {
      await db.em().execute(`update "return_cases" set "debit_note_outcome" = ? where "id" = ?`, [outcome, id]);
    }
  });

  it('down() drops them, and up() adds them back with every existing line a legacy one (null)', async () => {
    await run('down');
    expect(await columns(db.em(), 'return_case_items', ITEM_COLUMNS)).toEqual([]);
    expect(await columns(db.em(), 'return_cases', CASE_COLUMNS)).toEqual([]);
    const caseId = await insertCase(db.em());
    const itemId = await insertItem(db.em(), caseId);
    // The line's foreign key to its case is deferred; its check must fire
    // before `up()` alters the table inside the same transaction.
    await db.em().execute('set constraints all immediate');

    await run('up');
    expect(await columns(db.em(), 'return_case_items', ITEM_COLUMNS)).toEqual(EXPECTED_ITEM_COLUMNS);
    expect(await columns(db.em(), 'return_cases', CASE_COLUMNS)).toEqual(EXPECTED_CASE_COLUMNS);
    expect(
      await db.em().execute(`select "deduction_kind", "deduction_amount", "deduction_reason" from "return_case_items" where "id" = ?`, [itemId]),
    ).toEqual([{ deduction_kind: null, deduction_amount: null, deduction_reason: null }]);
    expect(
      await db.em().execute(`select "debit_note_outcome", "debit_note_id", "debit_note_number" from "return_cases" where "id" = ?`, [caseId]),
    ).toEqual([{ debit_note_outcome: null, debit_note_id: null, debit_note_number: null }]);
  });
});
