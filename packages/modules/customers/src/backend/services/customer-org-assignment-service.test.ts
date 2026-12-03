import { describe, expect, it } from 'vitest';
import type {
  CustomerAccountReadPort,
  CustomerAccountRecord,
  MembershipChangeInput,
  MembershipChangeResult,
  MembershipDetachInput,
  MembershipPort,
  OrganizationDetailsPort,
  OrganizationRecord,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CustomerAuthorityService } from './customer-authority-service.js';
import { CustomerOrgAssignmentService } from './customer-org-assignment-service.js';

/**
 * `specs/191-membership-join-requests/` T022, T027 (`contracts/membership-port.md`
 * §6) — the operator's *assign* and *unassign* run `membershipPort` with
 * `source: 'operator'`; both keep their authority check, *assign* keeps the
 * administrator-travels role rule (spec 170 PR-11), and the last-administrator
 * refusal is the membership Command's alone (research R-5).
 */

const ACCOUNT = '00000000-0000-4000-8000-000000191f01';
const COMPANY = '00000000-0000-4000-8000-000000191f02';
const OTHER = '00000000-0000-4000-8000-000000191f03';
const PERSONAL = '00000000-0000-4000-8000-000000191f04';
const COMPANY_ADMIN = '00000000-0000-4000-8000-000000191f05';
const OTHER_ADMIN = '00000000-0000-4000-8000-000000191f06';
const OTHER_MEMBER = '00000000-0000-4000-8000-000000191f07';
const ADMIN = { adminUserId: '00000000-0000-4000-8000-000000191f08', isPlatformAdmin: false };

function harness(options: { roleId?: string; allowed?: boolean; refuse?: HttpError } = {}) {
  const customer = { id: ACCOUNT, organizationId: COMPANY, organizationRoleId: options.roleId ?? COMPANY_ADMIN } as CustomerAccountRecord;
  const calls: Array<{ method: string; input: MembershipChangeInput | MembershipDetachInput }> = [];
  const answer = (toOrganizationId: string): MembershipChangeResult => ({
    customerAccount: { ...customer, organizationId: toOrganizationId },
    fromOrganizationId: COMPANY,
    toOrganizationId,
    organizationRoleId: OTHER_MEMBER,
    mode: 'move',
    changed: true,
  });
  const membership: Pick<MembershipPort, 'changeOrganization' | 'detachToPersonal'> = {
    changeOrganization: async (input) => {
      calls.push({ method: 'changeOrganization', input });
      if (options.refuse) throw options.refuse;
      return answer(input.organizationId);
    },
    detachToPersonal: async (input) => {
      calls.push({ method: 'detachToPersonal', input });
      if (options.refuse) throw options.refuse;
      return answer(PERSONAL);
    },
  };
  const organizations = {
    findById: async (id: string) => ({ id, isPersonal: id === PERSONAL }) as OrganizationRecord,
  } as unknown as OrganizationDetailsPort;
  const roles: Record<string, Record<'administrator' | 'member', string>> = {
    [COMPANY]: { administrator: COMPANY_ADMIN, member: 'company-member' },
    [OTHER]: { administrator: OTHER_ADMIN, member: OTHER_MEMBER },
  };
  const service = new CustomerOrgAssignmentService(
    { findById: async () => customer } as unknown as CustomerAccountReadPort,
    membership,
    organizations,
    { canManageCustomer: async () => options.allowed ?? true } as unknown as CustomerAuthorityService,
    { predefinedRoleId: async (organizationId, kind) => roles[organizationId]![kind] },
    { setCustomerGroup: async () => customer },
  );
  return { service, calls };
}

describe('CustomerOrgAssignmentService runs membershipPort (191 T027)', () => {
  it('assign moves a company administrator in as the target’s Administrator, source operator', async () => {
    const h = harness();
    const moved = await h.service.assign(ACCOUNT, OTHER, ADMIN);
    expect(moved.organizationId).toBe(OTHER);
    expect(h.calls).toEqual([
      {
        method: 'changeOrganization',
        input: { customerAccountId: ACCOUNT, organizationId: OTHER, organizationRoleId: OTHER_ADMIN, source: 'operator' },
      },
    ]);
  });

  it('assign moves anyone else in as the target’s Member', async () => {
    const h = harness({ roleId: 'company-member' });
    await h.service.assign(ACCOUNT, OTHER, ADMIN);
    expect(h.calls[0]?.input).toMatchObject({ organizationRoleId: OTHER_MEMBER });
  });

  /**
   * Issue #2147 — only the owner may join a personal Organization (#1407), so
   * an assign into one is the owner coming back: the role is the membership
   * Command's default for it (the provisioned Administrator), not Member.
   */
  it('assign into a personal Organization names no role, so the owner gets the provisioned one back', async () => {
    const h = harness({ roleId: 'company-member' });
    await h.service.assign(ACCOUNT, PERSONAL, ADMIN);
    expect(h.calls).toEqual([
      { method: 'changeOrganization', input: { customerAccountId: ACCOUNT, organizationId: PERSONAL, source: 'operator' } },
    ]);
  });

  it('unassign runs detachToPersonal, source operator, and answers the moved account', async () => {
    const h = harness();
    const moved = await h.service.unassign(ACCOUNT, ADMIN);
    expect(moved.organizationId).toBe(PERSONAL);
    expect(h.calls).toEqual([{ method: 'detachToPersonal', input: { customerAccountId: ACCOUNT, source: 'operator' } }]);
  });

  it('the last-administrator refusal is the Command’s, passed through unchanged', async () => {
    const refusal = new HttpError(409, 'ORG_OWNER_DEPLETION', 'The organization would be left without an administrator.');
    const h = harness({ refuse: refusal });
    await expect(h.service.unassign(ACCOUNT, ADMIN)).rejects.toBe(refusal);
    expect(h.calls).toHaveLength(1);
  });

  it('keeps the authority check: no move when the actor may not manage the customer', async () => {
    const h = harness({ allowed: false });
    await expect(h.service.assign(ACCOUNT, OTHER, ADMIN)).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    await expect(h.service.unassign(ACCOUNT, ADMIN)).rejects.toMatchObject({ statusCode: 403 });
    expect(h.calls).toEqual([]);
  });
});
