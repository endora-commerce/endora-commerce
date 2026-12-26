import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261202T082402QuoteRequestsQuoteRequestParties } from '@endora-commerce/mod-quote-requests/migrations';
import { deleteEventsOlderCheckRefuses } from '../../helpers/quote-request-event-types.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/199-quote-request-parties/` T009 (data-model §3, research R-04, R-08) —
 * the payer and currency columns. A quote that existed before the migration
 * gets its document currency (its first line's, else its channel's, else the
 * default channel's) and, when an operator already answered it on a shared
 * quote, a fixed payer moment. Unshared drafts and customer requests no
 * operator has answered stay open. The payer itself is filled later by the
 * `parties-fill` CLI, so every row reads `payer_organization_id = null`.
 *
 * Everything runs in one transaction the test rolls back: `down()` first, so
 * the rows are inserted into the schema before this migration, then `up()`.
 */
describe('quote request parties columns (migration)', () => {
  let db: TestDb;
  let em: EntityManager;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    await deleteEventsOlderCheckRefuses(em, new Migration20261202T082402QuoteRequestsQuoteRequestParties(em.getDriver(), em.config));
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  async function run(direction: 'up' | 'down'): Promise<void> {
    const migration = new Migration20261202T082402QuoteRequestsQuoteRequestParties(em.getDriver(), em.config);
    await migration[direction]();
    for (const sql of migration.getQueries()) await em.execute(String(sql));
  }

  async function insertChannel(defaultCurrency: string): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"199 parties"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, ?, now(), now())`,
      [id, `s199-${id.slice(0, 8)}`, defaultCurrency],
    );
    return id;
  }

  interface QuoteFixture {
    status?: string;
    salesChannelId?: string | null;
    sharedWithCustomer?: boolean;
    createdByAdminUserId?: string | null;
  }

  /** Inserts into the schema before this migration: call between `run('down')` and `run('up')`. */
  async function insertQuote(fixture: QuoteFixture = {}): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "quote_requests"
         ("id", "organization_id", "customer_account_id", "status", "sales_channel_id", "shared_with_customer",
          "created_by_admin_user_id", "created_at", "updated_at", "business_id")
       values (?, ?, ?, ?, ?, ?, ?, now(), now(), ?)`,
      [
        id,
        randomUUID(),
        randomUUID(),
        fixture.status ?? 'Pending',
        fixture.salesChannelId ?? null,
        fixture.sharedWithCustomer ?? true,
        fixture.createdByAdminUserId ?? null,
        `QR-${randomUUID()}`,
      ],
    );
    return id;
  }

  async function insertLine(
    quoteRequestId: string,
    lineCurrency: string,
    position: number,
    at: { createdAt?: string; id?: string } = {},
  ): Promise<void> {
    await em.execute(
      `insert into "quote_request_items"
         ("id", "quote_request_id", "product_id", "product_name", "quantity", "line_currency", "position", "created_at", "updated_at")
       values (?, ?, ?, 'Bolt', 1, ?, ?, coalesce(?::timestamptz, now()), now())`,
      [at.id ?? randomUUID(), quoteRequestId, randomUUID(), lineCurrency, position, at.createdAt ?? null],
    );
  }

  async function insertModified(quoteRequestId: string, actor: { admin: string } | { customer: string }): Promise<void> {
    await em.execute(
      `insert into "quote_request_events"
         ("id", "quote_request_id", "event_type", "actor_admin_user_id", "actor_customer_account_id", "payload", "created_at")
       values (?, ?, 'modified', ?, ?, '{"type":"modified"}'::jsonb, now())`,
      [
        randomUUID(),
        quoteRequestId,
        'admin' in actor ? actor.admin : null,
        'customer' in actor ? actor.customer : null,
      ],
    );
  }

  async function row(id: string): Promise<{ currency: string; payer_organization_id: string | null; payer_fixed_at: Date | null }> {
    const rows = (await em.execute(
      `select "currency", "payer_organization_id", "payer_fixed_at" from "quote_requests" where "id" = ?`,
      [id],
    )) as Array<{ currency: string; payer_organization_id: string | null; payer_fixed_at: Date | null }>;
    return rows[0]!;
  }

  async function systemDefaultCurrency(): Promise<string> {
    const rows = (await em.execute(
      `select "default_currency" from "sales_channels" where "system_default" = true`,
    )) as Array<{ default_currency: string }>;
    return rows[0]!.default_currency;
  }

  it('backfills the currency: the first line’s, else the channel’s, else the default channel’s', async () => {
    await run('down');
    const eur = await insertChannel('EUR');
    const withLines = await insertQuote({ salesChannelId: eur });
    await insertLine(withLines, 'CZK', 1);
    await insertLine(withLines, 'GBP', 0);
    const emptyOnChannel = await insertQuote({ salesChannelId: eur });
    const noChannel = await insertQuote({ salesChannelId: null });
    await run('up');

    expect((await row(withLines)).currency).toBe('GBP');
    expect((await row(emptyOnChannel)).currency).toBe('EUR');
    expect((await row(noChannel)).currency).toBe(await systemDefaultCurrency());
  });

  it('breaks a line-position tie by creation, then id, and upper-cases the copied currency (QA M5)', async () => {
    await run('down');
    const byCreation = await insertQuote();
    await insertLine(byCreation, 'CZK', 0, { createdAt: '2026-01-02T00:00:00Z' });
    await insertLine(byCreation, 'eur', 0, { createdAt: '2026-01-01T00:00:00Z' });
    const byId = await insertQuote();
    await insertLine(byId, 'CZK', 0, { createdAt: '2026-01-01T00:00:00Z', id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' });
    await insertLine(byId, 'GBP', 0, { createdAt: '2026-01-01T00:00:00Z', id: '00000000-0000-4000-8000-000000000001' });
    await run('up');
    expect((await row(byCreation)).currency).toBe('EUR');
    expect((await row(byId)).currency).toBe('GBP');
  });

  it('falls back to the legacy line currency on an instance with no channel to read (data-model §3, tier 4)', async () => {
    await run('down');
    const noChannel = await insertQuote({ salesChannelId: null });
    await em.execute(`update "sales_channels" set "system_default" = false where "system_default" = true`);
    await run('up');
    expect((await row(noChannel)).currency).toBe('PLN');
  });

  it('fixes the payer moment of a shared customer request closed unanswered: Canceled, Expired (QA M5)', async () => {
    await run('down');
    const canceled = await insertQuote({ status: 'Canceled' });
    const expired = await insertQuote({ status: 'Expired' });
    const unsharedCanceled = await insertQuote({ status: 'Canceled', sharedWithCustomer: false });
    await run('up');
    // Pinned (data-model §3 step 4): any status but Pending counts as answered, so a request that
    // closed without an operator's word is fixed too; its payer can no longer change anyway
    // (R-06 rule 1), and only an empty payer is ever filled (FR-013).
    expect((await row(canceled)).payer_fixed_at).not.toBeNull();
    expect((await row(expired)).payer_fixed_at).not.toBeNull();
    expect((await row(unsharedCanceled)).payer_fixed_at).toBeNull();
  });

  it('fixes the payer moment only where an operator already answered a shared quote', async () => {
    await run('down');
    const admin = randomUUID();
    const sharedOperatorQuote = await insertQuote({ status: 'Created from admin', createdByAdminUserId: admin });
    const unsharedOperatorDraft = await insertQuote({
      status: 'Created from admin',
      createdByAdminUserId: admin,
      sharedWithCustomer: false,
    });
    const customerEdited = await insertQuote({ status: 'Pending' });
    await insertModified(customerEdited, { customer: randomUUID() });
    const answeredByRevision = await insertQuote({ status: 'Pending' });
    await insertModified(answeredByRevision, { admin });
    const approved = await insertQuote({ status: 'Approved' });
    const untouched = await insertQuote({ status: 'Pending' });
    await run('up');

    expect((await row(sharedOperatorQuote)).payer_fixed_at).not.toBeNull();
    expect((await row(answeredByRevision)).payer_fixed_at).not.toBeNull();
    expect((await row(approved)).payer_fixed_at).not.toBeNull();
    expect((await row(unsharedOperatorDraft)).payer_fixed_at).toBeNull();
    expect((await row(customerEdited)).payer_fixed_at).toBeNull();
    expect((await row(untouched)).payer_fixed_at).toBeNull();
    for (const id of [sharedOperatorQuote, unsharedOperatorDraft, customerEdited, answeredByRevision, approved, untouched]) {
      expect((await row(id)).payer_organization_id).toBeNull();
    }
  });

  it('makes the currency required and indexes the payer', async () => {
    await run('down');
    const id = await insertQuote();
    await run('up');
    expect((await row(id)).currency).toMatch(/^[A-Z]{3}$/);
    const columns = (await em.execute(
      `select "is_nullable" from "information_schema"."columns" where "table_name" = 'quote_requests' and "column_name" = 'currency'`,
    )) as Array<{ is_nullable: string }>;
    expect(columns).toEqual([{ is_nullable: 'NO' }]);
    const indexes = (await em.execute(
      `select "indexname" from "pg_indexes" where "tablename" = 'quote_requests' and "indexname" = 'quote_requests_payer_organization_id_index'`,
    )) as Array<{ indexname: string }>;
    expect(indexes).toHaveLength(1);
  });

  it('accepts the two new history events, and down() refuses while one exists', async () => {
    await run('down');
    const id = await insertQuote();
    await run('up');
    for (const type of ['parties-changed', 'parties-filled']) {
      await em.execute(
        `insert into "quote_request_events" ("id", "quote_request_id", "event_type", "payload", "created_at")
         values (?, ?, ?, '{}'::jsonb, now())`,
        [randomUUID(), id, type],
      );
    }
    const rows = (await em.execute(
      `select count(*)::int as n from "quote_request_events" where "quote_request_id" = ? and "event_type" like 'parties-%'`,
      [id],
    )) as Array<{ n: number }>;
    expect(rows[0]!.n).toBe(2);
    await expect(run('down')).rejects.toThrow(/qre_event_type_check/);
  });
});
