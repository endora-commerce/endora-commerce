import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2787 (PR 3) — `debit_notes` and `debit_note_lines`, the aggregate a
 * return's damages are documented by. One note per return case
 * (`return_case_id` unique, the idempotency key; `returns` is a non-binding
 * edge, so no foreign key), a number unique like an invoice's, a total and
 * line amounts above 0, lines deleted with their note. `down()` drops both
 * tables and the note counters.
 *
 * The migration has already run against this database, so its statements are
 * executed by hand inside the fixture's transaction; every change is rolled
 * back after each case, and each expected refusal runs under a savepoint.
 */

const MIGRATION_DIR = '../../../../packages/modules/invoices/src/migrations/';

type MigrationClass = new (driver: never, config: never) => Migration;

async function migrationClass(): Promise<MigrationClass> {
  const barrel = (await import(new URL(`${MIGRATION_DIR}index.js`, import.meta.url).href)) as {
    migrations: Array<MigrationClass & { name: string }>;
  };
  const found = barrel.migrations.filter((m) => /InvoicesDebitNotes$/.test(m.name));
  expect(found, 'one invoices migration creates the debit notes').toHaveLength(1);
  return found[0]!;
}

async function statements(direction: 'up' | 'down'): Promise<string[]> {
  const Ctor = await migrationClass();
  const migration = new Ctor(undefined as never, undefined as never);
  await migration[direction]();
  return migration.getQueries().map((query) => String(query));
}

async function tables(em: EntityManager): Promise<string[]> {
  const rows = (await em.execute(
    `select "table_name" from information_schema.tables
      where table_name in ('debit_notes', 'debit_note_lines') order by "table_name"`,
  )) as Array<{ table_name: string }>;
  return rows.map((r) => r.table_name);
}

async function insertNote(em: EntityManager, over: { returnCaseId?: string; number?: string; total?: string } = {}): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "debit_notes"
       ("id", "number", "order_id", "order_number", "return_case_id", "return_reference", "sales_channel_id",
        "issued_at", "settled_on", "currency", "total", "seller_snapshot", "buyer_snapshot",
        "invoice_id", "invoice_number", "correction_id", "correction_number", "created_at", "updated_at")
     values (?, ?, ?, 'ORD-1', ?, null, null, now(), current_date, 'PLN', ?, '{}'::jsonb, '{}'::jsonb,
             null, null, null, null, now(), now())`,
    [id, over.number ?? `NK ${randomUUID()}`, randomUUID(), over.returnCaseId ?? randomUUID(), over.total ?? '20.00'],
  );
  return id;
}

describe('#2787 (PR 3) — debit_notes', () => {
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
  const refused = async (work: () => Promise<unknown>, pattern: RegExp): Promise<void> => {
    await db.em().execute('savepoint s');
    await expect(work()).rejects.toThrow(pattern);
    await db.em().execute('rollback to savepoint s');
  };

  it('the migrated schema holds both tables', async () => {
    expect(await tables(db.em())).toEqual(['debit_note_lines', 'debit_notes']);
  });

  it('one note per return case, one number per note, a total above 0', async () => {
    const caseId = randomUUID();
    await insertNote(db.em(), { returnCaseId: caseId, number: 'NK 1/X/2026' });
    await refused(() => insertNote(db.em(), { returnCaseId: caseId }), /unique/i);
    await refused(() => insertNote(db.em(), { number: 'NK 1/X/2026' }), /unique/i);
    await refused(() => insertNote(db.em(), { total: '0.00' }), /check constraint/i);
  });

  it('a line amount above 0, and lines go with their note', async () => {
    const noteId = await insertNote(db.em());
    const line = (amount: string) =>
      db.em().execute(
        `insert into "debit_note_lines" ("id", "debit_note_id", "ordinal", "order_item_id", "name", "amount")
         values (?, ?, 1, null, 'Damages', ?)`,
        [randomUUID(), noteId, amount],
      );
    await refused(() => line('0.00'), /check constraint/i);
    await line('20.00');
    await db.em().execute(`delete from "debit_notes" where "id" = ?`, [noteId]);
    expect(await db.em().execute(`select 1 from "debit_note_lines" where "debit_note_id" = ?`, [noteId])).toEqual([]);
  });

  it('down() drops both tables and the note counters, and up() creates them again', async () => {
    await db.em().execute(
      `insert into "invoice_number_counters" ("id", "sales_channel_id", "kind", "period_year", "current_value", "created_at", "updated_at")
       values (?, ?, 'debit_note', 2026, 3, now(), now())`,
      [randomUUID(), randomUUID()],
    );
    await run('down');
    expect(await tables(db.em())).toEqual([]);
    expect(await db.em().execute(`select 1 from "invoice_number_counters" where "kind" = 'debit_note'`)).toEqual([]);
    await run('up');
    expect(await tables(db.em())).toEqual(['debit_note_lines', 'debit_notes']);
  });
});
