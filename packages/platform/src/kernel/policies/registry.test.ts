import { definePolicyPoint, toPolicyPointDeclaration, type ModuleOrigin } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DuplicatePolicyParticipantError,
  DuplicatePolicyPointError,
  OverrideOnCommutativePointError,
  PolicyOrderOnCommutativePointError,
  PolicyPointNotInManifestError,
  UndeclaredPolicyParticipantError,
  UndeclaredPolicyPointError,
  UnregisteredPolicyParticipantError,
} from './errors.js';
import { PolicyRegistry, type PolicyCompositionInput } from './registry.js';

/**
 * `specs/188-policy-points/` T009 (FR-002 – FR-004, FR-026;
 * `contracts/policy-points-api.md` §3): what the seal refuses, what it drops,
 * and what the sealed plan says about each participant.
 */

const input = z.object({ n: z.number() });
const verdict = z.object({ value: z.number(), reasonCode: z.string().optional() });
const CHAIN = definePolicyPoint({ id: 'owner.screening', combiner: 'chain', input, verdict, defaultReasonCodes: ['base'] });
const COMMUTATIVE = definePolicyPoint({
  id: 'owner.vote',
  combiner: 'commutative',
  input,
  verdict,
  decision: z.number(),
  combine: (outcomes) => outcomes.reduce((sum, o) => sum + o.verdict.value, 0),
  defaultReasonCodes: [],
});
const REASON = 'Adds one to the value so the fixture can tell who decided what.';

const declared = (moduleId: string, ref: typeof CHAIN | typeof COMMUTATIVE) => ({
  moduleId,
  ...toPolicyPointDeclaration(ref),
});
const contribution = (moduleId: string, point: string, id: string, extra: object = {}) => ({
  moduleId,
  point,
  id,
  reasonCodes: [],
  reason: REASON,
  ...extra,
});

function seal(
  registry: PolicyRegistry,
  input: Partial<PolicyCompositionInput>,
  origins: Record<string, ModuleOrigin> = {},
): void {
  registry.seal(
    { policyPoints: [], policyContributions: [], moduleDependencies: {}, ...input },
    { origins, installedPackageNames: {} },
  );
}

const plus = (id: string, point = CHAIN) => ({ id, point, decide: (_i: unknown, p: { value: number }) => ({ value: p.value + 1 }) });

describe('PolicyRegistry.seal — declarations against registrations (188 T009, FR-002, FR-003)', () => {
  it('refuses a point the owner declares in its manifest and never binds in code', () => {
    const registry = new PolicyRegistry();
    expect(() => seal(registry, { policyPoints: [declared('owner', CHAIN)] })).toThrow(UndeclaredPolicyPointError);
  });

  it('refuses a point bound twice, and one declared by two modules', () => {
    const registry = new PolicyRegistry();
    registry.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    expect(() => registry.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) })).toThrow(DuplicatePolicyPointError);

    const two = new PolicyRegistry();
    two.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    expect(() =>
      seal(two, { policyPoints: [declared('owner', CHAIN), declared('impostor', CHAIN)] }),
    ).toThrow(DuplicatePolicyPointError);
  });

  it('refuses a point bound in code and missing from the manifest, or differing from it', () => {
    const registry = new PolicyRegistry();
    registry.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    expect(() => seal(registry, {})).toThrow(PolicyPointNotInManifestError);

    const differing = new PolicyRegistry();
    differing.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    expect(() =>
      seal(differing, { policyPoints: [{ ...declared('owner', CHAIN), budgetMs: 900 }] }),
    ).toThrow(PolicyPointNotInManifestError);
  });

  it('refuses a participant not declared in its manifest, one declared and never registered, and a duplicate', () => {
    const undeclared = new PolicyRegistry();
    undeclared.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    undeclared.registerParticipants('acme', [plus('add-one')]);
    expect(() => seal(undeclared, { policyPoints: [declared('owner', CHAIN)] })).toThrow(UndeclaredPolicyParticipantError);

    const unregistered = new PolicyRegistry();
    unregistered.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    expect(() =>
      seal(unregistered, {
        policyPoints: [declared('owner', CHAIN)],
        policyContributions: [contribution('acme', CHAIN.id, 'add-one')],
      }),
    ).toThrow(UnregisteredPolicyParticipantError);

    const duplicate = new PolicyRegistry();
    duplicate.registerParticipants('acme', [plus('add-one')]);
    expect(() => duplicate.registerParticipants('acme', [plus('add-one')])).toThrow(DuplicatePolicyParticipantError);
  });

  it('refuses a malformed participant id at registration', () => {
    expect(() => new PolicyRegistry().registerParticipants('acme', [plus('Add One')])).toThrow(/kebab-case/);
  });
});

describe('PolicyRegistry.seal — combiner refusals (188 T009, data-model.md §1.2, §1.3)', () => {
  it('refuses an override on a commutative point and a policyOrder entry for one', () => {
    const override = new PolicyRegistry();
    override.definePoint('owner', COMMUTATIVE, { default: () => ({ value: 0 }) });
    override.registerParticipants('acme', [{ id: 'one', point: COMMUTATIVE, decide: () => ({ value: 1 }) }]);
    expect(() =>
      seal(override, {
        policyPoints: [declared('owner', COMMUTATIVE)],
        policyContributions: [contribution('acme', COMMUTATIVE.id, 'one', { overrides: true })],
      }),
    ).toThrow(OverrideOnCommutativePointError);

    const ordered = new PolicyRegistry();
    ordered.definePoint('owner', COMMUTATIVE, { default: () => ({ value: 0 }) });
    expect(() =>
      seal(ordered, { policyPoints: [declared('owner', COMMUTATIVE)], policyOrder: { 'owner.vote': ['a_mod', 'b_mod'] } }),
    ).toThrow(PolicyOrderOnCommutativePointError);
  });
});

describe('PolicyRegistry.seal — acceptance and the plan (188 T009, FR-004, FR-026)', () => {
  it('accepts an overlay participant and lists it with its origin and granted: false', () => {
    const registry = new PolicyRegistry({ isPresent: (id) => id !== 'acme' });
    registry.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) });
    registry.registerParticipants('acme', [plus('add-one')]);
    seal(
      registry,
      { policyPoints: [declared('owner', CHAIN)], policyContributions: [contribution('acme', CHAIN.id, 'add-one')] },
      { owner: 'core', acme: 'deployment' },
    );
    expect(registry.isSealed).toBe(true);
    const plan = registry.plan();
    expect(plan.points).toEqual([{ id: 'owner.screening', owner: 'owner', combiner: 'chain', budgetMs: 500, onFailure: 'refuse' }]);
    expect(plan.items).toEqual([
      {
        point: 'owner.screening', module: 'owner', participantId: 'default', isDefault: true, position: 1,
        reasonCodes: ['base'], declaredOverride: false, observedOverride: null, moduleEnabled: true, origin: 'core', granted: false,
      },
      {
        point: 'owner.screening', module: 'acme', participantId: 'add-one', isDefault: false, position: 2,
        reasonCodes: [], declaredOverride: false, observedOverride: false, moduleEnabled: false, origin: 'deployment', granted: false,
      },
    ]);
  });

  it('drops, without error, a participation whose point no composed module declares (FR-004)', () => {
    const registry = new PolicyRegistry();
    registry.registerParticipants('acme', [plus('add-one')]);
    expect(() =>
      seal(registry, { policyContributions: [contribution('acme', CHAIN.id, 'add-one')] }, { acme: 'deployment' }),
    ).not.toThrow();
    expect(registry.plan()).toEqual({ points: [], items: [] });
  });

  it('refuses a registration after the seal, from either seam', () => {
    const registry = new PolicyRegistry();
    seal(registry, {});
    expect(() => registry.registerParticipants('acme', [plus('add-one')])).toThrow(/sealed/);
    expect(() => registry.definePoint('owner', CHAIN, { default: () => ({ value: 0 }) })).toThrow(/sealed/);
    expect(() => seal(registry, {})).toThrow(/already sealed/);
  });
});
