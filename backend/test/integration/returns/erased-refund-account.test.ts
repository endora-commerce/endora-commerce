import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RefundAccountView, ReturnCaseDetail, SubmitWithdrawalResult } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { Order, Organization, Refund, ReturnCase, ReturnWithdrawalStatement } from '../../helpers/package-entities.js';

interface SweepHandle {
  handle(): { anonymizationSweepWorker: { sweep(now?: Date): Promise<number> } };
}
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder, eraseCustomer } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout). Everything else of the customer goes at once, as before; the number
 * stays only on a consumer's withdrawal that can still end in a transfer, nobody can add or change it
 * there, and the hourly pass clears it — by the state of the case, whatever the erasure stamped —
 * once nothing is left to transfer.
 */
const DAY_MS = 86_400_000;
const TYPED = '61 1090 1014 0000 0712 1981 2874';
const IBAN = 'PL61109010140000071219812874';
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

describe('905 — the refund account number of an erased account', () => {
  let h: BackendServerHandle;
  let organizationId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    organizationId = await makeOrganization(h.em().fork(), '905 Erased account');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const org = await em.findOneOrFail(Organization, { id: organizationId });
      org.isPersonal = true;
      org.taxId = null;
      await em.flush();
    });
  }, 90_000);

  afterAll(async () => {
    releaseMembers();
    await teardownBackendServer(h);
  });

  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;
  const erasure = () => h.container.resolve('returnsErasureService') as ReturnErasureService;
  const pass = () => runReturnsHousekeepingJob(h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps, new Date());
  const stored = (id: string) => h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
  const numberOf = async (id: string) => (await stored(id)).refundAccountNumber ?? null;
  const customer = (label: string) => makeMember(h.em().fork(), organizationId, 'member', { label });

  /** A consumer's withdrawal of a new order, with the number and the consent sent with it. */
  async function withdraw(placer: ReturnsFixtureMember, paymentStatus?: Order['paymentStatus']): Promise<string> {
    const { orderId } = await seedReturnableOrder(h.em().fork(), {
      organizationId,
      placedByCustomerAccountId: placer.id,
      ...(paymentStatus ? { paymentStatus } : {}),
    });
    await h.em().fork().nativeUpdate(Order, { id: orderId }, { paymentMethodSnapshot: { code: 'cod', name: 'COD', kind: 'pickup' } } as never, {
      filters: false,
    });
    const res = await asMember(h, placer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: placer.email,
      scope: 'whole_order',
      confirm: true,
      refund: { accountNumber: TYPED, transferConsent: true },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = dataOf<SubmitWithdrawalResult>(res).returnCase;
    await h.em().fork().nativeUpdate(ReturnCase, { id }, { refundMethodConsentNote: 'Ewa Nowak called' }, { filters: false });
    return id;
  }

  /** The case settled with one refund: `paidDaysAgo` null = a person still has to send it. */
  async function settle(
    id: string,
    refund: { payoutDue: boolean; paidDaysAgo?: number | null; closedDaysAgo?: number | null },
    em: EntityManager = h.em().fork(),
  ): Promise<void> {
    const closedAt = refund.closedDaysAgo === null ? null : daysAgo(refund.closedDaysAgo ?? 40);
    await em.nativeUpdate(
      ReturnCase,
      { id },
      { statusCode: closedAt ? 'resolved' : 'received', closedAt, resolutionType: 'refund', resolvedAt: new Date() },
      { filters: false },
    );
    em.create(Refund, {
      returnCaseId: id,
      resolutionType: 'refund',
      amount: '10.00',
      currency: 'PLN',
      settlementState: 'issued',
      payoutDue: refund.payoutDue,
      paidOutAt: refund.paidDaysAgo == null ? null : daysAgo(refund.paidDaysAgo),
    } as never);
    await em.flush();
  }

  const cancel = (id: string) =>
    h.em().fork().nativeUpdate(ReturnCase, { id }, { statusCode: 'cancelled', closedAt: new Date() }, { filters: false });

  const adminDetail = async (id: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return dataOf<ReturnCaseDetail>(res);
  };
  const putNumber = (id: string) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/returns/${id}/refund-account`, cookies: ADMIN_COOKIE, payload: { accountNumber: IBAN } });

  it('keeps the number only where a transfer can still follow; everything else goes at once', async () => {
    const placer = await customer('Kept905');
    const open = await withdraw(placer);
    const waiting = await withdraw(placer);
    await settle(waiting, { payoutDue: true, paidDaysAgo: null });
    const recent = await withdraw(placer);
    await settle(recent, { payoutDue: true, paidDaysAgo: 10 });
    const old = await withdraw(placer);
    await settle(old, { payoutDue: true, paidDaysAgo: 31, closedDaysAgo: 1 });
    const byGateway = await withdraw(placer);
    await settle(byGateway, { payoutDue: false });
    const cancelled = await withdraw(placer);
    await cancel(cancelled);

    // What the customer's account deletion is told before it is confirmed.
    const told = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/returns/customer-accounts/${placer.id}/refund-accounts-kept`,
      cookies: ADMIN_COOKIE,
    });
    expect(told.statusCode, told.body).toBe(200);
    expect(dataOf(told)).toEqual({ count: 3 });

    expect(await eraseCustomer(h, placer.id)).toBe(6);

    for (const id of [open, waiting, recent]) expect(await numberOf(id), 'kept').toBe(IBAN);
    for (const id of [old, byGateway, cancelled]) expect(await numberOf(id), 'cleared').toBeNull();
    for (const id of [open, waiting, recent, old, byGateway, cancelled]) {
      const rc = await stored(id);
      expect(rc.personalDataErasedAt).toBeInstanceOf(Date);
      expect(rc.refundMethodConsentNote ?? null).toBeNull();
      expect(rc.refundMethodConsentAt, 'the consent stays as evidence').toBeInstanceOf(Date);
      const statement = await h.em().fork().findOneOrFail(ReturnWithdrawalStatement, { returnCaseId: id }, { filters: false });
      expect([statement.consumerName ?? null, statement.confirmationEmail ?? null, statement.submissionDigest ?? null]).toEqual([null, null, null]);
    }

    const entries = await h.em().fork().find(AuditLogEntry, { objectId: placer.id, action: 'return_case.erase_personal_data' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateAfter).toMatchObject({ caseCount: 6, refundAccountsKept: 3 });
    expect(JSON.stringify(entries)).not.toMatch(/PL61|1090 1014|Ewa/);
  });

  it('clears at once the number of a case where nothing is owed: no payment was recorded, so nothing is paid out', async () => {
    const placer = await customer('NothingOwed905');
    const id = await withdraw(placer);
    // What a settlement records when the order has no recorded payment (issue #3757): the refund lowers
    // what is to be paid, and nobody sends money.
    await settle(id, { payoutDue: false, closedDaysAgo: null });
    await h.em().fork().nativeUpdate(Refund, { returnCaseId: id }, { amountDueLowered: '10.00' });
    await eraseCustomer(h, placer.id);
    expect(await numberOf(id)).toBeNull();
  });

  /**
   * Issue #905 — a withdrawal not settled yet, of an order nobody has paid, owes nothing: the case is
   * marked so when the withdrawal is received, and the erasure clears its number at once.
   */
  it('clears at once the number of an open case marked as owing nothing', async () => {
    const placer = await customer('OpenNothingOwed905');
    const id = await withdraw(placer, 'awaiting_payment');
    expect((await stored(id)).nothingOwed).toBe(true);
    await eraseCustomer(h, placer.id);
    expect(await numberOf(id)).toBeNull();
    const entries = await h.em().fork().find(AuditLogEntry, { objectId: placer.id, action: 'return_case.erase_personal_data' });
    expect(entries[0]!.stateAfter).toMatchObject({ caseCount: 1, refundAccountsKept: 0 });
  });

  it('the hourly pass clears a kept number once the case is marked as owing nothing, and it does not come back', async () => {
    const placer = await customer('LaterNothingOwed905');
    const id = await withdraw(placer);
    await eraseCustomer(h, placer.id);
    expect(await numberOf(id)).toBe(IBAN);
    // The payment is taken back, and the hourly judgement marks the case: nothing is owed.
    const { orderId } = await stored(id);
    const paymentIs = (status: string) => h.em().getConnection().execute('update "orders" set "payment_status" = ? where "id" = ?', [status, orderId]);
    await paymentIs('failed');
    await h.em().fork().nativeUpdate(ReturnCase, { id }, { nothingOwed: true }, { filters: false });
    await pass();
    expect(await numberOf(id)).toBeNull();
    const cleared = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return_case.refund_account.clear' });
    expect(cleared.map((e) => e.stateAfter!['trigger'])).toEqual(['retention']);
    // The money arrives after all: the number stays gone; the shop asks the customer.
    await paymentIs('paid');
    await pass();
    expect((await stored(id)).nothingOwed).toBe(false);
    expect(await numberOf(id)).toBeNull();
  });

  it('a real settlement of an order with no recorded payment leaves nothing to pay out, and the erasure clears the number', async () => {
    const placer = await customer('SettledUnpaid905');
    const id = await withdraw(placer, 'awaiting_payment');
    const admin = (url: string, payload?: object) =>
      h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${id}${url}`, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
    expect((await admin('/authorize')).statusCode).toBe(200);
    expect((await admin('/transition', { to: 'received' })).statusCode).toBe(200);
    const settled = await admin('/settlement', { resolutionType: 'refund', paymentNotRecorded: 'amount_due_lowered', lines: [] });
    expect(settled.statusCode, settled.body).toBe(200);
    const refund = await h.em().fork().findOneOrFail(Refund, { returnCaseId: id }, { filters: false });
    expect(refund).toMatchObject({ settlementState: 'issued', payoutDue: false });
    await eraseCustomer(h, placer.id);
    expect(await numberOf(id)).toBeNull();
  });

  /**
   * Issue #905 — the name for the transfer is the order's: its address snapshots stay after the account is
   * anonymised, through the real retention sweep and the erasure it announces.
   */
  it('leaves the order its recipient name after the account is anonymised, and the case its number', async () => {
    const placer = await customer('Recipient905');
    const id = await withdraw(placer);
    const { orderId } = await stored(id);
    const billing = { recipientName: 'Ewa Nowak', street: 'ul. Prosta 1', city: 'Łódź', postalCode: '90-001', country: 'PL' };
    await h.em().fork().nativeUpdate(Order, { id: orderId! }, { billingAddress: billing } as never, { filters: false });
    await h
      .em()
      .getConnection()
      .execute(`update "customer_accounts" set "deleted_at" = ? where "id" = ?`, [new Date(Date.now() - 3 * 365 * DAY_MS), placer.id]);
    await withSystemScope('test: run the customers retention sweep', () =>
      (h.container.resolve('customers') as SweepHandle).handle().anonymizationSweepWorker.sweep(new Date()),
    );
    await vi.waitFor(async () => expect((await stored(id)).personalDataErasedAt).toBeInstanceOf(Date), { timeout: 10_000 });
    expect(await numberOf(id)).toBe(IBAN);
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    expect(dataOf<{ billingAddress: { recipientName: string } }>(res).billingAddress.recipientName).toBe('Ewa Nowak');
  });

  it('takes no number on such a case, and the case page says until when it is kept', async () => {
    const placer = await customer('Shown905');
    const open = await withdraw(placer);
    const recent = await withdraw(placer);
    await settle(recent, { payoutDue: true, paidDaysAgo: 10 });
    const cleared = await withdraw(placer);
    await cancel(cleared);
    await eraseCustomer(h, placer.id);

    for (const id of [open, cleared]) {
      const refused = await putNumber(id);
      expect(refused.statusCode, refused.body).toBe(409);
      expect((refused.json() as { error: { details: { code: string } } }).error.details.code).toBe('customer_erased');
      // Issue #905 — the refusal says what the operator can still do.
      expect((refused.json() as { error: { message: string } }).error.message).toMatch(/still make the transfer and mark the refund as paid out/);
    }
    expect(await numberOf(open)).toBe(IBAN);
    expect(await numberOf(cleared)).toBeNull();

    expect((await adminDetail(open)).refundAccount).toMatchObject({ keptAfterErasure: { until: null } });
    const paidOutAt = (await h.em().fork().findOneOrFail(Refund, { returnCaseId: recent })).paidOutAt!;
    expect(((await adminDetail(recent)).refundAccount as RefundAccountView).keptAfterErasure).toEqual({
      until: new Date(paidOutAt.getTime() + 30 * DAY_MS).toISOString(),
    });
    expect(((await adminDetail(cleared)).refundAccount as RefundAccountView | null)?.keptAfterErasure).toBeUndefined();
  });

  it('the hourly pass clears a kept number once nothing is left to transfer, counting from the payout', async () => {
    const placer = await customer('Later905');
    const paidNotClosed = await withdraw(placer);
    await settle(paidNotClosed, { payoutDue: true, paidDaysAgo: 20, closedDaysAgo: null });
    const closesWithout = await withdraw(placer);
    const waiting = await withdraw(placer);
    await settle(waiting, { payoutDue: true, paidDaysAgo: null });
    const recent = await withdraw(placer);
    await settle(recent, { payoutDue: true, paidDaysAgo: 29, closedDaysAgo: 60 });
    await eraseCustomer(h, placer.id);
    for (const id of [paidNotClosed, closesWithout, waiting, recent]) expect(await numberOf(id)).toBe(IBAN);

    await h.em().fork().nativeUpdate(Refund, { returnCaseId: paidNotClosed }, { paidOutAt: daysAgo(31) });
    await cancel(closesWithout);
    await pass();

    for (const id of [paidNotClosed, closesWithout]) {
      expect(await numberOf(id), 'cleared').toBeNull();
      const cleared = await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return_case.refund_account.clear' });
      expect(cleared.map((e) => e.stateAfter!['trigger'])).toEqual(['retention']);
    }
    for (const id of [waiting, recent]) expect(await numberOf(id), 'kept').toBe(IBAN);
  });

  it('finds a kept number by itself once the module is back on', async () => {
    const placer = await customer('Off905');
    const id = await withdraw(placer);
    await settle(id, { payoutDue: true, paidDaysAgo: null });
    await eraseCustomer(h, placer.id);
    await withModuleOff('returns', 'deactivated', async () => {
      await h.em().fork().nativeUpdate(Refund, { returnCaseId: id }, { paidOutAt: daysAgo(31) });
      await pass();
      expect(await numberOf(id)).toBe(IBAN);
    });
    await pass();
    expect(await numberOf(id)).toBeNull();
  });

  /**
   * Two at once. The erasure locks the account's cases and their refunds before it decides, and
   * decides on what is committed when it holds them; the other side waits for it, or it for them.
   */
  describe('two at once', () => {
    interface Gate {
      readonly opened: Promise<void>;
      open(): void;
    }
    const gate = (): Gate => {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { opened, open };
    };
    /** Resolves `'waiting'` if the promise is still pending after a while. */
    const stillWaiting = <T>(p: Promise<T>) =>
      Promise.race([p.then(() => 'done' as const), new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 400))]);

    /**
     * The erasure, held open after it took its locks and decided: the account's pending upload is
     * the first thing it deletes once it has.
     */
    async function heldErasure(placer: ReturnsFixtureMember): Promise<{ done: Promise<number>; release: () => void }> {
      await h
        .em()
        .getConnection()
        .execute(
          `insert into "return_case_attachments" ("id", "organization_id", "customer_account_id", "type", "uploaded_by_guest", "storage_backend", "storage_locator", "expires_at", "created_at") values (?, ?, ?, 'other', false, 'local', 'held-905', now() + interval '1 day', now())`,
          [randomUUID(), organizationId, placer.id],
        );
      const service = erasure();
      const decided = gate();
      const held = gate();
      const spy = vi.spyOn(service as unknown as { deleteObject: () => Promise<void> }, 'deleteObject').mockImplementation(async () => {
        decided.open();
        await held.opened;
      });
      // `email` forgets the address the statement gave for an anonymised account only.
      await h.em().getConnection().execute(`update customer_accounts set anonymized_at = now(), deleted_at = now() where id = ?`, [placer.id]);
      const done = service.eraseForAccount(placer.id).finally(() => spy.mockRestore());
      await decided.opened;
      return { done, release: held.open };
    }

    /** A transaction of the other side, held open once it wrote. */
    function heldTransaction(write: (tx: EntityManager) => Promise<void>): { written: Promise<void>; done: Promise<void>; release: () => void } {
      const written = gate();
      const held = gate();
      const done = h
        .em()
        .fork()
        .transactional(async (tx) => {
          await write(tx);
          written.open();
          await held.opened;
        });
      return { written: written.opened, done, release: held.open };
    }

    it('a payout confirmation taken back first: the erasure waits for it and keeps the number', async () => {
      const placer = await customer('TakeBack905');
      const id = await withdraw(placer);
      await settle(id, { payoutDue: true, paidDaysAgo: 31 });
      const takeBack = heldTransaction(async (tx) => {
        await tx.execute(`select 1 from "refunds" where "return_case_id" = ? for update`, [id]);
        await tx.nativeUpdate(Refund, { returnCaseId: id }, { paidOutAt: null });
      });
      await takeBack.written;
      const erased = eraseCustomer(h, placer.id);
      expect(await stillWaiting(erased)).toBe('waiting');
      takeBack.release();
      await takeBack.done;
      await erased;
      expect(await numberOf(id)).toBe(IBAN);
    });

    it('an erasure first: marking the payout waits for it, and the number stays for the payout', async () => {
      const placer = await customer('MarkAfter905');
      const id = await withdraw(placer);
      await settle(id, { payoutDue: true, paidDaysAgo: null });
      const held = await heldErasure(placer);
      const marked = h.app.inject({ method: 'PUT', url: `/api/v1/admin/returns/${id}/refund-payout`, cookies: ADMIN_COOKIE, payload: { paidOut: true } });
      expect(await stillWaiting(marked)).toBe('waiting');
      held.release();
      await held.done;
      expect((await marked).statusCode).toBe(200);
      expect(await numberOf(id)).toBe(IBAN);
      await pass();
      expect(await numberOf(id), 'paid out just now: 30 days to go').toBe(IBAN);
    });

    it.each([
      ['a person sends', true, IBAN],
      ['the gateway sent', false, null],
    ])('a settlement first, whose refund %s: the erasure waits for it and decides on it', async (_how, payoutDue, expected) => {
      const placer = await customer(`SettleFirst905${String(payoutDue)}`);
      const id = await withdraw(placer);
      const settlement = heldTransaction(async (tx) => {
        await tx.execute(`select 1 from "return_cases" where "id" = ? for update`, [id]);
        await settle(id, { payoutDue, paidDaysAgo: null, closedDaysAgo: 0 }, tx);
      });
      await settlement.written;
      const erased = eraseCustomer(h, placer.id);
      expect(await stillWaiting(erased)).toBe('waiting');
      settlement.release();
      await settlement.done;
      await erased;
      expect(await numberOf(id)).toBe(expected);
    });

    it.each([
      ['a person sends', true, IBAN],
      ['the gateway sent', false, null],
    ])('an erasure first, then a settlement whose refund %s: the number waits for it, and the pass decides', async (_how, payoutDue, expected) => {
      const placer = await customer(`EraseFirst905${String(payoutDue)}`);
      const id = await withdraw(placer);
      const held = await heldErasure(placer);
      const settlement = h
        .em()
        .fork()
        .transactional(async (tx) => {
          await tx.execute(`select 1 from "return_cases" where "id" = ? for update`, [id]);
          await settle(id, { payoutDue, paidDaysAgo: null, closedDaysAgo: 0 }, tx);
        });
      expect(await stillWaiting(settlement)).toBe('waiting');
      held.release();
      await held.done;
      await settlement;
      expect(await numberOf(id), 'not settled when it was erased').toBe(IBAN);
      await pass();
      expect(await numberOf(id)).toBe(expected);
    });
  });
});
