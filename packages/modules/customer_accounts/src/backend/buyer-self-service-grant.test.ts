import { describe, expect, it, vi } from 'vitest';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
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
      module: { id: 'customer_accounts', registerModule },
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
});
