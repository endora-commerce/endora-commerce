import { describe, expect, it } from 'vitest';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../manifest.js';
import { organizationBuyerSelfServiceGrants } from './buyer-self-service-grants.js';

/**
 * `specs/189-command-middleware/` D-296.14 (issue #2172): `registerModule`
 * asks the kernel, through {@link organizationBuyerSelfServiceGrants}, for the
 * grant of each action this module's manifest lists in
 * `buyerSelfServiceActions` — the claims the composed bus binds — and for no
 * other. (The module binds a policy point, so it does not compose alone under
 * `composeModuleForTest`; the asking is its own function for that reason.)
 */
describe('organizations — the buyer-self-service grants', () => {
  it('asks for the grant of every action its manifest lists, and only those, by its own module id', () => {
    const declared = manifest.buyerSelfServiceActions ?? [];
    expect([...declared].sort()).toEqual(['organization.join_request.create', 'organization.register']);
    const { registry } = sealedBuyerSelfServiceGrants(declared.map((action) => ({ moduleId: 'organizations', action })));
    const asked: string[] = [];
    const grants = organizationBuyerSelfServiceGrants({
      buyerSelfServiceGrant: (action) => {
        asked.push(action);
        return registry.grant('organizations', action);
      },
    });
    expect(asked.sort()).toEqual([...declared].sort());
    expect(registry.isBound('organization.register', grants.register)).toBe(true);
    expect(registry.isBound('organization.join_request.create', grants.joinRequest)).toBe(true);
  });
});
