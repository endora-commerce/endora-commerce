/**
 * Issue #2457 — the invitation sent from its template names the role in the
 * language the template is sent in: its sales channel's default language
 * reduced to an enabled translation language, not only English or Polish.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountRecord, TemplateEmailSendInput } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { sealedBuyerSelfServiceCallGrants } from '@endora-commerce/test-kit/command-hooks';
import { InvitationService } from './invitation-service.js';

const ORG_ID = '00000000-0000-4000-8000-0000000c0e01';

const GRANT = sealedBuyerSelfServiceCallGrants({
  owners: [{ moduleId: 'customer_accounts', action: 'customer_account.create' }],
  calls: [{ moduleId: 'organizations', action: 'customer_account.create' }],
}).grantOf('organizations', 'customer_account.create');

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

describe('InvitationService.invite — the template names the role in the language of its channel', () => {
  it.each([
    ['German while it is enabled', ['en', 'pl', 'de'], 'Mitglied'],
    ['English while German is not enabled', ['en', 'pl'], 'Member'],
  ])('%s', async (_case, enabled, label) => {
    unregister = registerTranslationLanguageProvider(() => new Set(enabled));
    const BUNDLE: Record<string, string> = { 'organizationRoles.member.name': 'Mitglied' };
    const sends: TemplateEmailSendInput[] = [];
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
      templateEmail: {
        trySend: async (input) => {
          sends.push(input);
          return true;
        },
      },
      translate: async (key, language) => (language === 'de' ? (BUNDLE[key] ?? key) : key),
      companyChannel: async () => ({ id: '00000000-0000-4000-8000-0000000c0e04', languages: ['de-AT'], defaultLanguage: 'de-AT', prefixDefaultLanguage: false }),
    });

    await service.invite({ organizationId: ORG_ID, customerAccountId: null }, { email: 'buyer@example.test' }, {
      refuseAddressOfAnotherOrganization: true,
    });

    expect(sends).toHaveLength(1);
    expect(sends[0]!.variables['roleLabel']).toBe(label);
  });
});
