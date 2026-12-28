import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  acceptInvitationResponseSchema,
  adminOrganizationMemberSchema,
  organizationTaxIdValidationRecordSchema,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Organization,
  OrganizationInvitation,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2470 (a #1382 / #2469 follow-up) — three `organizations` writes each
 * record **one** audit entry, the Command's, written in the write's own
 * transaction (constitution XIII):
 *
 * - adding a member (`POST /api/v1/admin/organizations/:id/members`) records
 *   `customer_accounts`' `customer_account.create`, which names the custom
 *   fields the member was created with by key (option A). The route records no
 *   `customer_account.admin_create` row of its own beside it;
 * - accepting an invitation (`POST /api/v1/organizations/invitations/accept`)
 *   records `organization.invite_accept` against the Organization, beside the
 *   new account's own `customer_account.create`;
 * - a VAT validation (`POST /api/v1/admin/organizations/:id/vat-validations`)
 *   records `organization.tax_id_validation` against the Organization.
 *
 * Every entry carries names and structure only (`specs/conventions/audit-state.md`,
 * D-288): ids, codes, booleans and field names — never an e-mail, a name, a
 * custom-field value, a tax ID or a legal name.
 *
 * The HTTP behaviour is held as it was: the status codes, the response shapes,
 * the `customers:manage` gate, and an Organization outside the operator's reach
 * answering `404` with nothing written.
 */
describe('organizations writes — one Command entry each (#2470)', () => {
  let h: BackendServerHandle;
  const stamp = `${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 100)}`;
  const ADMIN = 'stub-admin-session';
  const READER = `stub-2470-reader-${stamp}`;
  const REP = `stub-2470-rep-${stamp}`;
  const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions';
  const CUSTOM_FIELD = `cf2470_badge_${stamp}`;
  const CUSTOM_VALUE = `S2470-CF-${stamp}`;
  const definitions: string[] = [];
  let seq = 0;
  let orgId: string;
  /** Assigned to another sales representative: outside the representative's reach. */
  let foreignOrgId: string;
  let memberRoleId: string;
  let repRoleId = '';
  let rolePermissionsBefore: string[] | null = null;
  let otherRepId = '';

  const membersUrl = (organizationId: string): string => `/api/v1/admin/organizations/${organizationId}/members`;
  const vatUrl = (organizationId: string): string => `/api/v1/admin/organizations/${organizationId}/vat-validations`;

  const entriesAbout = (objectId: string, action?: string) =>
    h
      .em()
      .fork()
      .find(AuditLogEntry, { objectId, ...(action ? { action } : {}) }, { orderBy: { actedAt: 'asc' } });

  /** A company Organization whose tax ID ends in `suffix` (`…00000` validates with the harness's fake registry). */
  async function organization(name: string, suffix = '00000'): Promise<string> {
    const em = h.em().fork();
    const digits = `${stamp}${(seq++).toString().padStart(2, '0')}`.slice(-5);
    const org = em.create(Organization, {
      name,
      taxId: `PL${digits}${suffix}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(org).flush();
    org.path = `/${org.id}/`;
    await em.flush();
    return org.id;
  }

  function addMember(
    organizationId: string,
    session: string,
    extra: Record<string, unknown> = {},
    email = `m2470-${randomUUID().slice(0, 8)}@example.test`,
  ) {
    return h.app.inject({
      method: 'POST',
      url: membersUrl(organizationId),
      cookies: { b2b_session: session },
      payload: { email, password: 'a-very-strong-password-123!', firstName: 'Sentinelfirst', lastName: 'Sentinellast', ...extra },
    });
  }

  async function accountByEmail(email: string): Promise<CustomerAccount | null> {
    return h.em().fork().findOne(CustomerAccount, { email });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em().fork();
    const readerRole = em.create(AdminRole, {
      code: `org_2470_reader_${stamp}`,
      name: 'org 2470 reader',
      permissions: ['customers:read'],
    });
    await em.persist(readerRole).flush();
    const reader = em.create(AdminUser, {
      email: `org-2470-reader-${stamp}@example.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Reader',
      lastName: 'Only',
      adminRoleId: readerRole.id,
    });
    await em.persist(reader).flush();
    ADMIN_COOKIES[READER] = { adminUserId: reader.id };

    orgId = await organization(`Org writes 2470 ${stamp}`);
    foreignOrgId = await organization(`Org writes 2470 foreign ${stamp}`);
    memberRoleId = await predefinedRoleIdOf(h.em().fork(), orgId, 'member');

    // A sales representative holding `customers:manage`, and another one the
    // foreign Organization is assigned to (#698): out of the first one's reach.
    await withSystemScope('#2470: a sales representative and a foreign Organization', async () => {
      const fork = h.orm.em.fork();
      let role = await fork.findOne(AdminRole, { code: 'sales_representative' });
      const grants = ['customers:read', 'customers:manage'];
      if (!role) {
        role = fork.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
      } else {
        rolePermissionsBefore = [...role.permissions];
        role.permissions = Array.from(new Set([...role.permissions, ...grants]));
      }
      await fork.persist(role).flush();
      repRoleId = role.id;
      const otherRep = fork.create(AdminUser, {
        email: `org-2470-other-rep-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '2470',
        lastName: 'Other',
      });
      const rep = fork.create(AdminUser, {
        email: `org-2470-rep-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '2470',
        lastName: 'Rep',
      });
      await fork.persist([otherRep, rep]).flush();
      otherRepId = otherRep.id;
      await fork
        .persist(fork.create(OrganizationSalesRepAssignment, { organizationId: foreignOrgId, adminUserId: otherRep.id }))
        .flush();
      ADMIN_COOKIES[REP] = { adminUserId: rep.id };
    });

    const res = await h.app.inject({
      method: 'POST',
      url: DEFINITIONS_URL,
      cookies: { b2b_session: ADMIN },
      payload: {
        entityType: 'customer',
        key: CUSTOM_FIELD,
        labelDefault: 'Badge number',
        label: {},
        valueType: 'text',
        required: false,
        audience: 'internal',
        sortOrder: 0,
        config: {},
        carryTo: [],
        options: [],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    definitions.push((res.json().data as { id: string }).id);
  }, 60_000);

  afterAll(async () => {
    for (const id of definitions) {
      await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS_URL}/${id}`, cookies: { b2b_session: ADMIN } });
    }
    delete ADMIN_COOKIES[READER];
    delete ADMIN_COOKIES[REP];
    await h
      .em()
      .getConnection()
      .execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [otherRepId]);
    if (rolePermissionsBefore !== null) {
      const before = rolePermissionsBefore;
      await withSystemScope('#2470: restore the sales representative role', async () => {
        const fork = h.orm.em.fork();
        const role = await fork.findOneOrFail(AdminRole, { id: repRoleId });
        role.permissions = before;
        await fork.flush();
      });
    }
    await teardownBackendServer(h);
  });

  describe('POST /api/v1/admin/organizations/:id/members', () => {
    it('answers 201 with the member and records one customer_account.create entry naming the custom-field keys', async () => {
      const email = `m2470-cf-${stamp}@example.test`;
      const res = await addMember(orgId, ADMIN, { customFieldValues: { [CUSTOM_FIELD]: CUSTOM_VALUE } }, email);
      expect(res.statusCode, res.body).toBe(201);
      const data = adminOrganizationMemberSchema.parse((res.json() as { data: unknown }).data);
      expect(data).toMatchObject({ email, firstName: 'Sentinelfirst', lastName: 'Sentinellast' });
      expect(data.organizationRole).toMatchObject({ id: memberRoleId, kind: 'member' });

      const account = await accountByEmail(email);
      expect(account?.customFieldValues).toEqual({ [CUSTOM_FIELD]: CUSTOM_VALUE });

      const entries = await entriesAbout(data.id);
      expect(entries.map((entry) => entry.action)).toEqual(['customer_account.create']);
      const [entry] = entries;
      expect(entry!.objectType).toBe('customer_account');
      expect(entry!.actorAdminUserId).not.toBeNull();
      expect(entry!.stateBefore ?? null).toBeNull();
      expect(entry!.stateAfter).toEqual({
        changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
        changedCustomFields: [CUSTOM_FIELD],
        organizationRoleId: memberRoleId,
        emailVerified: false,
      });
      // Sentinel: no custom-field value, address, name or Organization in the entry.
      expectNoAuditValues(entries, [CUSTOM_VALUE, email, 'Sentinelfirst', 'Sentinellast', orgId]);
      expect(await h.em().fork().count(AuditLogEntry, { action: 'customer_account.admin_create', objectId: data.id })).toBe(0);
    });

    it('adds no custom-field key to the entry of a member created without custom fields', async () => {
      const res = await addMember(orgId, ADMIN);
      expect(res.statusCode, res.body).toBe(201);
      const { id } = adminOrganizationMemberSchema.parse((res.json() as { data: unknown }).data);
      const entries = await entriesAbout(id);
      expect(entries.map((entry) => entry.action)).toEqual(['customer_account.create']);
      expect(entries[0]!.stateAfter).not.toHaveProperty('changedCustomFields');
    });

    it('refuses an administrator without customers:manage 403 and creates nothing', async () => {
      const email = `m2470-gate-${stamp}@example.test`;
      const res = await addMember(orgId, READER, {}, email);
      expect(res.statusCode, res.body).toBe(403);
      expect(await accountByEmail(email)).toBeNull();
    });

    it('answers an Organization outside the operator’s reach 404 and creates nothing', async () => {
      const email = `m2470-reach-${stamp}@example.test`;
      const res = await addMember(foreignOrgId, REP, {}, email);
      expect(res.statusCode, res.body).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
      expect(await accountByEmail(email)).toBeNull();
    });
  });

  describe('POST /api/v1/organizations/invitations/accept', () => {
    const ACCEPT = '/api/v1/organizations/invitations/accept';
    const PROFILE = { password: 'invited-strong-password-12!', firstName: 'Invfirst', lastName: 'Invlast' };

    /** A pending invitation to the Organization's Member role, seeded with a known token. */
    async function invite(email: string): Promise<string> {
      const token = randomBytes(32).toString('base64url');
      const em = h.em().fork();
      await em
        .persist(
          em.create(OrganizationInvitation, {
            organizationId: orgId,
            invitedByCustomerAccountId: null,
            email,
            organizationRoleId: memberRoleId,
            tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'),
            expiresAt: new Date(Date.now() + 86_400_000),
          }),
        )
        .flush();
      return token;
    }

    it('answers 200 with the account, in the invitation’s Organization, and records one organization.invite_accept entry', async () => {
      const email = `inv2470-${stamp}@example.test`;
      const token = await invite(email);
      const acceptsBefore = (await entriesAbout(orgId, 'organization.invite_accept')).length;

      const res = await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } });
      expect(res.statusCode, res.body).toBe(200);
      const { customerAccount } = acceptInvitationResponseSchema.parse(res.json()).data;
      expect(customerAccount).toMatchObject({ email, organizationRole: { kind: 'member' } });

      // Tenant: the account joins the invitation's Organization, and the
      // invitation is consumed.
      const account = await accountByEmail(email);
      expect(account?.organizationId).toBe(orgId);
      const invitation = await h.em().fork().findOneOrFail(OrganizationInvitation, { organizationId: orgId, email });
      expect(invitation.consumedAt).not.toBeNull();

      const accepts = (await entriesAbout(orgId, 'organization.invite_accept')).slice(acceptsBefore);
      expect(accepts).toHaveLength(1);
      const [entry] = accepts;
      expect(entry!.objectType).toBe('organization');
      expect(entry!.stateBefore ?? null).toBeNull();
      expect(entry!.stateAfter).toEqual({ organizationRoleId: memberRoleId, customerAccountId: account!.id });
      expectNoAuditValues(accepts, [email, PROFILE.firstName, PROFILE.lastName, token]);

      // The account's own entry is the account create's, and only that.
      expect((await entriesAbout(account!.id)).map((e) => e.action)).toEqual(['customer_account.create']);
    });

    it('refuses a token already redeemed 400 and records nothing more', async () => {
      const email = `inv2470-again-${stamp}@example.test`;
      const token = await invite(email);
      expect((await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } })).statusCode).toBe(200);
      const acceptsBefore = (await entriesAbout(orgId, 'organization.invite_accept')).length;

      const again = await h.app.inject({ method: 'POST', url: ACCEPT, payload: { token, ...PROFILE } });
      expect(again.statusCode, again.body).toBe(400);
      expect((again.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.TOKEN_INVALID_OR_EXPIRED);
      expect(await entriesAbout(orgId, 'organization.invite_accept')).toHaveLength(acceptsBefore);
    });
  });

  describe('POST /api/v1/admin/organizations/:id/vat-validations', () => {
    const validations = async (organizationId: string): Promise<number> => {
      const [row] = await h
        .em()
        .getConnection()
        .execute<Array<{ n: string }>>('select count(*) as "n" from "organization_tax_id_validations" where "organization_id" = ?', [
          organizationId,
        ]);
      return Number(row!.n);
    };

    it('answers 200 with the validation and records one organization.tax_id_validation entry, codes only', async () => {
      const org = await h.em().fork().findOneOrFail(Organization, { id: orgId });
      const before = (await entriesAbout(orgId, 'organization.tax_id_validation')).length;

      const res = await h.app.inject({
        method: 'POST',
        url: vatUrl(orgId),
        cookies: { b2b_session: ADMIN },
        payload: { providerHint: 'auto', applyAutoFill: true },
      });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as Record<string, unknown> & { organization: unknown };
      const record = organizationTaxIdValidationRecordSchema.parse(body);
      expect(record).toMatchObject({ provider: 'mf_pl', outcome: 'validated' });
      expect(body.organization).toMatchObject({ id: orgId, legalName: 'Test Legal Co' });

      const entries = (await entriesAbout(orgId, 'organization.tax_id_validation')).slice(before);
      expect(entries).toHaveLength(1);
      const [entry] = entries;
      expect(entry!.objectType).toBe('organization');
      expect(entry!.actorAdminUserId).not.toBeNull();
      expect(entry!.stateBefore ?? null).toBeNull();
      expect(entry!.stateAfter).toEqual({ provider: 'mf_pl', outcome: 'validated', appliedAutoFill: true, changedFields: ['legalName'] });
      expectNoAuditValues(entries, [org.taxId!, 'Test Legal Co']);
    });

    it('refuses an administrator without customers:manage 403 and writes nothing', async () => {
      const before = await validations(orgId);
      const res = await h.app.inject({ method: 'POST', url: vatUrl(orgId), cookies: { b2b_session: READER }, payload: {} });
      expect(res.statusCode, res.body).toBe(403);
      expect(await validations(orgId)).toBe(before);
    });

    it('answers an Organization outside the operator’s reach 404 and writes nothing', async () => {
      const res = await h.app.inject({ method: 'POST', url: vatUrl(foreignOrgId), cookies: { b2b_session: REP }, payload: {} });
      expect(res.statusCode, res.body).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
      expect(await validations(foreignOrgId)).toBe(0);
      expect(await entriesAbout(foreignOrgId, 'organization.tax_id_validation')).toEqual([]);
    });
  });
});
