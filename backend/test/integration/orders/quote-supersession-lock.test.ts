import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type OrderQuoteSourcePort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { CUSTOMER_COOKIES, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { acceptedQuoteRequest } from '../../helpers/quote-conversion.js';
import { Migration20261223T082202OrdersSourceQuoteRequestIndex } from '@endora-commerce/mod-orders/migrations';
import { waitUntilBlocked } from '../../helpers/hold-command.js';

const PLACEMENT = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};
const ADVISORY_WAIT = /pg_advisory_xact_lock/;

/** The key placement and the closure both lock a quote under (`orders.source_quote_request_id:<id>`). */
const keyOf = (quoteRequestId: string) => `orders.source_quote_request_id:${quoteRequestId}`;

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * `specs/219-quote-base-document/` T025 (FR-056, SC-007, SC-008; research R-06) — the one lock that
 * makes placing an order at a quote's prices and closing that quote exclude each other.
 *
 * `orderQuoteSourcePort.lockForSupersession` takes, on the caller's transaction, the advisory lock
 * placement takes before it relies on a quote, and says whether an Order names the quote. Placement
 * takes that lock **once**, for the distinct, sorted set of its basket's mark and every quote a line
 * relies on, before it reads any of them. Every overlap below is forced: a transaction of the test
 * holds the contended lock, the placements are started, `pg_locks` must show them waiting (the test
 * fails if it never does), and only then is the lock released.
 */
describe('orders — the lock a quote’s closure and an order placed at its prices share', () => {
  let h: BackendServerHandle;
  let port: OrderQuoteSourcePort;
  const sessions: string[] = [];
  const stamp = Date.now();

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const place = (cookie: string) => {
    const placing = h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: { b2b_session: cookie }, payload: PLACEMENT });
    inFlight.push(placing.catch(() => undefined));
    return placing;
  };

  /**
   * Run `work` inside a transaction of the test's own and keep it open until `release` is called;
   * resolves once `work` has run. `done` settles when the transaction has ended.
   */
  /** Every transaction a case holds, released after it whatever happened, so no case outlives itself. */
  const holds: Array<{ release(): void; done: Promise<void> }> = [];
  /** Every placement a case started, awaited after it. */
  const inFlight: Array<Promise<unknown>> = [];
  function holdTransaction(work: (tx: EntityManager) => Promise<void>): { ready: Promise<void>; release(): void; done: Promise<void> } {
    const ready = deferred();
    const release = deferred();
    const done = h.orm.em.fork().transactional(async (tx) => {
      await work(tx as unknown as EntityManager);
      ready.resolve();
      await release.promise;
    });
    // Never left unhandled; each test awaits `done` itself.
    done.catch(() => undefined);
    holds.push({ release: release.resolve, done });
    return { ready: ready.promise, release: release.resolve, done };
  }
  const advisoryLock = (tx: EntityManager, quoteRequestId: string) =>
    tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [keyOf(quoteRequestId)]);
  /** Whether another transaction holds the quote's lock: tried, never waited for, released at once. */
  const isHeld = async (quoteRequestId: string): Promise<boolean> =>
    h.orm.em.fork().transactional(async (tx) => {
      const [row] = await (tx as unknown as EntityManager).execute<Array<{ got: boolean }>>(
        'select pg_try_advisory_xact_lock(hashtextextended(?, 0)) as "got"',
        [keyOf(quoteRequestId)],
      );
      return !row!.got;
    });

  /** A buyer of the test Organization with an empty basket, behind a stub session of this file. */
  async function buyer(label: string): Promise<{ cookie: string; customerAccountId: string }> {
    const em = h.em().fork();
    const account = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `219-lock-${label}-${stamp}@example.test`,
      passwordHash: 'x'.repeat(60),
      firstName: '219',
      lastName: label,
      organizationRoleId: await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'member'),
      emailVerifiedAt: new Date(),
    });
    await em.persist(account).flush();
    const cookie = `stub-219-lock-${label}-${stamp}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: account.id, organizationId: TEST_ORGANIZATION_ID };
    sessions.push(cookie);
    return { cookie, customerAccountId: account.id };
  }

  /** The buyer's accepted quote, converted into their basket: its mark and one line relying on it. */
  async function convertedQuote(who: { cookie: string }, productId: string, agreedUnitPrice: number): Promise<string> {
    const quote = await acceptedQuoteRequest(h, { productId, quantity: 2, agreedUnitPrice }, { b2b_session: who.cookie });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${quote.id}/convert-to-order`,
      cookies: { b2b_session: who.cookie },
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    return quote.id;
  }

  /** Copy the line relying on `quoteRequestId` from `from`'s basket into `to`'s: a line of another quote. */
  async function borrowLine(from: { customerAccountId: string }, to: { customerAccountId: string }, quoteRequestId: string): Promise<void> {
    const columns = (
      await sql<Array<{ column_name: string }>>(
        `select "column_name" from information_schema.columns where "table_name" = 'cart_items' and "table_schema" = current_schema()`,
      )
    )
      .map((row) => row.column_name)
      .filter((column) => column !== 'id' && column !== 'cart_id');
    const list = columns.map((column) => `"${column}"`).join(', ');
    await sql(
      `insert into "cart_items" ("id", "cart_id", ${list})
       select ?, (select "id" from "carts" where "customer_account_id" = ? and "status" = 'active'), ${list}
         from "cart_items" where "quote_request_id" = ?
          and "cart_id" = (select "id" from "carts" where "customer_account_id" = ? and "status" = 'active')`,
      [randomUUID(), to.customerAccountId, quoteRequestId, from.customerAccountId],
    );
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<OrderQuoteSourcePort>('orderQuoteSourcePort');
    await sql(`update "stock_levels" set "on_hand" = 100000 where "product_id" in (?, ?)`, [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID]);
  }, 120_000);
  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "status" = 'active' and "customer_account_id" in (select "id" from "customer_accounts" where "email" like ?)`, [
      `219-lock-%-${stamp}@example.test`,
    ]);
  });
  afterEach(async () => {
    for (const hold of holds.splice(0)) {
      hold.release();
      await hold.done.catch(() => undefined);
    }
    await Promise.all(inFlight.splice(0));
  });
  afterAll(async () => {
    for (const cookie of sessions) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  it('holds placement until the caller’s transaction ends, and reports whether an Order names the quote', async () => {
    const who = await buyer('hold');
    const x = await convertedQuote(who, SEED_PRODUCT_101_ID, 11.25);
    const answers: Array<{ orderExists: boolean }> = [];
    const held = holdTransaction(async (tx) => {
      answers.push(await port.lockForSupersession({ quoteRequestId: x, tx }));
    });
    await held.ready;
    expect(answers).toEqual([{ orderExists: false }]);
    let settled = false;
    const placing = place(who.cookie).then((res) => {
      settled = true;
      return res;
    });
    await waitUntilBlocked(h.em().fork(), ADVISORY_WAIT);
    expect(settled).toBe(false);
    held.release();
    await held.done;
    const res = await placing;
    expect(res.statusCode, res.body).toBe(201);
    const orderId = (res.json() as { data: { id: string } }).data.id;
    expect(await sql(`select "source_quote_request_id" from "orders" where "id" = ?`, [orderId])).toEqual([{ source_quote_request_id: x }]);

    // Now an Order names the quote.
    await h.orm.em.fork().transactional(async (tx) => {
      expect(await port.lockForSupersession({ quoteRequestId: x, tx })).toEqual({ orderExists: true });
    });
  });

  it('throws outside a transaction: the lock would be released at once', async () => {
    await expect(port.lockForSupersession({ quoteRequestId: randomUUID(), tx: h.em().fork() })).rejects.toThrow(/transaction/);
  });

  it('the count of Orders naming a quote, taken under the lock, reads them by index, not by a scan of every order', async () => {
    // The planner is told to avoid a sequential scan, so it scans the table only when no index serves the predicate.
    const plan = await h.orm.em.fork().transactional(async (tx) => {
      await tx.execute('set local enable_seqscan = off');
      return tx.execute<Array<{ 'QUERY PLAN': string }>>(
        'explain select count(*) from "orders" where "source_quote_request_id" = ?',
        [randomUUID()],
      );
    });
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toMatch(/Index Only Scan using orders_source_quote_request_id_index|Bitmap Index Scan on orders_source_quote_request_id_index/);
    expect(text).not.toMatch(/Seq Scan/);
  });

  it('the index migration hands the later migrations of its transaction the default lock_timeout', async () => {
    // The migrator runs every pending migration in one transaction; `set local` would outlive this one.
    const migration = new Migration20261223T082202OrdersSourceQuoteRequestIndex(h.orm.em.getDriver(), h.orm.config);
    await migration.up();
    const statements = migration.getQueries().map((query) => String(query));
    const after = await h.orm.em
      .fork()
      .transactional(async (tx) => {
        const [defaultTimeout] = await tx.execute<Array<{ lock_timeout: string }>>('show lock_timeout');
        await tx.execute('drop index if exists "orders_source_quote_request_id_index"');
        for (const statement of statements) await tx.execute(statement);
        const [now] = await tx.execute<Array<{ lock_timeout: string }>>('show lock_timeout');
        throw Object.assign(new Error('rollback'), { readings: { before: defaultTimeout!.lock_timeout, after: now!.lock_timeout } });
      })
      .catch((error: { readings?: { before: string; after: string } }) => error.readings);
    expect(statements.some((statement) => /set local lock_timeout = '3s'/.test(statement))).toBe(true);
    expect(after?.after).toBe(after?.before);
  });

  it('the index migration is a no-op over an index an operator built beforehand, concurrently, under its name', async () => {
    // Review round 4: a large `orders` table can be prepared before the upgrade, as the upgrade note says.
    const migration = new Migration20261223T082202OrdersSourceQuoteRequestIndex(h.orm.em.getDriver(), h.orm.config);
    await migration.up();
    const statements = migration.getQueries().map((query) => String(query));
    const outcome = await h.orm.em
      .fork()
      .transactional(async (tx) => {
        // The test database already has the index, as an instance prepared out of band would.
        const [present] = await tx.execute<Array<{ n: number }>>(
          `select count(*)::int as "n" from pg_indexes where indexname = 'orders_source_quote_request_id_index'`,
        );
        for (const statement of statements) await tx.execute(statement);
        throw Object.assign(new Error('rollback'), { outcome: { present: present!.n, ran: true } });
      })
      .catch((error: { outcome?: { present: number; ran: boolean }; message?: string }) => error.outcome ?? { failed: error.message });
    expect(outcome).toEqual({ present: 1, ran: true });
  });

  it('a basket relying on two quotes locks both, in id order, before it reads either', async () => {
    const a = await buyer('two-a');
    const b = await buyer('two-b');
    const { lower, higher, placer } = await markedHigher(a, b);

    // The higher one held: placement has taken the lower one and waits on the higher one.
    const heldHigher = holdTransaction(async (tx) => {
      await advisoryLock(tx, higher);
    });
    await heldHigher.ready;
    const placing = place(placer.cookie);
    await waitUntilBlocked(h.em().fork(), ADVISORY_WAIT);
    expect(await isHeld(lower)).toBe(true);
    heldHigher.release();
    await heldHigher.done;
    const first = await placing;
    expect(first.statusCode, first.body).toBe(201);
    expect(await isHeld(lower)).toBe(false);
  });

  it('the lower one held: placement waits on it and has not taken the higher one', async () => {
    const a = await buyer('order-a');
    const b = await buyer('order-b');
    const { lower, higher, placer } = await markedHigher(a, b);
    const heldLower = holdTransaction(async (tx) => {
      await advisoryLock(tx, lower);
    });
    await heldLower.ready;
    const placing = place(placer.cookie);
    await waitUntilBlocked(h.em().fork(), ADVISORY_WAIT);
    expect(await isHeld(higher)).toBe(false);
    heldLower.release();
    await heldLower.done;
    const res = await placing;
    expect(res.statusCode, res.body).toBe(201);
  });

  it('two baskets with crossed mark and line quotes, placed together, do not deadlock', async () => {
    const a = await buyer('cross-a');
    const b = await buyer('cross-b');
    const x = await convertedQuote(a, SEED_PRODUCT_101_ID, 11.25);
    const y = await convertedQuote(b, SEED_PRODUCT_101_ID, 7.5);
    // Mark X with a line of Y; mark Y with a line of X.
    await borrowLine(b, a, y);
    await borrowLine(a, b, x);
    // Both quotes' locks are held, both placements start and are seen waiting, then both locks are
    // released at once. In id order both wait on the lower one and take turns; had either taken its
    // mark first, each would be granted its mark and then wait on the other's for ever.
    const held = holdTransaction(async (tx) => {
      for (const id of [x, y].sort()) await advisoryLock(tx, id);
    });
    await held.ready;
    const first = place(a.cookie);
    const second = place(b.cookie);
    await waitUntilBlocked(h.em().fork(), ADVISORY_WAIT);
    await waitForWaiters(2);
    held.release();
    await held.done;
    const results = await Promise.all([first, second]);
    for (const res of results) {
      expect(res.body).not.toMatch(/deadlock/i);
      expect(res.statusCode, res.body).toBe(201);
    }
  });

  it('a basket whose line relies on a superseded quote is refused, although its mark names another', async () => {
    const a = await buyer('sup-a');
    const b = await buyer('sup-b');
    await convertedQuote(a, SEED_PRODUCT_101_ID, 11.25);
    const y = await convertedQuote(b, SEED_PRODUCT_101_ID, 7.5);
    await borrowLine(b, a, y);
    await sql(`update "quote_requests" set "status" = 'Superseded', "superseded_at" = now() where "id" = ?`, [y]);
    const res = await place(a.cookie);
    expect(res.statusCode, res.body).toBe(410);
    expect((res.json() as { error: { code: string; details?: Record<string, unknown> } }).error).toMatchObject({
      code: ERROR_CODES.QUOTE_VALIDITY_ENDED,
      details: { code: 'superseded' },
    });
  });

  /**
   * Two buyers' baskets, each marked with its own quote and holding a line of the other's; answers
   * the buyer whose **mark is the higher id**, so that "in id order" and "mark first" disagree and a
   * placement that took its mark first would be seen to.
   */
  async function markedHigher(
    a: { cookie: string; customerAccountId: string },
    b: { cookie: string; customerAccountId: string },
  ): Promise<{ lower: string; higher: string; placer: { cookie: string } }> {
    const x = await convertedQuote(a, SEED_PRODUCT_101_ID, 11.25);
    const y = await convertedQuote(b, SEED_PRODUCT_101_ID, 7.5);
    await borrowLine(b, a, y);
    await borrowLine(a, b, x);
    return x > y ? { lower: y, higher: x, placer: a } : { lower: x, higher: y, placer: b };
  }

  /** Until `count` backends of this database wait on an advisory lock. Throws when never seen. */
  async function waitForWaiters(count: number): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const [row] = await sql<Array<{ n: number }>>(
        `select count(*)::int as "n" from pg_locks l join pg_stat_activity a on a."pid" = l."pid"
          where not l."granted" and l."locktype" = 'advisory' and a."datname" = current_database()`,
      );
      if (row!.n >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`fewer than ${count} placements were seen waiting on a quote's lock`);
  }
});
