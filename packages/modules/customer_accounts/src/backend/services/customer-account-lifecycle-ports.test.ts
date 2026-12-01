import { describe, expect, it } from 'vitest';
import type { CustomerAccountRecord, MembershipChangeResult, MembershipPort } from '@endora-commerce/contracts';
import { CustomerAccountLifecycleWriteService } from './customer-account-lifecycle-ports.js';

/**
 * `specs/191-membership-join-requests/` T022 (`contracts/membership-port.md`
 * §5) — the two deprecated Organization moves of
 * `customerAccountLifecycleWritePort` run the membership Command through
 * `membershipPort`, with `source: 'operator'` and the ambient actor; their
 * `actorAdminUserId` is ignored. Their one audit entry under the new action is
 * `customer-account-audit-sentinels.test.ts`.
 */

const ACCOUNT = '00000000-0000-4000-8000-000000191e01';
const COMPANY = '00000000-0000-4000-8000-000000191e02';
const PERSONAL = '00000000-0000-4000-8000-000000191e03';
const ROLE = '00000000-0000-4000-8000-000000191e04';
const ADMIN = '00000000-0000-4000-8000-000000191e05';

function service() {
  const calls: Array<{ method: string; input: unknown }> = [];
  const record = { id: ACCOUNT } as CustomerAccountRecord;
  const result = (toOrganizationId: string): MembershipChangeResult => ({
    customerAccount: record,
    fromOrganizationId: COMPANY,
    toOrganizationId,
    organizationRoleId: ROLE,
    mode: 'move',
    changed: true,
  });
  const membership: Pick<MembershipPort, 'changeOrganization' | 'detachToPersonal'> = {
    changeOrganization: async (input) => {
      calls.push({ method: 'changeOrganization', input });
      return result(input.organizationId);
    },
    detachToPersonal: async (input) => {
      calls.push({ method: 'detachToPersonal', input });
      return result(PERSONAL);
    },
  };
  const unused = new Proxy({}, { get: () => () => Promise.reject(new Error('not delegated here')) });
  const lifecycle = new CustomerAccountLifecycleWriteService({ membership, commands: unused as never, reads: unused as never });
  return { lifecycle, calls, record };
}

describe('the deprecated Organization moves delegate to membershipPort (191 T022, T026)', () => {
  it('setOrganization runs changeOrganization with the given role and source operator', async () => {
    const s = service();
    const answer = await s.lifecycle.setOrganization(ACCOUNT, COMPANY, { actorAdminUserId: ADMIN, organizationRoleId: ROLE });
    expect(answer).toBe(s.record);
    expect(s.calls).toEqual([
      { method: 'changeOrganization', input: { customerAccountId: ACCOUNT, organizationId: COMPANY, organizationRoleId: ROLE, source: 'operator' } },
    ]);
  });

  it('detachToPersonalOrganization runs detachToPersonal, which resolves the destination and its role itself', async () => {
    const s = service();
    const answer = await s.lifecycle.detachToPersonalOrganization(ACCOUNT, PERSONAL, { actorAdminUserId: ADMIN, organizationRoleId: ROLE });
    expect(answer).toBe(s.record);
    expect(s.calls).toEqual([{ method: 'detachToPersonal', input: { customerAccountId: ACCOUNT, source: 'operator' } }]);
  });
});
