import { describe, expect, it } from 'vitest';
import { ERROR_CODES, type BuyerSelfServiceCallGrant } from '@endora-commerce/contracts';
import {
  BuyerSelfServiceCallGrantCompositionError,
  BuyerSelfServiceCallGrantRegistry,
  type BuyerSelfServiceCallDeclaration,
} from './buyer-self-service-call-grant.js';
import { BuyerSelfServiceGrantRegistry } from './buyer-self-service-grant.js';
import { ErasureGrantRegistry } from './erasure-grant.js';
import { DuplicateBuyerSelfServiceActionError } from './hooks/errors.js';

/**
 * `specs/189-command-middleware/` D-296.15, FR-067 (issue #2207): a module that
 * claims an owner's action as a buyer's own write through the owner's port
 * holds a caller grant, minted per entry of its manifest's
 * `buyerSelfServiceCalls`. The composer seals them before the first module
 * registers and refuses a call no owner declares, a call on the caller's own
 * action and a call whose owner is not one of the caller's edges. The owner's
 * port binds the claim by identity.
 */

const OWNERS = [
  { moduleId: 'customer_accounts', action: 'customer_account.register_standalone' },
  { moduleId: 'customer_accounts', action: 'customer_account.create' },
  { moduleId: 'organizations', action: 'organization.register' },
] as const;

const CUSTOMERS: BuyerSelfServiceCallDeclaration = {
  moduleId: 'customers',
  action: 'customer_account.register_standalone',
  edges: ['customer_accounts', 'organizations'],
};
const INVITATIONS: BuyerSelfServiceCallDeclaration = {
  moduleId: 'organizations',
  action: 'customer_account.create',
  edges: ['customer_accounts'],
};

function sealed(calls: readonly BuyerSelfServiceCallDeclaration[] = [CUSTOMERS, INVITATIONS]) {
  const registry = new BuyerSelfServiceCallGrantRegistry();
  registry.seal({ calls, owners: OWNERS });
  return registry;
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('BuyerSelfServiceCallGrantRegistry — the seal (189 D-296.15, FR-067)', () => {
  it('mints one frozen grant per declaration, for the calling module, the same one on every ask', () => {
    const registry = sealed();
    const grant = registry.grant('customers', CUSTOMERS.action);
    expect(Object.isFrozen(grant)).toBe(true);
    expect(grant).toEqual({ action: CUSTOMERS.action, moduleId: 'customers' });
    expect(registry.grant('customers', CUSTOMERS.action)).toBe(grant);
    expect(registry.grant('organizations', INVITATIONS.action)).not.toBe(grant);
    expect([...registry.actions()]).toEqual(['customer_account.create', 'customer_account.register_standalone']);
  });

  it('mints a grant per caller when two modules call one action', () => {
    const registry = sealed([CUSTOMERS, { moduleId: 'acme', action: CUSTOMERS.action, edges: ['customer_accounts'] }]);
    const customers = registry.grant('customers', CUSTOMERS.action);
    const acme = registry.grant('acme', CUSTOMERS.action);
    expect(acme).not.toBe(customers);
    expect(registry.isBound(CUSTOMERS.action, customers)).toBe(true);
    expect(registry.isBound(CUSTOMERS.action, acme)).toBe(true);
  });

  it.each([
    ['undeclared', { moduleId: 'customers', action: 'customer_account.update', edges: ['customer_accounts'] }, null],
    ['own', { moduleId: 'customer_accounts', action: 'customer_account.create', edges: [] }, 'customer_accounts'],
    ['no-edge', { moduleId: 'acme', action: 'customer_account.create', edges: ['organizations'] }, 'customer_accounts'],
  ] as const)('refuses a %s call at the seal', (reason, call, owner) => {
    const thrown = thrownBy(() => sealed([CUSTOMERS, call]));
    expect(thrown).toBeInstanceOf(BuyerSelfServiceCallGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: call.moduleId, action: call.action, reason, owner });
  });

  it('names what to do in each refusal', () => {
    const messages = [
      { moduleId: 'customers', action: 'customer_account.update', edges: ['customer_accounts'] },
      { moduleId: 'customer_accounts', action: 'customer_account.create', edges: [] },
      { moduleId: 'acme', action: 'customer_account.create', edges: [] },
    ].map((call) => String((thrownBy(() => sealed([call])) as Error).message));
    expect(messages[0]).toMatch(/not listed in any composed manifest's buyerSelfServiceActions/);
    expect(messages[1]).toMatch(/its own action.*ctx\.buyerSelfServiceGrant/);
    expect(messages[2]).toMatch(/'customer_accounts' is not one of its dependencies/);
  });

  it('refuses an action two owners declare, as the owner seal does', () => {
    const registry = new BuyerSelfServiceCallGrantRegistry();
    expect(() =>
      registry.seal({ calls: [], owners: [...OWNERS, { moduleId: 'acme', action: 'customer_account.create' }] }),
    ).toThrow(DuplicateBuyerSelfServiceActionError);
  });

  it('seals once', () => {
    const registry = sealed();
    expect(() => registry.seal({ calls: [], owners: [] })).toThrow(/already sealed/);
  });

  it('refuses an ask for a call the module did not declare (unlisted), and any ask before the seal', () => {
    const registry = sealed();
    expect(registry.grant('organizations', 'customer_account.create')).toBeDefined();
    expect(thrownBy(() => registry.grant('customers', 'customer_account.create'))).toMatchObject({
      reason: 'unlisted',
      moduleId: 'customers',
      action: 'customer_account.create',
    });
    expect(() => new BuyerSelfServiceCallGrantRegistry().grant('customers', CUSTOMERS.action)).toThrow(/before the composition sealed/);
  });

  it("refuses an owner's check of an action it does not own (not-owner)", () => {
    const registry = sealed();
    expect(() => registry.check('customer_accounts', 'customer_account.create')).not.toThrow();
    expect(thrownBy(() => registry.check('customers', 'customer_account.create'))).toMatchObject({
      reason: 'not-owner',
      owner: 'customer_accounts',
    });
    expect(thrownBy(() => registry.check('customer_accounts', 'customer_account.update'))).toMatchObject({
      reason: 'not-owner',
      owner: null,
    });
  });
});

describe("BuyerSelfServiceCallGrantRegistry — the owner's check binds by identity (189 D-296.15)", () => {
  const registry = sealed();
  const check = registry.check('customer_accounts', CUSTOMERS.action);
  const grant = registry.grant('customers', CUSTOMERS.action);

  function refusal(claim: unknown) {
    return thrownBy(() => check(claim));
  }

  it('passes the very grant the composition minted for the action', () => {
    expect(refusal(grant)).toBeUndefined();
  });

  const owners = new BuyerSelfServiceGrantRegistry();
  owners.seal(OWNERS);
  const erasures = new ErasureGrantRegistry();
  erasures.seal([{ moduleId: 'customer_accounts', action: CUSTOMERS.action }]);
  const elsewhere = sealed();

  it.each([
    ['a bare true', true],
    ['undefined', undefined],
    ['null', null],
    ['a copy of the right shape', { ...grant }],
    ['a frozen copy', Object.freeze({ action: CUSTOMERS.action, moduleId: 'customers' })],
    ["the owner's own grant", owners.grant('customer_accounts', CUSTOMERS.action)],
    ['an erasure grant', erasures.grant('customer_accounts', CUSTOMERS.action)],
    ['a grant for another action', registry.grant('organizations', INVITATIONS.action)],
    ['a grant from another composition', elsewhere.grant('customers', CUSTOMERS.action)],
  ])('refuses %s 500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND', (_label, claim) => {
    expect(refusal(claim)).toMatchObject({ statusCode: 500, code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND });
  });

  it('says a bare true is no longer accepted, and names the grant to ask for', () => {
    expect(String((refusal(true) as Error).message)).toMatch(
      /no longer accepted.*ctx\.buyerSelfServiceCallGrant\('customer_account\.register_standalone'\)/,
    );
  });

  it('types the grant as the contracts type', () => {
    const typed: BuyerSelfServiceCallGrant = grant;
    expect(typed.action).toBe(CUSTOMERS.action);
  });
});
