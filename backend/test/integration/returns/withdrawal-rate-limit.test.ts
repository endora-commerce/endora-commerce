import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { asMember, makeMember, makeOrganization, releaseMembers } from './organization-fixtures.js';

/**
 * Issue #905 — a confirmation of a withdrawal mails an address the caller typed, so an account has a
 * limit of its own, far above what a consumer needs. The shared harness has the limiter off.
 */
describe('905 — the limit of confirmations of a withdrawal', () => {
  let h: BackendServerHandle;
  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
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
});
