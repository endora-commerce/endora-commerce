import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomerAccountCommandPort } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { PasswordResetToken } from '../../helpers/package-entities.js';
import { capturePasswordResetJobs, type CapturedPasswordResetJob } from '../../helpers/password-reset-jobs.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { TEST_ADMIN_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2474 — the operator's password-reset request for a customer runs as
 * the `customer_account.password_reset_requested` Command, through
 * `passwordResetService.issueResetTokenForAccount`.
 *
 * - Each request leaves exactly one audit entry against the customer account,
 *   recorded by the Command Bus — so it carries the request's id, which a row
 *   written by hand did not — naming the operator, with the row shape it always
 *   had (no state).
 * - The request is still counted in the customer's reset throttle, the same
 *   counter the storefront's own requests fill: after five in the hour the
 *   operator is answered 429 `CUSTOMER_AUTHENTICATION_THROTTLED`, and a refused
 *   request mints no token and writes no `password_reset_requested` entry.
 */
const ACTION = 'customer_account.password_reset_requested';
const RESET_THRESHOLD = 5;
const admin = { b2b_session: 'stub-admin-session' };

describe('admin password-reset request — one Command (#2474)', () => {
  let h: BackendServerHandle;
  let sequence = 0;
  const resetJobs: CapturedPasswordResetJob[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: capturePasswordResetJobs(resetJobs) });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function createCustomer(): Promise<{ id: string; email: string }> {
    sequence += 1;
    const email = `reset-command-${sequence}-${process.pid}-${Date.now()}@example.test`;
    const members = (h.container.cradle as unknown as { customerAccountCommandPort: CustomerAccountCommandPort })
      .customerAccountCommandPort;
    const created = await members.create({
      organizationId: TEST_ORGANIZATION_ID,
      email,
      password: 'reset-command-pass-123!',
      firstName: 'Reset',
      lastName: `Command ${sequence}`,
      organizationRoleId: await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member'),
    });
    await h.em().flush();
    return { id: created.id, email };
  }

  const requestByOperator = (id: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/customers/${id}/password-reset`, cookies: admin });

  const requestBySelfService = (email: string) =>
    h.app.inject({ method: 'POST', url: '/api/v1/auth/password-reset/request', payload: { email } });

  const entriesFor = (id: string) => h.em().fork().find(AuditLogEntry, { action: ACTION, objectId: id });

  it('leaves exactly one entry, recorded by the Command Bus and naming the operator', async () => {
    const customer = await createCustomer();

    const res = await requestByOperator(customer.id);
    expect(res.statusCode, res.body).toBe(200);

    // Read as stored: the columns, not the entity's hydration of a SQL null.
    const rows = (await h
      .em()
      .getConnection()
      .execute(
        `select object_type, actor_admin_user_id, impersonated_customer_account_id,
                actor_customer_account_id, state_before, state_after, request_id
           from audit_log_entries where action = ? and object_id = ?`,
        [ACTION, customer.id],
      )) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      object_type: 'customer_account',
      actor_admin_user_id: TEST_ADMIN_ID,
      impersonated_customer_account_id: null,
      actor_customer_account_id: null,
      state_before: null,
      state_after: null,
    });
    expect(rows[0]!['request_id'], 'the Command Bus stamps the request id').toEqual(expect.any(String));
    expect(
      await h.em().fork().count(PasswordResetToken, { customerAccountId: customer.id, consumedAt: null }),
    ).toBe(1);
  });

  it('counts every operator request in the customer’s reset throttle and answers 429 past it', async () => {
    const customer = await createCustomer();
    for (let i = 0; i < RESET_THRESHOLD; i += 1) {
      const res = await requestByOperator(customer.id);
      expect(res.statusCode, `request ${i + 1}: ${res.body}`).toBe(200);
    }

    const refused = await requestByOperator(customer.id);
    expect(refused.statusCode, refused.body).toBe(429);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('CUSTOMER_AUTHENTICATION_THROTTLED');

    expect(await entriesFor(customer.id)).toHaveLength(RESET_THRESHOLD);
    expect(await h.em().fork().count(PasswordResetToken, { customerAccountId: customer.id })).toBe(RESET_THRESHOLD);
    expect(
      await h.em().fork().count(PasswordResetToken, { customerAccountId: customer.id, consumedAt: null }),
    ).toBe(1);
  });

  it('shares the budget with the customer’s own storefront requests', async () => {
    const customer = await createCustomer();
    for (let i = 0; i < RESET_THRESHOLD - 1; i += 1) {
      const res = await requestBySelfService(customer.email.toUpperCase());
      expect(res.statusCode, `storefront request ${i + 1}: ${res.body}`).toBe(202);
    }
    expect((await requestByOperator(customer.id)).statusCode).toBe(200);

    const refused = await requestByOperator(customer.id);
    expect(refused.statusCode, refused.body).toBe(429);
    expect(await entriesFor(customer.id)).toHaveLength(1);
  });
});
