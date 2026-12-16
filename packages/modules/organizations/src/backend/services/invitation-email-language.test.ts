/**
 * Issue #2457 — the invitation sent from its template names the role in the
 * language the template is sent in: the system-default channel's default
 * language reduced to an enabled translation language, not only English or
 * Polish.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountRecord, TemplateEmailSendInput } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { sealedBuyerSelfServiceCallGrants } from '@endora-commerce/test-kit/command-hooks';
import { invitationEmailLanguage } from './invitation-email-language.js';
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

const channels = (defaultLanguage: string) => ({ getSystemDefault: async () => ({ defaultLanguage }) });

describe('invitationEmailLanguage — the language the template invitation is sent in', () => {
  it("is the system-default channel's language while it is enabled", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(await invitationEmailLanguage(channels('de-AT'))).toBe('de');
    expect(await invitationEmailLanguage(channels('pl-PL'))).toBe('pl');
  });

  it('is English while that language is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await invitationEmailLanguage(channels('de-DE'))).toBe('en');
  });
});

describe('InvitationService.invite — the template names the role in German', () => {
  it('passes the German role label to the template', async () => {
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
      resolveEmailLanguage: async () => 'de',
      invitationChannel: () => null,
    });

    await service.invite({ organizationId: ORG_ID, customerAccountId: null }, { email: 'buyer@example.test' }, {
      refuseAddressOfAnotherOrganization: true,
    });

    expect(sends).toHaveLength(1);
    expect(sends[0]!.variables['roleLabel']).toBe('Mitglied');
  });
});
