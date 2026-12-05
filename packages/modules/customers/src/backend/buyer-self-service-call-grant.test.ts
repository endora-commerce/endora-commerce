import { describe, expect, it, vi } from 'vitest';
import type { BuyerSelfServiceCallGrant, CustomerAccountCommandPort } from '@endora-commerce/contracts';
import { sealedBuyerSelfServiceCallGrants } from '@endora-commerce/test-kit/command-hooks';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { registerModule } from './index.js';
import { CustomerRegistrationService } from './services/customer-registration-service.js';

/**
 * `specs/189-command-middleware/` D-296.15 (issue #2207): the storefront's
 * standalone registration is `customer_accounts`' write, which this module
 * claims as a buyer's own through `customerAccountCommandPort.createStandalone`.
 * The claim is the caller grant the kernel mints for the action its manifest
 * lists in `buyerSelfServiceCalls`, asked once while the module registers.
 */
describe('customers — the buyer-self-service call grant', () => {
  const sealed = sealedBuyerSelfServiceCallGrants({
    owners: [{ moduleId: 'customer_accounts', action: 'customer_account.register_standalone' }],
    calls: (manifest.buyerSelfServiceCalls ?? []).map((action) => ({ moduleId: 'customers', action })),
  });

  it('lists the registration, and its owner is one of the dependencies', () => {
    expect(manifest.buyerSelfServiceCalls).toEqual(['customer_account.register_standalone']);
    expect(manifest.dependencies).toContain('customer_accounts');
  });

  it('asks for the grant of every call its manifest lists, and only those, while it registers', () => {
    const asked = vi.spyOn(sealed.registry, 'grant');
    const composed = composeModuleForTest({
      module: { id: 'customers', registerModule },
      buyerSelfServiceCallGrantRegistry: sealed.registry,
      values: { emFactory: () => ({}) as never, auditLogService: {} },
    });
    try {
      expect(asked.mock.calls).toEqual([['customers', 'customer_account.register_standalone']]);
    } finally {
      composed.dispose();
      asked.mockRestore();
    }
  });

  it('passes the grant as createStandalone’s buyerSelfService option', async () => {
    const grant = sealed.grantOf('customers', 'customer_account.register_standalone');
    const calls: Array<{ readonly buyerSelfService?: BuyerSelfServiceCallGrant } | undefined> = [];
    const service = new CustomerRegistrationService({
      accounts: {
        createStandalone: (async (_input, options) => {
          calls.push(options);
          return { id: 'account-1' };
        }) as CustomerAccountCommandPort['createStandalone'],
      },
      sessionService: { createSession: async () => ({ cookieValue: 'c', expiresAt: new Date() }) } as never,
      resolveAllowRegistrationWithoutOrganization: async () => true,
      buyerSelfService: grant,
    });
    await service.registerStandalone({ email: 'ada@example.test', password: 'pw', firstName: 'Ada', lastName: 'Lovelace' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.buyerSelfService).toBe(grant);
    expect(() => sealed.checkOf('customer_account.register_standalone')(calls[0]?.buyerSelfService)).not.toThrow();
  });
});
