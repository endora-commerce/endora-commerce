import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { subscriberDetailSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Organization,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * `specs/196-newsletter-consents/` T083 (FR-031, Principle XI) — a consent
 * record is readable only through its subscriber, under the subscriber's
 * tenant scoping. A sales representative whose reach does not include the
 * subscriber's Organization is answered 404 on its detail — the answer an id
 * that does not exist gets — and meets its records through no route: not the
 * list, not the `missingConsent` filter, not the CSV export.
 */
describe('newsletter consent records stay inside the subscriber’s tenant scope (FR-031)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const repCookie = `stub-s196-rep-${stamp}`;
  const OTHER_REP_ID = randomUUID();
  const ownEmail = `s196-own-${stamp}@scope.test`;
  const otherEmail = `s196-other-${stamp}@scope.test`;
  let ownId: string;
  let otherId: string;

  async function organization(label: string): Promise<string> {
    const em = h.em();
    const org = em.create(Organization, {
      name: `S196 ${label}`,
      taxId: `PL194${label === 'own' ? '1' : '2'}${String(stamp).slice(-7)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Zgody 1', city: 'Warszawa', postalCode: '00-194', country: 'PL' },
    });
    await em.persist(org).flush();
    return org.id;
  }

  async function ownedSubscriber(organizationId: string, email: string): Promise<string> {
    const em = h.em();
    const account = em.create(CustomerAccount, {
      organizationId,
      email: `account-${email}`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Scope',
      lastName: 'Customer',
    });
    await em.persist(account).flush();
    const connection = em.getConnection();
    const [row] = (await connection.execute(
      `insert into newsletter_subscribers (id, email, status, customer_account_id, organization_id, consent_at, created_at, updated_at)
       values (?, ?, 'active', ?, ?, now(), now(), now()) returning id`,
      [randomUUID(), email, account.id, organizationId],
    )) as Array<{ id: string }>;
    await connection.execute(
      `insert into newsletter_subscriber_consents (id, subscriber_id, code, type, text, language, granted_at, source, created_at)
       select gen_random_uuid(), ?, code, type, texts -> 'en-US', 'en-US', now(), 'account', now()
         from newsletter_consent_definitions where code = 'newsletter_marketing'`,
      [row!.id],
    );
    return row!.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    // The admin scope resolution keys on this role code; widen the shared row
    // with the one grant this file needs (as `scoped-empty-explains-itself` does).
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    if (!role) {
      role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['newsletter:read'] });
    } else {
      role.permissions = Array.from(new Set([...role.permissions, 'newsletter:read']));
    }
    await em.persist(role).flush();

    const ownOrg = await organization('own');
    const otherOrg = await organization('other');
    const rep = em.create(AdminUser, {
      email: `s196-rep-${stamp}@audit.local`,
      passwordHash: 'x'.repeat(60),
      adminRoleId: role.id,
      firstName: 'Scope',
      lastName: 'Rep',
    });
    await em.persist(rep).flush();
    // The other Organization is another representative's: an unassigned one is
    // in every representative's reach.
    await em.persist([
      em.create(OrganizationSalesRepAssignment, { organizationId: ownOrg, adminUserId: rep.id }),
      em.create(OrganizationSalesRepAssignment, { organizationId: otherOrg, adminUserId: OTHER_REP_ID }),
    ]).flush();
    ADMIN_COOKIES[repCookie] = { adminUserId: rep.id };

    ownId = await ownedSubscriber(ownOrg, ownEmail);
    otherId = await ownedSubscriber(otherOrg, otherEmail);
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[repCookie];
    if (h) {
      await h.em().getConnection().execute(`delete from newsletter_subscribers where email in (?, ?)`, [ownEmail, otherEmail]);
      await h.em().getConnection().execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [OTHER_REP_ID]);
    }
    await teardownBackendServer(h);
  });

  const asRep = (url: string) => h.app.inject({ method: 'GET', url, cookies: { b2b_session: repCookie } });

  it('answers the detail of a subscriber in reach with its records', async () => {
    const res = await asRep(`/api/v1/admin/newsletter/subscribers/${ownId}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(subscriberDetailSchema.parse(res.json().data).consents.map((record) => record.code)).toEqual([
      'newsletter_marketing',
    ]);
  });

  it('answers 404 for a subscriber out of reach, exactly as for an id that does not exist', async () => {
    const outOfReach = await asRep(`/api/v1/admin/newsletter/subscribers/${otherId}`);
    const missing = await asRep(`/api/v1/admin/newsletter/subscribers/${randomUUID()}`);
    expect(outOfReach.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    const strip = (body: { error: Record<string, unknown> }) => ({ ...body.error, requestId: undefined });
    expect(strip(outOfReach.json())).toEqual(strip(missing.json()));
    expect(outOfReach.body).not.toContain('newsletter_marketing');
  });

  it('shows the out-of-reach subscriber and its records through no list, filter or export', async () => {
    const list = await asRep(`/api/v1/admin/newsletter/subscribers?q=s196-&pageSize=200`);
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain(ownEmail);
    expect(list.body).not.toContain(otherEmail);

    const lacking = await asRep(`/api/v1/admin/newsletter/subscribers?q=s196-&missingConsent=newsletter_marketing&pageSize=200`);
    expect(lacking.statusCode).toBe(200);
    expect(lacking.body).not.toContain(otherEmail);

    const csv = await asRep(`/api/v1/admin/newsletter/subscribers/export?q=s196-`);
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain(ownEmail);
    expect(csv.body).not.toContain(otherEmail);
  });
});
