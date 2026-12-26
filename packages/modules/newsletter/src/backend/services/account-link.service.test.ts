import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { NewsletterAccountLinkService } from './account-link.service.js';

/** Whose a running subscription is, while the row still names the account that had the address before (issue #3436). */
describe('NewsletterAccountLinkService.runningOf', () => {
  const email = 'a@example.test';
  const row = { id: 'row', email, customerAccountId: 'former', status: 'active' };
  const running = (holder: string | null) =>
    new NewsletterAccountLinkService({
      emFactory: () => ({ find: async () => [row] }) as unknown as EntityManager,
      commandBus: {} as never,
      customerAccounts: {
        findById: async () => null,
        findVerifiedByEmails: async () => (holder ? [{ customerAccountId: holder, organizationId: 'org', email }] : []),
      },
    }).runningOf({ id: 'asked', email });

  it.each([
    ['the account that verified the address has it', 'asked', [row]],
    ['one that a third account verified is not its own', 'third', []],
    ['nor is one that its own account verified', 'former', []],
    ['nor one nobody verified', null, []],
  ])('%s', async (_case, holder, owned) => {
    expect(await running(holder)).toEqual({ owned, sameAddress: null });
  });
});
