import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261210T155458QuoteRequestsQuoteLineDescriptionAndSeparators } from '@endora-commerce/mod-quote-requests/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/208-quote-line-editing/` T005 (data-model §1.1–§1.4) — the
 * representative's line description, the separators table and the revision's
 * separator snapshot. Everything runs in one transaction the test rolls back.
 */
describe('quote line description and separators (migration)', () => {
  let db: TestDb;
  let em: EntityManager;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  async function run(direction: 'up' | 'down'): Promise<void> {
    const migration = new Migration20261210T155458QuoteRequestsQuoteLineDescriptionAndSeparators(em.getDriver(), em.config);
    await migration[direction]();
    for (const sql of migration.getQueries()) await em.execute(String(sql));
  }

  async function insertQuote(): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "quote_requests"
         ("id", "organization_id", "customer_account_id", "status", "created_at", "updated_at", "business_id", "currency")
       values (?, ?, ?, 'Pending', now(), now(), ?, 'PLN')`,
      [id, randomUUID(), randomUUID(), `QR-${randomUUID()}`],
    );
    return id;
  }

  async function insertGroup(quoteRequestId: string): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "quote_request_item_groups" ("id", "quote_request_id", "name", "position", "created_at", "updated_at")
       values (?, ?, 'Ground floor', 0, now(), now())`,
      [id, quoteRequestId],
    );
    return id;
  }

  async function insertSeparator(quoteRequestId: string, groupId: string | null, title = 'Lighting'): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "quote_request_separators"
         ("id", "quote_request_id", "group_id", "line_index", "ordinal", "title", "created_at", "updated_at")
       values (?, ?, ?, 0, 0, ?, now(), now())`,
      [id, quoteRequestId, groupId, title],
    );
    return id;
  }

  async function insertItem(quoteRequestId: string, lineDescription: string | null): Promise<void> {
    await em.execute(
      `insert into "quote_request_items"
         ("id", "quote_request_id", "product_id", "product_name", "quantity", "line_currency", "line_description", "created_at", "updated_at")
       values (?, ?, ?, 'Bolt', 1, 'PLN', ?, now(), now())`,
      [randomUUID(), quoteRequestId, randomUUID(), lineDescription],
    );
  }

  async function names(sql: string, params: unknown[] = []): Promise<string[]> {
    const rows = (await em.execute(sql, params)) as Array<{ name: string }>;
    return rows.map((row) => row.name).sort();
  }

  const objectsSql = {
    column: `select column_name as name from information_schema.columns
               where (table_name = 'quote_request_items' and column_name = 'line_description')
                  or (table_name = 'quote_request_revisions' and column_name = 'separators_snapshot')`,
    table: `select table_name as name from information_schema.tables where table_name = 'quote_request_separators'`,
    indexes: `select indexname as name from pg_indexes where tablename = 'quote_request_separators'`,
    checks: `select conname as name from pg_constraint
               where conname in ('quote_request_items_line_description_length', 'quote_request_separators_line_index_check',
                                 'quote_request_separators_ordinal_check', 'quote_request_separators_title_check')`,
  };

  it('creates the column, the table, its indexes and the four checks', async () => {
    expect(await names(objectsSql.column)).toEqual(['line_description', 'separators_snapshot']);
    expect(await names(objectsSql.table)).toEqual(['quote_request_separators']);
    expect(await names(objectsSql.indexes)).toEqual([
      'quote_request_separators_group_id_index',
      'quote_request_separators_pkey',
      'quote_request_separators_quote_request_id_index',
    ]);
    expect(await names(objectsSql.checks)).toEqual([
      'quote_request_items_line_description_length',
      'quote_request_separators_line_index_check',
      'quote_request_separators_ordinal_check',
      'quote_request_separators_title_check',
    ]);
  });

  it('refuses a description over 2000 characters and accepts 2000', async () => {
    const quoteId = await insertQuote();
    await insertItem(quoteId, 'x'.repeat(2000));
    await em.execute('savepoint too_long');
    await expect(insertItem(quoteId, 'x'.repeat(2001))).rejects.toThrow(/quote_request_items_line_description_length/);
    await em.execute('rollback to savepoint too_long');
  });

  it('refuses a blank title and a negative index', async () => {
    const quoteId = await insertQuote();
    await em.execute('savepoint blank');
    await expect(insertSeparator(quoteId, null, '   ')).rejects.toThrow(/quote_request_separators_title_check/);
    await em.execute('rollback to savepoint blank');
    await em.execute('savepoint negative');
    await expect(
      em.execute(
        `insert into "quote_request_separators" ("id", "quote_request_id", "line_index", "ordinal", "title", "created_at", "updated_at")
         values (?, ?, -1, 0, 'A', now(), now())`,
        [randomUUID(), quoteId],
      ),
    ).rejects.toThrow(/quote_request_separators_line_index_check/);
    await em.execute('rollback to savepoint negative');
  });

  it('deleting a group makes its separators ungrouped; deleting the quote removes them', async () => {
    const quoteId = await insertQuote();
    const groupId = await insertGroup(quoteId);
    const separatorId = await insertSeparator(quoteId, groupId);
    await em.execute(`delete from "quote_request_item_groups" where "id" = ?`, [groupId]);
    const [row] = (await em.execute(`select "group_id" from "quote_request_separators" where "id" = ?`, [separatorId])) as Array<{
      group_id: string | null;
    }>;
    expect(row?.group_id).toBeNull();
    await em.execute(`delete from "quote_request_events" where "quote_request_id" = ?`, [quoteId]);
    await em.execute(`delete from "quote_requests" where "id" = ?`, [quoteId]);
    const rest = (await em.execute(`select count(*)::int as n from "quote_request_separators" where "quote_request_id" = ?`, [
      quoteId,
    ])) as Array<{ n: number }>;
    expect(rest[0]?.n).toBe(0);
  });

  it('down() removes every object it created, and up() restores them', async () => {
    await run('down');
    expect(await names(objectsSql.column)).toEqual([]);
    expect(await names(objectsSql.table)).toEqual([]);
    expect(await names(objectsSql.checks)).toEqual([]);
    await run('up');
    expect(await names(objectsSql.column)).toEqual(['line_description', 'separators_snapshot']);
    expect(await names(objectsSql.table)).toEqual(['quote_request_separators']);
    expect(await names(objectsSql.checks)).toHaveLength(4);
  });
});
