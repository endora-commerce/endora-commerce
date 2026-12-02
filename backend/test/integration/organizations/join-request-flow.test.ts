import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount, type Organization } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';

/**
 * `specs/191-membership-join-requests/` T059 (SC-002, SC-005, SC-009) — the
 * whole flow over HTTP and the real outbox drain:
 *
 * register on an existing tax ID (`202`) → confirm the address → the company's
 * administrators are e-mailed through the drained `afterCommit` row → an
 * administrator signs in, lists the request and approves it → the registrant
 * is e-mailed, and their next authenticated request is scoped to the company
 * with the granted role. A second run: a roll-up administrator approves into
 * a branch, and the registrant's next request is scoped to the branch.
 */
const POLICY = 'organizations.registration.conflict_policy';
const PASSWORD = 'a-very-strong-password-191!';

describe('join request end to end (191 T059)', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;

  const drainOutbox = async (): Promise<void> => {
    const { PostgresOutboxStore, runCommandOutboxDrainTick } = await import('@endora-commerce/platform/composition');
    const say = (context: unknown, message?: string) => console.warn('[drainOutbox]', message ?? '', JSON.stringify(context));
    const log = { info: () => undefined, warn: say, error: say, debug: () => undefined } as never;
    await runCommandOutboxDrainTick({ store: new PostgresOutboxStore(() => h.orm.em.fork() as EntityManager), handlers: h.commandHookRegistry, log });
  };

  async function login(email: string): Promise<{ b2b_session: string }> {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/auth/customer/login', payload: { email, password: PASSWORD } });
    expect(res.statusCode, res.body).toBe(200);
    return { b2b_session: res.cookies.find((cookie) => cookie.name === 'b2b_session')!.value };
  }

  async function administrator(organization: Organization, rollup: boolean): Promise<string> {
    const em = h.em().fork();
    const email = `jr-flow-admin-${stamp}-${seq++}@example.test`;
    em.create(CustomerAccount, {
      organizationId: organization.id,
      organizationRoleId: await predefinedRoleIdOf(em, organization.id, 'administrator'),
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Ada',
      lastName: 'Admin',
      emailVerifiedAt: new Date(),
      subtreeRollupEnabled: rollup,
    });
    await em.flush();
    return email;
  }

  /** Registers on `taxId`, confirms the address, and answers the registrant's e-mail. */
  async function registerAndConfirm(taxId: string): Promise<string> {
    const email = `jr-flow-registrant-${stamp}-${seq++}@example.test`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: {
        organization: {
          name: `Flow typed ${stamp}`,
          taxId,
          registeredAddress: { street: 'ul. Przepływu 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        },
        firstUser: { email, password: PASSWORD, firstName: 'Reg', lastName: 'Istrant' },
        acceptedTermsVersion: '1.0.0',
        joinRequestNote: 'Please add me',
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    const { token } = (await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-verification-token' })).json() as { token: string };
    const verified = await h.app.inject({ method: 'POST', url: '/api/v1/auth/email-verification/verify', payload: { token } });
    expect(verified.statusCode, verified.body).toBe(200);
    return email;
  }

  const sentTo = (email: string, code: string) => mailer.sent.filter((m) => m.to === email && m.meta?.['kind'] === code);

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer });
    await h.settings.adminService.setValueForAllChannels(POLICY, 'join_request', null, { actorAdminUserId: null });
  });

  afterAll(async () => {
    await h.settings.adminService.setValueForAllChannels(POLICY, 'refuse', null, { actorAdminUserId: null });
    await teardownBackendServer(h);
  });

  it('register → confirm → administrators e-mailed → approve → the registrant is scoped to the company with the role', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Flow company ${stamp} ${seq++}`);
    const adminEmail = await administrator(company, false);
    const registrantEmail = await registerAndConfirm(company.taxId!);

    // The submit's `afterCommit` row, delivered by the real drain.
    expect(sentTo(adminEmail, 'organization_join_request_received')).toHaveLength(0);
    await drainOutbox();
    expect(sentTo(adminEmail, 'organization_join_request_received')).toHaveLength(1);

    // The registrant follows their request.
    const registrant = await login(registrantEmail);
    const own = await h.app.inject({ method: 'GET', url: '/api/v1/me/join-request', cookies: registrant });
    expect(own.json().data).toMatchObject({ state: 'pending', note: 'Please add me', requestedTaxId: company.taxId });

    // The administrator decides.
    const admin = await login(adminEmail);
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/organizations/mine/join-requests', cookies: admin });
    expect(list.statusCode, list.body).toBe(200);
    const [pending] = list.json().data as Array<{ id: string; version: number; registrant: { email: string } }>;
    expect(pending!.registrant.email).toBe(registrantEmail);
    const approved = await h.app.inject({
      method: 'POST',
      url: `/api/v1/organizations/mine/join-requests/${pending!.id}/approve`,
      cookies: admin,
      payload: { expectedVersion: pending!.version },
    });
    expect(approved.statusCode, approved.body).toBe(200);

    await drainOutbox();
    expect(sentTo(registrantEmail, 'organization_join_request_approved')).toHaveLength(1);

    // SC-002, SC-005 — the same session, now in the company with its Member role.
    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me', cookies: registrant });
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json().data.organization.id).toBe(company.id);
    expect(me.json().data.customerAccount.organizationRole).toMatchObject({ id: await predefinedRoleIdOf(h.em().fork(), company.id, 'member') });
  });

  it('a roll-up administrator approves into a branch: the registrant is scoped to the branch (SC-009)', async () => {
    const company = await seedAdHocOrganization(h.em().fork(), `Flow root ${stamp} ${seq++}`);
    const branch = await seedAdHocOrganization(h.em().fork(), `Flow branch ${stamp} ${seq++}`, { parent: company });
    const adminEmail = await administrator(company, true);
    const registrantEmail = await registerAndConfirm(company.taxId!);
    await drainOutbox();
    expect(sentTo(adminEmail, 'organization_join_request_received')).toHaveLength(1);

    const admin = await login(adminEmail);
    const [pending] = (await h.app.inject({ method: 'GET', url: '/api/v1/organizations/mine/join-requests', cookies: admin })).json().data as Array<{
      id: string;
      version: number;
    }>;
    const placements = await h.app.inject({ method: 'GET', url: `/api/v1/organizations/mine/join-requests/${pending!.id}/placements`, cookies: admin });
    const items = placements.json().data.items as Array<{ organizationId: string; defaultOrganizationRoleId: string }>;
    expect(items.map((item) => item.organizationId)).toEqual([company.id, branch.id]);

    const approved = await h.app.inject({
      method: 'POST',
      url: `/api/v1/organizations/mine/join-requests/${pending!.id}/approve`,
      cookies: admin,
      payload: { placementOrganizationId: branch.id, organizationRoleId: items[1]!.defaultOrganizationRoleId, expectedVersion: pending!.version },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    await drainOutbox();
    expect(sentTo(registrantEmail, 'organization_join_request_approved')).toHaveLength(1);

    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me', cookies: await login(registrantEmail) });
    expect(me.json().data.organization.id).toBe(branch.id);
  });
});
