import { randomUUID } from 'node:crypto';
import type { CustomerAccountCommandPort, OrganizationJoinRequestPort, OrganizationJoinRequestView } from '@endora-commerce/contracts';
import { enterSystemScope, hashPassword } from '@endora-commerce/platform/kernel';
import { CustomerAccount, type Organization } from '../../helpers/package-entities.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/191-membership-join-requests/` WP-5 / WP-6 — the fixtures the
 * join-request route tests share: a company with branches, its administrators
 * (with and without roll-up) and a plain member, each behind a stub session
 * cookie, and registrants whose requests are created through the port as a
 * server-side caller.
 */

export const asSystem = <T>(fn: () => Promise<T>): Promise<T> => enterSystemScope('test: join-request routes', fn);

export interface JoinRequestCompany {
  readonly company: Organization;
  readonly branch: Organization;
  readonly blockedBranch: Organization;
  /** Cookie of a company Administrator without roll-up. */
  readonly administrator: string;
  readonly administratorId: string;
  /** Cookie of a company Administrator with roll-up. */
  readonly rollupAdministrator: string;
  /** Cookie of a plain Member of the company. */
  readonly member: string;
}

export interface JoinRequestFixtures {
  company(label?: string): Promise<JoinRequestCompany>;
  /** A confirmed standalone account in its personal Organization, with a session cookie. */
  registrant(): Promise<{ id: string; organizationId: string; email: string; cookie: string }>;
  /** A `pending` request of `registrantId` to `organizationId`, routed as submit decides. */
  request(registrantId: string, organizationId: string, note?: string): Promise<OrganizationJoinRequestView>;
  sql<T extends object[] = object[]>(query: string, params?: unknown[]): Promise<T>;
}

export function joinRequestFixtures(h: () => BackendServerHandle): JoinRequestFixtures {
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const cookieFor = (customerAccountId: string, organizationId: string): string => {
    const cookie = `stub-join-request-${randomUUID()}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId, organizationId };
    return cookie;
  };

  async function account(organizationId: string, kind: 'administrator' | 'member', rollup = false): Promise<{ id: string; cookie: string }> {
    const em = h().em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
      email: `jr-${kind}-${stamp}-${seq++}@example.test`,
      passwordHash: await hashPassword('a-very-strong-password-191'),
      firstName: kind === 'administrator' ? 'Ada' : 'Mem',
      lastName: 'Fixture',
      subtreeRollupEnabled: rollup,
    });
    await em.persist(row).flush();
    return { id: row.id, cookie: cookieFor(row.id, organizationId) };
  }

  return {
    async company(label = 'Company') {
      const em = h().em().fork();
      const company = await seedAdHocOrganization(em, `JR ${label} ${stamp} ${seq++}`);
      const branch = await seedAdHocOrganization(em, `JR ${label} branch ${stamp} ${seq++}`, { parent: company });
      const blockedBranch = await seedAdHocOrganization(em, `JR ${label} blocked ${stamp} ${seq++}`, { parent: company });
      await em.getConnection().execute(`update "organizations" set "status" = 'blocked' where "id" = ?`, [blockedBranch.id]);
      const administrator = await account(company.id, 'administrator');
      const rollupAdministrator = await account(company.id, 'administrator', true);
      const member = await account(company.id, 'member');
      return {
        company,
        branch,
        blockedBranch,
        administrator: administrator.cookie,
        administratorId: administrator.id,
        rollupAdministrator: rollupAdministrator.cookie,
        member: member.cookie,
      };
    },
    async registrant() {
      const accounts = h().container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
      const email = `jr-registrant-${stamp}-${seq++}@example.test`;
      const created = await asSystem(() =>
        accounts.createStandalone({ email, password: 'a-very-strong-password-191', firstName: 'Reg', lastName: 'Istrant' }),
      );
      await asSystem(() => accounts.markEmailVerified(created.id, { verifiedAt: new Date() }));
      return { id: created.id, organizationId: created.organizationId, email, cookie: cookieFor(created.id, created.organizationId) };
    },
    request(registrantId, organizationId, note) {
      const port = h().container.resolve<OrganizationJoinRequestPort>('organizationJoinRequestPort');
      return asSystem(() => port.requestToJoin({ customerAccountId: registrantId, organizationId, note: note ?? null }));
    },
    sql<T extends object[] = object[]>(query: string, params: unknown[] = []) {
      return h().em().fork().getConnection().execute(query, params) as Promise<T>;
    },
  };
}
