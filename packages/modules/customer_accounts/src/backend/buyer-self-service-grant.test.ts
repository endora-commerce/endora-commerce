import { describe, expect, it, vi } from 'vitest';
import { sealedBuyerSelfServiceCallGrants, sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { registerModule } from './index.js';

/**
 * `specs/189-command-middleware/` D-296.14 (issue #2172): the module asks the
 * kernel, while it registers, for the grant of each action its own manifest
 * lists in `buyerSelfServiceActions` — the claims the composed bus binds — and
 * for no other.
 */
describe('customer_accounts — the buyer-self-service grants', () => {
  it("asks for the grant of every action its manifest lists, and only those", () => {
    const declared = manifest.buyerSelfServiceActions ?? [];
    expect([...declared].sort()).toEqual([
      'customer_account.create',
      'customer_account.register_social',
      'customer_account.register_standalone',
    ]);
    const { registry } = sealedBuyerSelfServiceGrants(declared.map((action) => ({ moduleId: 'customer_accounts', action })));
    const asked = vi.spyOn(registry, 'grant');
    const composed = composeModuleForTest({
      module: { id: 'customer_accounts', registerModule, buyerSelfServiceActions: declared },
      buyerSelfServiceGrantRegistry: registry,
    });
    try {
      expect(asked.mock.calls.map(([moduleId, action]) => `${moduleId}:${action}`).sort()).toEqual(
        [...declared].sort().map((action) => `customer_accounts:${action}`),
      );
    } finally {
      composed.dispose();
    }
  });

  it('asks for the call check of the two actions its command port offers a buyerSelfService option on (189 D-296.15)', () => {
    const declared = manifest.buyerSelfServiceActions ?? [];
    const calls = sealedBuyerSelfServiceCallGrants({
      owners: declared.map((action) => ({ moduleId: 'customer_accounts', action })),
      calls: [],
    });
    const checked = vi.spyOn(calls.registry, 'check');
    const composed = composeModuleForTest({
      module: { id: 'customer_accounts', registerModule, buyerSelfServiceActions: declared },
      buyerSelfServiceCallGrantRegistry: calls.registry,
    });
    try {
      expect(checked.mock.calls.map(([moduleId, action]) => `${moduleId}:${action}`).sort()).toEqual([
        'customer_accounts:customer_account.create',
        'customer_accounts:customer_account.register_standalone',
      ]);
    } finally {
      composed.dispose();
    }
  });
});
