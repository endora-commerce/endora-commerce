import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { returnCaseOrderLockKey } from '@endora-commerce/contracts';
import type {
  ClosedCaseRefund,
  PaymentRefundInput,
  PaymentRefundPort,
  PaymentRefundResult,
  PaymentStatementReasonErasurePort,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Order, Payment } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import type { ReturnsMaintenanceJobDeps } from '../../../../packages/modules/returns/src/backend/workers/returns-maintenance-worker.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, shopToday } from './helpers.js';

const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);
const ADAPTER = 'closed_case_refund_gateway';
const TODAY = shopToday();
const REASON = 'Checked in the provider panel, no such refund';

/**
 * Issue #3419 — a case an older version left with a refund it called failed,
 * though nothing confirmed it, and then settled another way. The refund counts
 * against the payment until an operator states, once, what became of it.
 */
describe('returns — the unconfirmed refund of a case that has ended (#3419)', () => {
  let h: BackendServerHandle;
  let port: PaymentRefundPort;
  let answer: (input: PaymentRefundInput) => Promise<PaymentRefundResult>;

  beforeAll(async () => {
    h = await setupBackendServer();
    registryCache.__setEnabledForTesting(ALL_IDS);
    await resetReturnGraph(h.em());
    port = h.container.resolve<PaymentRefundPort>('paymentRefundPort');
    gatewayRefundRegistryOf(h.container).register({ adapterKey: ADAPTER, refund: (input) => answer(input) }, 'payments');
  });
  beforeEach(() => {
    answer = async () => ({ state: 'issued', externalReference: 're_other' });
  });
  afterAll(async () => {
    registryCache.__setEnabledForTesting(ALL_IDS);
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  const system = <T>(run: () => Promise<T>) => withSystemScope('test: a closed case', run);
  const sql = (statement: string, params: unknown[]) => h.em().getConnection().execute<Array<Record<string, unknown>>>(statement, params);
  const admin = (method: 'GET' | 'POST', path: string, payload?: object) =>
    h.app.inject({ method, url: `/api/v1/admin/returns/${path}`, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const read = async (id: string) => ((await admin('GET', `${id}/refund-statement`)).json() as { data: ClosedCaseRefund | null }).data;
  const state = (id: string, body: object) => admin('POST', `${id}/refund-statement`, body);
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: Record<string, unknown> } }).error;
  const refund = (orderId: string, amount: number) =>
    system(() => port.refund({ orderId, amount, currency: 'PLN', idempotencyKey: randomUUID() }));

  /** An order paid 150.00, with a case whose refund of 100.00 nothing confirms, settled as a credit since. */
  async function closedCase(opts: { result?: object; reported?: string; open?: boolean; pending?: boolean; rejected?: boolean } = {}) {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const paymentId = await system(async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: ADAPTER, name: 'Gateway', kind: 'gateway', adapter: ADAPTER };
      const payment = em.create(Payment, { orderId, paymentMethodId: order.paymentMethodId, status: 'paid', amount: '150.00', currency: 'PLN' });
      await em.flush();
      return payment.id;
    });
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    const { id } = (created.json() as { data: { id: string } }).data;
    await sql(
      `insert into payment_refund_records (id, payment_id, order_id, idempotency_key, amount, currency, state, result, reported_elsewhere, created_at, updated_at)
       values (?, ?, ?, ?, '100.00', 'PLN', ?, ?::jsonb, null, now(), now())`,
      [randomUUID(), paymentId, orderId, id, opts.pending ? 'pending' : 'failed', opts.pending ? null : JSON.stringify(opts.result ?? { state: 'failed' })],
    );
    if (opts.reported) await sql('update payments set refunded_amount = ? where id = ?', [opts.reported, paymentId]);
    if (opts.rejected) await sql(`update return_cases set status_code = 'rejected' where id = ?`, [id]);
    else if (!opts.open) await sql(`update return_cases set status_code = 'resolved', resolution_type = 'credit' where id = ?`, [id]);
    return { id, orderId, paymentId };
  }

  it('counts the refund until it is stated as not made, and names the case in the refusal', async () => {
    const { id, orderId } = await closedCase();
    await expect(refund(orderId, 100)).rejects.toMatchObject({
      statusCode: 422,
      code: 'PAYMENT_REFUND_EXCEEDS_REMAINING',
      details: { maximum: '50.00', unconfirmedKeys: [id] },
    });
    // Would not fit without it either: nobody is sent to that case.
    await refund(orderId, 200).then(
      () => expect.unreachable(),
      (err: { details: object }) => expect(err.details).not.toHaveProperty('unconfirmedKeys'),
    );
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', amount: 100, reported: 0, statement: null });

    const stated = await state(id, { outcome: 'not_made', reason: REASON });
    expect(stated.statusCode, stated.body).toBe(200);
    expect(await read(id)).toMatchObject({
      outcome: 'not_made',
      statement: { by: expect.any(String), at: expect.any(String), reason: REASON, reference: null },
    });
    expect((await refund(orderId, 100)).state).toBe('issued');

    const audit = await sql(
      `select actor_admin_user_id as actor, state_after as after from audit_log_entries
        where action = 'payment.refund_stated_not_made' and state_after->>'idempotencyKey' = ?`,
      [id],
    );
    expect(audit).toEqual([{ actor: expect.any(String), after: { refundRecordId: expect.any(String), idempotencyKey: id, state: 'failed' } }]);
  });

  it('keeps counting a refund stated as made, changes nothing on the case, and never shows it to the buyer', async () => {
    const { id, orderId } = await closedCase();
    const before = await sql('select * from return_cases where id = ?', [id]);
    const stated = await state(id, { outcome: 'made', reference: ' re_panel ', date: TODAY, reason: REASON });
    expect(stated.statusCode, stated.body).toBe(200);
    expect(await read(id)).toMatchObject({ outcome: 'made', amount: 100, statement: { reference: 're_panel', date: TODAY, reason: REASON } });
    expect(await sql('select * from return_cases where id = ?', [id])).toEqual(before);
    expect(await sql('select id from refunds where return_case_id = ?', [id])).toEqual([]);
    await expect(refund(orderId, 100)).rejects.toMatchObject({ details: { requested: '100.00', maximum: '50.00', currency: 'PLN' } });

    const buyer = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: CUSTOMER_COOKIE });
    expect(buyer.statusCode).toBe(200);
    expect(buyer.body).not.toContain(REASON);
    expect(buyer.body).not.toContain('re_panel');
    expect((await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/refund-statement`, cookies: CUSTOMER_COOKIE })).statusCode).toBeGreaterThanOrEqual(401);
  });

  it('takes one statement, on a double click too, and says who made it', async () => {
    const { id } = await closedCase();
    const answers = await Promise.all([
      state(id, { outcome: 'not_made', reason: REASON }),
      state(id, { outcome: 'not_made', reason: REASON }),
      state(id, { outcome: 'made', reference: 're_1', date: TODAY, reason: REASON }),
    ]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409, 409]);
    for (const refused of answers.filter((a) => a.statusCode === 409)) {
      expect(errorOf(refused)).toMatchObject({
        code: 'RETURN_REFUND_STATEMENT_REFUSED',
        details: { code: 'already_stated', statedBy: expect.stringMatching(/\w/), statedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) },
      });
    }
    const audit = await sql(`select id from audit_log_entries where action like 'payment.refund_stated%' and state_after->>'idempotencyKey' = ?`, [id]);
    expect(audit).toHaveLength(1);
  });

  it.each([
    ['made', { outcome: 'made', reference: 're_1', date: TODAY, reason: REASON }, 50],
    ['not made', { outcome: 'not_made', reason: REASON }, 150],
  ])('never lets more than the payment out beside a statement that it was %s', async (_name, body, room) => {
    const { id, orderId } = await closedCase();
    const [stated, ...refunds] = await Promise.allSettled([state(id, body), refund(orderId, 100), refund(orderId, 100)]);
    expect(stated).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    const paid = refunds.filter((r) => r.status === 'fulfilled').length * 100;
    expect(paid).toBeLessThanOrEqual(room);
  });

  it('waits for a settlement of the order that is under way', async () => {
    const { id, orderId } = await closedCase();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked = (): void => undefined;
    const taken = new Promise<void>((resolve) => (locked = resolve));
    const connection = h.em().getConnection();
    const settling = connection.transactional(async (tx) => {
      await connection.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(orderId)], 'all', tx);
      locked();
      await held;
    });
    await taken;
    let done = false;
    const stating = state(id, { outcome: 'not_made', reason: REASON }).then((res) => {
      done = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(done).toBe(false);
    release();
    await settling;
    expect((await stating).statusCode).toBe(200);
  });

  it('asks for a second confirmation when the provider reported a refund nothing explains', async () => {
    const { id } = await closedCase({ reported: '40.00' });
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', reported: 40 });
    const refused = await state(id, { outcome: 'not_made', reason: REASON });
    expect(errorOf(refused)).toMatchObject({ details: { code: 'partly_reported', amount: '100.00', reported: '40.00', currency: 'PLN' } });
    expect((await state(id, { outcome: 'not_made', reason: REASON, reportedSeen: 40 })).statusCode).toBe(200);
  });

  it('refuses a confirmation of another amount than the provider reports now', async () => {
    const { id, paymentId } = await closedCase({ reported: '60.00' });
    await sql(`update payments set refunded_amount = '140.00' where id = ?`, [paymentId]);
    const refused = await state(id, { outcome: 'not_made', reason: REASON, reportedSeen: 60 });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).details).toMatchObject({ code: 'partly_reported', reported: '140.00' });
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', reported: 140, statement: null });
    expect((await state(id, { outcome: 'not_made', reason: REASON, reportedSeen: 140 })).statusCode).toBe(200);
  });

  it.each([
    ['nothing', undefined, undefined],
    ['another amount', '60.00', 60],
  ])('refuses it also when the report comes between the read of %s and the write', async (_name, reported, reportedSeen) => {
    const { id, paymentId } = await closedCase(reported ? { reported } : {});
    const connection = h.em().getConnection();
    let stating: ReturnType<typeof state> | undefined;
    // The provider's notification holds the payment while the statement, having read it, waits for it.
    await connection.transactional(async (tx) => {
      await connection.execute(`update payments set refunded_amount = '140.00' where id = ?`, [paymentId], 'all', tx);
      stating = state(id, { outcome: 'not_made', reason: REASON, ...(reportedSeen ? { reportedSeen } : {}) });
      void stating.then(() => undefined);
      const waiting = `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike '%payments%for update%'`;
      await expect.poll(async () => (await sql(waiting, [])).length, { timeout: 10_000 }).toBeGreaterThan(0);
    });
    const refused = await stating!;
    expect(refused.statusCode, refused.body).toBe(409);
    expect(errorOf(refused).details).toMatchObject({ code: 'partly_reported', reported: '140.00' });
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', statement: null });
  });

  it.each([
    ['a case rejected without a resolution', { rejected: true }],
    ['a refund the gateway never answered', { pending: true }],
  ])('takes the statement on %s', async (_name, opts) => {
    const { id, orderId } = await closedCase(opts);
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', amount: 100 });
    await expect(refund(orderId, 100)).rejects.toMatchObject({ details: { unconfirmedKeys: [id] } });
    expect((await state(id, { outcome: 'not_made', reason: REASON })).statusCode).toBe(200);
    expect((await refund(orderId, 100)).state).toBe('issued');
  });

  it('names an open return too, whose refund is stated in its settlement', async () => {
    const { id, orderId } = await closedCase({ open: true });
    await expect(refund(orderId, 100)).rejects.toMatchObject({ code: 'PAYMENT_REFUND_EXCEEDS_REMAINING', details: { unconfirmedKeys: [id] } });
    expect(await read(id)).toBeNull();
    const prefill = (await admin('GET', `${id}/settlement`)).json() as { data: { refundUnconfirmed?: object } };
    expect(prefill.data.refundUnconfirmed).toMatchObject({ amount: 100, notMade: 'allowed' });
  });

  it('names what the provider reported on another payment of the order', async () => {
    const { id, orderId } = await closedCase();
    await system(async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      em.create(Payment, { orderId, paymentMethodId: order.paymentMethodId, status: 'partially_refunded', amount: '90.00', refundedAmount: '30.00', currency: 'PLN', attemptNo: 2 });
      await em.flush();
    });
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', reported: 0, reportedOnOtherPayments: [{ amount: 30, currency: 'PLN' }] });
    // Another return's unconfirmed refund of the same amount on that payment explains it.
    await sql(
      `insert into payment_refund_records (id, payment_id, order_id, idempotency_key, amount, currency, state, result, reported_elsewhere, created_at, updated_at)
       select gen_random_uuid(), id, order_id, ?, '30.00', 'PLN', 'pending', null, '0.00', now(), now() from payments where order_id = ? and attempt_no = 2`,
      [randomUUID(), orderId],
    );
    expect(await read(id)).not.toHaveProperty('reportedOnOtherPayments');
  });

  it('refuses a date before the refund was asked for or in the future, and a statement without its parts', async () => {
    const { id } = await closedCase();
    const made = { outcome: 'made', reference: 're_1', reason: REASON };
    expect(errorOf(await state(id, { ...made, date: '2020-01-01' })).details).toMatchObject({ code: 'before_request' });
    expect(errorOf(await state(id, { ...made, date: '2999-01-01' })).details).toMatchObject({ code: 'future_date' });
    for (const body of [{ ...made, date: TODAY, reference: ' ' }, { outcome: 'not_made' }, { outcome: 'not_made', reason: ' ' }]) {
      expect((await state(id, body)).statusCode).toBe(400);
    }
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed' });
  });

  it('shows and takes nothing about a definite refusal, and leaves an open case to its settlement', async () => {
    const refused = await closedCase({ result: { state: 'failed', nothingMoved: true } });
    expect(await read(refused.id)).toBeNull();
    expect(errorOf(await state(refused.id, { outcome: 'not_made', reason: REASON })).details).toMatchObject({ code: 'none_unconfirmed' });
    expect((await refund(refused.orderId, 150)).state).toBe('issued');

    const open = await closedCase({ open: true });
    expect(await read(open.id)).toBeNull();
    expect(errorOf(await state(open.id, { outcome: 'not_made', reason: REASON })).details).toMatchObject({ code: 'case_open' });
  });

  it('is silent and refuses the statement while payments is off', async () => {
    const { id } = await closedCase();
    for (const axis of ['deactivated', 'platform-unavailable'] as const) {
      await withModuleOff('payments', axis, async () => {
        expect(await read(id)).toBeNull();
        const res = await state(id, { outcome: 'not_made', reason: REASON });
        expect(res.statusCode).toBe(503);
        expect(errorOf(res).details).toEqual({ module: 'payments' });
      });
    }
    expect(await read(id)).toMatchObject({ outcome: 'unconfirmed' });
  });

  /** The case filed by an account of its own, so erasing that account reaches no other case. */
  async function ownedCase() {
    const { id, orderId } = await closedCase();
    const [account] = await sql(
      `insert into customer_accounts (id, organization_id, email, password_hash, first_name, last_name, created_at, updated_at)
       select gen_random_uuid(), o.organization_id, ?, repeat('x', 60), 'Issue', '3419', now(), now()
         from orders o where o.id = ? returning id`,
      [`${randomUUID()}@closed-case.test`, orderId],
    );
    const customerAccountId = account!['id'] as string;
    await sql('update return_cases set customer_account_id = ? where id = ?', [customerAccountId, id]);
    return { id, orderId, customerAccountId };
  }
  async function statedCase() {
    const owned = await ownedCase();
    expect((await state(owned.id, { outcome: 'made', reference: 're_kept', date: TODAY, reason: REASON })).statusCode).toBe(200);
    return owned;
  }
  const anonymise = (customerAccountId: string) =>
    sql('update customer_accounts set deleted_at = now(), anonymized_at = now() where id = ?', [customerAccountId]);
  const erase = async (customerAccountId: string) => {
    await anonymise(customerAccountId);
    return h.container.resolve<{ eraseForAccount(id: string): Promise<number> }>('returnsErasureService').eraseForAccount(customerAccountId);
  };
  const pass = () =>
    runWithoutTenantContext(async () => {
      for (const erasure of h.container.resolve<ReturnsMaintenanceJobDeps>('returnsMaintenanceDeps').erasures) await erasure.runOnce(new Date());
    });
  const recordOf = async (id: string) => JSON.stringify(await sql('select result from payment_refund_records where idempotency_key = ?', [id]));

  it('clears the reason with the customer’s data, keeps the rest of the statement, and stays stated once', async () => {
    const { id, orderId, customerAccountId } = await statedCase();
    await erase(customerAccountId);
    expect(await recordOf(id)).not.toContain(REASON);
    expect(await read(id)).toMatchObject({
      outcome: 'made',
      statement: { by: expect.stringMatching(/\w/), at: expect.any(String), reason: null, reference: 're_kept', date: TODAY },
    });
    expect(errorOf(await state(id, { outcome: 'not_made', reason: REASON })).details).toMatchObject({ code: 'already_stated' });
    await expect(refund(orderId, 100)).rejects.toMatchObject({ details: { maximum: '50.00' } });
    const entries = await sql(
      `select state_before as before, state_after as after from audit_log_entries
        where action = 'payment.erase_refund_statement_reason' and state_after->>'idempotencyKey' = ?`,
      [id],
    );
    expect(entries).toEqual([{ before: null, after: { refundRecordId: expect.any(String), idempotencyKey: id, state: 'issued' } }]);
    await pass();
    expect(await sql(`select id from audit_log_entries where action = 'payment.erase_refund_statement_reason' and state_after->>'idempotencyKey' = ?`, [id])).toHaveLength(1);
  });

  it('clears it at the next pass when payments was off, or when it was stated after the erasure', async () => {
    const { id, customerAccountId } = await statedCase();
    await withModuleOff('payments', 'deactivated', async () => {
      expect(await erase(customerAccountId)).toBe(1);
    });
    expect(await recordOf(id)).toContain(REASON);
    const later = await ownedCase();
    await anonymise(later.customerAccountId);
    await sql('update return_cases set personal_data_erased_at = now() where id = ?', [later.id]);
    expect((await state(later.id, { outcome: 'not_made', reason: REASON })).statusCode).toBe(200);
    const kept = await closedCase();
    expect((await state(kept.id, { outcome: 'not_made', reason: REASON })).statusCode).toBe(200);

    // Issue #3915: also while the module that keeps the reason is off.
    await withModuleOff('payments', 'deactivated', pass);
    expect(await recordOf(id)).not.toContain(REASON);
    expect(await recordOf(later.id)).not.toContain(REASON);
    expect(await recordOf(kept.id)).toContain(REASON);
  });

  it('clears the reason of an erased case whose account has no record, also on a colleague’s order; an unerased case of such an account stays', async () => {
    const [erased, unerased] = [await statedCase(), await statedCase()];
    const unknown = [randomUUID(), randomUUID()];
    await sql('update return_cases set customer_account_id = ?, personal_data_erased_at = now() where id = ?', [unknown[0], erased.id]);
    await sql('update return_cases set customer_account_id = ? where id = ?', [unknown[1], unerased.id]);
    await pass();
    expect(await recordOf(erased.id)).not.toContain(REASON);
    expect(await recordOf(unerased.id)).toContain(REASON);
    expect(await sql('select personal_data_erased_at as at from return_cases where id = ?', [unerased.id])).toEqual([{ at: null }]);
  });

  it('asks about the erased cases only, clears one without an order too, and offers a cleared one no more', async () => {
    const [erased, kept] = [await statedCase(), await statedCase()];
    await anonymise(erased.customerAccountId);
    await sql(`update return_cases set order_id = null, kind = 'complaint', purchase_date = current_date, personal_data_erased_at = now() where id = ?`, [erased.id]);
    const returns = h.container.resolve<ReturnErasureService>('returnsErasureService');
    const payments = h.container.resolve<PaymentStatementReasonErasurePort>('paymentStatementReasonErasurePort');
    const offered = () => withSystemScope('closed case test: what the pass offers', async () => {
      const asked: string[] = [];
      const accounts: string[] = [];
      for (let after: string | null = null; ; ) {
        const page = await returns.accountsWithStatedReasons({ after, limit: 2 }, {
          withReasons: async (keys) => {
            asked.push(...keys);
            return payments.withReasons(keys);
          },
        });
        accounts.push(...page.accounts);
        if (page.next === null) return { asked, accounts };
        after = page.next;
      }
    });
    const before = await offered();
    expect(before.accounts).toContain(erased.customerAccountId);
    expect(before.asked).toContain(erased.id);
    expect(before.asked).not.toContain(kept.id);

    await pass();
    expect(await recordOf(erased.id)).not.toContain(REASON);
    expect(await recordOf(kept.id)).toContain(REASON);
    expect((await offered()).accounts).not.toContain(erased.customerAccountId);
  });
});
