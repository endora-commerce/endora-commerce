/**
 * A storefront administrator's invitation answers every address that is not a
 * member of their own organization the same way: the invitation is created and
 * mailed, whatever the account lookup can see of other organizations. An
 * address of their own organization's member is still refused
 * `409 EMAIL_ALREADY_IN_ORGANIZATION` — the administrator reads that member in
 * the members list anyway. An operator inviting from the Admin UI asks for the
 * other organization's refusal explicitly and still gets it.
 */
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type CustomerAccountRecord } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { sealedBuyerSelfServiceCallGrants } from '@endora-commerce/test-kit/command-hooks';
import { InvitationService } from './invitation-service.js';

const ORG_ID = '00000000-0000-4000-8000-0000000c0d01';
const OTHER_ORG_ID = '00000000-0000-4000-8000-0000000c0d02';
const INVITATION_ID = '00000000-0000-4000-8000-0000000c0d03';

const GRANT = sealedBuyerSelfServiceCallGrants({
  owners: [{ moduleId: 'customer_accounts', action: 'customer_account.create' }],
  calls: [{ moduleId: 'organizations', action: 'customer_account.create' }],
}).grantOf('organizations', 'customer_account.create');

function harness(holder: { organizationId: string } | null) {
  const ran: string[] = [];
  const em = {
    findOne: async () => ({ id: ORG_ID, name: 'Acme', isPersonal: false }),
  } as unknown as EntityManager;
  const service = new InvitationService({
    emFactory: () => em,
    buyerSelfService: GRANT,
    commandBus: {
      run: async <T>(command: Command<T>): Promise<T> => {
        ran.push(command.action);
        return {
          invitation: {
            id: INVITATION_ID,
            email: 'someone@example.test',
            organizationRoleId: 'role',
            expiresAt: new Date(Date.now() + 86_400_000),
          },
          role: { id: 'role', kind: 'member', name: 'Member' },
        } as T;
      },
    },
    accounts: {
      read: {
        findByEmail: async () => (holder ? ({ id: 'acc', ...holder } as CustomerAccountRecord) : null),
        findById: async () => null,
      } as never,
      write: { create: async () => ({}) as CustomerAccountRecord } as never,
    },
  });
  return { service, ran };
}

describe('InvitationService.invite — one answer for every address', () => {
  it('invites an address that belongs to an account of another organization, as it invites a new one', async () => {
    const fresh = harness(null);
    const elsewhere = harness({ organizationId: OTHER_ORG_ID });

    const a = await fresh.service.invite({ organizationId: ORG_ID }, { email: 'someone@example.test' });
    const b = await elsewhere.service.invite({ organizationId: ORG_ID }, { email: 'someone@example.test' });

    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    expect(elsewhere.ran).toEqual(fresh.ran);
    expect(elsewhere.ran).toEqual(['organization_invitation.create']);
  });

  it("still refuses an address of the inviting organization's own member", async () => {
    const h = harness({ organizationId: ORG_ID });
    await expect(h.service.invite({ organizationId: ORG_ID }, { email: 'someone@example.test' })).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.EMAIL_ALREADY_IN_ORGANIZATION,
    });
    expect(h.ran).toEqual([]);
  });

  it("refuses another organization's address when the operator's caller asks for it", async () => {
    const h = harness({ organizationId: OTHER_ORG_ID });
    await expect(
      h.service.invite({ organizationId: ORG_ID }, { email: 'someone@example.test' }, { refuseAddressOfAnotherOrganization: true }),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION });
    expect(h.ran).toEqual([]);
  });
});
