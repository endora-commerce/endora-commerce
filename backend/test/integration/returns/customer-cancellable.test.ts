import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReturnCaseDetail, SubmitWithdrawalResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Organization } from '../../helpers/package-entities.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, fileCase, makeMember, makeOrganization, orderPlacedBy, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';
import { captureReturnsNotificationJobs, type CapturedReturnsJob } from './notification-jobs.js';

/**
 * Issue #905 — the customer's case says whether they may cancel it (`customerCancellable`), so the
 * storefront offers *Cancel* exactly while `POST /api/v1/returns/:id/cancel` would take it. The flag
 * is the cancel route's own rule read back, never a second one: each case below asks for the flag
 * and then for the cancel, and the two have to agree.
 */
describe('returns — the customer may cancel their case exactly while the flag says so (#905)', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  let colleague: ReturnsFixtureMember;
  let business: ReturnsFixtureMember;
  const jobs: CapturedReturnsJob[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    const org = await makeOrganization(h.em().fork(), '905 Cancel Consumer');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const row = await em.findOneOrFail(Organization, { id: org });
      row.isPersonal = true;
      row.taxId = null;
      await em.flush();
    });
    consumer = await makeMember(h.em().fork(), org, 'member', { label: 'CancelConsumer' });
    colleague = await makeMember(h.em().fork(), org, 'administrator', { label: 'CancelColleague' });
    business = await makeMember(h.em().fork(), await makeOrganization(h.em().fork(), '905 Cancel Company'), 'administrator', {
      label: 'CancelBusiness',
    });
  }, 90_000);

  afterAll(async () => {
    await resetReturnGraph(h.em());
    releaseMembers();
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;
  const flag = async (id: string, member = consumer): Promise<boolean | undefined> => {
    const res = await asMember(h, member, 'GET', `/api/v1/returns/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return dataOf<ReturnCaseDetail>(res).customerCancellable;
  };
  const cancel = (id: string, member = consumer) => asMember(h, member, 'POST', `/api/v1/returns/${id}/cancel`, {});
  /** A withdrawal through the withdrawal function, with its statement. */
  const withdrawal = async (member = consumer): Promise<string> => {
    const { orderId } = await seedReturnableOrder(h.em().fork(), {
      organizationId: member.organizationId,
      placedByCustomerAccountId: member.id,
    });
    const res = await asMember(h, member, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: member.email,
      scope: 'whole_order',
      confirm: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    return dataOf<SubmitWithdrawalResult>(res).returnCase.id;
  };
  const move = async (id: string, to: string) => {
    const res = await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to });
    expect(res.statusCode, res.body).toBe(200);
  };

  it('is true on a new withdrawal, which cancels, and false on the answer and every read after', async () => {
    const id = await withdrawal();
    expect(await flag(id)).toBe(true);
    const res = await cancel(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(dataOf<ReturnCaseDetail>(res)).toMatchObject({ statusCode: 'cancelled', customerCancellable: false });
    expect(await flag(id)).toBe(false);
  });

  it('is true on an authorized case, and false once the goods are received, where the cancel is refused', async () => {
    const id = await withdrawal();
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect(await flag(id)).toBe(true);
    await move(id, 'received');
    expect(await flag(id)).toBe(false);
    expect((await cancel(id)).statusCode).toBe(409);
  });

  it('is false on a settled case, where the cancel is refused', async () => {
    const id = await withdrawal();
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    await move(id, 'received');
    const rc = dataOf<ReturnCaseDetail>(await admin('GET', `/api/v1/admin/returns/${id}`));
    const settled = await admin('POST', `/api/v1/admin/returns/${id}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      createCorrectiveInvoice: false,
      lines: rc.items.map((i) => ({ returnCaseItemId: i.id, approvedRefundAmount: i.defaultRefundAmount })),
    });
    expect(settled.statusCode, settled.body).toBe(200);
    expect(await flag(id)).toBe(false);
    expect((await cancel(id)).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('is false to a colleague who reads the case, whose cancel is answered 404', async () => {
    const id = await withdrawal();
    expect(await flag(id, colleague)).toBe(false);
    expect((await cancel(id, colleague)).statusCode).toBe(404);
    expect(await flag(id)).toBe(true);
  });

  it('is false in a support session on a withdrawal statement, which only the customer takes back', async () => {
    const id = await withdrawal();
    const session = await h.sessionService.createSession({
      kind: 'impersonation',
      customerAccountId: consumer.id,
      impersonatorAdminUserId: TEST_ADMIN_ID,
    });
    const support = { ...consumer, cookie: session.cookieValue };
    expect(await flag(id, support)).toBe(false);
    expect((await cancel(id, support)).statusCode).toBe(403);
    expect(await flag(id)).toBe(true);
  });

  it('follows the same route on an ordinary return of a company, changing nothing about which it takes', async () => {
    const id = await fileCase(h, business, await orderPlacedBy(h.em(), business));
    expect(await flag(id, business)).toBe(true);
    expect((await cancel(id, business)).statusCode).toBe(200);
    expect(await flag(id, business)).toBe(false);
  });
});
