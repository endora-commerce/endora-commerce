import { describe, expect, it } from 'vitest';
import { ErasureGrantCompositionError, ErasureGrantRegistry, type ErasureGrant } from './erasure-grant.js';

/**
 * `specs/189-command-middleware/` D-296.12, FR-064 (issue #2171): the kernel
 * mints one frozen grant per declared erasure, hands it only to the module that
 * declared the erasure, and the bus asks the registry whether a Command's grant
 * is that one — by identity, never by shape.
 */

const CUSTOMERS = { action: 'customer_account.anonymized', moduleId: 'customer_accounts' } as const;
const ORGANIZATIONS = { action: 'organization.anonymized', moduleId: 'organizations' } as const;

function sealed(requests: readonly (readonly [string, string])[] = [], declarations = [CUSTOMERS, ORGANIZATIONS]) {
  const registry = new ErasureGrantRegistry();
  const grants = requests.map(([moduleId, action]) => registry.grant(moduleId, action));
  registry.seal(declarations);
  return { registry, grants };
}

describe('ErasureGrantRegistry (189 D-296.12, FR-064)', () => {
  it('mints one frozen grant per declared erasure, and hands the owner the same one before and after the seal', () => {
    const { registry, grants } = sealed([['customer_accounts', CUSTOMERS.action]]);
    const [early] = grants;
    expect(Object.isFrozen(early)).toBe(true);
    expect(early).toMatchObject(CUSTOMERS);
    expect(registry.grant('customer_accounts', CUSTOMERS.action)).toBe(early);
    // An erasure nobody asked for before the seal still has its one grant.
    const late = registry.grant('organizations', ORGANIZATIONS.action);
    expect(late).toMatchObject(ORGANIZATIONS);
    expect(registry.grant('organizations', ORGANIZATIONS.action)).toBe(late);
    expect([...registry.actions()]).toEqual([CUSTOMERS.action, ORGANIZATIONS.action]);
    expect(registry.isErasure(CUSTOMERS.action)).toBe(true);
    expect(registry.isErasure('customer_account.update')).toBe(false);
  });

  it('refuses at the seal a grant asked for an action no source declares an erasure', () => {
    const registry = new ErasureGrantRegistry();
    registry.grant('customer_accounts', 'customer_account.update');
    expect(() => registry.seal([CUSTOMERS])).toThrow(ErasureGrantCompositionError);
    const again = new ErasureGrantRegistry();
    again.grant('customer_accounts', 'customer_account.update');
    expect(() => again.seal([CUSTOMERS])).toThrow(/'customer_accounts'.*'customer_account\.update'.*not a declared erasure/s);
  });

  it("refuses at the seal a grant asked for another module's erasure, naming its owner", () => {
    const registry = new ErasureGrantRegistry();
    registry.grant('acme', CUSTOMERS.action);
    let thrown: unknown;
    try {
      registry.seal([CUSTOMERS]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ErasureGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: 'acme', action: CUSTOMERS.action, reason: 'foreign', owner: 'customer_accounts' });
  });

  it('refuses after the seal, at the call, an undeclared or a foreign erasure', () => {
    const { registry } = sealed();
    expect(() => registry.grant('customer_accounts', 'customer_account.update')).toThrow(ErasureGrantCompositionError);
    expect(() => registry.grant('organizations', CUSTOMERS.action)).toThrow(/declared by 'customer_accounts'/);
  });

  it('refuses one erasure declared by two modules', () => {
    const registry = new ErasureGrantRegistry();
    expect(() => registry.seal([CUSTOMERS, { action: CUSTOMERS.action, moduleId: 'acme' }])).toThrow(ErasureGrantCompositionError);
  });

  it('seals once', () => {
    const { registry } = sealed();
    expect(registry.isSealed).toBe(true);
    expect(() => registry.seal([])).toThrow(/already sealed/);
  });

  describe('isBound', () => {
    it('binds the minted grant to its own action only', () => {
      const { registry, grants } = sealed([['customer_accounts', CUSTOMERS.action], ['organizations', ORGANIZATIONS.action]]);
      const [customers, organizations] = grants as [ErasureGrant, ErasureGrant];
      expect(registry.isBound({ action: CUSTOMERS.action, erasure: customers })).toBe(true);
      expect(registry.isBound({ action: ORGANIZATIONS.action, erasure: organizations })).toBe(true);
      // Module A's grant on module B's erasure.
      expect(registry.isBound({ action: ORGANIZATIONS.action, erasure: customers })).toBe(false);
      // A grant on a Command that is not an erasure.
      expect(registry.isBound({ action: 'customer_account.update', erasure: customers })).toBe(false);
      expect(registry.isBound({ action: CUSTOMERS.action })).toBe(false);
    });

    it('refuses a forged grant of the right shape, and a grant another composition minted', () => {
      const { registry } = sealed();
      const forged = Object.freeze({ ...CUSTOMERS }) as unknown as ErasureGrant;
      expect(registry.isBound({ action: CUSTOMERS.action, erasure: forged })).toBe(false);
      const other = sealed([['customer_accounts', CUSTOMERS.action]]);
      expect(registry.isBound({ action: CUSTOMERS.action, erasure: other.grants[0]! })).toBe(false);
    });

    it('binds nothing before the seal', () => {
      const registry = new ErasureGrantRegistry();
      const grant = registry.grant('customer_accounts', CUSTOMERS.action);
      expect(registry.isBound({ action: CUSTOMERS.action, erasure: grant })).toBe(false);
      expect(registry.actions().size).toBe(0);
    });
  });
});
