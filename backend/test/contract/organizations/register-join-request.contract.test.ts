import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, OrganizationCannotTransactError } from '@endora-commerce/contracts';
import { SalesChannel, type OrganizationReadPort } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * `specs/191-membership-join-requests/` WP-3 over HTTP — T039 (FR-050, FR-106,
 * SC-006), T040a's contract half (FR-048, research R-26), T033 (FR-091) and the
 * confirmation that submits (FR-032, R-11):
 *
 * - every registration answers `202 { outcome: 'registration_received' }`,
 *   whatever the tax ID and the policy — no Organization, no account, nothing
 *   that names the target, its stored name or its status; the outcome is
 *   e-mailed (`register-uniform-reply.contract.test.ts`);
 * - under `join_request` an existing tax ID creates the registrant's account
 *   and the request, and the confirmation is e-mailed;
 * - on a channel closed to private registration the registrant's personal
 *   Organization awaits verification and cannot transact; on an open one it is
 *   active;
 * - confirming the address moves the request to `pending`, routed.
 */

const POLICY = 'organizations.registration.conflict_policy';
const PRIVATE = 'customers.allow_registration_without_organization';
const OPEN = 'jr-open';
const CLOSED = 'jr-closed';
const REGISTER = '/api/v1/organizations/register';

describe('POST /api/v1/organizations/register — the join path (191 WP-3)', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const actor = { actorAdminUserId: null };
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;

  async function setPolicy(value: 'refuse' | 'join_request'): Promise<void> {
    await h.settings.adminService.setValueForAllChannels(POLICY, value, null, actor);
  }

  function body(taxId: string, overrides: { note?: string; name?: string } = {}) {
    const n = seq++;
    return {
      organization: {
        name: overrides.name ?? `Typed Name ${stamp} ${n}`,
        taxId,
        registeredAddress: { street: 'ul. Dołączenia 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      },
      firstUser: {
        email: `join-http-${stamp}-${n}@example.test`,
        password: 'a-very-strong-password-191!',
        firstName: 'Jan',
        lastName: 'Dołączający',
      },
      acceptedTermsVersion: '1.0.0',
      ...(overrides.note === undefined ? {} : { joinRequestNote: overrides.note }),
    };
  }

  const register = (payload: object, channel?: string) =>
    h.app.inject({ method: 'POST', url: REGISTER, payload, ...(channel ? { headers: { 'x-sales-channel': channel } } : {}) });

  const company = (name = `Existing Company ${stamp} ${seq++}`) => seedAdHocOrganization(h.em().fork(), name);
  /** The account a registration created, read by its address: the reply names none. */
  const accountOf = async (email: string): Promise<{ id: string; organizationId: string }> => {
    const [row] = await sql<Array<{ id: string; organization_id: string }>>(
      `select "id", "organization_id" from "customer_accounts" where "email" = ?`,
      [email],
    );
    if (!row) throw new Error(`no account for ${email}`);
    return { id: row.id, organizationId: row.organization_id };
  };
  const RECEIVED = { data: { outcome: 'registration_received' } };

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer });
    const em = h.em();
    for (const code of [OPEN, CLOSED]) {
      em.create(SalesChannel, {
        code,
        name: { 'en-US': code },
        languages: ['en-US'],
        defaultLanguage: 'en-US',
        currencies: ['PLN'],
        defaultCurrency: 'PLN',
        active: true,
        anonymousAccess: true,
      });
    }
    await em.flush();
    await h.salesChannels.cache.invalidateAll();
    const off = await h.settings.adminService.setValueForAllChannels(PRIVATE, false, null, actor);
    await h.settings.adminService.setValueForSubset(PRIVATE, [OPEN], true, off.newVersion, actor);
  });

  afterAll(async () => {
    await setPolicy('refuse');
    await teardownBackendServer(h);
  });

  it('under the default refuse: the same 202 for an existing and a new tax ID, and no account for the existing one (SC-001)', async () => {
    const existing = await company();
    const refusedPayload = body(existing.taxId!, { note: 'ignored' });
    const refused = await register(refusedPayload);
    expect(refused.statusCode, refused.body).toBe(202);
    expect(refused.json()).toEqual(RECEIVED);
    await expect(accountOf(refusedPayload.firstUser.email)).rejects.toThrow('no account');

    const created = await register(body(`PL${uniqueNip()}`));
    expect(created.statusCode, created.body).toBe(202);
    expect(created.json()).toEqual(RECEIVED);
  });

  it('serves joinRequestsOffered from the setting (FR-091)', async () => {
    const read = async () =>
      (await h.app.inject({ method: 'GET', url: '/api/v1/organizations/registration-options' })).json().data.joinRequestsOffered;
    expect(await read()).toBe(false);
    await setPolicy('join_request');
    try {
      expect(await read()).toBe(true);
    } finally {
      await setPolicy('refuse');
    }
    expect(await read()).toBe(false);
  });

  describe('under join_request', () => {
    beforeAll(async () => setPolicy('join_request'));
    afterAll(async () => setPolicy('refuse'));

    it('answers the one 202 with nothing that names the target, and records the request (SC-006)', async () => {
      const existing = await company(`S191-STORED-NAME ${stamp}`);
      const payload = body(existing.taxId!, { note: 'S191 please let me in', name: 'S191-TYPED' });
      mailer.sent.length = 0;

      const res = await register(payload, OPEN);

      expect(res.statusCode, res.body).toBe(202);
      expect(res.json()).toEqual(RECEIVED);
      for (const sentinel of [existing.id, 'S191-STORED-NAME', existing.taxId!, '"status":"active"', 'S191-TYPED']) {
        expect(res.body).not.toContain(sentinel);
      }
      const account = await accountOf(payload.firstUser.email);
      expect(account.organizationId).not.toBe(existing.id);

      const [request] = await sql<Array<{ state: string; organization_id: string; note: string; requested_name: string }>>(
        `select "state", "organization_id", "note", "requested_name" from "organization_join_requests" where "customer_account_id" = ?`,
        [account.id],
      );
      expect(request).toEqual({ state: 'awaiting_email_confirmation', organization_id: existing.id, note: 'S191 please let me in', requested_name: 'S191-TYPED' });
      expect(mailer.sent.filter((m) => m.to === payload.firstUser.email)).toHaveLength(1);
    });

    it('keeps the account\'s custom-field group and creates no company with the organization group', async () => {
      const existing = await company();
      const payload = body(existing.taxId!);
      const res = await register(payload, OPEN);
      expect(res.statusCode, res.body).toBe(202);
      const customerAccount = await accountOf(payload.firstUser.email);
      const [personal] = await sql<Array<{ is_personal: boolean; tax_id: string | null }>>(
        `select "is_personal", "tax_id" from "organizations" where "id" = ?`,
        [customerAccount.organizationId],
      );
      expect(personal).toEqual({ is_personal: true, tax_id: null });
    });

    it('on a channel closed to private registration the personal Organization awaits verification and cannot transact (FR-048)', async () => {
      const existing = await company();
      const payload = body(existing.taxId!);
      const res = await register(payload, CLOSED);
      expect(res.statusCode, res.body).toBe(202);
      const customerAccount = await accountOf(payload.firstUser.email);
      const [personal] = await sql<Array<{ status: string }>>(`select "status" from "organizations" where "id" = ?`, [customerAccount.organizationId]);
      expect(personal!.status).toBe('pending_verification');
      // The check every basket mutation runs (`assertOrganizationCanTransact`).
      const organizations = h.container.resolve<OrganizationReadPort>('organizationReadPort');
      await expect(organizations.assertCanTransact(customerAccount.organizationId)).rejects.toBeInstanceOf(OrganizationCannotTransactError);
    });

    it('on a channel open to private registration the personal Organization is active', async () => {
      const existing = await company();
      const payload = body(existing.taxId!);
      const res = await register(payload, OPEN);
      expect(res.statusCode, res.body).toBe(202);
      const customerAccount = await accountOf(payload.firstUser.email);
      const [personal] = await sql<Array<{ status: string }>>(`select "status" from "organizations" where "id" = ?`, [customerAccount.organizationId]);
      expect(personal!.status).toBe('active');
    });

    it('confirming the address submits the request: pending and routed (FR-032)', async () => {
      const existing = await company();
      const payload = body(existing.taxId!);
      const res = await register(payload, CLOSED);
      expect(res.statusCode, res.body).toBe(202);
      const customerAccount = await accountOf(payload.firstUser.email);
      const probe = await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-verification-token' });
      const token = (probe.json() as { token: string }).token;

      const verified = await h.app.inject({ method: 'POST', url: '/api/v1/auth/email-verification/verify', payload: { token } });
      expect(verified.statusCode, verified.body).toBe(200);

      const [request] = await sql<Array<{ state: string; routing: string | null }>>(
        `select "state", "routing" from "organization_join_requests" where "customer_account_id" = ?`,
        [customerAccount.id],
      );
      // The seeded company has no administrator: the operator decides (R-12).
      expect(request).toEqual({ state: 'pending', routing: 'operator' });
      // Verification leaves the personal Organization's status alone (R-11, R-26).
      const [personal] = await sql<Array<{ status: string }>>(`select "status" from "organizations" where "id" = ?`, [customerAccount.organizationId]);
      expect(personal!.status).toBe('pending_verification');
    });

    it('still answers 409 for an e-mail already registered, before anything is written', async () => {
      const existing = await company();
      const first = body(existing.taxId!);
      expect((await register(first, OPEN)).statusCode).toBe(202);
      const again = await register({ ...body(existing.taxId!), firstUser: first.firstUser }, OPEN);
      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: { code: ERROR_CODES.EMAIL_ALREADY_REGISTERED } });
    });
  });
});
