import { describe, expect, it } from 'vitest';
import {
  BuyerSelfServiceGrantCompositionError,
  BuyerSelfServiceGrantRegistry,
  type BuyerSelfServiceGrant,
} from './buyer-self-service-grant.js';
import { ErasureGrantRegistry } from './erasure-grant.js';
import { DuplicateBuyerSelfServiceActionError } from './hooks/errors.js';

/**
 * `specs/189-command-middleware/` D-296.14, FR-065 (issue #2172): the kernel
 * mints one frozen grant per action a manifest lists in
 * `buyerSelfServiceActions`, hands it only to the module whose manifest lists
 * it, and the bus asks the registry whether a Command's `buyerSelfService` is
 * that grant — by identity, never by shape. The declarations are the
 * manifests', known before any module registers, so a grant is judged at the
 * call.
 */

const ACCOUNTS = { action: 'customer_account.register_standalone', moduleId: 'customer_accounts' } as const;
const ORGANIZATIONS = { action: 'organization.register', moduleId: 'organizations' } as const;

function sealed(declarations: readonly { readonly action: string; readonly moduleId: string }[] = [ACCOUNTS, ORGANIZATIONS]) {
  const registry = new BuyerSelfServiceGrantRegistry();
  registry.seal(declarations);
  return registry;
}

describe('BuyerSelfServiceGrantRegistry (189 D-296.14, FR-065)', () => {
  it('mints one frozen grant per declared action, and hands its owner the same one on every call', () => {
    const registry = sealed();
    const grant = registry.grant('customer_accounts', ACCOUNTS.action);
    expect(Object.isFrozen(grant)).toBe(true);
    expect(grant).toMatchObject(ACCOUNTS);
    expect(registry.grant('customer_accounts', ACCOUNTS.action)).toBe(grant);
    expect([...registry.actions()]).toEqual([ACCOUNTS.action, ORGANIZATIONS.action]);
    expect(registry.isDeclared(ORGANIZATIONS.action)).toBe(true);
    expect(registry.isDeclared('customer_account.update')).toBe(false);
  });

  it('refuses at the call an action no manifest declares buyer self-service', () => {
    const registry = sealed();
    let thrown: unknown;
    try {
      registry.grant('customer_accounts', 'customer_account.update');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BuyerSelfServiceGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: 'customer_accounts', action: 'customer_account.update', reason: 'undeclared', owner: null });
    expect(String((thrown as Error).message)).toMatch(/not listed in any composed manifest's buyerSelfServiceActions/);
  });

  it("refuses at the call another module's action, naming its owner", () => {
    const registry = sealed();
    let thrown: unknown;
    try {
      registry.grant('acme', ORGANIZATIONS.action);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BuyerSelfServiceGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: 'acme', action: ORGANIZATIONS.action, reason: 'foreign', owner: 'organizations' });
  });

  it('refuses a grant asked for before the declarations are sealed', () => {
    const registry = new BuyerSelfServiceGrantRegistry();
    expect(() => registry.grant('customer_accounts', ACCOUNTS.action)).toThrow(/before the composition sealed/);
  });

  it('refuses one action declared by two modules, as the hook registry does', () => {
    const registry = new BuyerSelfServiceGrantRegistry();
    expect(() => registry.seal([ACCOUNTS, { action: ACCOUNTS.action, moduleId: 'acme' }])).toThrow(DuplicateBuyerSelfServiceActionError);
  });

  it('accepts one module listing one action twice', () => {
    expect(() => sealed([ACCOUNTS, ACCOUNTS])).not.toThrow();
  });

  it('seals once', () => {
    const registry = sealed();
    expect(registry.isSealed).toBe(true);
    expect(() => registry.seal([])).toThrow(/already sealed/);
  });

  describe('isBound', () => {
    it("binds the minted grant to its own action only — never module A's grant on module B's action", () => {
      const registry = sealed();
      const accounts = registry.grant('customer_accounts', ACCOUNTS.action);
      const organizations = registry.grant('organizations', ORGANIZATIONS.action);
      expect(registry.isBound(ACCOUNTS.action, accounts)).toBe(true);
      expect(registry.isBound(ORGANIZATIONS.action, organizations)).toBe(true);
      expect(registry.isBound(ORGANIZATIONS.action, accounts)).toBe(false);
      // A grant on an action that is not declared.
      expect(registry.isBound('customer_account.update', accounts)).toBe(false);
      expect(registry.isBound(ACCOUNTS.action, undefined)).toBe(false);
    });

    it('refuses a bare `true`, a copy of the right shape, and a grant another composition minted', () => {
      const registry = sealed();
      expect(registry.isBound(ACCOUNTS.action, true)).toBe(false);
      const forged = Object.freeze({ ...ACCOUNTS }) as unknown as BuyerSelfServiceGrant;
      expect(registry.isBound(ACCOUNTS.action, forged)).toBe(false);
      expect(registry.isBound(ACCOUNTS.action, sealed().grant('customer_accounts', ACCOUNTS.action))).toBe(false);
    });

    it('refuses an erasure grant minted for the same action and module — two types, no shape check', () => {
      const registry = sealed();
      const erasures = new ErasureGrantRegistry();
      erasures.seal([ACCOUNTS]);
      expect(registry.isBound(ACCOUNTS.action, erasures.grant('customer_accounts', ACCOUNTS.action))).toBe(false);
    });

    it('binds nothing before the seal', () => {
      const registry = new BuyerSelfServiceGrantRegistry();
      expect(registry.isBound(ACCOUNTS.action, Object.freeze({ ...ACCOUNTS }))).toBe(false);
      expect(registry.actions().size).toBe(0);
    });
  });
});
