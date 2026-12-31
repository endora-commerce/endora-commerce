import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminReturnRow, ReturnCaseDetail, SubmitWithdrawalResult } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { Organization, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { captureReturnsNotificationJobs, processReturnsNotification, type CapturedReturnsJob } from './notification-jobs.js';
import {
  asMember,
  makeMember,
  makeOrganization,
  orderPlacedBy,
  releaseMembers,
  submitCase,
  type ReturnsFixtureMember,
} from './organization-fixtures.js';

/**
 * Issue #3824 — a consumer's withdrawal from goods that never left the shop is settled straight
 * from *Authorized*. Nothing is to be received, so the case never says that anything was. Every
 * other case keeps the way through *Received*, also in a workflow the shop changed.
 */
describe('returns — a withdrawal no goods are expected for is settled without Received (#3824)', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  let consumer: ReturnsFixtureMember;
  let business: ReturnsFixtureMember;
  const jobs: CapturedReturnsJob[] = [];

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer, moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    const em = h.em();
    const id = randomUUID();
    const personal = em.create(Organization, {
      id,
      name: `3824 Consumer ${id.slice(0, 8)}`,
      taxId: null,
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: true,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    } as never);
    await em.persist(personal).flush();
    await bindOrganizationsToFixtureChannelsSql(em, [id]);
    (personal as { path: string }).path = `/${id}/`;
    await em.flush();
    consumer = await makeMember(em, id, 'administrator', { label: 'Consumer3824' });
    business = await makeMember(em, await makeOrganization(em, '3824 Company'), 'administrator', { label: 'Business3824' });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await resetReturnGraph(h.em());
  });
  afterAll(async () => {
    await resetReturnGraph(h.em());
    releaseMembers();
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const at = (id: string, path = '') => `/api/v1/admin/returns/${id}${path}`;
  const detail = async (id: string) => ((await admin('GET', at(id))).json() as { data: ReturnCaseDetail }).data;
  const authorize = async (id: string) => {
    const res = await admin('POST', at(id, '/authorize'));
    expect(res.statusCode, res.body).toBe(200);
  };
  const settle = async (id: string) => {
    const rc = await detail(id);
    return admin('POST', at(id, '/settlement'), {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      createCorrectiveInvoice: false,
      lines: rc.items.map((i) => ({ returnCaseItemId: i.id, approvedRefundAmount: i.defaultRefundAmount })),
    });
  };
  const refusedAsToday = (res: { statusCode: number; body: string; json: () => unknown }) => {
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('INVALID_TRANSITION');
  };

  /** A consumer's withdrawal from the whole of an order in `status`; `new` is one whose goods never left. */
  const withdraw = async (status = 'new'): Promise<string> => {
    const { orderId } = await seedReturnableOrder(h.em(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      status,
    });
    const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: consumer.email,
      scope: 'whole_order',
      confirm: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: SubmitWithdrawalResult }).data.returnCase.id;
  };
  const filed = async (member: ReturnsFixtureMember, kind: 'return' | 'complaint') => {
    const res = await submitCase(h, member, await orderPlacedBy(h.em(), member), { kind });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };
  const statusesOf = (id: string) =>
    withSystemScope('test: read the audit log', async () =>
      (await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return.status_changed' }, { orderBy: { actedAt: 'asc' } })).map(
        (e) => [(e.stateBefore as { statusCode?: string } | null)?.statusCode, (e.stateAfter as { statusCode?: string } | null)?.statusCode],
      ),
    );
  const receivedAt = async (id: string) =>
    (await h.em().getConnection().execute<Array<{ at: Date | null }>>('select "goods_received_at" as at from "return_cases" where "id" = ?', [id]))[0]!.at;
  const receiveParcel = async (id: string) => {
    const parcel = await admin('POST', at(id, '/shipments'), { direction: 'inbound' });
    expect(parcel.statusCode, parcel.body).toBe(201);
    const { id: shipmentId } = (parcel.json() as { data: { id: string } }).data;
    return admin('POST', at(id, `/shipments/${shipmentId}/receive`));
  };

  /** The next `return.settled` Command fails, as an attempt interrupted after its decision and its money. */
  const interruptNextSettlement = () => {
    const bus = h.container.resolve<CommandBus>('commandBus');
    const run = bus.run.bind(bus);
    let failed = false;
    vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (command.action === 'return.settled' && !failed) {
        failed = true;
        throw new Error('test: the settlement was interrupted');
      }
      return run(command);
    });
  };
  const stored = (id: string) =>
    withSystemScope('test: read the case and its refunds', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id });
      return {
        statusCode: rc.statusCode,
        decided: rc.settlementDecidedAt != null,
        goodsNotExpected: rc.goodsNotExpected,
        goodsReceivedAt: rc.goodsReceivedAt ?? null,
        returnProofAt: rc.returnProofAt ?? null,
        refunds: await em.count(Refund, { returnCaseId: id }),
      };
    });
  const goodsComingBack = async (id: string) => {
    expect((await admin('PUT', at(id, '/goods-not-expected'), { reason: null })).statusCode).toBe(200);
  };
  const proofRecorded = async (id: string) => {
    const res = await admin('POST', at(id, '/shipments'), { direction: 'inbound', externalReference: `TRACK-3824-${id.slice(0, 8)}` });
    expect(res.statusCode, res.body).toBe(201);
  };
  const parcelReceived = async (id: string) => {
    const res = await receiveParcel(id);
    // As before: the receipt is kept, and the case does not move while its settlement is unfinished.
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('RETURN_SETTLEMENT_UNFINISHED');
  };
  const goodsOnRecord = {
    'goods are coming back': (s: Awaited<ReturnType<typeof stored>>) => expect(s.goodsNotExpected).toBe(false),
    'the sending is proven': (s: Awaited<ReturnType<typeof stored>>) => expect(s.returnProofAt).not.toBeNull(),
    'a parcel is received': (s: Awaited<ReturnType<typeof stored>>) => expect(s.goodsReceivedAt).not.toBeNull(),
  };
  const actions = [
    ['goods are coming back', goodsComingBack],
    ['the sending is proven', proofRecorded],
    ['a parcel is received', parcelReceived],
  ] as const;

  it.each(actions)('finishes a settlement decided on Authorized after %s meanwhile, with one refund', async (what, act) => {
    const id = await withdraw();
    await authorize(id);
    interruptNextSettlement();
    expect((await settle(id)).statusCode).toBe(500);
    vi.restoreAllMocks();
    expect(await stored(id)).toMatchObject({ statusCode: 'authorized', decided: true, refunds: 0 });

    await act(id);
    // The page still offers to finish it.
    expect(await detail(id)).toMatchObject({ statusCode: 'authorized', settlesWithoutGoods: true });
    // Nor does it hold the workflow, which has no edge from Authorized to Resolved.
    const workflow = await admin('PUT', '/api/v1/admin/returns/transitions', {
      transitions: [
        ['new', 'authorized'],
        ['authorized', 'received'],
        ['authorized', 'cancelled'],
        ['received', 'resolved'],
        ['resolved', 'closed'],
      ].map(([fromStatusCode, toStatusCode]) => ({ fromStatusCode, toStatusCode })),
    });
    expect(workflow.statusCode, workflow.body).toBe(200);

    const finished = await settle(id);
    expect(finished.statusCode, finished.body).toBe(200);
    const after = await stored(id);
    expect(after).toMatchObject({ statusCode: 'resolved', decided: false, refunds: 1 });
    goodsOnRecord[what](after);
    expect(await statusesOf(id)).toEqual([
      ['new', 'authorized'],
      ['authorized', 'resolved'],
    ]);
  });

  it.each(actions)('closes the way of a fresh settlement when %s', async (what, act) => {
    const id = await withdraw();
    await authorize(id);
    if (what === 'a parcel is received') {
      // Nothing unfinished: the parcel takes the case to Received, and it is settled from there.
      expect((await receiveParcel(id)).statusCode).toBe(200);
      expect((await detail(id)).statusCode).toBe('received');
      return;
    }
    await act(id);
    expect(await detail(id)).not.toHaveProperty('settlesWithoutGoods');
    refusedAsToday(await settle(id));
    expect(await stored(id)).toMatchObject({ statusCode: 'authorized', decided: false, refunds: 0 });
  });

  it('settles a no-goods withdrawal from Authorized, and its list, history and e-mails never say Received', async () => {
    const id = await withdraw();
    await authorize(id);
    expect(await detail(id)).toMatchObject({ statusCode: 'authorized', settlesWithoutGoods: true });
    // The form opens on Authorized.
    expect((await admin('GET', at(id, '/settlement'))).statusCode).toBe(200);

    const res = await settle(id);
    expect(res.statusCode, res.body).toBe(200);
    const rc = await detail(id);
    expect(rc).toMatchObject({ statusCode: 'resolved', resolutionType: 'refund' });
    expect(rc).not.toHaveProperty('settlesWithoutGoods');
    expect(await receivedAt(id)).toBeNull();

    expect(await statusesOf(id)).toEqual([
      ['new', 'authorized'],
      ['authorized', 'resolved'],
    ]);
    const rows = ((await admin('GET', '/api/v1/admin/returns?pageSize=200')).json() as { data: { rows: AdminReturnRow[] } }).data.rows;
    expect(rows.find((r) => r.id === id)).toMatchObject({ statusCode: 'resolved' });

    const own = jobs.filter((j) => 'returnCaseId' in j && j.returnCaseId === id);
    expect(own.map((j) => j.kind)).toContain('case_settled');
    expect(own.some((j) => j.kind === 'status_entered' && j.statusCode === 'received')).toBe(false);
    for (const job of own) await processReturnsNotification(h, job);
    const mails = mailer.sent.filter((m) => m.meta?.['returnCaseId'] === id);
    expect(mails.map((m) => m.meta?.['kind'])).toEqual(expect.arrayContaining(['return_authorized', 'return_settled']));
    for (const mail of mails) {
      expect(mail.subject).not.toMatch(/Received|Odebrane/);
      expect(mail.text ?? '').not.toMatch(/Received|Odebrane/);
    }
  });

  it('is the settlement’s alone: a plain move to Resolved is refused as before', async () => {
    const id = await withdraw();
    await authorize(id);
    const res = await admin('POST', at(id, '/transition'), { to: 'resolved' });
    expect(res.statusCode, res.body).toBe(409);
    expect((await detail(id)).statusCode).toBe('authorized');
  });

  it('closes the way again once goods are coming back, and settles through Received once they are recorded', async () => {
    const id = await withdraw();
    await authorize(id);
    expect((await admin('PUT', at(id, '/goods-not-expected'), { reason: null })).statusCode).toBe(200);
    expect(await detail(id)).not.toHaveProperty('settlesWithoutGoods');
    refusedAsToday(await settle(id));

    expect((await receiveParcel(id)).statusCode).toBe(200);
    expect((await detail(id)).statusCode).toBe('received');
    expect((await settle(id)).statusCode).toBe(200);
    expect(await statusesOf(id)).toEqual([
      ['new', 'authorized'],
      ['authorized', 'received'],
      ['received', 'resolved'],
    ]);
  });

  it('refuses as today a withdrawal that waits for goods, an ordinary return and a complaint on Authorized', async () => {
    const waiting = await withdraw('completed');
    const ordinary = await filed(business, 'return');
    const complaint = await filed(consumer, 'complaint');
    for (const id of [waiting, ordinary, complaint]) {
      await authorize(id);
      expect(await detail(id)).not.toHaveProperty('settlesWithoutGoods');
      refusedAsToday(await settle(id));
      expect((await detail(id)).statusCode).toBe('authorized');
    }
  });

  it('holds in a workflow the shop changed, and an unfinished one does not hold the workflow', async () => {
    const created = await admin('POST', '/api/v1/admin/returns/statuses', {
      code: 'inspected_3824',
      name: { en: 'Inspected' },
      defaultName: 'Inspected',
      weight: 35,
    });
    expect(created.statusCode, created.body).toBe(201);
    const workflow = (extra: Array<[string, string]> = []) =>
      admin('PUT', '/api/v1/admin/returns/transitions', {
        transitions: [
          ['new', 'authorized'],
          ['authorized', 'received'],
          ['received', 'inspected_3824'],
          ['inspected_3824', 'resolved'],
          ['resolved', 'closed'],
          ...extra,
        ].map(([fromStatusCode, toStatusCode]) => ({ fromStatusCode, toStatusCode })),
      });
    expect((await workflow()).statusCode).toBe(200);

    const [noGoods, ordinary, decided] = [await withdraw(), await filed(business, 'return'), await withdraw()];
    for (const id of [noGoods, ordinary, decided]) await authorize(id);
    expect((await settle(noGoods)).statusCode).toBe(200);
    expect(await statusesOf(noGoods)).toEqual([
      ['new', 'authorized'],
      ['authorized', 'resolved'],
    ]);
    refusedAsToday(await settle(ordinary));

    // Issue #2903 — a settlement started and not finished keeps its way to `resolved`; this one needs no edge.
    await h.em().getConnection().execute(`update "return_cases" set "settlement_decision" = '{}', "settlement_decided_at" = now() where "id" = ?`, [decided]);
    try {
      expect((await workflow([['authorized', 'cancelled']])).statusCode).toBe(200);
    } finally {
      await h.em().getConnection().execute(`update "return_cases" set "settlement_decision" = null, "settlement_decided_at" = null where "id" = ?`, [decided]);
    }
  });

  it('records goods that arrive after the settlement, and the case stays settled', async () => {
    const id = await withdraw();
    await authorize(id);
    expect((await settle(id)).statusCode).toBe(200);

    expect((await admin('PUT', at(id, '/goods-not-expected'), { reason: null })).statusCode).toBe(200);
    const received = await receiveParcel(id);
    expect(received.statusCode, received.body).toBe(200);
    expect(await receivedAt(id)).not.toBeNull();
    expect(await detail(id)).toMatchObject({ statusCode: 'resolved', resolutionType: 'refund' });
    expect(await statusesOf(id)).toEqual([
      ['new', 'authorized'],
      ['authorized', 'resolved'],
    ]);
  });
});
