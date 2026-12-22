import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { holdCommand, waitUntilBlocked, type HeldCommand } from '../../helpers/hold-command.js';
import { acceptedQuoteRequest, convertQuoteRequestToCart, whenOrderCreatedSettled } from '../../helpers/quote-conversion.js';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../../../packages/modules/quote_requests/src/manifest.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const QR = '/api/v1/admin/quote-requests';
const CQ = '/api/v1/quote-requests';

/** The share's step 3: both quote rows `for update`, in id order. */
const SHARE_WAITS_ON_ROWS = /from "quote_requests"[\s\S]*order by "id" for update/i;
/** `orders`' lock on a quote: the share's step 2, or placement's. */
const WAITS_ON_ADVISORY = /pg_advisory_xact_lock/i;
/** A transition's row lock (`lockUnchangedRow`). */
const WAITS_ON_TRANSITION_LOCK = /select "version", "status" from "quote_requests"/i;

interface Gate {
  readonly reached: Promise<void>;
  open(): void;
}

/**
 * `specs/219-quote-base-document/` T031 (FR-053, FR-056, SC-007; research R-06 table) — the share that
 * closes a base quote A against every other transition of A, each overlap **forced** in both orders.
 *
 * The first operation is held inside its own transaction once its locks are taken: a bus Command by
 * `holdCommand` (after its `run`, before its commit), the expiry sweep and the completion reactor — not
 * Commands — at the history entry each writes inside its transaction. The second is started, the test
 * waits until `pg_locks` shows it waiting on the lock the case names (the case fails when it never
 * does), then the first commits. The expiry sweep skips a locked row, so it is run to its end while the
 * share is held. Each case asserts its end state and that no deadlock was reported.
 */
describe('the share that closes a base quote, raced against every other transition of it', () => {
  let h: BackendServerHandle;
  const helds: HeldCommand[] = [];
  const gates: Gate[] = [];
  let restoreAppend: (() => void) | null = null;

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const statusOf = async (id: string) =>
    (await sql<Array<{ status: string; shared_with_customer: boolean }>>(`select "status", "shared_with_customer" from "quote_requests" where "id" = ?`, [id]))[0]!;
  const supersededEntries = (id: string) =>
    sql<Array<{ payload: { supersededByRfqId: string } }>>(
      `select "payload" from "quote_request_events" where "quote_request_id" = ? and "event_type" = 'superseded'`,
      [id],
    );
  const codeOf = (res: { body: string }) => (JSON.parse(res.body) as { error?: { code: string } }).error?.code;
  const noDeadlock = (...replies: Array<{ body: string }>) => {
    for (const reply of replies) expect(reply.body).not.toMatch(/deadlock/i);
  };
  const held = (action: string) => {
    const hold = holdCommand(h, action, { after: true });
    helds.push(hold);
    return hold;
  };
  /**
   * Holds the next history entry of `eventType` inside the transaction writing it: everything that
   * transaction locked stays locked until the gate opens.
   */
  function gateAppend(eventType: string): Gate {
    const service = (h.container.resolve('quoteRequests') as { handle(): { adminService: { deps: { eventService: { append: (...args: unknown[]) => Promise<unknown> } } } } })
      .handle().adminService.deps.eventService;
    const original = service.append;
    let reached!: () => void;
    let open!: () => void;
    const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
    const opened = new Promise<void>((resolve) => (open = resolve));
    let taken = false;
    service.append = async function append(this: unknown, ...args: unknown[]) {
      const input = args[0] as { eventType?: string };
      if (!taken && input.eventType === eventType) {
        taken = true;
        reached();
        await opened;
      }
      return original.apply(this, args);
    };
    restoreAppend = () => {
      service.append = original;
    };
    const gate = { reached: reachedPromise, open };
    gates.push(gate);
    return gate;
  }

  async function createA(): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 4, agreedUnitPrice: 12.5 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  async function derive(base: string, extra: Record<string, unknown> = {}): Promise<string> {
    const [line] = await sql<Array<{ id: string }>>(`select "id" from "quote_request_items" where "quote_request_id" = ? order by "position"`, [base]);
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        baseQuoteRequestId: base,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 11, baseLineId: line!.id }],
        ...extra,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  const share = (id: string, confirmedBaseQuoteStatus?: string) =>
    h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: ADMIN, payload: confirmedBaseQuoteStatus ? { confirmedBaseQuoteStatus } : {} });
  const revisionOf = async (id: string) =>
    ((await h.app.inject({ method: 'GET', url: `${CQ}/${id}`, cookies: CUSTOMER })).json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber;
  /**
   * The customer's answer. The revision is read **before** any hold: the customer's detail read records
   * the revision as seen, a write on A's row that would itself wait on a held share.
   */
  const answerer = async (id: string, decision: 'accept' | 'reject') => {
    const expectedRevisionNumber = await revisionOf(id);
    return () => h.app.inject({ method: 'POST', url: `${CQ}/${id}/${decision}-revision`, cookies: CUSTOMER, payload: { expectedRevisionNumber } });
  };
  const versionOf = async (id: string) =>
    (await sql<Array<{ version: number }>>(`select "version" from "quote_requests" where "id" = ?`, [id]))[0]!.version;
  const modify = async (id: string) =>
    h.app.inject({
      method: 'PATCH',
      url: `${QR}/${id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${await versionOf(id)}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 12 }] },
    });
  const cancel = (id: string) => h.app.inject({ method: 'POST', url: `${QR}/${id}/cancel`, cookies: ADMIN, payload: {} });
  const place = () =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER,
      payload: { deliveryAddressId: SEED_ADDRESS_DELIVERY_ID, billingAddressId: SEED_ADDRESS_BILLING_ID, deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID },
    });
  const handle = () =>
    (h.container.resolve('quoteRequests') as {
      handle(): {
        expiryWorker: { sweep(): Promise<{ expiredCount: number }> };
        orderCompletionReactor: { onOrderCreated(payload: unknown): Promise<void> };
      };
    }).handle();

  /** A, shared, awaiting its customer's answer; B derived from it, set to close it. */
  async function awaitingPair(): Promise<{ a: string; b: string }> {
    const a = await createA();
    expect((await share(a)).statusCode).toBe(200);
    return { a, b: await derive(a) };
  }
  /** A accepted and converted into the customer's basket; B derived from it, set to close it. */
  async function acceptedPair(): Promise<{ a: string; b: string }> {
    const accepted = await acceptedQuoteRequest(h, { quantity: 2, agreedUnitPrice: 10 });
    await convertQuoteRequestToCart(h, accepted.id);
    return { a: accepted.id, b: await derive(accepted.id) };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(`update "stock_levels" set "on_hand" = 100000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    await h.settings.adminService.setValueForAllChannels(QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS, 14, null, { actorAdminUserId: null });
    await new Promise((resolve) => setTimeout(resolve, 60));
  }, 120_000);
  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  });
  afterEach(() => {
    for (const gate of gates.splice(0)) gate.open();
    for (const hold of helds.splice(0)) hold.restore();
    restoreAppend?.();
    restoreAppend = null;
  });
  afterAll(async () => teardownBackendServer(h));

  describe('customer accept', () => {
    it('share first: the accept waits on A’s row, then is refused', async () => {
      const { a, b } = await awaitingPair();
      const acceptLater = await answerer(a, 'accept');
      const hold = held('quote_request.share');
      const sharing = share(b, 'Created from admin');
      await hold.atEnd;
      const accepting = acceptLater();
      await waitUntilBlocked(h.em().fork(), WAITS_ON_TRANSITION_LOCK);
      hold.commit();
      const [shared, accepted] = await Promise.all([sharing, accepting]);
      noDeadlock(shared, accepted);
      expect(shared.statusCode, shared.body).toBe(200);
      expect(accepted.statusCode, accepted.body).toBe(409);
      expect(codeOf(accepted)).toBe('RFQ_SUPERSEDED');
      expect((await statusOf(a)).status).toBe('Superseded');
    });

    it('accept first: the share waits on A’s row, then is refused RFQ_BASE_QUOTE_ACCEPTED and changes nothing', async () => {
      const { a, b } = await awaitingPair();
      const acceptNow = await answerer(a, 'accept');
      const hold = held('quote_request.respond_to_revision');
      const accepting = acceptNow();
      await hold.atEnd;
      const sharing = share(b, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      hold.commit();
      const [accepted, shared] = await Promise.all([accepting, sharing]);
      noDeadlock(shared, accepted);
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(shared.statusCode, shared.body).toBe(409);
      expect(codeOf(shared)).toBe('RFQ_BASE_QUOTE_ACCEPTED');
      expect((await statusOf(a)).status).toBe('Approved');
      expect((await statusOf(b)).shared_with_customer).toBe(false);
    });
  });

  describe('customer reject', () => {
    it('share first: the reject waits, then is refused', async () => {
      const { a, b } = await awaitingPair();
      const rejectLater = await answerer(a, 'reject');
      const hold = held('quote_request.share');
      const sharing = share(b, 'Created from admin');
      await hold.atEnd;
      const rejecting = rejectLater();
      await waitUntilBlocked(h.em().fork(), WAITS_ON_TRANSITION_LOCK);
      hold.commit();
      const [shared, rejected] = await Promise.all([sharing, rejecting]);
      noDeadlock(shared, rejected);
      expect(shared.statusCode, shared.body).toBe(200);
      expect(codeOf(rejected)).toBe('RFQ_SUPERSEDED');
      expect((await statusOf(a)).status).toBe('Superseded');
    });

    it('reject first: the share waits, then keeps the link only', async () => {
      const { a, b } = await awaitingPair();
      const rejectNow = await answerer(a, 'reject');
      const hold = held('quote_request.respond_to_revision');
      const rejecting = rejectNow();
      await hold.atEnd;
      const sharing = share(b, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      hold.commit();
      const [rejected, shared] = await Promise.all([rejecting, sharing]);
      noDeadlock(shared, rejected);
      expect(rejected.statusCode, rejected.body).toBe(200);
      expect(shared.statusCode, shared.body).toBe(200);
      expect((await statusOf(a)).status).toBe('Canceled');
      expect(await supersededEntries(a)).toEqual([]);
    });
  });

  describe.each([
    ['modify', (id: string) => modify(id), 'quote_request.modify', 'Created from admin'],
    ['cancel', (id: string) => cancel(id), 'quote_request.cancel', 'Canceled'],
  ] as const)('operator %s', (_name, act, action, afterAct) => {
    it('share first: it waits, then is refused RFQ_SUPERSEDED', async () => {
      const { a, b } = await awaitingPair();
      const hold = held('quote_request.share');
      const sharing = share(b, 'Created from admin');
      await hold.atEnd;
      const acting = act(a);
      await waitUntilBlocked(h.em().fork(), WAITS_ON_TRANSITION_LOCK);
      hold.commit();
      const [shared, acted] = await Promise.all([sharing, acting]);
      noDeadlock(shared, acted);
      expect(shared.statusCode, shared.body).toBe(200);
      expect(codeOf(acted)).toBe('RFQ_SUPERSEDED');
      expect((await statusOf(a)).status).toBe('Superseded');
    });

    it(`${_name} first: the share waits and sees it`, async () => {
      const { a, b } = await awaitingPair();
      const hold = held(action);
      const acting = act(a);
      await hold.atEnd;
      const sharing = share(b, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      hold.commit();
      const [acted, shared] = await Promise.all([acting, sharing]);
      noDeadlock(shared, acted);
      expect(acted.statusCode, acted.body).toBe(200);
      expect(shared.statusCode, shared.body).toBe(200);
      // A modified is still open, so the share closes it; a cancelled A keeps its status.
      expect((await statusOf(a)).status).toBe(afterAct === 'Canceled' ? 'Canceled' : 'Superseded');
    });
  });

  describe('the expiry sweep', () => {
    const overdue = async (id: string) => {
      const longAgo = new Date(Date.now() - 400 * 86_400_000);
      await sql(`update "quote_requests" set "updated_at" = ?, "expires_at" = ? where "id" = ?`, [longAgo, longAgo, id]);
      await sql(`update "quote_request_events" set "created_at" = ? where "quote_request_id" = ?`, [longAgo, id]);
    };

    it('share first: the sweep, run to its end meanwhile, skips A; the share closes it', async () => {
      const { a, b } = await awaitingPair();
      await overdue(a);
      const hold = held('quote_request.share');
      const sharing = share(b, 'Created from admin');
      await hold.atEnd;
      await handle().expiryWorker.sweep();
      expect((await statusOf(a)).status).toBe('Created from admin');
      hold.commit();
      const shared = await sharing;
      expect(shared.statusCode, shared.body).toBe(200);
      expect((await statusOf(a)).status).toBe('Superseded');
      await handle().expiryWorker.sweep();
      expect((await statusOf(a)).status).toBe('Superseded');
    });

    it('sweep first: the share waits on A’s row, then finds it Expired and keeps the link only', async () => {
      const { a, b } = await awaitingPair();
      await overdue(a);
      const gate = gateAppend('expired');
      const sweeping = handle().expiryWorker.sweep();
      await gate.reached;
      const sharing = share(b, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      gate.open();
      const [, shared] = await Promise.all([sweeping, sharing]);
      noDeadlock(shared);
      expect(shared.statusCode, shared.body).toBe(200);
      expect((await statusOf(a)).status).toBe('Expired');
      expect(await supersededEntries(a)).toEqual([]);
    });
  });

  describe('order placement at A’s prices', () => {
    it('setup: this share alone supersedes A', async () => {
      const { a, b } = await acceptedPair();
      expect((await share(b, 'Approved')).statusCode).toBe(200);
      expect((await statusOf(a)).status).toBe('Superseded');
    });

    it('placement first: the share waits on the orders lock, then sees the order and keeps the link only', async () => {
      const { a, b } = await acceptedPair();
      const hold = held('order.place');
      const placing = place();
      await hold.atEnd;
      const sharing = share(b, 'Approved');
      await waitUntilBlocked(h.em().fork(), WAITS_ON_ADVISORY);
      const [placed, shared] = await whenOrderCreatedSettled(h, async () => {
        hold.commit();
        return Promise.all([placing, sharing]);
      });
      noDeadlock(placed, shared);
      expect(placed.statusCode, placed.body).toBe(201);
      expect(shared.statusCode, shared.body).toBe(200);
      expect(await supersededEntries(a)).toEqual([]);
      expect(['Approved', 'Completed']).toContain((await statusOf(a)).status);
    });

    it('share first: placement waits on the orders lock, then reads Superseded and is refused', async () => {
      const { a, b } = await acceptedPair();
      const hold = held('quote_request.share');
      const sharing = share(b, 'Approved');
      await hold.atEnd;
      const placing = place();
      await waitUntilBlocked(h.em().fork(), WAITS_ON_ADVISORY);
      hold.commit();
      const [shared, placed] = await Promise.all([sharing, placing]);
      noDeadlock(placed, shared);
      expect(shared.statusCode, shared.body).toBe(200);
      expect(placed.statusCode, placed.body).toBe(410);
      expect((JSON.parse(placed.body) as { error: { details: { code: string } } }).error.details.code).toBe('superseded');
      expect((await statusOf(a)).status).toBe('Superseded');
    });
  });

  describe('a late completion reactor', () => {
    /** An order placed from A whose completion has not run yet: A still says Approved. */
    async function orderedButApproved(): Promise<{ a: string; b: string; orderId: string }> {
      const { a, b } = await acceptedPair();
      const placed = await whenOrderCreatedSettled(h, () => place());
      expect(placed.statusCode, placed.body).toBe(201);
      await sql(`update "quote_requests" set "status" = 'Approved', "completed_at" = null, "converted_order_id" = null where "id" = ?`, [a]);
      await sql(`delete from "quote_request_events" where "quote_request_id" = ? and "event_type" = 'completed'`, [a]);
      return { a, b, orderId: (JSON.parse(placed.body) as { data: { id: string } }).data.id };
    }

    it('share first: the reactor waits on A’s row, then completes it; A is never superseded', async () => {
      const { a, b, orderId } = await orderedButApproved();
      const hold = held('quote_request.share');
      const sharing = share(b, 'Approved');
      await hold.atEnd;
      const completing = handle().orderCompletionReactor.onOrderCreated({ orderId });
      await waitUntilBlocked(h.em().fork(), WAITS_ON_TRANSITION_LOCK);
      hold.commit();
      const [shared] = await Promise.all([sharing, completing]);
      noDeadlock(shared);
      expect(shared.statusCode, shared.body).toBe(200);
      expect((await statusOf(a)).status).toBe('Completed');
      expect(await supersededEntries(a)).toEqual([]);
    });

    it('reactor first: the share waits on A’s row, then finds it Completed and keeps the link only', async () => {
      const { a, b, orderId } = await orderedButApproved();
      const gate = gateAppend('completed');
      const completing = handle().orderCompletionReactor.onOrderCreated({ orderId });
      await gate.reached;
      const sharing = share(b, 'Approved');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      gate.open();
      const [, shared] = await Promise.all([completing, sharing]);
      noDeadlock(shared);
      expect(shared.statusCode, shared.body).toBe(200);
      expect((await statusOf(a)).status).toBe('Completed');
      expect(await supersededEntries(a)).toEqual([]);
    });
  });

  describe('another draft’s share of the same A', () => {
    it.each(['B', 'C'] as const)('%s first: the other waits on the orders lock, then finds A closed and keeps the link only', async (first) => {
      const { a, b } = await awaitingPair();
      const c = await derive(a);
      const [one, two] = first === 'B' ? [b, c] : [c, b];
      const hold = held('quote_request.share');
      const sharingOne = share(one, 'Created from admin');
      await hold.atEnd;
      const sharingTwo = share(two, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), WAITS_ON_ADVISORY);
      hold.commit();
      const [sharedOne, sharedTwo] = await Promise.all([sharingOne, sharingTwo]);
      noDeadlock(sharedOne, sharedTwo);
      expect(sharedOne.statusCode, sharedOne.body).toBe(200);
      expect(sharedTwo.statusCode, sharedTwo.body).toBe(200);
      expect((await supersededEntries(a)).map((entry) => entry.payload.supersededByRfqId)).toEqual([one]);
    });
  });

  describe('a chain, B→A and A→Z shared together', () => {
    /** Z open; A an unshared draft derived from Z; B derived from A. Both choices close. */
    async function chain(): Promise<{ z: string; a: string; b: string }> {
      const z = await createA();
      const a = await derive(z);
      const b = await derive(a);
      return { z, a, b };
    }

    it('A’s share first: B’s waits on A’s row, then closes the now shared A', async () => {
      const { z, a, b } = await chain();
      const hold = held('quote_request.share');
      const sharingA = share(a, 'Created from admin');
      await hold.atEnd;
      const sharingB = share(b, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      hold.commit();
      const [sharedA, sharedB] = await Promise.all([sharingA, sharingB]);
      noDeadlock(sharedA, sharedB);
      expect(sharedA.statusCode, sharedA.body).toBe(200);
      expect(sharedB.statusCode, sharedB.body).toBe(200);
      expect((await statusOf(z)).status).toBe('Superseded');
      expect(await statusOf(a)).toEqual({ status: 'Superseded', shared_with_customer: true });
    });

    it('B’s share first: A’s waits on A’s row, then finds A Superseded and is refused; Z stays open', async () => {
      const { z, a, b } = await chain();
      const hold = held('quote_request.share');
      const sharingB = share(b, 'Created from admin');
      await hold.atEnd;
      const sharingA = share(a, 'Created from admin');
      await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
      hold.commit();
      const [sharedB, sharedA] = await Promise.all([sharingB, sharingA]);
      noDeadlock(sharedA, sharedB);
      expect(sharedB.statusCode, sharedB.body).toBe(200);
      expect(sharedA.statusCode, sharedA.body).toBe(409);
      expect(codeOf(sharedA)).toBe('RFQ_SUPERSEDED');
      expect((await statusOf(a)).status).toBe('Superseded');
      expect((await statusOf(z)).status).toBe('Created from admin');
    });
  });

  it('choice flip: a share that read keep open waits on B’s row while it becomes close, and is refused VERSION_CONFLICT', async () => {
    const a = await createA();
    const b = await derive(a, { baseQuoteOnShare: 'keep_open' });
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let ready!: () => void;
    const isReady = new Promise<void>((resolve) => (ready = resolve));
    const holding = h.orm.em.fork().transactional(async (tx) => {
      await tx.execute(`update "quote_requests" set "base_quote_on_share" = 'close' where "id" = ?`, [b]);
      ready();
      await released;
    });
    await isReady;
    const before = await statusOf(a);
    const sharing = share(b);
    await waitUntilBlocked(h.em().fork(), SHARE_WAITS_ON_ROWS);
    release();
    await holding;
    const refused = await sharing;
    noDeadlock(refused);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(codeOf(refused)).toBe('VERSION_CONFLICT');
    expect((await statusOf(b)).shared_with_customer).toBe(false);
    expect(await statusOf(a)).toEqual(before);
    const again = await share(b);
    expect(again.statusCode, again.body).toBe(200);
    expect((await statusOf(a)).status).toBe('Superseded');
  });
});
