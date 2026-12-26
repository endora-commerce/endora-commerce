import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { Migration20261226T013200InvoicesInvoiceLineDiscount } from '../../../../packages/modules/invoices/src/migrations/20261226T013200_invoices_invoice_line_discount.js';

/**
 * Issue #926 — the rollback of `invoice_lines.discount_net` refuses while an
 * issued line holds a discount, and drops the column when none does.
 *
 * On the harness's own database, in a transaction that is rolled back. The
 * line's foreign key is off here: the rule reads the line alone.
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
  await db.rollbackTx();
});

async function down(): Promise<void> {
  const migration = new Migration20261226T013200InvoicesInvoiceLineDiscount(db.orm.em.getDriver(), db.orm.config);
  await migration.down();
  for (const query of migration.getQueries()) await db.em().execute(query.toString());
}

async function hasColumn(): Promise<boolean> {
  const rows = await db
    .em()
    .execute(`select 1 from information_schema.columns where table_name = 'invoice_lines' and column_name = 'discount_net'`);
  return (rows as unknown[]).length > 0;
}

async function line(discountNet: string): Promise<void> {
  await db.em().execute(`set local session_replication_role = 'replica'`);
  await db.em().execute(
    `insert into "invoice_lines" ("id", "invoice_id", "ordinal", "name", "unit", "quantity", "unit_net_price", "tax_rate", "net_value", "gross_value", "discount_net")
     values (?, ?, 1, 'Goods', 'szt.', 1, 100, 0.23, 90, 110.7, ?)`,
    [randomUUID(), randomUUID(), discountNet],
  );
}

describe('rollback of the discount on invoice lines', () => {
  it('refuses while a line holds a discount', async () => {
    await line('10.00');
    await expect(down()).rejects.toThrow(/discount of issued invoices/);
  });

  it('drops the column when no line holds one', async () => {
    await line('0.00');
    // Other suites of the same worker may have issued discounted invoices.
    await db.em().execute(`update "invoice_lines" set "discount_net" = 0 where "discount_net" <> 0`);
    await down();
    expect(await hasColumn()).toBe(false);
  });
});
