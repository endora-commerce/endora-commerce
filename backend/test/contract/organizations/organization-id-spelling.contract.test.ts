import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  AdminRole,
  AdminUser,
  Organization,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * Organization ids in requests are compared in one spelling: hyphenated, lower case.
 *
 * The database reads a uuid in others too. An Organization assigned to another sales
 * representative is therefore asked for here in every spelling, and each answer is the one an
 * unknown Organization gets, with no data in it and no row written.
 */
describe('an organization id out of a sales representative’s reach, in every spelling', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-9);
  const REP = `stub-org-spelling-rep-${stamp}`;
  const adminIds: string[] = [];
  let roleId: string;
  let rolePermissionsBefore: string[] | null = null;
  let ownOrgId: string;
  /** Assigned to another representative. */
  let foreignOrgId: string;
  let otherRepEmail: string;

  const ask = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url: `/api/v1/admin${url}`, cookies: { b2b_session: REP }, ...(payload ? { payload } : {}) });
  const countOf = async (table: string, where: string, id: string): Promise<number> => {
    const rows = await h.em().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as n from "${table}" where ${where}`, [id]);
    return rows[0]!.n;
  };
  /** The rows the writes below would leave for the Organization. */
  const written = async (id: string): Promise<number> =>
    (await countOf('credit_limits', '"organization_id" = ?', id)) +
    (await countOf('mfa_organization_policies', '"organization_id" = ?', id)) +
    (await countOf('related_payer_links', '? in ("organization_id", "payer_organization_id")', id));

  const spellings = (id: string): Array<[string, string]> => {
    const digits = id.replaceAll('-', '');
    return [
      ['as stored', id],
      ['upper case', id.toUpperCase()],
      ['no hyphens', digits],
      ['braces', `{${id}}`],
      ['hyphens elsewhere', digits.replace(/(.{4})(?=.)/g, '$1-')],
      ['another string', 'not-an-id'],
    ];
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('organization id spelling: a roll-up sales representative of one organisation tree', async () => {
      const fork = h.orm.em.fork();
      let role = await fork.findOne(AdminRole, { code: 'sales_representative' });
      const grants = [
        'organizations:assign-sales-rep',
        'organizations:rollup',
        'credit_limits:manage',
        'mfa:manage',
        'mfa:reset',
        'related_payers:read',
        'related_payers:manage',
      ];
      if (!role) {
        role = fork.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
      } else {
        rolePermissionsBefore = [...role.permissions];
        role.permissions = Array.from(new Set([...role.permissions, ...grants]));
      }
      await fork.persist(role).flush();
      roleId = role.id;
      const org = (label: string): Organization => {
        // A letter in it, so its upper case differs.
        const id = `a${randomUUID().slice(1)}`;
        return fork.create(Organization, {
          id,
          name: `Id spelling ${stamp} ${label}`,
          taxId: `PL857${label.slice(0, 1).toUpperCase()}${stamp}`,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-857', country: 'PL' },
        });
      };
      const own = org('own');
      await fork.persist(own).flush();
      const foreign = org('foreign');
      await fork.persist(foreign).flush();
      const admin = (label: string): AdminUser =>
        fork.create(AdminUser, {
          email: `org-spelling-${label}-${stamp}@scope.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: role!.id,
          firstName: 'Spelling',
          lastName: label,
        });
      const otherRep = admin('other');
      const rep = admin('rep');
      await fork.persist([otherRep, rep]).flush();
      await fork.persist([
        fork.create(OrganizationSalesRepAssignment, { organizationId: foreign.id, adminUserId: otherRep.id }),
        fork.create(OrganizationSalesRepAssignment, { organizationId: own.id, adminUserId: rep.id }),
      ]).flush();
      adminIds.push(otherRep.id, rep.id);
      otherRepEmail = otherRep.email;
      ownOrgId = own.id;
      foreignOrgId = foreign.id;
      ADMIN_COOKIES[REP] = { adminUserId: rep.id };
    });
  }, 60_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP];
    for (const adminUserId of adminIds) {
      await h
        .em()
        .getConnection()
        .execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [adminUserId]);
    }
    if (rolePermissionsBefore !== null) {
      const before = rolePermissionsBefore;
      await withSystemScope('organization id spelling: restore the sales representative role', async () => {
        const fork = h.orm.em.fork();
        const role = await fork.findOneOrFail(AdminRole, { id: roleId });
        role.permissions = before;
        await fork.flush();
      });
    }
    await teardownBackendServer(h);
  });

  const NOT_FOUND = [ERROR_CODES.NOT_FOUND, ERROR_CODES.CREDIT_LIMIT_NOT_GRANTED] as string[];
  const ROUTES: Array<[string, (id: string) => ReturnType<typeof ask>]> = [
    ['GET …/sales-reps', (id) => ask('GET', `/organizations/${encodeURIComponent(id)}/sales-reps`)],
    ['POST …/credit-limit', (id) => ask('POST', `/organizations/${encodeURIComponent(id)}/credit-limit`, { grantedAmount: 1000, currency: 'PLN' })],
    ['PATCH …/credit-limit', (id) => ask('PATCH', `/organizations/${encodeURIComponent(id)}/credit-limit`, { grantedAmount: 2000 })],
    ['POST …/mfa-policy', (id) => ask('POST', `/organizations/${encodeURIComponent(id)}/mfa-policy`, { enforceTotp: true })],
    ['GET …/related-payers', (id) => ask('GET', `/organizations/${encodeURIComponent(id)}/related-payers`)],
    ['POST …/related-payers', (id) => ask('POST', `/organizations/${encodeURIComponent(id)}/related-payers`, { payerOrganizationId: ownOrgId })],
  ];

  it.each(ROUTES)('%s answers 404 and writes nothing', async (_name, call) => {
    for (const [spelling, id] of spellings(foreignOrgId)) {
      const before = await written(foreignOrgId);
      const res = await call(id);
      expect(res.statusCode, `${spelling}: ${res.body}`).toBe(404);
      expect(NOT_FOUND, spelling).toContain((res.json() as { error: { code: string } }).error.code);
      expect(res.body).not.toContain(otherRepEmail);
      expect(await written(foreignOrgId), spelling).toBe(before);
    }
  });

  it('an id in the body: neither the payer nor the organization of a bulk reset', async () => {
    for (const [spelling, id] of spellings(foreignOrgId).slice(0, 2)) {
      const before = await written(foreignOrgId);
      const link = await ask('POST', `/organizations/${ownOrgId}/related-payers`, { payerOrganizationId: id });
      expect(link.statusCode, `${spelling}: ${link.body}`).toBe(404);
      const reset = await ask('POST', '/mfa/reset-bulk', { organizationId: id });
      expect(reset.statusCode, `${spelling}: ${reset.body}`).toBe(404);
      expect(await written(foreignOrgId), spelling).toBe(before);
    }
  });

  it('the representative’s own Organization answers in either letter case', async () => {
    for (const id of [ownOrgId, ownOrgId.toUpperCase()]) {
      for (const url of [`/organizations/${id}/sales-reps`, `/organizations/${id}/related-payers`]) {
        const res = await ask('GET', url);
        expect(res.statusCode, res.body).toBe(200);
      }
    }
    const policy = await ask('POST', `/organizations/${ownOrgId.toUpperCase()}/mfa-policy`, { enforceTotp: false });
    expect(policy.statusCode, policy.body).toBe(200);
  });
});
