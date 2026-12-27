import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type CustomerAccountMemberCommandPort,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import {
  EmailVerificationService,
  type EmailVerificationJoinRequests,
} from '../../../../packages/modules/organizations/src/backend/services/email-verification-service.js';

/**
 * Issue #2128 — the e-mail verification is **one** Command over a real
 * database: `organization.email_verified` runs the account's stamp
 * (`customer_account.email_verified`), consumes the token under a row lock and runs the
 * registrant's join-request submit (`organization.join_request.submit`) as its
 * children, so the stamp, the submit, the token, the three entries and the one
 * `organization.verified.v1` event commit together or not at all.
 *
 * Two clicks on one link at the same moment: the second waits on the account's
 * row (Postgres shows it waiting on a lock) and, once the first commits, finds
 * the token consumed and answers as the first did with nothing written — no
 * second stamp entry, no second submit, no second event.
 *
 * The service is built here on the composed ports and bus, with the
 * join-request seam wrapped so a test can fail or hold the run **after** every
 * child has written; the composed route is `contract/organizations/email-verify.test.ts`.
 */
const POLICY = 'organizations.registration.conflict_policy';
const PASSWORD = 'a-very-strong-password-2128!';
const ACTIONS = ['organization.email_verified', 'customer_account.email_verified', 'organization.join_request.submit'] as const;

describe('e-mail verification as one Command (issue #2128)', () => {
  let h: BackendServerHandle;
  let joinRequests: EmailVerificationJoinRequests;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const asAnonymous = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: e-mail verification command', fn);
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;

  function serviceWith(seam: EmailVerificationJoinRequests): EmailVerificationService {
    return new EmailVerificationService({
      emFactory: () => h.em().fork(),
      commandBus: h.container.resolve<CommandBus>('commandBus'),
      accounts: {
        read: h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort'),
        commands: h.container.resolve<CustomerAccountMemberCommandPort>('customerAccountMemberCommandPort'),
      },
      joinRequests: seam,
    });
  }

  /** A registration on an existing company's tax ID: an unverified account, a request awaiting confirmation, a token. */
  async function registrant(): Promise<{ token: string; accountId: string; organizationId: string; requestId: string }> {
    const company = await seedAdHocOrganization(h.em().fork(), `Verify company ${stamp} ${seq++}`);
    const email = `verify-2128-${stamp}-${seq++}@example.test`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        organization: {
          name: `Verify typed ${stamp}`,
          taxId: company.taxId,
          registeredAddress: { street: 'ul. Weryfikacyjna 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        },
        firstUser: { email, password: PASSWORD, firstName: 'Reg', lastName: 'Istrant' },
        acceptedTermsVersion: '1.0.0',
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const { token } = (await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-verification-token' })).json() as { token: string };
    const [account] = await sql<Array<{ id: string; organization_id: string }>>(
      `select "id", "organization_id" from "customer_accounts" where "email" = ?`,
      [email],
    );
    const [request] = await sql<Array<{ id: string; state: string }>>(
      `select "id", "state" from "organization_join_requests" where "customer_account_id" = ?`,
      [account!.id],
    );
    expect(request!.state).toBe('awaiting_email_confirmation');
    return { token, accountId: account!.id, organizationId: account!.organization_id, requestId: request!.id };
  }

  /** What the database holds for one registrant after the runs. */
  async function state(r: { accountId: string; organizationId: string; requestId: string }) {
    const [account] = await sql<Array<{ email_verified_at: Date | null }>>(
      `select "email_verified_at" from "customer_accounts" where "id" = ?`,
      [r.accountId],
    );
    const [token] = await sql<Array<{ consumed_at: Date | null }>>(
      `select "consumed_at" from "email_verification_tokens" where "customer_account_id" = ?`,
      [r.accountId],
    );
    const requests = await sql<Array<{ state: string }>>(
      `select "state" from "organization_join_requests" where "customer_account_id" = ?`,
      [r.accountId],
    );
    const entries = await sql<Array<{ action: string; object_id: string }>>(
      `select "action", "object_id" from "audit_log_entries" where "action" in (?, ?, ?) and "object_id" in (?, ?, ?) order by "action"`,
      [...ACTIONS, r.organizationId, r.accountId, r.requestId],
    );
    return {
      stamped: account!.email_verified_at !== null,
      consumed: token!.consumed_at !== null,
      requests: requests.map((row) => row.state),
      entries: entries.map((row) => [row.action, row.object_id]),
    };
  }

  /** Returns once `count` transactions wait on an account's row, never for an unrelated lock wait. */
  async function waitForAccountRow(count: number): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      const [row] = await sql<Array<{ n: number }>>(
        `select count(*)::int as "n" from pg_stat_activity where "datname" = current_database() and "wait_event_type" = 'Lock' and "query" ilike '%"customer_accounts"%for update%'`,
      );
      if (row!.n >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`fewer than ${count} transactions waited on the account’s row`);
  }

  function verifiedEvents(): { seen: Array<{ customerAccountId: string }>; off: () => void } {
    const seen: Array<{ customerAccountId: string }> = [];
    const off = h.eventBus.on('organization.verified.v1' as never, (payload: unknown) => {
      seen.push(payload as { customerAccountId: string });
    });
    return { seen, off };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.settings.adminService.setValueForAllChannels(POLICY, 'join_request', null, { actorAdminUserId: null });
    joinRequests = h.container.resolve<EmailVerificationJoinRequests>('organizationJoinRequestPort');
  });

  afterAll(async () => {
    await h.settings.adminService.setValueForAllChannels(POLICY, 'refuse', null, { actorAdminUserId: null });
    await teardownBackendServer(h);
  });

  it('commits the stamp, the submit, the token, three entries and one event together', async () => {
    const r = await registrant();
    const events = verifiedEvents();
    try {
      const result = await asAnonymous(() => serviceWith(joinRequests).verify(r.token));
      expect(result).toMatchObject({ organizationId: r.organizationId, customerAccountId: r.accountId });
    } finally {
      events.off();
    }

    expect(await state(r)).toEqual({
      stamped: true,
      consumed: true,
      requests: ['pending'],
      entries: [
        ['customer_account.email_verified', r.accountId],
        ['organization.email_verified', r.organizationId],
        ['organization.join_request.submit', r.requestId],
      ],
    });
    expect(events.seen.filter((event) => event.customerAccountId === r.accountId)).toHaveLength(1);
  });

  it('a step failing after every child wrote rolls every step back, and the link still works', async () => {
    const r = await registrant();
    const events = verifiedEvents();
    try {
      const failing: EmailVerificationJoinRequests = {
        submitOpenWithin: async (ctx, customerAccountId) => {
          await joinRequests.submitOpenWithin(ctx, customerAccountId);
          throw new Error('injected failure after the submit');
        },
      };
      await expect(asAnonymous(() => serviceWith(failing).verify(r.token))).rejects.toThrow('injected failure after the submit');

      // Nothing committed: the account is not stamped, the request still waits,
      // the token is open, no entry and no event.
      expect(await state(r)).toEqual({ stamped: false, consumed: false, requests: ['awaiting_email_confirmation'], entries: [] });
      expect(events.seen.filter((event) => event.customerAccountId === r.accountId)).toHaveLength(0);

      // The registrant follows the same link again.
      await asAnonymous(() => serviceWith(joinRequests).verify(r.token));
    } finally {
      events.off();
    }
    expect(await state(r)).toMatchObject({ stamped: true, consumed: true, requests: ['pending'] });
    expect(events.seen.filter((event) => event.customerAccountId === r.accountId)).toHaveLength(1);
  });

  it('two simultaneous clicks: one verifies, the other gets the same answer and writes nothing', async () => {
    const r = await registrant();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    let first = true;
    // The first click is held inside its transaction after every child wrote
    // and the token was claimed; the second click arrives meanwhile.
    const holdFirst: EmailVerificationJoinRequests = {
      submitOpenWithin: async (ctx, customerAccountId) => {
        await joinRequests.submitOpenWithin(ctx, customerAccountId);
        if (!first) return;
        first = false;
        held();
        await gate;
      },
    };
    const service = serviceWith(holdFirst);
    const events = verifiedEvents();
    try {
      const winner = asAnonymous(() => service.verify(r.token));
      await holding;
      const loser = asAnonymous(() => service.verify(r.token));
      void loser.catch(() => undefined);
      await waitForAccountRow(1);
      release();

      const verified = await winner;
      expect(verified).toMatchObject({ organizationId: r.organizationId, customerAccountId: r.accountId });
      await expect(loser).resolves.toEqual(verified);
    } finally {
      release();
      events.off();
    }

    // One of each: no duplicate entry, no second submit, one event.
    expect(await state(r)).toEqual({
      stamped: true,
      consumed: true,
      requests: ['pending'],
      entries: [
        ['customer_account.email_verified', r.accountId],
        ['organization.email_verified', r.organizationId],
        ['organization.join_request.submit', r.requestId],
      ],
    });
    expect(events.seen.filter((event) => event.customerAccountId === r.accountId)).toHaveLength(1);
  });

  it('a password reset and a click at the same moment verify the account once, and both succeed', async () => {
    const r = await registrant();
    const [account] = await sql<Array<{ email: string }>>(`select "email" from "customer_accounts" where "id" = ?`, [r.accountId]);
    const service = serviceWith(joinRequests);
    const events = verifiedEvents();
    // Holds the account's row until both Commands wait for it: each has read the account as unverified by then.
    const em = h.em().fork();
    await em.begin();
    try {
      await em.getConnection().execute(`select 1 from "customer_accounts" where "id" = ? for update`, [r.accountId], 'all', em.getTransactionContext());
      const both = Promise.all([
        asAnonymous(() => service.verify(r.token)),
        asAnonymous(() => service.verifyFromPasswordReset({ customerAccountId: r.accountId, provenEmail: account!.email })),
      ]);
      void both.catch(() => undefined);
      await waitForAccountRow(2);
      await em.commit();
      const [clicked, reset] = await both;
      expect(clicked).toMatchObject({ organizationId: r.organizationId, customerAccountId: r.accountId });
      expect(reset).toBe(true);
    } finally {
      if (em.isInTransaction()) await em.rollback();
      events.off();
    }

    expect(await state(r)).toEqual({
      stamped: true,
      consumed: true,
      requests: ['pending'],
      entries: [
        ['customer_account.email_verified', r.accountId],
        ['organization.email_verified', r.organizationId],
        ['organization.join_request.submit', r.requestId],
      ],
    });
    expect(events.seen.filter((event) => event.customerAccountId === r.accountId)).toHaveLength(1);
  });
});
