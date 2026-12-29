import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  ClosedCaseRefund,
  CreditTopupPort,
  PaymentRefundInput,
  PaymentRefundPort,
  PaymentRefundResult,
  ReceivePaymentPort,
  SettlementPrefill,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CreditLimit, CreditLimitReservation, Order, Payment } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import type { CreditLimitService } from '../../../../packages/modules/credit_limits/src/backend/services/credit-limit-service.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, settleAsPreviewed } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);
const ADAPTER = 'take_back_gateway';
const TODAY = new Date().toISOString().slice(0, 10);
const REASON = 'Checked in the provider panel, no such refund';
const NOT_MADE = { outcome: 'not_made', reason: REASON };

/**
 * Issue #3342 — a started settlement whose refund nothing confirms is taken back
 * with the statement that no refund was made, and the case stays open. What the
 * provider reports afterwards goes before the statement.
 */
describe('returns — a started settlement taken back (#3342)', () => {
  let h: BackendServerHandle;
  const calls: PaymentRefundInput[] = [];
  let answer: () => Promise<PaymentRefundResult>;

  beforeAll(async () => {
    h = await setupBackendServer();
    registryCache.__setEnabledForTesting(ALL_IDS);
    await resetReturnGraph(h.em());
    gatewayRefundRegistryOf(h.container).register(
      {
        adapterKey: ADAPTER,
        refund: async (input) => {
          calls.push(input);
          return answer();
        },
      },
      'payments',
    );
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await resetReturnGraph(h.em());
    registryCache.__setEnabledForTesting(ALL_IDS);
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  const system = <T>(run: () => Promise<T>) => withSystemScope('test: a settlement taken back', run);
  const sql = (statement: string, params: unknown[]) => h.em().getConnection().execute<Array<Record<string, unknown>>>(statement, params);
  const admin = (method: 'GET' | 'POST', path: string, payload?: object) =>
    h.app.inject({ method, url: `/api/v1/admin/returns/${path}`, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const read = async (id: string) => ((await admin('GET', `${id}/refund-statement`)).json() as { data: ClosedCaseRefund | null }).data;
  const state = (id: string, body: object = NOT_MADE) => admin('POST', `${id}/refund-statement`, body);
  const prefillOf = async (id: string) => ((await admin('GET', `${id}/settlement`)).json() as { data: SettlementPrefill }).data;
  const refusal = (res: { json(): unknown }) => {
    const { code, details } = (res.json() as { error: { code: string; details?: { code?: string } } }).error;
    return details?.code ? `${code} ${details.code}` : code;
  };
  const caseRow = async (id: string) =>
    (await sql('select status_code as status, resolution_type as resolution, settlement_decision is not null as started from return_cases where id = ?', [id]))[0];
  const recordOf = async (id: string) =>
    (await sql('select state, amount, result from payment_refund_records where idempotency_key = ?', [id]))[0] as { state: string; amount: string; result: object | null };
  const audited = async (id: string) =>
    (
      await sql(
        `select action from audit_log_entries where (object_id = ? and action = 'return.settlement_decision_dropped')
            or state_after->>'idempotencyKey' = ? and action like 'payment.refund_stated%'
            or state_after->>'returnCaseId' = ? and action = 'credit_limit.refund_from_return_undone' order by action`,
        [id, id, id],
      )
    ).map((row) => row['action']);

  async function receivedCase(orderId: string, orderItemId: string): Promise<{ id: string; itemId: string }> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId, quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    const { id, items } = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    await admin('POST', `${id}/authorize`);
    await admin('POST', `${id}/transition`, { to: 'received' });
    return { id, itemId: items[0]!.id };
  }

  /** A case whose refund of 100.00, of a payment of 200.00, was asked for and never answered. */
  async function started() {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const paymentId = await system(async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: ADAPTER, name: 'Gateway', kind: 'gateway', adapter: ADAPTER };
      const payment = em.create(Payment, { orderId, paymentMethodId: order.paymentMethodId, status: 'paid', amount: '200.00', currency: 'PLN' });
      await em.persist(payment).flush();
      return payment.id;
    });
    const { id, itemId } = await receivedCase(orderId, itemIds[0]!);
    answer = async () => {
      throw new Error('test: the process died');
    };
    const asRefund = (more: object = {}) =>
      settleAsPreviewed(h, id, {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
        refundPaymentMethodId: PAY_BY,
        ...more,
      });
    expect((await asRefund()).statusCode).toBe(500);
    expect(await caseRow(id)).toMatchObject({ started: true });
    answer = async () => ({ state: 'issued', externalReference: 're_again' });
    calls.length = 0;
    return { id, itemId, paymentId, asRefund };
  }
  const PAY_BY = SEED_PAYMENT_METHOD_ID;
  const report = (paymentId: string, refundedAmount: number) =>
    system(() =>
      h.container.resolve<ReceivePaymentPort>('receivePaymentPort').reflectRefund({
        paymentId,
        refundedAmount,
        currency: 'PLN',
        fullyRefunded: false,
        externalRefundId: 're_late',
      }),
    );

  it('leaves the case open, sends no money, and says who stated it', async () => {
    const { id } = await started();
    expect(refusal(await admin('POST', `${id}/transition`, { to: 'cancelled' }))).toBe('RETURN_SETTLEMENT_UNFINISHED');
    const res = await state(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(await caseRow(id)).toEqual({ status: 'received', resolution: null, started: false });
    expect(await read(id)).toMatchObject({ outcome: 'not_made', open: true, statement: { by: expect.any(String), reason: REASON } });
    expect((await prefillOf(id)).decision).toBeUndefined();
    expect((await prefillOf(id)).refundUnconfirmed).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(await audited(id)).toEqual(['payment.refund_stated_not_made', 'return.settlement_decision_dropped']);
    // Nothing is started any more, so there is nothing to take back a second time.
    expect(refusal(await state(id))).toBe('RETURN_REFUND_STATEMENT_REFUSED case_open');
  });

  it.each(['rejected', 'cancelled'])('lets the case be %s afterwards', async (to) => {
    const { id } = await started();
    expect((await state(id)).statusCode).toBe(200);
    if (to === 'cancelled') {
      // The default workflow has no step from `received` to `cancelled`; a shop may add one.
      const graph = ((await admin('GET', 'statuses')).json() as { data: { transitions: Array<{ fromStatusCode: string; toStatusCode: string }> } }).data;
      const transitions = [...graph.transitions, { fromStatusCode: 'received', toStatusCode: to }].map(({ fromStatusCode, toStatusCode }) => ({
        fromStatusCode,
        toStatusCode,
      }));
      const added = await h.app.inject({ method: 'PUT', url: '/api/v1/admin/returns/transitions', cookies: ADMIN_COOKIE, payload: { transitions } });
      expect(added.statusCode, added.body).toBe(200);
    }
    const res = to === 'rejected' ? await admin('POST', `${id}/reject`, { reason: 'Not ours' }) : await admin('POST', `${id}/transition`, { to });
    expect(res.statusCode, res.body).toBe(200);
    expect(await caseRow(id)).toMatchObject({ status: to });
    expect(await read(id)).toMatchObject({ outcome: 'not_made', statement: { reason: REASON } });
  });

  it('refuses what a settlement would refuse, and any other statement on an open case', async () => {
    const partly = await started();
    await report(partly.paymentId, 40);
    expect(refusal(await state(partly.id))).toBe('RETURN_REFUND_STATEMENT_REFUSED partly_reported');
    expect(refusal(await state(partly.id, { ...NOT_MADE, reportedSeen: 40 }))).toBe('RETURN_REFUND_STATEMENT_REFUSED partly_reported');
    expect(refusal(await state(partly.id, { outcome: 'made', reference: 're_1', date: TODAY, reason: REASON }))).toBe(
      'RETURN_REFUND_STATEMENT_REFUSED case_open',
    );
    expect(await caseRow(partly.id)).toMatchObject({ started: true });
    expect(await recordOf(partly.id)).toMatchObject({ state: 'pending', result: null });

    const { id } = await started();
    await withModuleOff('invoices', 'deactivated', async () => {
      expect(refusal(await state(id))).toBe('RETURN_REFUND_STATEMENT_REFUSED invoices_off');
    });
    expect((await state(id, { outcome: 'not_made', reason: ' ' })).statusCode).toBe(400);
    expect(await caseRow(id)).toMatchObject({ started: true });
  });

  it('takes back a settlement whose refund was already known not to have been made', async () => {
    const { id } = await started();
    await sql(`update payment_refund_records set state = 'failed', result = '{"state":"failed","nothingMoved":true}' where idempotency_key = ?`, [id]);
    const res = await state(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(await caseRow(id)).toMatchObject({ started: false });
    expect(await read(id)).toMatchObject({ outcome: 'not_made', open: true, statement: { by: expect.any(String), reason: REASON } });
    expect(await audited(id)).toEqual(['payment.refund_stated_not_made', 'return.settlement_decision_dropped']);
  });

  it('is refused when the provider reports the refund between the check and the write, one stated before included', async () => {
    const port = h.container.resolve<PaymentRefundPort>('paymentRefundPort');
    for (const stated of [false, true]) {
      const { id, paymentId } = await started();
      if (stated) expect(await system(() => port.stateNotMade(id))).toBe(true);
      const before = [await recordOf(id), await audited(id)];
      const command = port.stateNotMadeCommand.bind(port);
      vi.spyOn(port, 'stateNotMadeCommand').mockImplementationOnce(async (...args) => {
        const made = await command(...args);
        await report(paymentId, 40);
        return made;
      });
      expect(refusal(await state(id))).toBe('RETURN_REFUND_STATEMENT_REFUSED partly_reported');
      expect(await caseRow(id)).toMatchObject({ started: true });
      expect([await recordOf(id), await audited(id)]).toEqual(before);
    }
  });

  it('is refused while payments is off, and changes nothing', async () => {
    const { id } = await started();
    for (const axis of ['deactivated', 'platform-unavailable'] as const) {
      await withModuleOff('payments', axis, async () => {
        const res = await state(id);
        expect(res.statusCode, res.body).toBe(503);
        expect((res.json() as { error: { details: unknown } }).error.details).toEqual({ module: 'payments' });
      });
    }
    expect(await caseRow(id)).toMatchObject({ started: true });
    expect(await recordOf(id)).toMatchObject({ state: 'pending', result: null });
    expect(await audited(id)).toEqual([]);
    expect((await state(id)).statusCode).toBe(200);
  });

  describe('of an order owed on a credit limit', () => {
    /** 70.00 of the return lowered the debt, and nothing confirms the refund of the other 30.00. */
    async function owedAndStarted() {
      const { orderId, itemIds } = await seedReturnableOrder(h.em());
      await system(async () => {
        const em = h.em().fork();
        const limit = await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID });
        if (limit) Object.assign(limit, { grantedAmount: '1000.00', currency: 'PLN' });
        else em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, grantedAmount: '1000.00', currency: 'PLN' });
        const order = await em.findOneOrFail(Order, { id: orderId });
        order.paymentMethodSnapshot = { code: 'credit', name: 'Credit limit', kind: 'credit_limit' };
        order.paymentStatus = 'deferred';
        await em.flush();
        await em.transactional((tx) =>
          h.container.resolve<CreditLimitService>('creditLimitService').reserve({ organizationId: TEST_ORGANIZATION_ID, orderId, amount: 70, currency: 'PLN', tx }),
        );
      });
      const { id, itemId } = await receivedCase(orderId, itemIds[0]!);
      const refund = vi
        .spyOn(h.container.resolve<{ refund: (...args: unknown[]) => Promise<unknown> }>('paymentRefundPort'), 'refund')
        .mockRejectedValueOnce(new Error('test: the process died'));
      const settle = () =>
        admin('POST', `${id}/settlement`, {
          resolutionType: 'refund',
          lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
          refundPaymentMethodId: PAY_BY,
        });
      expect((await settle()).statusCode).toBe(500);
      refund.mockRestore();
      await sql(
        `insert into payment_refund_records (id, payment_id, order_id, idempotency_key, amount, currency, state, result, reported_elsewhere, created_at, updated_at)
         values (?, null, ?, ?, '30.00', 'PLN', 'pending', null, '0.00', now(), now())`,
        [randomUUID(), orderId, id],
      );
      expect(await owed(orderId)).toEqual({ amount: '0.00', status: 'released' });
      return { id, orderId };
    }
    const owed = async (orderId: string) =>
      system(async () => {
        const { amount, status } = await h.em().fork().findOneOrFail(CreditLimitReservation, { orderId });
        return { amount, status };
      });

    it('owes the debt again, exactly as before and once', async () => {
      const { id, orderId } = await owedAndStarted();
      const answers = await Promise.all([state(id), state(id)]);
      expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
      expect(await owed(orderId)).toEqual({ amount: '70.00', status: 'active' });
      const port = h.container.resolve<CreditTopupPort>('creditTopupPort');
      await system(() => port.restoreDebtFromReturn({ organizationId: TEST_ORGANIZATION_ID, returnCaseId: id, owedOrderId: orderId }));
      expect(await owed(orderId)).toEqual({ amount: '70.00', status: 'active' });
      expect(await audited(id)).toEqual([
        'credit_limit.refund_from_return_undone',
        'payment.refund_stated_not_made',
        'return.settlement_decision_dropped',
      ]);
    });

    it('changes nothing at all when one of its parts fails', async () => {
      const { id, orderId } = await owedAndStarted();
      await withModuleOff('credit_limits', 'deactivated', async () => {
        expect((await state(id)).statusCode).toBe(503);
      });
      const port = h.container.resolve<CreditTopupPort>('creditTopupPort');
      const restore = port.restoreDebtFromReturnCommand.bind(port);
      vi.spyOn(port, 'restoreDebtFromReturnCommand').mockImplementationOnce((input) => {
        const command = restore(input);
        return {
          ...command,
          run: async (ctx: never) => {
            await command.run(ctx);
            throw new Error('test: the last part failed');
          },
        };
      });
      expect((await state(id)).statusCode).toBe(500);
      expect(await recordOf(id)).toMatchObject({ state: 'pending', result: null });
      expect(await owed(orderId)).toEqual({ amount: '0.00', status: 'released' });
      expect(await caseRow(id)).toMatchObject({ started: true });
      expect(await audited(id)).toEqual([]);
    });
  });

  it('and a repeated settlement at the same moment come one after the other, and pay once', async () => {
    const { id, asRefund } = await started();
    const [taken, settled] = await Promise.all([state(id), asRefund()]);
    expect(settled.statusCode, settled.body).toBe(200);
    // The settlement first: no decision is left to take back. The statement first: the case is settled anew.
    expect([200, 409]).toContain(taken.statusCode);
    expect(await caseRow(id)).toEqual({ status: 'resolved', resolution: 'refund', started: false });
    expect(calls).toHaveLength(1);
    expect(await recordOf(id)).toMatchObject({ state: 'issued' });
  });

  describe('what the provider reports after the statement', () => {
    it('makes the refund of an open case unconfirmed again, so it is not paid blindly a second time', async () => {
      const { id, paymentId, asRefund } = await started();
      expect((await state(id)).statusCode).toBe(200);
      await report(paymentId, 100);
      const late = { outcome: 'unconfirmed', open: true, reportedAfterStatement: true, reported: 100, statement: { reason: REASON } };
      expect(await read(id)).toMatchObject(late);
      expect((await prefillOf(id)).refundUnconfirmed).toMatchObject({ amount: 100, reported: 100, notMade: 'partly_reported' });

      // The same report again changes nothing, and neither do the statement or its audit entry.
      const before = [await recordOf(id), await audited(id)];
      await report(paymentId, 100);
      await Promise.all([report(paymentId, 100), report(paymentId, 100)]);
      expect(await read(id)).toMatchObject(late);
      expect([await recordOf(id), await audited(id)]).toEqual(before);

      const plain = await asRefund();
      expect(plain.statusCode, plain.body).toBe(409);
      expect((plain.json() as { error: unknown }).error).toMatchObject({
        code: 'RETURN_REFUND_STATEMENT_REFUSED',
        details: { code: 'reported_after_statement', amount: '100.00', reported: '100.00', currency: 'PLN' },
      });
      expect(await caseRow(id)).toMatchObject({ status: 'received', started: false });
      expect([await recordOf(id), await audited(id)]).toEqual(before);
      expect(calls).toHaveLength(0);
      expect(refusal(await asRefund({ refundNotMade: true }))).toBe('RETURN_REFUND_STATEMENT_REFUSED partly_reported');
      const made = await asRefund({ refundMade: { reference: 're_late', date: TODAY } });
      expect(made.statusCode, made.body).toBe(200);
      expect(calls).toHaveLength(0);
      expect(await recordOf(id)).toMatchObject({ state: 'issued', result: { externalReference: 're_late' } });
      expect(await audited(id)).toContain('payment.refund_stated_not_made');
      expect(await audited(id)).toContain('payment.refund_stated_made');
    });

    it('refuses another resolution too, and one started again before the report', async () => {
      const { id, itemId, paymentId } = await started();
      expect((await state(id)).statusCode).toBe(200);
      await report(paymentId, 100);
      const other = await admin('POST', `${id}/settlement`, {
        resolutionType: 'replacement',
        lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 0 }],
      });
      expect(other.statusCode, other.body).toBe(409);
      expect(await caseRow(id)).toMatchObject({ status: 'received', started: false });

      const again = await started();
      await system(() => h.container.resolve<PaymentRefundPort>('paymentRefundPort').stateNotMade(again.id));
      await report(again.paymentId, 100);
      expect(refusal(await again.asRefund())).toBe('RETURN_REFUND_STATEMENT_REFUSED reported_after_statement');
      expect((await again.asRefund({ refundMade: { reference: 're_late', date: TODAY } })).statusCode).toBe(200);
      expect(calls).toHaveLength(0);
    });

    it('asks no gateway either when the report comes after the settlement looked', async () => {
      const { id, paymentId } = await started();
      expect((await state(id)).statusCode).toBe(200);
      await report(paymentId, 100);
      const { order_id: orderId } = (await sql('select order_id from payment_refund_records where idempotency_key = ?', [id]))[0]!;
      const answered = await system(() =>
        h.container.resolve<PaymentRefundPort>('paymentRefundPort').refund({ orderId: orderId as string, amount: 100, currency: 'PLN', idempotencyKey: id }),
      );
      expect(answered).toMatchObject({ state: 'failed' });
      expect(answered).not.toHaveProperty('nothingMoved');
      expect(calls).toHaveLength(0);
      expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', reportedAfterStatement: true });
    });

    it('belongs to the other unconfirmed refund of the payment once somebody states that one', async () => {
      const { id, paymentId } = await started();
      expect((await state(id)).statusCode).toBe(200);
      const other = randomUUID();
      await sql(
        `insert into payment_refund_records (id, payment_id, order_id, idempotency_key, amount, currency, state, result, reported_elsewhere, created_at, updated_at)
         select gen_random_uuid(), payment_id, order_id, ?, '50.00', currency, 'pending', null, '0.00', now(), now() from payment_refund_records where idempotency_key = ?`,
        [other, id],
      );
      await report(paymentId, 50);
      expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', reportedAfterStatement: true, reported: 50 });
      await system(() => h.container.resolve<PaymentRefundPort>('paymentRefundPort').stateMade(other, { externalReference: 're_b', refundedOn: TODAY }));
      expect(await read(id)).toMatchObject({ outcome: 'not_made', reported: 0 });
    });

    it('is judged with as many reads for 20 refunds of the payment as for one', async () => {
      const { id, paymentId } = await started();
      expect((await state(id)).statusCode).toBe(200);
      const { order_id: orderId } = (await sql('select order_id from payment_refund_records where idempotency_key = ?', [id]))[0]!;
      const statements = async (): Promise<number> => {
        const execute = vi.spyOn(Object.getPrototypeOf(h.em().getConnection()) as { execute: () => Promise<unknown> }, 'execute');
        await expect(
          system(() =>
            h.container
              .resolve<PaymentRefundPort>('paymentRefundPort')
              .refund({ orderId: orderId as string, amount: 500, currency: 'PLN', idempotencyKey: randomUUID() }),
          ),
        ).rejects.toMatchObject({ code: 'PAYMENT_REFUND_EXCEEDS_REMAINING' });
        const count = execute.mock.calls.length;
        execute.mockRestore();
        return count;
      };
      const one = await statements();
      expect(one).toBeGreaterThan(0);
      await sql(
        `insert into payment_refund_records (id, payment_id, order_id, idempotency_key, amount, currency, state, result, reported_elsewhere, created_at, updated_at)
         select gen_random_uuid(), ?, ?, gen_random_uuid(), '1.00', 'PLN', 'failed',
                '{"state":"failed","nothingMoved":true,"providerDetails":{"reportedWhenStated":"0.00"}}', '0.00', now(), now() from generate_series(1, 19)`,
        [paymentId, orderId],
      );
      expect(await statements()).toBe(one);
    });

    it('warns for good on a case settled another way at once, and no statement clears it', async () => {
      const { id, itemId, paymentId } = await started();
      const credit = await admin('POST', `${id}/settlement`, {
        resolutionType: 'replacement',
        lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 0 }],
        refundNotMade: true,
      });
      expect(credit.statusCode, credit.body).toBe(200);
      expect(await read(id)).toBeNull();
      await report(paymentId, 100);
      const late = await read(id);
      expect(late).toMatchObject({ outcome: 'unconfirmed', reportedAfterStatement: true, amount: 100, reported: 100 });
      expect(late).not.toHaveProperty('open');
      for (const body of [NOT_MADE, { ...NOT_MADE, reportedSeen: 100 }, { outcome: 'made', reference: 're_1', date: TODAY, reason: REASON }]) {
        expect((await state(id, body)).statusCode).toBe(409);
      }
      await report(paymentId, 100);
      expect(await read(id)).toEqual(late);
    });

    it('warns of money paid twice when the case was settled as a refund again before the report', async () => {
      const { id, paymentId, asRefund } = await started();
      expect((await state(id)).statusCode).toBe(200);
      expect((await asRefund()).statusCode).toBe(200);
      expect(calls).toHaveLength(1);
      expect(await read(id)).toBeNull();
      await report(paymentId, 100);
      expect(await read(id)).toBeNull();
      await report(paymentId, 200);
      const twice = { outcome: 'settled', statement: null, excess: { refunded: 200, accounted: 100 } };
      expect(await read(id)).toMatchObject(twice);
      await report(paymentId, 200);
      expect(await read(id)).toMatchObject(twice);
    });

    it('counts a report that may be another refund as unconfirmed, and one another refund explains as nothing', async () => {
      const { id, paymentId } = await started();
      expect((await state(id)).statusCode).toBe(200);
      const { order_id: orderId } = (await sql('select order_id from payment_refund_records where idempotency_key = ?', [id]))[0]!;
      await system(() =>
        h.container
          .resolve<{ refund: (input: PaymentRefundInput) => Promise<PaymentRefundResult> }>('paymentRefundPort')
          .refund({ orderId: orderId as string, amount: 50, currency: 'PLN', idempotencyKey: randomUUID() }),
      );
      await report(paymentId, 50);
      expect(await read(id)).toMatchObject({ outcome: 'not_made', reported: 0 });
      await report(paymentId, 60);
      expect(await read(id)).toMatchObject({ outcome: 'unconfirmed', reportedAfterStatement: true, reported: 10 });
      // What was reported is spent: another refund takes no more than what is left.
      await expect(
        system(() =>
          h.container
            .resolve<{ refund: (input: PaymentRefundInput) => Promise<PaymentRefundResult> }>('paymentRefundPort')
            .refund({ orderId: orderId as string, amount: 60, currency: 'PLN', idempotencyKey: randomUUID() }),
        ),
      ).rejects.toMatchObject({ code: 'PAYMENT_REFUND_EXCEEDS_REMAINING', details: { maximum: '50.00' } });
    });

    it('beside a new settlement at the same moment asks the gateway once, under the same key', async () => {
      const { id, paymentId, asRefund } = await started();
      expect((await state(id)).statusCode).toBe(200);
      const [settled] = await Promise.all([asRefund(), report(paymentId, 100), report(paymentId, 100)]);
      expect([200, 409, 502]).toContain(settled.statusCode);
      expect(calls.length).toBeLessThanOrEqual(1);
      for (const call of calls) expect(call.idempotencyKey).toBe(id);
      const reads = [await read(id), await recordOf(id), await caseRow(id)];
      await report(paymentId, 100);
      expect([await read(id), await recordOf(id), await caseRow(id)]).toEqual(reads);
      expect((await sql('select count(*)::int as n from payment_refund_records where idempotency_key = ?', [id]))[0]).toEqual({ n: 1 });
    });
  });
});
