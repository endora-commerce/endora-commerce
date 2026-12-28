import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { OTHER_TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestOrganization } from '../../helpers/seed-organizations.js';
import { Migration20261226T143514InvoicesReductionsNotPaid as Subject } from '../../../../packages/modules/invoices/src/migrations/20261226T143514_invoices_reductions_not_paid.js';

/**
 * Issue #3306 — the vendor's "paid" message stamped a correction that lowers the amount as paid in
 * full. The migration clears exactly those rows. Runs inside a transaction that is rolled back.
 */
let db: TestDb;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.beginTx();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.rollbackTx();
});

async function insert(kind: string, origin: string, total: string, paidTotal: string): Promise<string> {
  const id = randomUUID();
  const imported = origin === 'erp_import';
  await db.em().execute(
    `insert into invoices (id, number, kind, currency, total, paid_total, status, issued_at, created_at,
       updated_at, origin, order_id, organization_id, external_document_ref)
     values (?, ?, ?, 'PLN', ?, ?, 'ready', now(), now(), '2026-12-01T10:00:00Z', ?, ?, ?, ?::jsonb)`,
    [
      id,
      `T3306/${id.slice(0, 8)}`,
      kind,
      total,
      paidTotal,
      origin,
      imported ? null : randomUUID(),
      imported ? OTHER_TEST_ORGANIZATION_ID : null,
      imported ? JSON.stringify({ system: 't3306', externalId: id }) : null,
    ],
  );
  return id;
}

async function read(id: string): Promise<{ paid: string; updated: string }> {
  const [row] = await db.em().execute<Array<{ paid: string; updated: string }>>(
    `select paid_total::text as paid, to_char(updated_at at time zone 'utc', 'YYYY-MM-DD') as updated from invoices where id = ?`,
    [id],
  );
  return row!;
}

async function run(): Promise<void> {
  const migration = new Subject(db.orm.em.getDriver(), db.orm.config);
  migration.setTransactionContext(db.em().getTransactionContext()!);
  await migration.up();
}

describe('invoices — corrections stamped as paid (#3306)', () => {
  it('clears a platform correction paid in full, and nothing else', async () => {
    const em = db.em();
    await seedOtherTestOrganization(em);
    // The rows need no real order; the transaction is rolled back.
    await em.execute(`alter table invoices drop constraint invoices_order_fk`);
    // Rows other files left behind must not change the printed number.
    await em.execute(`update invoices set paid_total = 0 where kind = 'correction' and origin = 'platform'`);
    const printed = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const stamped = await insert('correction', 'platform', '71.98', '71.98');
    const kept: Array<[string, string]> = [
      [await insert('correction', 'platform', '71.98', '10.00'), '10.00'],
      [await insert('correction', 'erp_import', '71.98', '71.98'), '71.98'],
      [await insert('correction', 'erp_import', '-71.98', '-71.98'), '-71.98'],
      [await insert('invoice', 'platform', '71.98', '71.98'), '71.98'],
    ];
    await run();

    expect(await read(stamped)).toEqual({ paid: '0.00', updated: '2026-12-01' });
    for (const [id, paid] of kept) expect((await read(id)).paid).toBe(paid);
    expect(printed).toHaveBeenCalledWith(expect.stringContaining('invoices: 1 correction(s)'));

    await run();
    expect(printed).toHaveBeenLastCalledWith(expect.stringContaining('invoices: 0 correction(s)'));
  });
});
