import { describe, expect, it } from 'vitest';
import { aggregateCommandSourceSchema } from './aggregate-ports.js';
import {
  MEMBERSHIP_CHANGE_SOURCES,
  membershipChangeSourceSchema,
  type MembershipChangeCommand,
  type MembershipChangeInput,
  type MembershipChangeMode,
  type MembershipDetachInput,
  type MembershipPort,
} from './customer-accounts.membership.js';
import type { PreparedCustomerAccountCreate } from './customer-accounts.js';

/**
 * `specs/191-membership-join-requests/` T003 — the membership types of
 * `contracts/membership-port.md` §1 – §2.
 */
describe('membershipChangeSourceSchema', () => {
  it('is 186’s caller-source schema, not a second regex', () => {
    expect(membershipChangeSourceSchema).toBe(aggregateCommandSourceSchema);
  });

  it.each(['operator', 'join_request', 'integration', 'record_merge', 'personal_organization_repair', 'erp.sync-1'])(
    'accepts the code %s',
    (code) => {
      expect(membershipChangeSourceSchema.safeParse(code).success).toBe(true);
    },
  );

  it.each(['', 'Operator', '1st', 'moved by Anna', 'a'.repeat(65)])('refuses %j, which is not a code', (code) => {
    expect(membershipChangeSourceSchema.safeParse(code).success).toBe(false);
  });

  it('holds every core source to the schema', () => {
    for (const code of Object.values(MEMBERSHIP_CHANGE_SOURCES)) {
      expect(membershipChangeSourceSchema.safeParse(code).success).toBe(true);
    }
    expect(MEMBERSHIP_CHANGE_SOURCES).toMatchObject({
      operator: 'operator',
      joinRequest: 'join_request',
      integration: 'integration',
      personalOrganizationRepair: 'personal_organization_repair',
    });
  });
});

describe('the membership port types', () => {
  it('offers the detach beside the move, and a detach Command', () => {
    const detach: MembershipDetachInput = { customerAccountId: 'a', source: 'operator' };
    const mode: MembershipChangeMode = 'detach_to_personal';
    const port: Pick<MembershipPort, 'detachToPersonal' | 'changeCommand'> = {
      detachToPersonal: async () => {
        throw new Error('not called');
      },
      changeCommand: (input) => ({ action: 'customer_account.organization.change', objectType: 'customer_account', objectId: input.customerAccountId }) as MembershipChangeCommand,
    };
    expect(port.changeCommand({ ...detach, mode }).objectId).toBe('a');
    const move: MembershipChangeInput = { customerAccountId: 'b', organizationId: 'c', source: 'integration' };
    expect(port.changeCommand(move).objectId).toBe('b');
  });

  it('lets a caller pre-assign the account id of a prepared creation', () => {
    const prepared: PreparedCustomerAccountCreate = {
      customerAccountId: '00000000-0000-4000-8000-000000000191',
      command: () => {
        throw new Error('not called');
      },
    };
    expect(prepared.customerAccountId).toBe('00000000-0000-4000-8000-000000000191');
  });
});
