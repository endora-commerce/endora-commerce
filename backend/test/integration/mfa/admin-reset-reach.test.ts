import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AdminRole,
  AdminUser,
  MfaEnrolment,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import {
  ADMIN_COOKIES,
  OTHER_TEST_CUSTOMER_ID,
  OTHER_TEST_ORGANIZATION_ID,
  TEST_CUSTOMER_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * An administrator whose reach is limited to their own organizations resets a
 * buyer's second factor only inside that reach. A buyer outside it is answered
 * 404, exactly like a buyer that does not exist, and their enrolment stays as
 * it was. The same administrator still resets a buyer of their own
 * organization, and an administrator with reach over every organization still
 * resets anyone.
 */

const RESET_URL = (customerId: string) => `/api/v1/admin/customers/${customerId}/mfa/reset`;
const BULK_URL = '/api/v1/admin/mfa/reset-bulk';

describe('mfa — a second-factor reset stays inside the administrator\'s reach', () => {
  const OTHER_REP_ID = randomUUID();
  let h: BackendServerHandle;
  let scopedCookie = '';
  const platformAdmin = { cookies: { b2b_admin_session: 'stub-admin-session' } };

  const enrolmentsOf = async (customerId: string): Promise<number> =>
    withSystemScope('read a buyer\'s enrolments back', async () =>
      h.em().fork().count(MfaEnrolment, { subjectType: 'customer', subjectId: customerId }),
    );

  const enrol = async (customerId: string): Promise<void> =>
    withSystemScope('seed an active enrolment for a buyer', async () => {
      const em = h.em().fork();
      if ((await em.count(MfaEnrolment, { subjectType: 'customer', subjectId: customerId })) > 0) return;
      await em.persist(
        em.create(MfaEnrolment, {
          subjectType: 'customer',
          subjectId: customerId,
          status: 'active',
          secretCiphertext: Buffer.from('ciphertext'),
          secretIv: Buffer.from('iv'),
          secretAuthTag: Buffer.from('tag'),
          confirmedAt: new Date(),
        }),
      ).flush();
    });

  beforeAll(async () => {
    h = await setupBackendServer();

    await withSystemScope('seed a second buyer and an mfa:reset rep scoped to org A only', async () => {
      const em = h.em();
      await seedOtherTestCustomer(em);

      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) {
        role = em.create(AdminRole, {
          code: 'sales_representative',
          name: 'Sales Representative',
          permissions: ['mfa:reset'],
        });
      } else if (!role.permissions.includes('mfa:reset')) {
        role.permissions = [...role.permissions, 'mfa:reset'];
      }
      await em.persist(role).flush();

      const rep = em.create(AdminUser, {
        email: `mfa-reset-reach-rep-${Date.now()}@i.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: 'Reach',
        lastName: 'Rep',
      });
      await em.persist(rep).flush();
      await em.persist([
        em.create(OrganizationSalesRepAssignment, {
          organizationId: TEST_ORGANIZATION_ID,
          adminUserId: rep.id,
        }),
        // An unassigned organization is in every representative's reach, so
        // the foreign one is given to another representative.
        em.create(OrganizationSalesRepAssignment, {
          organizationId: OTHER_TEST_ORGANIZATION_ID,
          adminUserId: OTHER_REP_ID,
        }),
      ]).flush();

      scopedCookie = `stub-mfa-reset-reach-${Date.now()}`;
      ADMIN_COOKIES[scopedCookie] = { adminUserId: rep.id };
    });
  }, 60_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[scopedCookie];
    await h.em().getConnection().execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [OTHER_REP_ID]);
    await teardownBackendServer(h);
  });

  it('answers 404 for a buyer outside the administrator\'s organizations and keeps the enrolment', async () => {
    await enrol(OTHER_TEST_CUSTOMER_ID);
    expect(await enrolmentsOf(OTHER_TEST_CUSTOMER_ID)).toBe(1);

    const res = await h.app.inject({
      method: 'POST',
      url: RESET_URL(OTHER_TEST_CUSTOMER_ID),
      cookies: { b2b_admin_session: scopedCookie },
    });
    expect(res.statusCode, res.body).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe('NOT_FOUND');

    expect(await enrolmentsOf(OTHER_TEST_CUSTOMER_ID)).toBe(1);
  });

  it('answers a buyer that does not exist with the same 404', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: RESET_URL(randomUUID()),
      cookies: { b2b_admin_session: scopedCookie },
    });
    expect(res.statusCode, res.body).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  it('leaves a buyer outside the reach untouched in a bulk reset by ids', async () => {
    await enrol(OTHER_TEST_CUSTOMER_ID);

    const res = await h.app.inject({
      method: 'POST',
      url: BULK_URL,
      cookies: { b2b_admin_session: scopedCookie },
      payload: { customerIds: [OTHER_TEST_CUSTOMER_ID] },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { affected: number } }).data.affected).toBe(0);

    expect(await enrolmentsOf(OTHER_TEST_CUSTOMER_ID)).toBe(1);
  });

  it('answers 404 for a bulk reset of an organization outside the reach', async () => {
    await enrol(OTHER_TEST_CUSTOMER_ID);

    const res = await h.app.inject({
      method: 'POST',
      url: BULK_URL,
      cookies: { b2b_admin_session: scopedCookie },
      payload: { organizationId: OTHER_TEST_ORGANIZATION_ID },
    });
    expect(res.statusCode, res.body).toBe(404);

    expect(await enrolmentsOf(OTHER_TEST_CUSTOMER_ID)).toBe(1);
  });

  it('still resets a buyer of the administrator\'s own organization [the narrowing is not a ban]', async () => {
    await enrol(TEST_CUSTOMER_ID);

    const res = await h.app.inject({
      method: 'POST',
      url: RESET_URL(TEST_CUSTOMER_ID),
      cookies: { b2b_admin_session: scopedCookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { affected: boolean } }).data.affected).toBe(true);
    expect(await enrolmentsOf(TEST_CUSTOMER_ID)).toBe(0);
  });

  it('lets an administrator with reach over every organization reset the foreign buyer', async () => {
    await enrol(OTHER_TEST_CUSTOMER_ID);

    const res = await h.app.inject({
      method: 'POST',
      url: RESET_URL(OTHER_TEST_CUSTOMER_ID),
      ...platformAdmin,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { affected: boolean } }).data.affected).toBe(true);
    expect(await enrolmentsOf(OTHER_TEST_CUSTOMER_ID)).toBe(0);
  });
});
