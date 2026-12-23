import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Migration20261216T084045QuoteRequestsBaseQuoteChain } from '@endora-commerce/mod-quote-requests/migrations';
import { setupMigratorTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/219-quote-base-document/` T006 (data-model §1–§4, research R-12) — the base-document
 * chain's schema, its two widened checks and the backfill of earlier *Submit again*.
 *
 * The file drives the migration on its own clone of the template (`setupMigratorTestDb`), because
 * three of its cases need committed rows and several connections: rows written by another
 * connection while the migration runs, and a table held busy by one. Every case starts from the
 * schema before the migration and applies it itself.
 */
describe('quote_requests — base quote chain (migration)', () => {
  let db: TestDb;
  let url: string;
  const clients: Client[] = [];

  beforeAll(async () => {
    db = await setupMigratorTestDb();
    url = String(db.orm.config.get('clientUrl'));
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) await client.end().catch(() => undefined);
  });
  afterAll(async () => db.close());

  async function connect(): Promise<Client> {
    const client = new Client({ connectionString: url });
    await client.connect();
    clients.push(client);
    return client;
  }

  function migration(): Migration20261216T084045QuoteRequestsBaseQuoteChain {
    return new Migration20261216T084045QuoteRequestsBaseQuoteChain(db.orm.em.getDriver(), db.orm.config);
  }

  async function queries(direction: 'up' | 'down'): Promise<string[]> {
    const subject = migration();
    await subject[direction]();
    return subject.getQueries().map((query) => String(query));
  }

  /** Runs `statements` in one transaction on `client`, as the migrator does; rolls back on a failure. */
  async function inTransaction(client: Client, statements: readonly string[]): Promise<void> {
    await client.query('begin');
    try {
      for (const statement of statements) await client.query(statement);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  }

  async function applied(client: Client): Promise<boolean> {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_name = 'quote_requests' and column_name = 'base_quote_request_id'`,
    );
    return rows[0]!.n === 1;
  }

  /** The schema before the migration, whatever the case before left. */
  async function reverted(): Promise<Client> {
    const client = await connect();
    await client.query(`delete from "quote_request_events" where "event_type" = 'superseded'`).catch(() => undefined);
    await client.query(`delete from "quote_requests" where "status" = 'Superseded'`).catch(() => undefined);
    if (await applied(client)) await inTransaction(client, await queries('down'));
    return client;
  }

  async function insertQuote(
    client: Client,
    organizationId: string,
    options: { createdAt?: string; status?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    await client.query(
      `insert into "quote_requests"
         ("id", "organization_id", "customer_account_id", "status", "version", "created_at", "updated_at", "business_id", "currency")
       values ($1, $2, $3, $4, 3, ${options.createdAt ?? 'now()'}, '2026-01-02T03:04:05Z', $5, 'PLN')`,
      [id, organizationId, randomUUID(), options.status ?? 'Pending', `QR-${id}`],
    );
    return id;
  }

  async function insertEvent(
    client: Client,
    quoteRequestId: string,
    eventType: string,
    payload: string,
    createdAt = 'now()',
  ): Promise<void> {
    await client.query(
      `insert into "quote_request_events" ("id", "quote_request_id", "event_type", "payload", "created_at")
       values ($1, $2, $3, $4::jsonb, ${createdAt})`,
      [randomUUID(), quoteRequestId, eventType, payload],
    );
  }

  /** A *Submit again* as the buyer's Command writes it: the quote, then its two events. */
  async function insertResubmit(client: Client, organizationId: string, sourceId: string): Promise<string> {
    const id = await insertQuote(client, organizationId);
    await insertEvent(client, id, 'created', JSON.stringify({ type: 'created', sourceRfqId: sourceId }));
    await insertEvent(client, id, 're-submitted', JSON.stringify({ type: 're-submitted', sourceRfqId: sourceId, newRfqId: id }));
    return id;
  }

  async function baseOf(client: Client, id: string): Promise<string | null> {
    const { rows } = await client.query<{ base: string | null }>(
      `select "base_quote_request_id" as base from "quote_requests" where "id" = $1`,
      [id],
    );
    return rows[0]!.base;
  }

  async function constraint(client: Client, name: string): Promise<{ convalidated: boolean; def: string } | undefined> {
    const { rows } = await client.query<{ convalidated: boolean; def: string }>(
      `select convalidated, pg_get_constraintdef(oid) as def from pg_constraint where conname = $1`,
      [name],
    );
    return rows[0];
  }

  /** `sql` refused by `pattern`, the transaction kept usable. */
  async function refused(client: Client, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
    await client.query('begin');
    await expect(client.query(sql, params)).rejects.toThrow(pattern);
    await client.query('rollback');
  }

  it('adds the three columns, the foreign key, the partial index and the two new checks', async () => {
    const client = await reverted();
    await inTransaction(client, await queries('up'));

    const { rows: columns } = await client.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `select column_name, data_type, is_nullable from information_schema.columns
        where table_name = 'quote_requests' and column_name in ('base_quote_request_id', 'base_quote_on_share', 'superseded_at')
        order by column_name`,
    );
    expect(columns).toEqual([
      { column_name: 'base_quote_on_share', data_type: 'character varying', is_nullable: 'YES' },
      { column_name: 'base_quote_request_id', data_type: 'uuid', is_nullable: 'YES' },
      { column_name: 'superseded_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
    ]);
    expect((await constraint(client, 'quote_requests_base_quote_request_fk'))?.def).toBe(
      'FOREIGN KEY (base_quote_request_id) REFERENCES quote_requests(id) ON DELETE SET NULL',
    );
    expect((await constraint(client, 'quote_requests_base_not_self_check'))?.def).toMatch(/base_quote_request_id <> id/);
    expect((await constraint(client, 'quote_requests_base_on_share_check'))?.convalidated).toBe(true);
    const { rows: index } = await client.query<{ indexdef: string }>(
      `select indexdef from pg_indexes where indexname = 'quote_requests_base_idx'`,
    );
    expect(index[0]?.indexdef).toMatch(
      /ON public\.quote_requests USING btree \(base_quote_request_id, created_at DESC\) WHERE \(base_quote_request_id IS NOT NULL\)/,
    );

    // The checks hold; deleting a base unlinks, it does not cascade; a choice needs no base.
    const organizationId = randomUUID();
    const base = await insertQuote(client, organizationId);
    const derived = await insertQuote(client, organizationId);
    await refused(client, `update "quote_requests" set "base_quote_request_id" = "id" where "id" = $1`, [base], /quote_requests_base_not_self_check/);
    await refused(client, `update "quote_requests" set "base_quote_on_share" = 'maybe' where "id" = $1`, [base], /quote_requests_base_on_share_check/);
    await refused(client, `update "quote_requests" set "base_quote_request_id" = $2 where "id" = $1`, [derived, randomUUID()], /quote_requests_base_quote_request_fk/);
    await client.query(`update "quote_requests" set "base_quote_request_id" = $2, "base_quote_on_share" = 'close' where "id" = $1`, [derived, base]);
    await client.query(`update "quote_requests" set "base_quote_on_share" = 'keep_open' where "id" = $1`, [base]);
    await client.query(`delete from "quote_requests" where "id" = $1`, [base]);
    const { rows } = await client.query(`select "base_quote_request_id", "base_quote_on_share" from "quote_requests" where "id" = $1`, [derived]);
    expect(rows[0]).toEqual({ base_quote_request_id: null, base_quote_on_share: 'close' });
  });

  it('re-adds both widened checks not valid: they accept the new value and still refuse an unknown one', async () => {
    const client = await reverted();
    expect((await constraint(client, 'quote_requests_status_check'))?.convalidated).toBe(true);
    await inTransaction(client, await queries('up'));

    for (const name of ['quote_requests_status_check', 'qre_event_type_check']) {
      expect((await constraint(client, name))?.convalidated, name).toBe(false);
    }
    const quote = await insertQuote(client, randomUUID(), { status: 'Superseded' });
    await insertEvent(client, quote, 'superseded', JSON.stringify({ type: 'superseded', supersededByRfqId: randomUUID() }));
    await refused(client, `update "quote_requests" set "status" = 'Replaced' where "id" = $1`, [quote], /quote_requests_status_check/);
    await refused(
      client,
      `insert into "quote_request_events" ("id", "quote_request_id", "event_type", "payload", "created_at") values ($1, $2, 'replaced', '{}', now())`,
      [randomUUID(), quote],
      /qre_event_type_check/,
    );
    for (const status of ['Created from admin', 'Pending', 'Canceled', 'Approved', 'Completed', 'Expired']) {
      await client.query(`update "quote_requests" set "status" = $2 where "id" = $1`, [quote, status]);
    }
    await client.query(`delete from "quote_requests" where "id" = $1`, [quote]);
  });

  it('backfills earlier resubmits from their recorded source, and nothing else', async () => {
    const client = await reverted();
    const organizationId = randomUUID();
    const source = await insertQuote(client, organizationId, { createdAt: `now() - interval '30 days'` });
    const otherSource = await insertQuote(client, organizationId, { createdAt: `now() - interval '30 days'` });
    const foreignSource = await insertQuote(client, randomUUID(), { createdAt: `now() - interval '30 days'` });
    const old = { createdAt: `now() - interval '20 days'` };
    const at = (days: number): string => `now() - interval '${days} days'`;

    const valid = await insertQuote(client, organizationId, old);
    await insertEvent(client, valid, 'created', JSON.stringify({ type: 'created', sourceRfqId: source }), at(20));
    await insertEvent(client, valid, 're-submitted', JSON.stringify({ type: 're-submitted', sourceRfqId: source, newRfqId: valid }), at(20));
    const upperCase = await insertQuote(client, organizationId, old);
    await insertEvent(client, upperCase, 'created', JSON.stringify({ type: 'created', sourceRfqId: source.toUpperCase() }), at(20));
    const deletedSource = await insertQuote(client, organizationId, old);
    await insertEvent(client, deletedSource, 'created', JSON.stringify({ type: 'created', sourceRfqId: randomUUID() }), at(20));
    const otherOrganization = await insertQuote(client, organizationId, old);
    await insertEvent(client, otherOrganization, 'created', JSON.stringify({ type: 'created', sourceRfqId: foreignSource }), at(20));
    const itself = await insertQuote(client, organizationId, old);
    await insertEvent(client, itself, 'created', JSON.stringify({ type: 'created', sourceRfqId: itself }), at(20));
    const missing = await insertQuote(client, organizationId, old);
    await insertEvent(client, missing, 'created', JSON.stringify({ type: 'created' }), at(20));
    const notAnObject = await insertQuote(client, organizationId, old);
    await insertEvent(client, notAnObject, 'created', JSON.stringify(source), at(20));
    await insertEvent(client, notAnObject, 're-submitted', JSON.stringify([source]), at(20));
    const malformed = await insertQuote(client, organizationId, old);
    await insertEvent(client, malformed, 'created', JSON.stringify({ type: 'created', sourceRfqId: 'not-a-uuid' }), at(20));
    await insertEvent(client, malformed, 're-submitted', JSON.stringify({ type: 're-submitted', sourceRfqId: `${source}x` }), at(20));
    // Two events naming two sources: the `re-submitted` one wins over `created`, whatever their order.
    const twoEvents = await insertQuote(client, organizationId, old);
    await insertEvent(client, twoEvents, 'created', JSON.stringify({ type: 'created', sourceRfqId: source }), at(21));
    await insertEvent(client, twoEvents, 're-submitted', JSON.stringify({ type: 're-submitted', sourceRfqId: otherSource }), at(20));
    // Not a creation: another event type naming a source links nothing.
    const otherType = await insertQuote(client, organizationId, old);
    await insertEvent(client, otherType, 'note-added', JSON.stringify({ type: 'note-added', sourceRfqId: source }), at(20));

    const snapshot = async () =>
      (
        await client.query(
          `select "id", "version", "updated_at" from "quote_requests" where "organization_id" = $1 order by "id"`,
          [organizationId],
        )
      ).rows;
    const before = await snapshot();

    const up = await queries('up');
    await client.query('begin');
    for (const statement of up) await client.query(statement);
    // A second run of both backfill passes, on the same transaction: it changes nothing.
    const linked = async () =>
      (
        await client.query(
          `select "id", "base_quote_request_id" from "quote_requests" where "organization_id" = $1 order by "id"`,
          [organizationId],
        )
      ).rows;
    const once = await linked();
    const backfill = up.filter((statement) => /^\s*update "quote_requests" q/.test(statement));
    expect(backfill).toHaveLength(2);
    for (const statement of backfill) expect((await client.query(statement)).rowCount).toBe(0);
    expect(await linked()).toEqual(once);
    await client.query('commit');

    expect(await baseOf(client, valid)).toBe(source);
    expect(await baseOf(client, upperCase)).toBe(source);
    expect(await baseOf(client, twoEvents)).toBe(otherSource);
    for (const unlinked of [deletedSource, otherOrganization, itself, missing, notAnObject, malformed, otherType, source, foreignSource]) {
      expect(await baseOf(client, unlinked)).toBeNull();
    }
    // Nobody edited these quotes: neither their version nor their update date moves.
    expect(await snapshot()).toEqual(before);
    const { rows: choices } = await client.query(
      `select count(*)::int as n from "quote_requests" where "organization_id" = $1 and ("base_quote_on_share" is not null or "superseded_at" is not null)`,
      [organizationId],
    );
    expect(choices[0]).toEqual({ n: 0 });
  });

  it('down() refuses while a Superseded quote or a superseded event exists, naming both counts, and changes nothing', async () => {
    const client = await reverted();
    await inTransaction(client, await queries('up'));
    const quote = await insertQuote(client, randomUUID(), { status: 'Superseded' });
    await insertEvent(client, quote, 'superseded', JSON.stringify({ type: 'superseded', supersededByRfqId: randomUUID() }));

    await expect(queries('down')).rejects.toThrow(/supersededQuotes: 1, supersededEvents: 1/);
    expect(await applied(client)).toBe(true);
    await client.query(`delete from "quote_request_events" where "quote_request_id" = $1`, [quote]);
    await expect(queries('down')).rejects.toThrow(/supersededQuotes: 1(?!, supersededEvents)/);

    await client.query(`delete from "quote_requests" where "id" = $1`, [quote]);
    await inTransaction(client, await queries('down'));
    expect(await applied(client)).toBe(false);
    // The narrower checks come back validated.
    for (const name of ['quote_requests_status_check', 'qre_event_type_check']) {
      const restored = await constraint(client, name);
      expect(restored?.convalidated, name).toBe(true);
      expect(restored?.def, name).not.toMatch(/uperseded/);
    }
  });

  it('links resubmits committed after the search, and one that commits while the alter waits for it', async () => {
    const client = await reverted();
    const organizationId = randomUUID();
    const source = await insertQuote(client, organizationId, { createdAt: `now() - interval '5 days'` });
    const up = await queries('up');
    const firstAlter = up.findIndex((statement) => /alter table "quote_requests"/.test(statement));
    expect(firstAlter).toBeGreaterThan(0);

    const migrating = await connect();
    const { rows } = await migrating.query<{ pid: number }>('select pg_backend_pid() as pid');
    const pid = rows[0]!.pid;
    await migrating.query('begin');
    // Up to the search, which has now been taken.
    for (const statement of up.slice(0, firstAlter)) await migrating.query(statement);

    // A resubmit that commits after the search.
    const committed = await connect();
    await committed.query('begin');
    const afterSearch = await insertResubmit(committed, organizationId, source);
    await committed.query('commit');

    // A resubmit still open when the alter starts: the alter waits for it.
    const open = await connect();
    await open.query('begin');
    const whileAltering = await insertResubmit(open, organizationId, source);

    const altering = migrating.query(up[firstAlter]!);
    const observer = await connect();
    const deadline = Date.now() + 2_500;
    let waiting = false;
    while (!waiting && Date.now() < deadline) {
      const { rows: locks } = await observer.query<{ n: number }>(
        `select count(*)::int as n from pg_locks where pid = $1 and not granted`,
        [pid],
      );
      waiting = locks[0]!.n > 0;
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(waiting, 'the alter never waited for the open resubmit').toBe(true);
    await open.query('commit');
    await altering;
    for (const statement of up.slice(firstAlter + 1)) await migrating.query(statement);
    await migrating.query('commit');

    expect(await baseOf(client, afterSearch)).toBe(source);
    expect(await baseOf(client, whileAltering)).toBe(source);
  });

  it('fails on a busy table after the lock timeout, changes nothing, and passes when run again', async () => {
    const client = await reverted();
    const organizationId = randomUUID();
    const source = await insertQuote(client, organizationId, { createdAt: `now() - interval '5 days'` });
    const resubmit = await insertResubmit(client, organizationId, source);
    const up = await queries('up');

    const holder = await connect();
    await holder.query('begin');
    await holder.query(`select 1 from "quote_requests" where "id" = $1 for share`, [source]);
    await holder.query(`lock table "quote_requests" in access share mode`);
    const started = Date.now();
    await expect(inTransaction(client, up)).rejects.toThrow(/lock timeout/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_900);
    expect(await applied(client)).toBe(false);
    expect((await constraint(client, 'quote_requests_status_check'))?.def).not.toMatch(/Superseded/);
    await holder.query('rollback');

    await inTransaction(client, up);
    expect(await applied(client)).toBe(true);
    expect(await baseOf(client, resubmit)).toBe(source);
  });
});
