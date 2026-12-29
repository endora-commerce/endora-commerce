import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SubmitWithdrawalResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Organization } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, makeMember, makeOrganization, releaseMembers } from './organization-fixtures.js';

/**
 * Issue #905 — a confirmation of a withdrawal mails an address the caller typed, so an account has a
 * limit of its own, far above what a consumer needs. The shared harness has the limiter off.
 */
describe('905 — the limit of confirmations of a withdrawal', () => {
  let h: BackendServerHandle;
  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
    await resetReturnGraph(h.em());
  }, 90_000);
  afterAll(async () => {
    releaseMembers();
    await teardownBackendServer(h);
  });

  it('refuses the account over it with the time to try again, and no other account', async () => {
    const org = await makeOrganization(h.em().fork(), '905 Limit');
    const [one, two] = [
      await makeMember(h.em().fork(), org, 'member', { label: 'One' }),
      await makeMember(h.em().fork(), org, 'member', { label: 'Two' }),
    ];
    const post = (member: typeof one) =>
      asMember(h, member, 'POST', `/api/v1/orders/${randomUUID()}/withdrawal`, {
        submissionId: randomUUID(),
        consumerName: 'Ewa Nowak',
        confirmationEmail: 'ewa@example.com',
        scope: 'whole_order',
        confirm: true,
      });
    for (let i = 0; i < 10; i += 1) expect((await post(one)).statusCode).toBe(404);
    const refused = await post(one);
    expect(refused.statusCode, refused.body).toBe(429);
    expect(refused.headers['retry-after']).toBeDefined();
    const { error } = refused.json() as { error: { code: string; message: string; details: { minutes: number } } };
    expect(error.code).toBe('RETURN_WITHDRAWAL_RATE_LIMITED');
    expect(error.message).toMatch(/Try again in \d+ min\./);
    expect(error.message).toContain(` ${error.details.minutes} min.`);
    expect((await post(two)).statusCode).toBe(404);
    const read = await asMember(h, one, 'GET', `/api/v1/orders/${randomUUID()}/withdrawal`);
    expect(read.statusCode, 'reading is not limited').toBe(404);
  });
  /**
   * Owner ruling of 2026-12-29 — the consumer who lost the answer and tries again gets the statement
   * back, however often: a repetition mails nobody. Only their own submission of the same content is
   * let through; another id, other content or another account's id is counted as before.
   */
  it('answers a repetition of one’s own statement beyond the limit, and counts everything else', async () => {
    const org = await makeOrganization(h.em().fork(), '905 Replay');
    await withSystemScope('test: make the organization personal', async () => {
      const em = h.em().fork();
      const row = await em.findOneOrFail(Organization, { id: org });
      row.isPersonal = true;
      row.taxId = null;
      await em.flush();
    });
    const [consumer, stranger] = [
      await makeMember(h.em().fork(), org, 'member', { label: 'Replay' }),
      await makeMember(h.em().fork(), org, 'member', { label: 'Stranger' }),
    ];
    const { orderId } = await seedReturnableOrder(h.em().fork(), {
      organizationId: consumer.organizationId,
      placedByCustomerAccountId: consumer.id,
      status: 'new',
    });
    const statement = {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: 'ewa@example.com',
      scope: 'whole_order',
      confirm: true,
    };
    const post = (member: typeof consumer, payload: object, order = orderId) =>
      asMember(h, member, 'POST', `/api/v1/orders/${order}/withdrawal`, payload);

    const first = await post(consumer, statement);
    expect(first.statusCode, first.body).toBe(201);
    const id = (first.json() as { data: SubmitWithdrawalResult }).data.statement.id;
    // The rest of the hour's limit, used up by other confirmations.
    for (let i = 1; i < 10; i += 1) expect((await post(consumer, { ...statement, submissionId: randomUUID() }, randomUUID())).statusCode).toBe(404);
    expect((await post(consumer, { ...statement, submissionId: randomUUID() }, randomUUID())).statusCode).toBe(429);

    for (let retry = 0; retry < 12; retry += 1) {
      const again = await post(consumer, statement);
      expect(again.statusCode, again.body).toBe(200);
      expect((again.json() as { data: SubmitWithdrawalResult }).data.statement.id).toBe(id);
    }
    expect((await post(consumer, { ...statement, consumerName: 'Ewa Kowalska' })).statusCode, 'other content is counted').toBe(429);
    expect((await post(consumer, statement, randomUUID())).statusCode, 'another order is counted').toBe(429);

    // Another account trying the consumer's id is counted, as any of its own confirmations is.
    for (let i = 0; i < 10; i += 1) expect((await post(stranger, statement)).statusCode).not.toBe(429);
    expect((await post(stranger, statement)).statusCode).toBe(429);
  });
});
