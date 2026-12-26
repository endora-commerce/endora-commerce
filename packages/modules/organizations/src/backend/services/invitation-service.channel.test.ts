/**
 * Spec 206 (FR-008, research R16; WP-6 review) — an invitation is addressed to a buyer, so its
 * role label is worded for the channel the invitation is for: the one its accept link is built
 * on. It is named explicitly, because an operator invites from an admin path, whose ambient
 * scope is the instance — the reasoning `customer_notifications` follows under impersonation.
 */
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountRecord, TranslateOptions } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { sealedBuyerSelfServiceCallGrants } from '@endora-commerce/test-kit/command-hooks';
import { InvitationService } from './invitation-service.js';

const ORG_ID = '00000000-0000-4000-8000-0000000c0e01';
const CHANNEL_ID = '00000000-0000-4000-8000-0000000c0e0c';

const GRANT = sealedBuyerSelfServiceCallGrants({
  owners: [{ moduleId: 'customer_accounts', action: 'customer_account.create' }],
  calls: [{ moduleId: 'organizations', action: 'customer_account.create' }],
}).grantOf('organizations', 'customer_account.create');

describe('InvitationService.invite — the role label is worded for the invitation channel', () => {
  it("asks for the channel the invitation is for, also from an operator's admin request", async () => {
    const asked: Array<TranslateOptions | undefined> = [];
    const service = new InvitationService({
      emFactory: () => ({ findOne: async () => ({ id: ORG_ID, name: 'Acme', isPersonal: false }) }) as unknown as EntityManager,
      buyerSelfService: GRANT,
      commandBus: {
        run: async <T>(_command: Command<T>): Promise<T> =>
          ({
            invitation: {
              id: '00000000-0000-4000-8000-0000000c0e03',
              email: 'buyer@example.test',
              organizationRoleId: 'role',
              expiresAt: new Date(Date.now() + 86_400_000),
            },
            role: { id: 'role', kind: 'member', name: null },
          }) as T,
      },
      accounts: {
        read: { findByEmail: async () => null, findById: async () => null } as never,
        write: { create: async () => ({}) as CustomerAccountRecord } as never,
      },
      templateEmail: { trySend: async () => true },
      translate: async (key, _language, _params, options) => {
        asked.push(options);
        return key;
      },
      companyChannel: async (organizationId) =>
        organizationId === ORG_ID ? { id: CHANNEL_ID, languages: ['pl-PL'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false } : null,
    });

    await service.invite({ organizationId: ORG_ID, customerAccountId: null }, { email: 'buyer@example.test' }, {
      onCompanyChannel: true,
    });

    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((options) => options?.channel === CHANNEL_ID)).toBe(true);
  });
});
