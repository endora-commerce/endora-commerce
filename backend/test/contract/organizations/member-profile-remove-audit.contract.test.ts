import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminOrganizationMemberSchema } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { AdminRole, AdminUser, CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #1382 (a #1338 follow-up) — the admin member panel's profile edit and
 * removal each record **one** audit entry: the owner's Command
 * (`customer_account.update_profile`, `customer_account.remove_member`),
 * committed with the write and naming the operator. The route records no
 * `customer_account.admin_profile_update` / `.admin_remove` row of its own
 * beside it.
 *
 * The entries carry names and structure only (`specs/conventions/audit-state.md`,
 * D-288): the names of the fields that changed, ids and the role's kind —
 * never the member's e-mail or names, before or after.
 *
 * The HTTP behaviour is held as it was: the status codes, the response shape,
 * the `customers:manage` gate, and a member of another Organization answering
 * `404` with nothing written.
 */
describe('admin member profile PATCH and member DELETE — one Command entry each (#1382)', () => {
  let h: BackendServerHandle;
  const stamp = `${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 1000)}`;
  const READER = `stub-1382-reader-${stamp}`;
  let orgId: string;
  let otherOrgId: string;
  let memberRoleId: string;
  let otherMemberId: string;
  let seq = 0;

  const memberUrl = (organizationId: string, customerAccountId: string): string =>
    `/api/v1/admin/organizations/${organizationId}/members/${customerAccountId}`;

  async function organization(name: string): Promise<string> {
    const em = h.em().fork();
    const org = em.create(Organization, {
      name,
      taxId: `PL1382${stamp}${(seq++).toString().padStart(2, '0')}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(org).flush();
    org.path = `/${org.id}/`;
    await em.flush();
    return org.id;
  }

  async function member(
    organizationId: string,
    kind: 'administrator' | 'member',
    names: { email: string; firstName: string; lastName: string },
  ): Promise<CustomerAccount> {
    const em = h.em().fork();
    const account = em.create(CustomerAccount, {
      organizationId,
      email: names.email,
      passwordHash: 'x',
      firstName: names.firstName,
      lastName: names.lastName,
      organizationRoleId: await predefinedRoleIdOf(em, organizationId, kind),
    });
    await em.persist(account).flush();
    return account;
  }

  const entriesAbout = (objectId: string) =>
    h.em().fork().find(AuditLogEntry, { objectId }, { orderBy: { actedAt: 'asc' } });
  const handRows = (customerAccountId: string) =>
    h.em().fork().count(AuditLogEntry, {
      objectId: customerAccountId,
      action: { $in: ['customer_account.admin_profile_update', 'customer_account.admin_remove'] },
    });
  const live = async (customerAccountId: string): Promise<boolean> =>
    (await h.em().fork().findOneOrFail(CustomerAccount, { id: customerAccountId })).deletedAt == null;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em().fork();
    const role = em.create(AdminRole, {
      code: `member_1382_reader_${stamp}`,
      name: 'member 1382 reader',
      permissions: ['customers:read'],
    });
    await em.persist(role).flush();
    const reader = em.create(AdminUser, {
      email: `member-1382-reader-${stamp}@example.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Reader',
      lastName: 'Only',
      adminRoleId: role.id,
    });
    await em.persist(reader).flush();
    ADMIN_COOKIES[READER] = { adminUserId: reader.id };

    orgId = await organization(`Member writes 1382 ${stamp}`);
    otherOrgId = await organization(`Member writes 1382 other ${stamp}`);
    // An administrator stays, so removing a member is never the last-administrator refusal.
    await member(orgId, 'administrator', {
      email: `admin-1382-${stamp}@example.test`,
      firstName: 'Stays',
      lastName: 'Administrator',
    });
    memberRoleId = await predefinedRoleIdOf(h.em().fork(), orgId, 'member');
    otherMemberId = (
      await member(otherOrgId, 'member', {
        email: `other-1382-${stamp}@example.test`,
        firstName: 'Elsewhere',
        lastName: 'Member',
      })
    ).id;
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[READER];
    await teardownBackendServer(h);
  });

  describe('PATCH …/members/:customerAccountId (profile)', () => {
    it('answers the member and records one customer_account.update_profile entry, names only', async () => {
      const old = { email: `old-1382-${stamp}@example.test`, firstName: 'Oldfirst', lastName: 'Keptlast' };
      const account = await member(orgId, 'member', old);
      const next = { email: `new-1382-${stamp}@example.test`, firstName: 'Newfirst' };

      const res = await h.app.inject({
        method: 'PATCH',
        url: memberUrl(orgId, account.id),
        cookies: { b2b_session: 'stub-admin-session' },
        payload: next,
      });
      expect(res.statusCode, res.body).toBe(200);
      const data = adminOrganizationMemberSchema.parse((res.json() as { data: unknown }).data);
      expect(data).toMatchObject({ id: account.id, email: next.email, firstName: next.firstName, lastName: old.lastName });
      expect(data.organizationRole).toMatchObject({ id: memberRoleId, kind: 'member' });

      const entries = await entriesAbout(account.id);
      expect(entries.map((entry) => entry.action)).toEqual(['customer_account.update_profile']);
      const [entry] = entries;
      expect(entry!.objectType).toBe('customer_account');
      expect(entry!.actorAdminUserId).not.toBeNull();
      expect(entry!.stateBefore ?? null).toBeNull();
      expect(entry!.stateAfter).toEqual({ changedFields: ['email', 'firstName'], valueChangeId: expect.any(String) });
      const recorded = JSON.stringify([entry!.stateBefore, entry!.stateAfter]);
      for (const value of [old.email, old.firstName, old.lastName, next.email, next.firstName]) {
        expect(recorded).not.toContain(value);
      }
      expect(await handRows(account.id)).toBe(0);
    });

    it('refuses a stale expectedUpdatedAt 409 and records nothing', async () => {
      const account = await member(orgId, 'member', {
        email: `stale-1382-${stamp}@example.test`,
        firstName: 'Stale',
        lastName: 'Version',
      });
      const res = await h.app.inject({
        method: 'PATCH',
        url: memberUrl(orgId, account.id),
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { firstName: 'Changed', expectedUpdatedAt: '2000-01-01T00:00:00.000Z' },
      });
      expect(res.statusCode, res.body).toBe(409);
      expect((await h.em().fork().findOneOrFail(CustomerAccount, { id: account.id })).firstName).toBe('Stale');
      expect(await entriesAbout(account.id)).toEqual([]);
    });

    it('answers a member of another Organization 404 and changes nothing', async () => {
      const res = await h.app.inject({
        method: 'PATCH',
        url: memberUrl(orgId, otherMemberId),
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { firstName: 'Reached' },
      });
      expect(res.statusCode, res.body).toBe(404);
      expect((await h.em().fork().findOneOrFail(CustomerAccount, { id: otherMemberId })).firstName).toBe('Elsewhere');
      expect(await entriesAbout(otherMemberId)).toEqual([]);
    });

    it('refuses an administrator without customers:manage 403 and changes nothing', async () => {
      const account = await member(orgId, 'member', {
        email: `gate-1382-${stamp}@example.test`,
        firstName: 'Gated',
        lastName: 'Profile',
      });
      const res = await h.app.inject({
        method: 'PATCH',
        url: memberUrl(orgId, account.id),
        cookies: { b2b_session: READER },
        payload: { firstName: 'Refused' },
      });
      expect(res.statusCode, res.body).toBe(403);
      expect((await h.em().fork().findOneOrFail(CustomerAccount, { id: account.id })).firstName).toBe('Gated');
      expect(await entriesAbout(account.id)).toEqual([]);
    });
  });

  describe('DELETE …/members/:customerAccountId', () => {
    it('answers 204 with no body and records one customer_account.remove_member entry, names only', async () => {
      const names = { email: `gone-1382-${stamp}@example.test`, firstName: 'Removed', lastName: 'Person' };
      const account = await member(orgId, 'member', names);
      const orgEntriesBefore = (await entriesAbout(orgId)).length;

      const res = await h.app.inject({
        method: 'DELETE',
        url: memberUrl(orgId, account.id),
        cookies: { b2b_session: 'stub-admin-session' },
      });
      expect(res.statusCode, res.body).toBe(204);
      expect(res.body).toBe('');
      expect(await live(account.id)).toBe(false);

      // Recorded against the Organization, naming the member by id and its role by id and kind.
      const removals = (await entriesAbout(orgId)).slice(orgEntriesBefore);
      expect(removals.map((entry) => entry.action)).toEqual(['customer_account.remove_member']);
      const [entry] = removals;
      expect(entry!.objectType).toBe('organization');
      expect(entry!.actorAdminUserId).not.toBeNull();
      expect(entry!.stateBefore).toEqual({ customerAccountId: account.id, role: { id: memberRoleId, kind: 'member' } });
      // A stored `null` state reads back as `undefined`.
      expect(entry!.stateAfter ?? null).toBeNull();
      const recorded = JSON.stringify([entry!.stateBefore, entry!.stateAfter]);
      for (const value of Object.values(names)) expect(recorded).not.toContain(value);

      // No second, hand-written row about the member beside it.
      expect(await entriesAbout(account.id)).toEqual([]);
      expect(await handRows(account.id)).toBe(0);
    });

    it('answers a member of another Organization 404 and removes nothing', async () => {
      const orgEntriesBefore = (await entriesAbout(orgId)).length;
      const res = await h.app.inject({
        method: 'DELETE',
        url: memberUrl(orgId, otherMemberId),
        cookies: { b2b_session: 'stub-admin-session' },
      });
      expect(res.statusCode, res.body).toBe(404);
      expect(await live(otherMemberId)).toBe(true);
      expect(await entriesAbout(otherMemberId)).toEqual([]);
      expect(await entriesAbout(orgId)).toHaveLength(orgEntriesBefore);
    });

    it('refuses an administrator without customers:manage 403 and removes nothing', async () => {
      const account = await member(orgId, 'member', {
        email: `kept-1382-${stamp}@example.test`,
        firstName: 'Kept',
        lastName: 'Member',
      });
      const res = await h.app.inject({
        method: 'DELETE',
        url: memberUrl(orgId, account.id),
        cookies: { b2b_session: READER },
      });
      expect(res.statusCode, res.body).toBe(403);
      expect(await live(account.id)).toBe(true);
      expect(await entriesAbout(account.id)).toEqual([]);
    });
  });
});
