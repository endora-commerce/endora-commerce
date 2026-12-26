import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CustomerAccountCommandPort, CustomerPasswordResetPort } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';

/**
 * Issue #3174 — a completed password reset verifies the address its link was
 * sent to, as the verification link of that address does: the same Command, so
 * a request to join a company that waits for the address is submitted with it.
 * A link works only while the account has the address it was sent to.
 */
const POLICY = 'organizations.registration.conflict_policy';
const PASSWORD = 'a-very-strong-password-3174!';
const NEXT = 'another-strong-password-3174!';

describe('a completed password reset verifies the e-mail address (issue #3174)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;
  const resets = () => h.container.resolve<CustomerPasswordResetPort>('passwordResetService');

  async function registrant(): Promise<{ id: string; organizationId: string; email: string }> {
    const company = await seedAdHocOrganization(h.em().fork(), `Reset company ${stamp} ${seq++}`);
    const email = `reset-3174-${stamp}-${seq++}@example.test`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        organization: {
          name: `Reset typed ${stamp}`,
          taxId: company.taxId,
          registeredAddress: { street: 'ul. Resetowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        },
        firstUser: { email, password: PASSWORD, firstName: 'Reg', lastName: 'Istrant' },
        acceptedTermsVersion: '1.0.0',
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const [row] = await sql<Array<{ id: string; organization_id: string }>>(
      `select "id", "organization_id" from "customer_accounts" where "email" = ?`,
      [email],
    );
    return { id: row!.id, organizationId: row!.organization_id, email };
  }

  const confirm = async (token: string, newPassword = NEXT) =>
    (await h.app.inject({ method: 'POST', url: '/api/v1/auth/password-reset/confirm', payload: { token, newPassword } })).statusCode;

  const click = async (token: string) =>
    (await h.app.inject({ method: 'POST', url: '/api/v1/auth/email-verification/verify', payload: { token } })).statusCode;
  const verificationToken = async () =>
    ((await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-verification-token' })).json() as { token: string }).token;
  /** Starts two requests while another transaction holds the account's row, and lets it go once both wait for it. */
  async function whileAccountIsHeld<T>(accountId: string, start: () => Promise<T>): Promise<T> {
    const em = h.em().fork();
    await em.begin();
    try {
      await em.getConnection().execute(`select 1 from "customer_accounts" where "id" = ? for update`, [accountId], 'all', em.getTransactionContext());
      const both = start();
      void both.catch(() => undefined);
      await vi.waitFor(
        async () => {
          const [row] = await sql<Array<{ n: number }>>(
            `select count(*)::int as "n" from pg_stat_activity where "datname" = current_database() and "wait_event_type" = 'Lock' and "query" ilike '%"customer_accounts"%for update%'`,
          );
          expect(row!.n).toBe(2);
        },
        { timeout: 10_000, interval: 50 },
      );
      await em.commit();
      return await both;
    } finally {
      if (em.isInTransaction()) await em.rollback();
    }
  }

  /** The accounts `organization.verified.v1` named while `run` ran. */
  async function verifiedDuring(run: () => Promise<void>): Promise<string[]> {
    const seen: string[] = [];
    const off = h.eventBus.on('organization.verified.v1' as never, (payload: unknown) => {
      seen.push((payload as { customerAccountId: string }).customerAccountId);
    });
    try {
      await run();
    } finally {
      off();
    }
    return seen;
  }

  async function state(account: { id: string; organizationId: string }) {
    const [row] = await sql<Array<{ email_verified_at: Date | null; password_set_at: Date | null }>>(
      `select "email_verified_at", "password_set_at" from "customer_accounts" where "id" = ?`,
      [account.id],
    );
    const requests = await sql<Array<{ state: string }>>(
      `select "state" from "organization_join_requests" where "customer_account_id" = ?`,
      [account.id],
    );
    const entries = await sql<Array<{ action: string }>>(
      `select "action" from "audit_log_entries" where "object_id" in (?, ?) and "action" in ('customer_account.password_reset', 'customer_account.email_verified', 'organization.email_verified') order by "action"`,
      [account.id, account.organizationId],
    );
    return { verified: row!.email_verified_at !== null, requests: requests.map((r) => r.state), entries: entries.map((e) => e.action) };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.settings.adminService.setValueForAllChannels(POLICY, 'join_request', null, { actorAdminUserId: null });
  });
  afterAll(async () => {
    await h.settings.adminService.setValueForAllChannels(POLICY, 'refuse', null, { actorAdminUserId: null });
    await teardownBackendServer(h);
  });

  it('verifies the account and submits the request that waited for the address', async () => {
    const account = await registrant();
    expect(await state(account)).toEqual({ verified: false, requests: ['awaiting_email_confirmation'], entries: [] });

    const { rawToken } = await resets().issueResetToken(account.email);
    expect(await confirm(rawToken!)).toBe(200);
    const after = {
      verified: true,
      requests: ['pending'],
      entries: ['customer_account.email_verified', 'customer_account.password_reset', 'organization.email_verified'],
    };
    expect(await state(account)).toEqual(after);

    // Verified already: the next reset sets the password and verifies nothing again.
    const second = await resets().issueResetToken(account.email);
    expect(await confirm(second.rawToken!, PASSWORD)).toBe(200);
    expect((await state(account)).entries).toEqual([
      'customer_account.email_verified',
      'customer_account.password_reset',
      'customer_account.password_reset',
      'organization.email_verified',
    ]);
  });

  it('verifies through the link an administrator had sent, too', async () => {
    const account = await registrant();
    const issued = await resets().issueResetTokenForAccount(account.id);
    expect(issued.recipientEmail).toBe(account.email);
    expect(await confirm(issued.rawToken!)).toBe(200);
    expect((await state(account)).verified).toBe(true);
  });

  it('sets the password and verifies nothing through a link that names no address', async () => {
    const account = await registrant();
    const { rawToken } = await resets().issueResetToken(account.email);
    await sql(`update "password_reset_tokens" set "recipient_proof" = null where "customer_account_id" = ?`, [account.id]);
    expect(await confirm(rawToken!)).toBe(200);
    expect(await state(account)).toEqual({
      verified: false,
      requests: ['awaiting_email_confirmation'],
      entries: ['customer_account.password_reset'],
    });
  });

  it('refuses the link once the account has another address, and accepts one sent to the new address', async () => {
    const account = await registrant();
    const { rawToken } = await resets().issueResetToken(account.email);
    const moved = `moved-${account.email}`;
    await enterSystemScope('test: an administrator changes the address', () =>
      h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort').updateProfile(account.id, { email: moved }),
    );
    const [row] = await sql<Array<{ consumed_at: Date | null }>>(
      `select "consumed_at" from "password_reset_tokens" where "customer_account_id" = ?`,
      [account.id],
    );
    expect(row!.consumed_at).not.toBeNull();
    expect(await confirm(rawToken!)).toBe(400);

    // The digest refuses it by itself as well.
    await sql(`update "password_reset_tokens" set "consumed_at" = null where "customer_account_id" = ?`, [account.id]);
    expect(await confirm(rawToken!)).toBe(400);
    expect((await state(account)).entries).toEqual([]);

    const next = await resets().issueResetToken(moved);
    expect(await confirm(next.rawToken!)).toBe(200);
    expect((await state(account)).verified).toBe(true);
  });

  it('sets a password once: of two requests at once with one link, one succeeds and one entry is written', async () => {
    const account = await registrant();
    const { rawToken } = await resets().issueResetToken(account.email);
    const answers = await whileAccountIsHeld(account.id, () => Promise.all([confirm(rawToken!), confirm(rawToken!, `${NEXT}-second`)]));
    expect([...answers].sort()).toEqual([200, 400]);
    expect((await state(account)).entries).toEqual([
      'customer_account.email_verified',
      'customer_account.password_reset',
      'organization.email_verified',
    ]);
    const signIn = async (password: string) =>
      (await h.app.inject({ method: 'POST', url: '/api/v1/auth/customer/login', payload: { email: account.email, password } })).statusCode;
    const [won, lost] = answers[0] === 200 ? [NEXT, `${NEXT}-second`] : [`${NEXT}-second`, NEXT];
    expect(await signIn(won)).toBe(200);
    expect(await signIn(lost)).toBe(401);
  });

  const ONCE = {
    verified: true,
    requests: ['pending'],
    entries: ['customer_account.email_verified', 'customer_account.password_reset', 'organization.email_verified'],
  };

  it('verifies once: the verification link opened after the reset answers as verified and records nothing', async () => {
    const account = await registrant();
    const link = await verificationToken();
    const { rawToken } = await resets().issueResetToken(account.email);
    const seen = await verifiedDuring(async () => {
      expect(await confirm(rawToken!)).toBe(200);
      expect(await click(link)).toBe(200);
      expect(await click(link)).toBe(200);
    });
    expect(seen).toEqual([account.id]);
    expect(await state(account)).toEqual(ONCE);
  });

  it('verifies once when the reset and the verification link come at the same time', async () => {
    const account = await registrant();
    const link = await verificationToken();
    const { rawToken } = await resets().issueResetToken(account.email);
    const seen = await verifiedDuring(async () => {
      expect(await whileAccountIsHeld(account.id, () => Promise.all([confirm(rawToken!), click(link)]))).toEqual([200, 200]);
    });
    expect(seen).toEqual([account.id]);
    expect(await state(account)).toEqual(ONCE);
  });

  it('stores and records neither the address nor the token beside the proof', async () => {
    const account = await registrant();
    const { rawToken } = await resets().issueResetToken(account.email);
    const [row] = await sql(`select * from "password_reset_tokens" where "customer_account_id" = ?`, [account.id]);
    expect((row as { recipient_proof: string }).recipient_proof).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(account.email);
    expect(JSON.stringify(row)).not.toContain(rawToken!);
  });
});
